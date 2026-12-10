import { imagePromptComposition } from '../src/prompt-composer.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { defaultSettings } from '../src/defaults.js';

const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(`function ${start}(`), source.indexOf(end));
const functions = [
  section('normalizeReferenceStyle', 'function getIndexedDbApi('),
  section('dataUrlToBlob', 'async function fetchWithTimeout('),
  section('buildReferenceExport', 'function makePromptAction('),
  section('renderReferenceMatchPreview', 'function switchPanelTab('),
].join('\n');

function fixture(settings, images = []) {
  const state = { settings: { ...defaultSettings, ...settings }, referenceImages: new Map(images.map(image => [image.id, image])) };
  delete state.settings.imagePromptProfiles;
  state.settings.allowPromptOverride = true;
  const preview = { textContent: '' };
  const prompt = { value: '' };
  let nextId = 0;
  const context = vm.createContext({
    state, imagePromptComposition, structuredClone,
    q: selector => selector === '#oair_test_prompt' ? prompt : preview,
    newId: prefix => `${prefix}-${++nextId}`,
    referenceDbRequest: async (mode, callback) => callback({ add: image => state.referenceImages.set(image.id, image) }),
    normalizeImagePromptForBackend: prompt => ({ backendPrompt: prompt }),
    parseJsonLoose: text => text ? JSON.parse(text) : {},
    imageRequestHeaders: () => ({}),
    Blob, FormData, atob,
    persistReferenceSettings() {},
    refreshReferenceImages() {},
    setStatus() {},
    addLog() {},
  });
  vm.runInContext(functions, context);
  return { ...context, preview, prompt };
}

const image = (id, characterId, style, createdAt = 1) => ({
  id, characterId, style, createdAt, fileName: `${id}.png`, dataUrl: 'data:image/png;base64,AA==',
});

test('旧图和留空风格可用，角色显式固定默认时覆盖全局风格', () => {
  const alice = { id: 'alice', name: 'Alice' };
  const { state, resolveReferenceContext } = fixture({ referenceCharacters: [alice] }, [
    image('old', 'alice', undefined), image('real', 'alice', '写实', 2),
  ]);
  assert.equal(resolveReferenceContext('Alice').images[0].id, 'old');
  state.settings.referenceDefaultStyle = ' 写实 ';
  assert.equal(resolveReferenceContext('Alice').images[0].id, 'real');
  state.settings.referenceCharacters[0].referenceStyle = '';
  const context = resolveReferenceContext('Alice');
  assert.equal(context.images[0].id, 'old');
  assert.equal(context.images[0].style, '');
});

test('筛选严格匹配风格，未命中的角色不占角色数上限且不会回退到默认图', () => {
  const { resolveReferenceContext, renderReferenceMatchPreview, prompt, preview } = fixture({
    referenceDefaultStyle: 'real', referenceMaxCharacters: 1, referenceImagesPerCharacter: 1,
    referenceCharacters: [
      { id: 'alice', name: 'Alice', aliases: ['Princess Alice'] },
      { id: 'bob', name: 'Bob', referenceStyle: ' anime ' },
    ],
  }, [
    image('old', 'alice', ''), image('case', 'alice', 'Real'), image('partial', 'alice', 'realistic'),
    image('other', 'bob', 'real'), image('late', 'bob', 'anime', 3), image('first', 'bob', ' anime ', 2),
  ]);
  const context = resolveReferenceContext('Princess Alice and Bob');
  assert.equal(context.matches.length, 2);
  assert.equal(context.matches[0].imageCount, 0);
  assert.equal(context.characters.length, 1);
  assert.equal(context.images.length, 1);
  assert.equal(context.images[0].id, 'first');
  assert.equal(context.images[0].style, 'anime');
  prompt.value = 'Princess Alice and Bob';
  renderReferenceMatchPreview();
  assert.match(preview.textContent, /Alice · real · 无匹配图/);
  assert.match(preview.textContent, /Bob · anime · 1 张（图1 first.png）/);
  prompt.value = 'Alice';
  renderReferenceMatchPreview();
  assert.match(preview.textContent, /本次使用文生图/);
  assert.equal(resolveReferenceContext('Alice').images.length, 0);
});

const styleImage = (id, options = {}) => ({
  ...image(id, undefined, undefined), kind: 'style-image', ...options,
});

function styleGroup(id, name, keywords, images, enabled = true) {
  return [{
    id, kind: 'style-group', name, keywords, enabled, createdAt: 1, imageIds: images.map(image => image.id),
  }, ...images];
}

test('风格图匹配原始描述，选最长触发词，且不会替换角色预设', () => {
  const { resolveReferenceContext, state } = fixture({
    referenceCharacters: [{ id: 'alice', name: 'Alice', referenceStyle: '休闲服' }],
  }, [
    image('casual', 'alice', '休闲服'),
    image('pixel-alice', 'alice', '像素风格'),
    ...styleGroup('pixel-style', '像素风格', ['像素风格', 'pixel art'], [styleImage('pixel')]),
    ...styleGroup('short-style', '低分辨率', ['像素'], [styleImage('short')]),
    ...styleGroup('disabled-style', '另一种画法', ['黄昏像素风格'], [styleImage('disabled')], false),
    ...styleGroup('empty-style', '夜景', ['黄昏像素风格的车站'], []),
  ]);
  const context = resolveReferenceContext('Alice 站在黄昏像素风格的车站');
  assert.equal(context.images.length, 2);
  assert.equal(context.images[0].id, 'casual');
  assert.equal(context.images[1].id, 'pixel');
  assert.equal(context.images[1].matchedTerm, '像素风格');
  assert.equal(resolveReferenceContext('retro ＰＩＸＥＬ ＡＲＴ').images[0].id, 'pixel');
  assert.equal(resolveReferenceContext('pixel artist').images.length, 0);
  state.settings.referenceEnabled = false;
  assert.equal(resolveReferenceContext('Alice 像素风格').images.length, 0);
});

test('风格独立触发图生图，混合模式按发送顺序编号，单图配置预览标明未发送', () => {
  const app = fixture({
    referenceCharacters: [{ id: 'alice', name: 'Alice' }],
    referenceRequestMode: 'json-reference', referencePromptTemplate: '保留角色 {{characters}}\n{{prompt}}',
    activePromptPreprocessorId: '',
  }, [
    image('alice-photo', 'alice', ''),
    ...styleGroup('pixel-style', '像素风格', ['像素风格'], [
      styleImage('pixel', { dataUrl: 'data:image/png;base64,AQ==' }),
      styleImage('pixel-night', { dataUrl: 'data:image/png;base64,Ag==' }),
    ]),
  ]);
  const build = prompt => app.buildImageRequest(prompt, app.resolveReferenceContext(prompt));
  const mixed = JSON.parse(build('Alice 像素风格').fetchBody);
  assert.deepEqual(mixed.images, ['data:image/png;base64,AA==', 'data:image/png;base64,AQ==', 'data:image/png;base64,Ag==']);
  assert.match(mixed.prompt, /图1：Alice\n图2：风格参考（像素风格）[^\n]+\n图3：风格参考（像素风格）/);
  const styleOnly = JSON.parse(build('像素风格').fetchBody);
  assert.deepEqual(styleOnly.images, ['data:image/png;base64,AQ==', 'data:image/png;base64,Ag==']);
  assert.match(styleOnly.prompt, /图1：风格参考（像素风格）/);
  assert.doesNotMatch(styleOnly.prompt, /保留角色|脸、发型/);
  assert.equal(Object.hasOwn(styleOnly, 'reference_characters'), false);

  app.state.settings.referenceRequestMode = 'multipart-edit';
  const form = build('Alice 像素风格').fetchBody;
  assert.deepEqual(form.getAll('image[]').map(file => file.name), ['alice-photo.png', 'pixel.png', 'pixel-night.png']);

  app.state.settings.referenceRequestMode = 'chat-multimodal';
  const content = JSON.parse(build('像素风格').fetchBody).messages[0].content;
  assert.match(content[0].text, /图1：风格参考（像素风格）/);
  assert.equal(content[1].image_url.url, 'data:image/png;base64,AQ==');
  assert.equal(content[2].image_url.url, 'data:image/png;base64,Ag==');

  app.state.settings.referenceRequestMode = 'json-reference';
  app.state.settings.referenceJsonField = 'reference_image';
  const single = JSON.parse(build('Alice 像素风格').fetchBody);
  assert.equal(single.reference_image, 'data:image/png;base64,AA==');
  assert.doesNotMatch(single.prompt, /图2/);
  app.prompt.value = 'Alice 像素风格';
  app.renderReferenceMatchPreview();
  assert.match(app.preview.textContent, /命中“像素风格” · pixel.png（未发送）、pixel-night.png（未发送）/);
  app.prompt.value = '像素风格';
  app.renderReferenceMatchPreview();
  assert.match(app.preview.textContent, /图1 pixel.png、pixel-night.png（未发送）/);
  assert.equal(JSON.parse(build('像素风格').fetchBody).reference_image, 'data:image/png;base64,AQ==');

  app.state.settings.referenceRequestMode = 'chat-multimodal';
  app.state.settings.extraBody = JSON.stringify({ messages: [{ role: 'user', content: '覆盖后的内容' }] });
  assert.equal(build('像素风格').referenceContext.images.length, 0);
  app.renderReferenceMatchPreview();
  assert.match(app.preview.textContent, /额外请求体覆盖了多模态消息/);
});

test('导出全部包含风格图，按角色导出仅包含该角色', async () => {
  const library = fixture({ referenceCharacters: [{ id: 'alice', name: 'Alice' }] }, [
    image('alice-photo', 'alice', ''),
    ...styleGroup('pixel-style', '像素风格', ['像素风格', 'pixel art'], [
      styleImage('pixel-night', { thumbnailDataUrl: 'cache' }),
      styleImage('pixel-day'),
    ]),
  ]);
  const payload = library.buildReferenceExport();
  assert.equal(payload.styleReferences[0].id, 'pixel-style');
  assert.equal(Object.hasOwn(payload.styleReferences[0].images[0], 'thumbnailDataUrl'), false);
  assert.equal(Object.hasOwn(library.buildReferenceExport(['alice']), 'styleReferences'), false);
  const restored = fixture({});
  await restored.importReferenceLibrary({ text: async () => JSON.stringify(payload) });
  assert.equal(restored.resolveReferenceContext('Alice pixel art').images.length, 3);
  assert.deepEqual(Array.from(restored.resolveReferenceContext('像素风格').images, image => image.id), ['pixel-night', 'pixel-day']);
});

test('图库导入导出保留角色覆盖与图片风格，也接受旧版数据', async () => {
  const library = fixture({});
  await library.importReferenceLibrary({ text: async () => JSON.stringify({
    type: 'oair-image2-character-reference-library', version: 1,
    characters: [
      { id: 'alice', name: 'Alice', referenceStyle: '' },
      { id: 'bob', name: 'Bob', referenceStyle: ' 二次元 ' },
      { id: 'legacy', name: 'Legacy' },
    ],
    images: [image('a', 'alice', ''), image('b', 'bob', ' 二次元 '), image('c', 'legacy', undefined)],
  }) });
  const exported = library.buildReferenceExport();
  assert.equal(exported.characters[0].referenceStyle, '');
  assert.equal(exported.characters[1].referenceStyle, '二次元');
  assert.equal(exported.characters[2].referenceStyle, null);
  assert.equal(exported.images[1].style, '二次元');
  assert.equal(exported.images[2].style, '');

  const restored = fixture({ referenceDefaultStyle: '写实' });
  await restored.importReferenceLibrary({ text: async () => JSON.stringify(exported) });
  assert.equal(restored.resolveReferenceContext('Alice').images[0].id, 'a');
  assert.equal(restored.resolveReferenceContext('Bob').images[0].id, 'b');
  assert.equal(restored.resolveReferenceContext('Legacy').images.length, 0);
});
