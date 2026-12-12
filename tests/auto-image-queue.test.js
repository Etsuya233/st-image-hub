import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const pipeline = source.slice(source.indexOf('function imageMarkdown'), source.indexOf('async function onGenerationAfterCommands'));
const queue = source.slice(source.indexOf('function autoImageSourceIsCurrent'), source.indexOf('function readPanelSettings'));
const metadata = source.slice(source.indexOf('function referenceImageMetadata('), source.indexOf('function resolveReferenceRequestMode('));

function fixture({ matchedImages = [] } = {}) {
  const timers = new Map();
  const requests = [];
  const pending = [];
  const requestTemplates = [];
  const saved = [];
  const writes = [];
  const fallbackCalls = [];
  let nextTimer = 0;
  let chat = [];
  let chatId = 'A';
  let fixedStyle = null;
  let template = { id: 'first-template' };
  const state = {
    settings: { enabled: true, processAssistantMessages: true, appendImageToMessage: true, serviceUrl: 'mock' },
    autoImageQueue: [], activeAutoImage: null, autoImageDrainTimer: null, autoImageEpoch: 0, autoImageSeen: new WeakMap(), currentRun: null,
  };
  const captureSource = messageId => ({ chat: { id: chatId, messageId, message: { ...chat[messageId] } } });
  const context = vm.createContext({
    state, captureSource, performance, generatedGallery: null,
    SillyTavern: { getContext: () => ({ chat }) },
    tavern: {
      getChatMessages: id => chat[id] ? [{ role: chat[id].is_user ? 'user' : chat[id].is_system ? 'system' : 'assistant', message: chat[id].mes }] : [],
      setChatMessages: async ([{ message_id, message }]) => {
        writes.push([chatId, message_id, message]);
        chat[message_id].mes = message;
      },
    },
    sourceIsCurrent: (snapshot, expected) => snapshot.chat.id === chatId
      && snapshot.chat.message.swipe_id === chat[snapshot.chat.messageId]?.swipe_id
      && chat[snapshot.chat.messageId]?.mes === expected,
    resetSteps() {}, setStatus() {}, updateStep() {}, setElapsed() {}, addLog() {},
    clip: text => text,
    setTimeout: callback => (timers.set(++nextTimer, callback), nextTimer),
    clearTimeout: id => timers.delete(id),
    captureFixedStyle: () => fixedStyle,
    activeImagePromptTemplate: () => template,
    resolveReferenceContext: () => ({ matches: [], characters: [], images: matchedImages }),
    collectImageUrls: data => [{ url: data.url }],
    saveGeneratedImage: async (url, { source, references }) => {
      saved.push([url, source.chat.id]);
      return { imagePath: url, references };
    },
    callImageApi: (prompt, references, imageTemplate) => {
      requests.push(prompt);
      requestTemplates.push(imageTemplate?.id);
      return new Promise((resolve, reject) => pending.push({
        finish: (images = []) => resolve({ data: { url: `/${prompt}.png` }, request: { body: { prompt }, referenceContext: { characters: [], images }, composition: { profile: imageTemplate ?? template } } }),
        fail: () => reject(new Error('mock failure')),
      }));
    },
    extractPicPrompts: text => ({
      prompts: text.startsWith('pic:') ? [text.slice(4)] : [],
      cleaned: 'cleaned',
    }),
    generateFallbackPromptFromMessage: async (message, options) => {
      fallbackCalls.push(options.historyEndId);
      return options.canContinue() ? message.message : null;
    },
  });
  vm.runInContext(metadata + pipeline + queue, context);
  async function tick() {
    const current = [...timers.values()];
    timers.clear();
    current.forEach(callback => callback());
    await new Promise(resolve => setImmediate(resolve));
  }
  function receive(mes, is_user = false) {
    chat.push({ mes, swipe_id: 0, is_user });
    return context.onMessageReceived(chat.length - 1);
  }
  return {
    state, requests, requestTemplates, saved, writes, fallbackCalls, tick, receive, pending, context,
    switchChat(id) {
      chatId = id;
      const old = chat;
      chat = [];
      context.clearAutoImageQueue();
      return old;
    },
    restore(old) { chatId = 'A'; chat = old; context.clearAutoImageQueue(); },
    selectStyle(style) { fixedStyle = style; },
    selectTemplate(value) { template = value; },
    swipe(index, mes, version = chat[index].swipe_id + 1) {
      Object.assign(chat[index], { mes, swipe_id: version });
      context.onMessageReceived(index, 'swipe');
    },
    replace(index, replacement) { chat[index] = replacement; },
  };
}

for (const mode of ['图片标签', '补救生成']) {
  test(`自动生图只按${mode}的绘图提示词匹配参考图`, async () => {
    const f = fixture();
    const prompt = '陈谦文和宇佐美朝彦坐在窗边。';
    const story = '秋元悦也和方亦楷已经离开。';
    const matchInputs = [];
    f.context.resolveReferenceContext = text => {
      matchInputs.push(text.trim());
      return { matches: [], characters: [], images: [] };
    };
    if (mode === '图片标签') {
      f.context.extractPicPrompts = () => ({ prompts: [prompt], cleaned: story });
      f.receive(`${story}<pic prompt="${prompt}">`);
    } else {
      f.state.settings.autoFallbackWhenNoPic = true;
      f.context.generateFallbackPromptFromMessage = async () => prompt;
      f.receive(story);
    }
    await f.tick();
    assert.deepEqual(matchInputs, [prompt]);
    f.pending.shift().finish();
    await f.tick();
  });
}

test('事件立即返回，生图串行，两个回复的图片各自写回', async () => {
  const f = fixture();
  assert.equal(f.receive('pic:first'), undefined);
  assert.deepEqual(f.requests, []);
  await f.tick();
  assert.equal(f.receive('pic:second'), undefined);
  await f.tick();
  assert.deepEqual(f.requests, ['first']);
  f.pending.shift().finish();
  await f.tick();
  await f.tick();
  assert.deepEqual(f.requests, ['first', 'second']);
  f.pending.shift().finish();
  await f.tick();
  assert.deepEqual(f.writes.map(([, id]) => id), [0, 1]);
});

test('排队时固定风格和模板随任务保存，未设置风格也会保留', async () => {
  const f = fixture();
  const style = { name: '水墨', description: '留白与晕染', images: [] };
  const template = { id: 'new-template' };
  const resolvedStyles = [];
  f.context.resolveReferenceContext = (prompt, settings, fixedStyle) => {
    resolvedStyles.push(fixedStyle);
    return { matches: [], characters: [], images: [] };
  };
  f.receive('pic:first');
  f.selectStyle(style);
  f.selectTemplate(template);
  f.receive('pic:second');
  f.selectStyle(null);
  f.selectTemplate({ id: 'later-template' });
  assert.equal(f.state.autoImageQueue[0].imageTemplate.id, 'first-template');
  assert.equal(f.state.autoImageQueue[1].imageTemplate, template);
  await f.tick();
  f.pending.shift().finish();
  await f.tick();
  await f.tick();
  assert.deepEqual(resolvedStyles, [null, style]);
  assert.deepEqual(f.requestTemplates, ['first-template', 'new-template']);
  f.pending.shift().finish();
  await f.tick();
});

test('换聊天清空等待任务，切回后已发出的图片仍只存图库', async () => {
  const f = fixture();
  f.receive('pic:running');
  await f.tick();
  f.receive('pic:dropped');
  const original = f.switchChat('B');
  f.restore(original);
  f.pending.shift().finish();
  await f.tick();
  await f.tick();
  assert.deepEqual(f.requests, ['running']);
  assert.deepEqual(f.saved, [['/running.png', 'A']]);
  assert.deepEqual(f.writes, []);
});

test('关闭嵌入或原楼层被替换都只存图库', async () => {
  const f = fixture();
  f.receive('pic:off');
  await f.tick();
  f.state.settings.appendImageToMessage = false;
  f.pending.shift().finish();
  await f.tick();

  f.state.settings.appendImageToMessage = true;
  f.receive('pic:replaced');
  await f.tick();
  f.replace(1, { mes: 'pic:replaced', swipe_id: 0 });
  f.pending.shift().finish();
  await f.tick();

  assert.equal(f.saved.length, 2);
  assert.deepEqual(f.writes, []);
});

test('单个任务失败不堵队列，补救提示词的历史上限为原楼层', async () => {
  const f = fixture();
  f.state.settings.autoFallbackWhenNoPic = true;
  f.receive('pic:failure');
  f.receive('fallback');
  f.receive('pic:later');
  await f.tick();
  f.pending.shift().fail();
  await f.tick();
  await f.tick();
  assert.deepEqual(f.requests, ['failure', 'fallback']);
  assert.deepEqual(f.fallbackCalls, [1]);
});

test('保留手动调用的 Promise 结果，自动队列等待手动任务结束', async () => {
  const f = fixture();
  const manual = f.context.processPromptToImage('phone', { previewOnly: true });
  f.receive('pic:automatic');
  await f.tick();
  assert.deepEqual(f.requests, ['phone']);
  f.pending.shift().finish();
  assert.equal((await manual).records[0].imagePath, '/phone.png');
  await f.tick();
  assert.deepEqual(f.requests, ['phone', 'automatic']);
});

test('图库元数据只记录实际发送的参考图，并保留风格', async () => {
  const submitted = { id: '1', characterName: 'Alice', fileName: 'alice.png', style: '日常' };
  const matchedImages = [submitted, { id: '2', characterName: 'Bob', fileName: 'bob.png', style: '日常' }];
  const f = fixture({ matchedImages });
  const pending = f.context.processPromptToImage('phone', { previewOnly: true });
  f.pending.shift().finish([submitted]);
  const { records, referenceImageCount } = await pending;
  assert.deepEqual(JSON.parse(JSON.stringify(records[0].references)), [submitted]);
  assert.equal(referenceImageCount, 1);
});

test('两种模式沿用布尔设置，且和自动生图开关互不影响', () => {
  const select = { type: 'select-one', dataset: { oairSetting: 'appendImageToMessage' } };
  const auto = { type: 'checkbox', dataset: { oairSetting: 'processAssistantMessages' } };
  const context = vm.createContext({
    state: {
      settings: { appendImageToMessage: false, processAssistantMessages: true },
      generationConfigControls: { readHeaders: () => [], writeHeaders: () => {} },
    },
    qa: () => [select, auto],
  });
  vm.runInContext(
    source.slice(source.indexOf('function normalizeReferenceStyle'), source.indexOf('function referenceStyleLabel'))
    + source.slice(source.indexOf('function readPanelSettings'), source.indexOf('function getSettingsFromUi'))
    + source.slice(source.indexOf('function writeSettingsToUi'), source.indexOf('function loadSettings')),
    context,
  );
  context.writeSettingsToUi();
  assert.equal(select.value, 'gallery');
  assert.equal(context.readPanelSettings().appendImageToMessage, false);
  assert.equal(context.readPanelSettings().processAssistantMessages, true);
  select.value = 'embed';
  assert.equal(context.readPanelSettings().appendImageToMessage, true);
  assert.equal(context.readPanelSettings().processAssistantMessages, true);
});

for (const delayed of [false, true]) {
  for (const embed of [false, true]) {
    test(`正常/延后和保存模式独立组合 delay=${delayed} embed=${embed}`, async () => {
      const f = fixture();
      Object.assign(f.state.settings, { delayAutoImageOneReply: delayed, appendImageToMessage: embed });
      f.receive('question', true);
      f.receive('pic:first');
      await f.tick();
      assert.equal(f.requests.length, delayed ? 0 : 1);
      f.receive('follow up', true);
      await f.tick();
      assert.equal(f.requests.length, delayed ? 0 : 1);
      if (delayed) { f.receive('pic:second'); await f.tick(); }
      assert.deepEqual(f.requests, ['first']);
      f.pending.shift().finish();
      await f.tick();
      assert.equal(f.saved.length, 1);
      assert.deepEqual(f.writes.map(([, id]) => id), embed ? [1] : []);
      f.context.onMessageReceived(delayed ? 3 : 1);
      f.swipe(delayed ? 3 : 1, 'pic:new');
      await f.tick();
      assert.deepEqual(f.requests, delayed ? ['first'] : ['first', 'new']);
    });
  }
}

test('延后模式慢请求保持串行，切换对话清队列并禁止切回补贴', async () => {
  const f = fixture();
  f.state.settings.delayAutoImageOneReply = true;
  f.receive('pic:first');
  f.receive('pic:second');
  await f.tick();
  f.receive('pic:third');
  f.context.onMessageReceived(2);
  await f.tick();
  assert.deepEqual(f.requests, ['first']);
  const original = f.switchChat('B');
  f.restore(original);
  f.context.onMessageReceived(2);
  f.pending.shift().finish();
  await f.tick();
  await f.tick();
  assert.deepEqual(f.requests, ['first']);
  assert.deepEqual(f.saved, [['/first.png', 'A']]);
  assert.deepEqual(f.writes, []);
});

test('原回复无标签时，新 swipe 可以生图，重复事件和切回旧版本不重复生图', async () => {
  const f = fixture();
  f.receive('story');
  await f.tick();
  for (const prompt of ['one', 'two']) {
    f.swipe(0, 'pic:' + prompt);
    f.context.onMessageReceived(0, 'swipe');
    await f.tick();
    assert.equal(f.requests.at(-1), prompt);
    f.pending.shift().finish();
    await f.tick();
  }
  f.swipe(0, 'pic:one', 1);
  await f.tick();
  assert.deepEqual(f.requests, ['one', 'two']);
});

test('出队前切换 swipe 时只为当前版本生图', async () => {
  const f = fixture();
  f.receive('pic:first');
  f.swipe(0, 'pic:second');
  await f.tick();
  await f.tick();
  assert.deepEqual(f.requests, ['second']);
});

test('请求期间 swipe 时旧图只存图库，新版本串行生成并写回', async () => {
  const f = fixture();
  f.receive('pic:first');
  f.context.onMessageReceived(0);
  await f.tick();
  f.swipe(0, 'pic:second');
  await f.tick();
  assert.deepEqual(f.requests, ['first']);
  f.pending.shift().finish();
  await f.tick();
  assert.equal(f.saved.length, 1);
  assert.deepEqual(f.writes, []);
  await f.tick();
  assert.deepEqual(f.requests, ['first', 'second']);
  f.pending.shift().finish();
  await f.tick();
  assert.equal(f.writes.length, 1);
  assert.match(f.writes[0][2], /second\.png/);
});

test('同一版本失败后重复事件不自动收费重试', async () => {
  const f = fixture();
  f.receive('pic:failure');
  await f.tick();
  f.pending.shift().fail();
  await f.tick();
  f.context.onMessageReceived(0);
  await f.tick();
  assert.deepEqual(f.requests, ['failure']);
});

test('延后模式自动总开关关闭时不入队，旧楼层事件不触发', async () => {
  const f = fixture();
  f.state.settings.delayAutoImageOneReply = true;
  f.state.settings.processAssistantMessages = false;
  f.receive('pic:first');
  f.receive('pic:second');
  await f.tick();
  assert.deepEqual(f.requests, []);
  f.state.settings.processAssistantMessages = true;
  f.context.onMessageReceived(0);
  await f.tick();
  assert.deepEqual(f.requests, []);
});
