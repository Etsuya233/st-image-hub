import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const html = readFileSync(new URL('../src/panel.html', import.meta.url), 'utf8');
const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');

function pane(name) {
  const start = html.indexOf(`data-oair-tab-pane="${name}"`);
  assert.notEqual(start, -1, `缺少 ${name} 页`);
  const next = html.indexOf('data-oair-tab-pane="', start + 1);
  return html.slice(start, next === -1 ? html.indexOf('<div class="oair-resize"') : next);
}

test('一级 Tab 为生图 / 图库 / 提示词 / 参考图 / 设置', () => {
  const tabs = [...html.matchAll(/data-oair-tab="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(tabs, ['generate', 'gallery', 'prompts', 'references', 'settings']);
});

test('分节标题不再带数字前缀，编号只留给流程概览', () => {
  const titles = [...html.matchAll(/class="oair-section-title"[^>]*>([\s\S]*?)<\/div>/g)]
    .map(match => match[1].replace(/<[^>]+>/g, '').trim());
  for (const title of titles) assert.doesNotMatch(title, /^\d+\./, `分节标题仍有编号：${title}`);
  assert.match(html, /本次会做什么/);
});

test('手动生图和画风选择在生图页，提示词页不再放生图测试', () => {
  const generate = pane('generate');
  for (const id of ['oair_test_message', 'oair_test_prompt', 'oair_btn_test', 'oair_fixed_style', 'oair_steps']) {
    assert.match(generate, new RegExp(`id="${id}"`), `生图页缺少 ${id}`);
  }
  const prompts = pane('prompts');
  for (const id of ['oair_test_message', 'oair_test_prompt', 'oair_btn_test']) {
    assert.doesNotMatch(prompts, new RegExp(`id="${id}"`), `提示词页仍包含 ${id}`);
  }
});

test('设置页集中保存和整理 API，且只有一个保存设置按钮', () => {
  const settings = pane('settings');
  assert.match(settings, /id="oair_btn_save"/);
  assert.match(settings, /data-oair-setting="summaryApiMode"/);
  assert.match(settings, /id="oair_composition_request"/);
  assert.doesNotMatch(pane('prompts'), /data-oair-setting="summaryApiMode"/);
  assert.equal((html.match(/id="oair_btn_save"/g) || []).length, 1);
  assert.doesNotMatch(html, /oair_backend_save|oair_btn_save_reference_settings/);
});

test('设置键和元素 ID 不重复', () => {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(ids.filter((id, index) => ids.indexOf(id) !== index), []);
  const settings = [...html.matchAll(/data-oair-setting="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(settings.filter((key, index) => settings.indexOf(key) !== index), []);
});

test('生图概览、提示词编辑和预览共用折叠卡片', () => {
  assert.match(pane('generate'), /<details class="oair-section" data-oair-section="generate-plan">\s*<summary class="oair-section-title">本次会做什么<\/summary>\s*<div id="oair_generate_overview"/);
  assert.doesNotMatch(pane('generate'), /oair_generate_summary|查看详细步骤|这里按当前画面描述/);
  for (const section of ['prompt-editor', 'prompt-summary', 'prompt-preview']) {
    assert.match(pane('prompts'), new RegExp(`<details [^>]*class="oair-section" data-oair-section="${section}" open`));
  }
  assert.doesNotMatch(pane('prompts'), /按当前画面描述或聊天楼层生成|oair_composition_(image|main)_skipped/);
  assert.doesNotMatch(pane('settings'), /data-open-prompt/);
});

test('角色和画风卡片共用折叠骨架与图片网格', () => {
  assert.match(main, /makeEl\('details', 'oair-section oair-ref-card'\)/);
  assert.match(main, /function renderReferenceCharacterCard[\s\S]*?createReferenceCard\(/);
  assert.match(main, /function renderStyleReferenceCard[\s\S]*?createReferenceCard\(/);
  assert.match(main, /grid\.className = 'oair-image-grid';/);
  assert.doesNotMatch(main, /oair-reference-image-grid|oair-reference-card/);
  assert.match(html, /id="oair_reference_character_list"/);
  assert.match(html, /id="oair_style_reference_list"/);
});
