import { imagePromptComposition } from '../src/prompt-composer.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { defaultSettings } from '../src/defaults.js';
import { imageRequestHeaders, parseImageExtraBody } from '../src/generation-config.js';

const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const generationCode = [
  section('function getRetryStatuses(', 'function sleep('),
  section('function normalizeReferenceStyle(', 'function getIndexedDbApi('),
  section('function dataUrlToBlob(', 'async function fetchWithTimeout('),
  section('async function callImageApi(', 'function extractUrlsByRegex('),
  section('function imageMarkdown(', 'async function onGenerationAfterCommands('),
].join('\n');

const sourceSnapshot = { messageId: 12 };

function fixture(overrides = {}, fetchImage) {
  const settings = {
    ...structuredClone(defaultSettings),
    serviceUrl: 'https://example.com/v1/images/generations',
    retryMaxAttempts: 2,
    referenceEnabled: true,
    referenceRequestMode: 'json-reference',
    referenceCharacters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }],
    imagePromptTemplates: [{ id: 'studio', name: 'Studio', template: 'Bob\n{{prompt}}\n{{character_refs}}\n{{style_refs}}\n{{style}}' }],
    activeImagePromptTemplateId: 'studio',
    ...overrides,
  };
  const state = {
    settings,
    referenceImages: new Map(['alice', 'bob'].map(id => [id, {
      id, characterId: id, fileName: `${id}.png`, dataUrl: 'data:image/png;base64,AA==',
    }])),
  };
  const requests = [];
  const chatMetadata = {};
  const context = vm.createContext({
    SillyTavern: { getContext: () => ({ chatId: 'one', chatMetadata }) },
    state, imagePromptComposition, structuredClone, parseImageExtraBody, imageRequestHeaders, performance, FormData, Blob, atob,
    generatedGallery: null,
    resetSteps() {}, setElapsed() {}, setStatus() {}, addLog() {}, updateStep() {},
    scheduleAutoImageDrain() {}, sleep: async () => {}, clip: value => value,
    collectImageUrls: () => [{ url: 'https://example.com/generated.png' }],
    saveGeneratedImage: async (imagePath, metadata) => ({ imagePath, ...metadata }),
    fetchWithTimeout: async (url, request) => {
      requests.push(request.body);
      return fetchImage?.(requests.length, state.settings) ?? new Response('{}');
    },
  });
  vm.runInContext(generationCode, context);
  return { ...context, requests, chatMetadata };
}

function addStyle(app) {
  app.chatMetadata.stImageHubStylePresetId = 'watercolor';
  app.state.referenceImages.set('watercolor', {
    id: 'watercolor', kind: 'style-preset', name: '水彩', description: '冷色，淡墨', imageIds: ['sample'],
  });
  app.state.referenceImages.set('sample', {
    id: 'sample', kind: 'style-image', fileName: 'sample.png', dataUrl: 'data:image/png;base64,AQ==',
  });
}

test('手动与预览发送相同文本，保留原始换行和字面量，图库和重试使用首次请求', async () => {
  const app = fixture({}, (attempt, settings) => {
    if (attempt > 1) return new Response('{}');
    settings.imagePromptTemplates[0].template = '重新编辑的模板';
    return new Response('{}', { status: 503 });
  });
  addStyle(app);
  const prompt = '  Alice\n  在窗边。$& {{style}}  ';
  const expected = 'Bob\n' + prompt + '\n图1：Alice\n图2：水彩\n冷色，淡墨';
  const preview = app.buildImageRequest(prompt, app.resolveReferenceContext(prompt), { preview: true });
  assert.equal(app.submittedImageRequestText(preview), expected);

  const { records: [record] } = await app.processPromptToImage(prompt, { sourceSnapshot, previewOnly: true });
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[0], app.requests[1]);
  const body = JSON.parse(app.requests[0]);
  assert.equal(body.prompt, expected);
  assert.deepEqual(body.reference_characters, ['Alice']);
  assert.deepEqual(body.images, ['data:image/png;base64,AA==', 'data:image/png;base64,AQ==']);
  assert.equal(record.prompt, prompt);
  assert.equal(record.submittedPrompt, expected);
  assert.equal(record.promptTemplate.template, 'Bob\n{{prompt}}\n{{character_refs}}\n{{style_refs}}\n{{style}}');
  assert.deepEqual({ ...record.references[1] }, { id: 'sample', kind: 'style', fileName: 'sample.png', styleName: '水彩' });
});

test('模板省略图片变量仍发送附件，省略画面描述就只发送模板文本', async () => {
  const app = fixture({ imagePromptTemplates: [{ id: 'studio', name: '固定', template: '  只参考笔触。\n' }] });
  addStyle(app);
  const result = await app.processPromptToImage('画街景', { sourceSnapshot, previewOnly: true });
  const body = JSON.parse(app.requests[0]);
  assert.equal(body.prompt, '  只参考笔触。\n');
  assert.deepEqual(body.images, ['data:image/png;base64,AQ==']);
  assert.equal(result.records[0].references.length, 1);
});

test('单图字段保留原有取图顺序，清单只列实际附件，画风说明仍来自聊天', () => {
  const app = fixture({ referenceJsonField: 'reference_image' });
  addStyle(app);
  const request = app.buildImageRequest('Alice', app.resolveReferenceContext('Alice'));
  const body = JSON.parse(request.fetchBody);
  assert.equal(body.prompt, 'Bob\nAlice\n图1：Alice\n\n冷色，淡墨');
  assert.equal(body.reference_image, 'data:image/png;base64,AA==');
});

test('各请求格式均拒绝额外请求体接管模板文本', () => {
  const app = fixture();
  addStyle(app);
  for (const mode of ['chat-multimodal', 'json-reference', 'multipart-edit']) {
    app.state.settings.referenceRequestMode = mode;
    for (const extraBody of ['{"prompt":"override"}', '{"messages":[]}']) {
      app.state.settings.extraBody = extraBody;
      assert.throws(() => app.buildImageRequest('Alice', app.resolveReferenceContext('Alice')), /prompt|messages/i);
    }
  }
});
