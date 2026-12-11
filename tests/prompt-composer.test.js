import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultSettings, DEFAULT_IMAGE_PROMPT_TEMPLATE, IMAGE_PROMPT_WORDING_RULES, createDefaultMainPromptProfile } from '../src/defaults.js';
import { activeImagePromptTemplate, composePrompt, imagePromptComposition, migratePromptCompositions, requestPreviewBody, validateImagePromptTemplates, validatePromptProfiles } from '../src/prompt-composer.js';

const refs = {
  styleDescription: ' 水彩 {{prompt}} $& ',
  images: [
    { kind: 'style', name: '水彩' },
    { characterName: 'Alice', style: '冬装' },
    { kind: 'style', name: '纸纹' },
    { characterName: 'Beth {{style}}' },
  ],
};
const text = (id, content, overrides = {}) => ({ id, name: id, kind: 'text', content, condition: 'always', enabled: true, ...overrides });

test('主模型文字按组合顺序拼接，关闭和空条目保留记录', () => {
  const profile = { id: 'custom', name: '测试', entries: [text('a', 'A'), text('b', 'B', { enabled: false }), text('c', ' '), text('d', 'D')] };
  const result = composePrompt(profile);
  assert.equal(result.text, 'A\n\nD');
  assert.deepEqual(result.trace.map(step => step.status), ['applied', 'disabled', 'empty', 'applied']);
  assert.equal(result.parts.map(part => part.text).join(''), result.text);
  profile.entries.reverse();
  assert.equal(composePrompt(profile).text, 'D\n\nA');
  assert.equal(result.profile.entries[0].id, 'a');
});

test('内置模板不存入可编辑列表，也不能被同 ID 的用户模板覆盖', () => {
  assert.deepEqual(defaultSettings.imagePromptTemplates, []);
  assert.equal(defaultSettings.activeImagePromptTemplateId, 'default');
  assert.ok(Object.isFrozen(DEFAULT_IMAGE_PROMPT_TEMPLATE));
  const settings = { ...defaultSettings, imagePromptTemplates: [{ id: 'default', name: '冒名', template: '错误内容' }] };
  assert.equal(activeImagePromptTemplate(settings), DEFAULT_IMAGE_PROMPT_TEMPLATE);
  assert.throws(() => validateImagePromptTemplates(settings.imagePromptTemplates), /内置模板 ID/);
  const result = imagePromptComposition('雨中撑伞', settings);
  assert.match(result.text, /<画面描述>\n雨中撑伞\n<\/画面描述>/);
  assert.match(result.text, /<画风>\n\n\n<\/画风>/);
  assert.match(result.text, /<角色参考>\n\n<\/角色参考>/);
  result.profile.template = '本次快照可以修改';
  assert.notEqual(DEFAULT_IMAGE_PROMPT_TEMPLATE.template, result.profile.template);
});

test('模板只展开四个变量一次，保留未识别变量、空格、换行和美元符号', () => {
  const template = { id: 'custom', name: '测试', template: ' {{prompt}}\r\n{{style}}\n{{draft}} {{ prompt }} {{prompt}}  ' };
  const settings = { imagePromptTemplates: [template], activeImagePromptTemplateId: template.id };
  const value = '$& {{style}}';
  const result = imagePromptComposition(value, settings, refs);
  assert.equal(result.text, ' $& {{style}}\r\n 水彩 {{prompt}} $& \n{{draft}} {{ prompt }} $& {{style}}  ');
  template.template = '不含变量';
  assert.equal(imagePromptComposition(value, settings, refs).text, '不含变量');
  assert.equal(imagePromptComposition(value, settings, refs, result.profile).text, result.text);
});

test('画风和角色分开渲染，但编号一直按实际附件顺序', () => {
  const template = { id: 'custom', name: '测试', template: '{{character_refs}}\n|\n{{style_refs}}' };
  const settings = { imagePromptTemplates: [template], activeImagePromptTemplateId: template.id };
  assert.equal(imagePromptComposition('', settings, refs).text, '图2：Alice（冬装）\n图4：Beth {{style}}\n|\n图1：水彩\n图3：纸纹');
  assert.equal(imagePromptComposition('', settings, { images: refs.images.slice(0, 1) }).text, '\n|\n图1：水彩');
});

test('主模型内置措辞条目默认关闭，删除后保存和重新迁移都不补回', () => {
  const profile = createDefaultMainPromptProfile();
  assert.equal(profile.entries[1].enabled, false);
  assert.doesNotMatch(composePrompt(profile).text, /绘图提示词措辞控制/);
  profile.entries[1].enabled = true;
  assert.match(composePrompt(profile).text, /绘图提示词措辞控制/);
  profile.entries.splice(1, 1);
  const saved = { ...structuredClone(defaultSettings), mainPromptProfiles: [profile] };
  const reload = migratePromptCompositions(saved);
  assert.equal(reload.changed, false);
  assert.equal(reload.settings.mainPromptProfiles[0].entries.length, 1);
  assert.equal(defaultSettings.summaryProfiles.every(p => p.prompts.find(e => e.name === '措辞控制规则').enabled === false), true);
});

test('升级剥离旧版自动追加的标准措辞，保留自定义主规则，迁移只执行一次', () => {
  const saved = { mainPrompt: `自定义配图指令\n\n${IMAGE_PROMPT_WORDING_RULES}`, activePromptPreprocessorId: '', promptPreprocessorPresets: [], extraBody: '{"messages":[]}' };
  const first = migratePromptCompositions({ ...structuredClone(defaultSettings), ...saved }, saved);
  assert.equal(first.settings.mainPromptProfiles[0].entries[0].content, '自定义配图指令');
  assert.equal(first.settings.mainPromptProfiles[0].entries[1].enabled, false);
  assert.equal(first.settings.activeImagePromptTemplateId, 'default');
  assert.deepEqual(first.settings.imagePromptTemplates, []);
  assert.equal(migratePromptCompositions(first.settings).changed, false);
});

test('无效主模型组合被拒绝，不能留下失效活动 ID 或重复条目', () => {
  const profile = createDefaultMainPromptProfile();
  assert.throws(() => validatePromptProfiles([profile], 'missing'));
  profile.entries.push(structuredClone(profile.entries[0]));
  assert.throws(() => validatePromptProfiles([profile], profile.id));
});

test('请求预览隐藏凭据和图片数据，保留文本用于核对', () => {
  const body = { api_key: 'secret', nested: { token: 'private' }, images: ['data:image/png;base64,secret'], messages: [{ role: 'user', content: 'text' }] };
  const preview = requestPreviewBody(body);
  assert.equal(JSON.stringify(preview).includes('secret'), false);
  assert.equal(preview.messages[0].content, 'text');
  assert.equal(body.api_key, 'secret');
});

test('主模型组合保留用户文本中的宏字面量，不套用生图变量', () => {
  const profile = createDefaultMainPromptProfile();
  profile.entries[0].content = '{{char}} 请输出 {{prompt}}，不要替换 {{characters}}。';
  assert.equal(composePrompt(profile, { expandVariables: false }).text, profile.entries[0].content);
});
