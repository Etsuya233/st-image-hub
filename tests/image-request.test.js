import { imagePromptComposition } from '../src/prompt-composer.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { imageErrorDetail, parseImageResponse } from '../src/image-response.js';
import { defaultSettings } from '../src/defaults.js';
import { imageRequestHeaders, parseImageExtraBody } from '../src/generation-config.js';

const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const generationCode = [
  section('function nowLabel(', 'function markSettingsDirty('),
  section('function parseRegexFromSetting(', 'function decodeHtmlEntities('),
  section('function getRetryStatuses(', 'function sleep('),
  section('function normalizeReferenceStyle(', 'function getIndexedDbApi('),
  section('function dataUrlToBlob(', 'async function fetchWithTimeout('),
  section('async function callImageApi(', 'function imageFileExtension('),
  section('function collectImageUrls(', 'async function onGenerationAfterCommands('),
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
  const frames = [];
  const state = {
    settings, logs: [],
    uiWindow: { requestAnimationFrame: run => frames.push(run) },
    referenceImages: new Map(['alice', 'bob'].map(id => [id, {
      id, characterId: id, fileName: `${id}.png`, dataUrl: 'data:image/png;base64,AA==',
    }])),
  };
  const requests = [];
  const chatMetadata = {};
  const context = vm.createContext({
    SillyTavern: { getContext: () => ({ chatId: 'one', chatMetadata }) },
    NS: 'test', MAX_LOGS: 120, console: { log() {}, error() {} },
    renderLogs() { throw new Error('log panel unavailable'); },
    state, defaultSettings, imageErrorDetail, parseImageResponse, imagePromptComposition, structuredClone, parseImageExtraBody, imageRequestHeaders, performance, FormData, Blob, atob,
    generatedGallery: null,
    resetSteps() {}, setElapsed() {}, setStatus() {}, updateStep() {},
    scheduleAutoImageDrain() {}, sleep: async () => {},
    saveGeneratedImage: async (imagePath, metadata) => ({ imagePath, ...metadata }),
    fetchWithTimeout: async (url, request) => {
      requests.push(request.body);
      return fetchImage?.(requests.length, state.settings) ?? Response.json({ url: 'https://example.com/generated.png' });
    },
  });
  vm.runInContext(generationCode, context);
  return { ...context, requests, chatMetadata, frames };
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
    if (attempt > 1) return Response.json({ url: 'https://example.com/generated.png' });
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

test('角色备注按实际发送的角色展开，多图只列一次，跳过空备注', () => {
  const app = fixture({ referenceImagesPerCharacter: 2, referenceMaxCharacters: 2 });
  const settings = app.state.settings;
  settings.referenceCharacters[0].notes = ' 紫瞳 {{style}} ';
  settings.referenceCharacters[1].notes = '  ';
  app.state.referenceImages.set('second', { ...app.state.referenceImages.get('alice'), id: 'second' });
  const prompt = 'Alice 和 Bob';
  const preview = () => app.submittedImageRequestText(app.buildImageRequest(prompt, app.resolveReferenceContext(prompt), { preview: true }));
  assert.ok(!preview().includes('紫瞳'));
  settings.imagePromptTemplates[0].template = '{{prompt}}\n{{character_notes}}';
  assert.equal(app.resolveReferenceContext(prompt).images.length, 3);
  assert.equal(preview(), 'Alice 和 Bob\nAlice：紫瞳 {{style}}');
  settings.referenceCharacters[1].notes = '银发';
  assert.equal(preview(), 'Alice 和 Bob\nAlice：紫瞳 {{style}}\nBob：银发');
  settings.referenceJsonField = 'image';
  assert.equal(preview(), 'Alice 和 Bob\nAlice：紫瞳 {{style}}');
  settings.referenceEnabled = false;
  assert.equal(preview(), 'Alice 和 Bob\n');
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

test('大图解析和保存不依赖控制台或异步日志渲染，日志里仅保留响应摘要', async () => {
  const b64 = 'aABC'.repeat(2 * 1024 * 1024);
  const body = JSON.stringify({ data: [{ b64_json: b64, revised_prompt: 'private-response' }] });
  const app = fixture({}, () => new Response(body));
  let consoleWrites = 0;
  app.console.log = () => { consoleWrites++; throw new Error('console failed'); };
  const { records } = await app.processPromptToImage('Alice', { sourceSnapshot, previewOnly: true });
  assert.equal(records[0].imagePath, 'data:image/png;base64,' + b64);
  assert.equal(app.requests.length, 1);
  assert.ok(consoleWrites > 0);
  const response = app.state.logs.find(item => item.title === '图片 API 返回');
  assert.equal(response.payload.status, 200);
  assert.equal(response.payload.responseChars, body.length);
  assert.equal(app.state.logs[0].payload.imageCount, 1);
  assert.doesNotMatch(JSON.stringify(app.state.logs), /private-response|aABCaABC|data:image/);
  assert.equal(app.frames.length, 1);
  assert.doesNotThrow(() => app.frames.shift()());
});

test('脱敏失败不影响后续日志，普通提示词变量保留原文', () => {
  const app = fixture();
  assert.doesNotThrow(() => app.addLog('info', 'bad', { get value() { throw new Error('getter'); } }));
  const variables = { description: '示例格式 data:image/png;base64,ABC', base64Example: 'human-readable' };
  assert.deepEqual(JSON.parse(app.safeStringify(variables)), variables);
  app.addLog('info', 'good', { ...variables, b64_json: 'secret-data', url: 'https://x/?token=private' });
  assert.equal(app.state.logs.length, 1);
  assert.doesNotMatch(JSON.stringify(app.state.logs), /ABC|secret-data|private/);
});

test('错误响应只保留简短说明，超大响应与其他字段不会写入错误日志', async () => {
  for (const data of [{ error: 'bad' }, { error: { message: 'bad' } }, { detail: 'bad' }, { message: 'bad' }]) {
    assert.equal(imageErrorDetail(data, ''), 'bad');
  }
  assert.equal(imageErrorDetail(null, 'unavailable'), 'unavailable');
  const body = { error: { message: 'A'.repeat(4096) }, b64_json: 'private' };
  const app = fixture({}, () => Response.json(body, { status: 400 }));
  app.console.error = () => { throw new Error('bad console'); };
  await assert.rejects(app.processPromptToImage('Alice', { sourceSnapshot, previewOnly: true }), /400/);
  assert.doesNotMatch(JSON.stringify(app.state.logs), /A{100}|private|bad console/);
});

test('结构化图片跳过默认回退匹配，混合多图保留 URL 顺序并去重', () => {
  const regex = /!\[[^\]]*\]\(([^)\s]+)\)/g;
  const scanned = [];
  regex[Symbol.matchAll] = function (text) {
    scanned.push(text);
    return RegExp.prototype[Symbol.matchAll].call(this, text);
  };
  const data = { data: [
    { b64_json: 'AQ==', url: '/a.png', image_url: { url: 'https://x/y' } },
    { base64: 'AQ==', image_base64: 'data:image/jpeg;base64,Ag==' },
    { text: '![图](/b.jpg) ![图](/a.png)' },
  ] };
  const urls = parseImageResponse(data, JSON.stringify(data), regex).map(item => item.url);
  assert.deepEqual(urls, ['/a.png', 'https://x/y', 'data:image/png;base64,AQ==', 'data:image/jpeg;base64,Ag==', '/b.jpg']);
  assert.ok(scanned.every(text => !text.includes('AQ==') && !text.includes('Ag==')));
});

test('自定义正则同时支持 JSON 语法和解码后的文本，纯文本 Markdown 仍可用', () => {
  const data = { remote: '/one.png', text: 'url=/two.png' };
  const custom = fixture({ responseImageRegex: '/(?:"remote":"|url=)([^"]+)/g' });
  const urls = custom.collectImageUrls(data, JSON.stringify(data)).map(item => item.url);
  assert.deepEqual(urls, ['/two.png', '/one.png']);
  assert.equal(fixture().collectImageUrls(null, '![a](https://x/y)')[0].url, 'https://x/y');
});
