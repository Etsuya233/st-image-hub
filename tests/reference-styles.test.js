import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { defaultSettings } from '../src/defaults.js';

const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(`function ${start}(`), source.indexOf(end));
const functions = [
  section('normalizeReferenceStyle', 'function getIndexedDbApi('),
  section('referenceImagesForCharacter', 'function fillPromptTemplate('),
  section('buildReferenceExport', 'function makePromptAction('),
  section('renderReferenceMatchPreview', 'function switchPanelTab('),
].join('\n');

function fixture(settings, images = []) {
  const state = { settings: { ...defaultSettings, ...settings }, referenceImages: new Map(images.map(image => [image.id, image])) };
  const preview = { textContent: '' };
  const prompt = { value: '' };
  let nextId = 0;
  const context = vm.createContext({
    state,
    q: selector => selector === '#oair_test_prompt' ? prompt : preview,
    newId: prefix => `${prefix}-${++nextId}`,
    putReferenceImageRecord: async image => state.referenceImages.set(image.id, image),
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
  assert.match(preview.textContent, /Bob · anime · 1 张（first.png）/);
  prompt.value = 'Alice';
  renderReferenceMatchPreview();
  assert.match(preview.textContent, /本次使用文生图/);
  assert.equal(resolveReferenceContext('Alice').images.length, 0);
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
