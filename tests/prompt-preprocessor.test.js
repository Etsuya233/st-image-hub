import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { defaultSettings, DEFAULT_PREPROCESSOR } from '../src/defaults.js';
import { imageRequestHeaders } from '../src/generation-config.js';

const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const generationCode = [
  section('function parseJsonLoose(', 'function sleep('),
  section('function normalizeReferenceStyle(', 'function getIndexedDbApi('),
  section('function dataUrlToBlob(', 'async function fetchWithTimeout('),
  section('async function callImageApi(', 'function extractUrlsByRegex('),
  section('function imageMarkdown(', 'async function onGenerationAfterCommands('),
].join('\n');

const preset = { id: 'studio', name: 'Studio', template: 'Studio with Bob\n{{prompt}}\nRepeat: {{prompt}}' };
const sourceSnapshot = { messageId: 12 };

function fixture(overrides = {}, fetchImage) {
  const settings = {
    ...structuredClone(defaultSettings),
    serviceUrl: 'https://example.com/v1/images/generations',
    normalizeImagePrompt: true,
    maxImagePromptChars: 0,
    imageSafetyPrefix: 'Drawing: ',
    retryMaxAttempts: 2,
    referenceEnabled: true,
    referenceRequestMode: 'json-reference',
    referencePromptTemplate: 'REF {{characters}} {{reference_count}}\n{{prompt}}',
    referenceCharacters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }],
    activePromptPreprocessorId: preset.id,
    promptPreprocessorPresets: [structuredClone(preset)],
    ...overrides,
  };
  const state = {
    settings,
    referenceImages: new Map(['alice', 'bob'].map(id => [id, {
      id, characterId: id, fileName: `${id}.png`, dataUrl: 'data:image/png;base64,AA==',
    }])),
  };
  const requests = [];
  const context = vm.createContext({
    state, imageRequestHeaders, performance, FormData, Blob, atob,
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
  return { ...context, requests };
}

test('文生图先规范化再套所选预设，保留美元符号和占位符字面量', () => {
  const { buildImageRequest } = fixture();
  const rawPrompt = "Forest\n   $& $` $' $$ {{characters}} {{prompt}}";
  const normalized = "Drawing:Forest $& $` $' $$ {{characters}} {{prompt}}";
  const request = buildImageRequest(rawPrompt);
  assert.equal(JSON.parse(request.fetchBody).prompt, `Studio with Bob\n${normalized}\nRepeat: ${normalized}`);
});

test('默认模板沿用原生图指令；切换原样后预览、提交和图库记录同时切换', async () => {
  const app = fixture({ promptPreprocessorPresets: defaultSettings.promptPreprocessorPresets,
    activePromptPreprocessorId: defaultSettings.activePromptPreprocessorId });
  const expected = '请根据以下提示词生成图片，并且只返回最终图片。\n\nDrawing:Forest';
  assert.equal(app.previewImageRequestText('Forest'), expected);
  const first = await app.processPromptToImage('Forest', { sourceSnapshot, previewOnly: true });
  assert.equal(JSON.parse(app.requests[0]).prompt, expected);
  assert.equal(first.records[0].promptPreprocessor.id, DEFAULT_PREPROCESSOR.id);
  app.state.settings.activePromptPreprocessorId = '';
  assert.equal(app.previewImageRequestText('Forest'), 'Drawing:Forest');
  const second = await app.processPromptToImage('Forest', { sourceSnapshot, previewOnly: true });
  assert.equal(JSON.parse(app.requests[1]).prompt, 'Drawing:Forest');
  assert.equal(second.records[0].promptPreprocessor, null);
});

test('前处理加入的角色不参与参考图匹配，设置临时切换时重试和元数据仍使用首次请求', async () => {
  const app = fixture({}, (attempt, settings) => {
    if (attempt === 1) {
      settings.activePromptPreprocessorId = '';
      return new Response('{}', { status: 503 });
    }
    return new Response('{}');
  });
  const rawPrompt = 'Alice   speaks $& {{characters}}';
  const result = await app.processPromptToImage(rawPrompt, { sourceSnapshot, previewOnly: true });
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[1], app.requests[0]);
  const body = JSON.parse(app.requests[0]);
  assert.deepEqual(body.reference_characters, ['Alice']);
  assert.match(body.prompt, /图1：Alice/);
  assert.match(body.prompt, /REF Alice 1\nStudio with Bob\nDrawing:Alice speaks \$& \{\{characters\}\}$/m);
  const record = result.records[0];
  assert.equal(record.attempts, 2);
  assert.equal(record.prompt, rawPrompt);
  assert.equal(record.submittedPrompt, body.prompt);
  assert.equal(record.promptPreprocessor.id, preset.id);
  assert.equal(record.promptPreprocessor.name, preset.name);
  assert.equal(record.promptPreprocessor.template, preset.template);
});

test('风格触发词只读原始描述，图库记录实际提交的风格图', async () => {
  const app = fixture({ promptPreprocessorPresets: [{ ...preset, template: '像素风格\n{{prompt}}' }] });
  app.state.referenceImages.set('pixel-style', {
    id: 'pixel-style', kind: 'style-group', name: '像素风格', keywords: ['像素风格'],
    enabled: true, createdAt: 1, imageIds: ['pixel'],
  });
  app.state.referenceImages.set('pixel', {
    id: 'pixel', kind: 'style-image',
    fileName: 'pixel.png', dataUrl: 'data:image/png;base64,AQ==',
  });
  const plain = await app.processPromptToImage('Forest', { sourceSnapshot, previewOnly: true });
  assert.equal(plain.records[0].references.length, 0);
  const mixed = await app.processPromptToImage('Alice，像素风格', { sourceSnapshot, previewOnly: true });
  const mixedBody = JSON.parse(app.requests[1]);
  assert.deepEqual(mixedBody.images, ['data:image/png;base64,AA==', 'data:image/png;base64,AQ==']);
  assert.deepEqual({ ...mixed.records[0].references[1] }, {
    id: 'pixel', kind: 'style', fileName: 'pixel.png', styleName: '像素风格', matchedTerm: '像素风格',
  });
});

test('预览采用实际请求的文本字段，包括额外请求体覆盖和 multipart 追加字段', () => {
  const { buildImageRequest, previewImageRequestText, resolveReferenceContext, state } = fixture();
  const prompt = 'Alice';
  const references = resolveReferenceContext(prompt);
  const build = () => buildImageRequest(prompt, references);

  state.settings.extraBody = JSON.stringify({ prompt: 'Custom JSON prompt' });
  assert.equal(previewImageRequestText(prompt), JSON.parse(build().fetchBody).prompt);

  state.settings.referenceRequestMode = 'chat-multimodal';
  state.settings.extraBody = '{}';
  const content = JSON.parse(build().fetchBody).messages[0].content;
  assert.equal(previewImageRequestText(prompt), content[0].text);
  assert.equal(content[1].type, 'image_url');

  state.settings.referenceRequestMode = 'multipart-edit';
  state.settings.extraBody = JSON.stringify({ prompt: 'Additional multipart prompt' });
  const form = build().fetchBody;
  assert.equal(form.getAll('prompt').length, 2);
  assert.equal(previewImageRequestText(prompt), form.getAll('prompt').join('\n\n'));
});
