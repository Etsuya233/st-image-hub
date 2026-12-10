import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultSettings, IMAGE_PROMPT_WORDING_RULES, createDefaultImagePromptProfile, createDefaultMainPromptProfile } from '../src/defaults.js';
import { composePrompt, legacyImagePromptProfiles, migratePromptCompositions, requestPreviewBody, validatePromptProfiles } from '../src/prompt-composer.js';
import { generationConfigFile, settingsWithGenerationConfig } from '../src/generation-config.js';

const refs = {
  characters: [{ id: 'alice', name: 'Alice', notes: '蓝色外套' }],
  images: [{ characterId: 'alice', characterName: 'Alice' }, { kind: 'style', name: '水彩' }],
};
const text = (id, content, overrides = {}) => ({ id, name: id, kind: 'text', content, condition: 'always', enabled: true, ...overrides });

test('组合按顺序连接，关闭和条件未满足的条目保留可解释记录', () => {
  const profile = { id: 'custom', name: '测试', entries: [text('a', 'A'), text('b', 'B', { enabled: false }), text('c', 'C', { condition: 'characters' }), text('d', 'D')] };
  const result = composePrompt(profile);
  assert.equal(result.text, 'A\n\nD');
  assert.deepEqual(result.trace.map(step => step.status), ['applied', 'disabled', 'condition', 'applied']);
  assert.equal(result.parts.map(part => part.text).join(''), result.text);
  profile.entries.reverse();
  assert.equal(composePrompt(profile).text, 'D\n\nA');
  assert.equal(result.profile.entries[0].id, 'a', '快照不随源组合修改');
});

test('变量展开一次，原始描述中的变量和美元符号不会再次解释', () => {
  const profile = { entries: [text('a', '{{prompt}}\n{{character_names}} / {{reference_count}} / {{reference_notes}}')] };
  const result = composePrompt(profile, { prompt: '$& {{character_names}} {{prompt}}', references: refs });
  assert.equal(result.text, '$& {{character_names}} {{prompt}}\nAlice / 2 / Alice：蓝色外套');
});

test('默认组合覆盖纯文生图、角色参考和仅风格参考；编号基于实际附件', () => {
  const profile = createDefaultImagePromptProfile();
  const plain = composePrompt(profile, { prompt: '雨中撑伞' });
  assert.equal(plain.text, '请根据以下提示词生成图片，并且只返回最终图片。\n\n雨中撑伞');
  const mixed = composePrompt(profile, { prompt: 'Alice 撑伞', references: refs });
  assert.match(mixed.text, /图1：Alice\n图2：风格参考（水彩）/);
  const style = composePrompt(profile, { prompt: '风景', references: { characters: [], images: refs.images.slice(1) } });
  assert.match(style.text, /图1：风格参考（水彩）/);
  assert.equal(style.trace[2].status, 'condition');
  assert.equal(mixed.parts.map(part => part.text).join(''), mixed.text);
});

test('参考图所有说明文字可编辑或关闭，空说明不偷偷补回', () => {
  const profile = createDefaultImagePromptProfile();
  const entry = profile.entries[1];
  entry.labels.headerCharacters = '附件共 {{reference_count}} 张';
  entry.labels.characterLine = '{{index}} → {{character_name}}';
  entry.labels.styleLine = '{{index}} → {{style_name}}';
  assert.match(composePrompt(profile, { references: refs }).text, /附件共 2 张\n1 → Alice\n2 → 水彩/);
  entry.enabled = false;
  assert.doesNotMatch(composePrompt(profile, { references: refs }).text, /附件共|1 →/);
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
  assert.equal(first.settings.activeImagePromptProfileId, 'image-legacy-plain');
  assert.equal(first.settings.allowPromptOverride, true);
  assert.equal(migratePromptCompositions(first.settings).changed, false);
});

test('旧组合保留前处理、参考模板的嵌套顺序和缺省描述追加规则', () => {
  const settings = { ...structuredClone(defaultSettings), promptPreprocessorPresets: [{ id: 'ink', name: '墨线', template: 'INK {{prompt}}' }], activePromptPreprocessorId: 'ink', referencePromptTemplate: 'REF {{characters}} {{reference_count}}\n{{prompt}}' };
  const legacy = legacyImagePromptProfiles(settings);
  const profile = legacy.profiles.find(p => p.id === legacy.activeId);
  assert.match(composePrompt(profile, { prompt: 'Alice', references: refs }).text, /REF Alice 2\nINK Alice$/);
  profile.entries[1].content = 'Alice';
  assert.equal(composePrompt(profile, { prompt: 'Alice' }).text, 'Alice\n\nAlice');
});

test('配置完整往返保留组合内容、顺序、条件和开关；旧文件迁入兼容组合', () => {
  const current = structuredClone(defaultSettings);
  current.imagePromptProfiles[0].entries.reverse();
  current.imagePromptProfiles[0].entries[0].enabled = false;
  const file = generationConfigFile(current, false);
  const restored = settingsWithGenerationConfig(defaultSettings, file.config);
  assert.deepEqual(restored.imagePromptProfiles, current.imagePromptProfiles);
  const legacy = settingsWithGenerationConfig(current, { activePromptPreprocessorId: '', referencePromptTemplate: 'REF {{prompt}}' });
  assert.equal(legacy.activeImagePromptProfileId, 'image-legacy-plain');
});

test('无效组合导入被拒绝，不能留下失效活动 ID 或重复条目', () => {
  const profile = createDefaultImagePromptProfile();
  assert.throws(() => validatePromptProfiles([profile], 'missing'));
  profile.entries.push(structuredClone(profile.entries[0]));
  assert.throws(() => validatePromptProfiles([profile], profile.id));
  assert.throws(() => validatePromptProfiles([createDefaultImagePromptProfile()], 'image-default', 'main'));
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

test('旧模板 ID 与原样保留项不冲突；无效旧选择按原样迁移', () => {
  const settings = { ...structuredClone(defaultSettings), promptPreprocessorPresets: [{ id: 'plain', name: 'Plain custom', template: 'custom {{prompt}}' }], activePromptPreprocessorId: 'plain' };
  const legacy = legacyImagePromptProfiles(settings);
  validatePromptProfiles(legacy.profiles, legacy.activeId);
  assert.notEqual(legacy.activeId, 'image-legacy-plain');
  settings.activePromptPreprocessorId = 'deleted';
  assert.equal(legacyImagePromptProfiles(settings).activeId, 'image-legacy-plain');
});

test('旧文件的显式 Prompt 覆盖迁移到可见高级开关，现代文件尊重关闭值', () => {
  const legacy = settingsWithGenerationConfig(defaultSettings, { extraBody: '{"prompt":"custom"}' });
  assert.equal(legacy.allowPromptOverride, true);
  const modern = settingsWithGenerationConfig(defaultSettings, { extraBody: '{"prompt":"custom"}', allowPromptOverride: false });
  assert.equal(modern.allowPromptOverride, false);
});
