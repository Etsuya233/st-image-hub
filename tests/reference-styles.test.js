import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { defaultSettings } from '../src/defaults.js';

const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(`function ${start}(`), source.indexOf(end));
const functions = [
  section('normalizeReferenceStyle', 'function getIndexedDbApi('),
  section('referenceImagesForCharacter', 'function referenceImageMetadata('),
  section('buildReferenceExport', 'function makePromptAction('),
  section('updateFixedStyleSelection', 'function renderReferenceLibrary('),
].join('\n');

function fixture(settings, images = []) {
  const state = { settings: { ...defaultSettings, ...settings }, referenceImages: new Map(images.map(image => [image.id, image])) };
  const chats = { first: {}, second: {} };
  let chatId = 'first';
  const saves = [];
  let nextId = 0;
  const context = vm.createContext({
    state,
    SillyTavern: { getContext: () => ({
      chatId, chatMetadata: chats[chatId], saveMetadata: async () => saves.push(chatId),
    }) },
    refreshFixedStyleControls() {},
    newId: prefix => `${prefix}-${++nextId}`,
    referenceDbRequest: async (mode, callback) => callback({ add: image => state.referenceImages.set(image.id, image) }),
    persistReferenceSettings() {},
    refreshReferenceImages() {},
    setStatus() {},
    addLog() {},
  });
  vm.runInContext(functions, context);
  return {
    ...context, saves,
    switchChat(id) { chatId = id; },
    select(value) { context.updateFixedStyleSelection({ currentTarget: { value } }); },
  };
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
  const { resolveReferenceContext } = fixture({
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
  assert.equal(resolveReferenceContext('Alice').images.length, 0);
});

const styleImage = (id, options = {}) => ({
  ...image(id, undefined, undefined), kind: 'style-image', ...options,
});

function stylePreset(id, name, description, images = []) {
  return [{
    id, kind: 'style-preset', name, description, createdAt: 1, imageIds: images.map(image => image.id),
  }, ...images];
}

test('明确选择的风格与角色参考图预设并存，并按聊天保存', () => {
  const app = fixture({
    referenceCharacters: [{ id: 'alice', name: 'Alice', referenceStyle: '休闲服' }],
  }, [
    image('casual', 'alice', '休闲服'),
    image('pixel-alice', 'alice', '像素风格'),
    ...stylePreset('pixel-style', '像素风格', '有限色板', [styleImage('pixel')]),
    ...stylePreset('ink-style', '水墨', '留白与晕染'),
    { id: 'retired-style', kind: 'style-group', name: '夜景', keywords: ['夜景'], imageIds: ['pixel'] },
  ]);
  assert.deepEqual(Array.from(app.resolveReferenceContext('Alice 像素风格 夜景').images, item => item.id), ['casual']);
  app.select('pixel-style');
  const context = app.resolveReferenceContext('Alice 站在黄昏的车站');
  assert.deepEqual(Array.from(context.images, item => item.id), ['casual', 'pixel']);
  assert.equal(context.images[1].kind, 'style');
  assert.equal(context.styleName, '像素风格');
  assert.equal(context.styleDescription, '有限色板');

  app.switchChat('second');
  assert.equal(app.resolveReferenceContext('像素风格').styleName, '');
  app.select('ink-style');
  const textOnly = app.resolveReferenceContext('人物肖像');
  assert.equal(textOnly.styleDescription, '留白与晕染');
  assert.equal(textOnly.images.length, 0);

  app.switchChat('first');
  app.state.settings.referenceEnabled = false;
  assert.deepEqual(Array.from(app.resolveReferenceContext('Alice').images, item => item.id), ['pixel']);
  app.select('');
  assert.equal(app.resolveReferenceContext('Alice').styleName, '');
  assert.deepEqual(app.saves, ['first', 'second', 'first']);
});

test('没有当前聊天时不能设置固定风格', () => {
  const app = fixture({}, stylePreset('ink', '水墨', '留白与晕染'));
  app.switchChat(null);
  app.select('ink');
  assert.equal(app.resolveReferenceContext('人物肖像').styleName, '');
  assert.deepEqual(app.saves, []);
});

test('导出全部包含风格预设，按角色导出仅包含该角色', async () => {
  const library = fixture({ referenceCharacters: [{ id: 'alice', name: 'Alice' }] }, [
    image('alice-photo', 'alice', ''),
    ...stylePreset('pixel-style', '像素风格', '', [
      styleImage('pixel-night', { thumbnailDataUrl: 'cache' }),
      styleImage('pixel-day'),
    ]),
    ...stylePreset('ink-style', '水墨', '留白与晕染'),
  ]);
  const payload = library.buildReferenceExport();
  assert.equal(payload.stylePresets[0].id, 'ink-style');
  assert.equal(payload.stylePresets[0].description, '留白与晕染');
  assert.equal(Object.hasOwn(payload.stylePresets[1].images[0], 'thumbnailDataUrl'), false);
  assert.equal(Object.hasOwn(library.buildReferenceExport(['alice']), 'stylePresets'), false);
  const restored = fixture({});
  await restored.importReferenceLibrary({ text: async () => JSON.stringify(payload) });
  assert.equal(restored.resolveReferenceContext('Alice 像素风格').images.length, 1);
  restored.select('pixel-style');
  assert.deepEqual(Array.from(restored.resolveReferenceContext('夜景').images, image => image.id), ['pixel-night', 'pixel-day']);
  restored.select('ink-style');
  assert.equal(restored.resolveReferenceContext('夜景').styleDescription, '留白与晕染');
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
