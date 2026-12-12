import { DEFAULT_IMAGE_PROMPT_TEMPLATE, IMAGE_PROMPT_WORDING_RULES, createDefaultMainPromptProfile } from './defaults.js';

export const PROMPT_CONDITIONS = { always: '始终' };
export const PROMPT_KINDS = { text: '文字' };

// 主模型注入仍使用可排序的文字条目。
export function validatePromptProfiles(profiles, activeId) {
  if (!Array.isArray(profiles) || !profiles.length) throw new Error('请至少保留一个提示词组合');
  const ids = new Set();
  for (const profile of profiles) {
    if (!profile || typeof profile.id !== 'string' || !profile.id || typeof profile.name !== 'string' || !profile.name.trim() || !Array.isArray(profile.entries)) throw new Error('提示词组合需要 ID、名称和条目列表');
    if (ids.has(profile.id)) throw new Error('提示词组合 ID 重复');
    ids.add(profile.id);
    const entryIds = new Set();
    for (const entry of profile.entries) {
      if (!entry || typeof entry.id !== 'string' || !entry.id || typeof entry.name !== 'string' || !entry.name.trim() || typeof entry.enabled !== 'boolean' || typeof entry.content !== 'string') throw new Error('提示词条目的名称或开关无效');
      if (entry.kind !== 'text' || entry.condition !== 'always') throw new Error('主模型组合只支持文字条目');
      if (entryIds.has(entry.id)) throw new Error('提示词条目 ID 重复');
      entryIds.add(entry.id);
      if (entry.placement != null && !['append', 'prepend'].includes(entry.placement)) throw new Error('提示词插入位置无效');
      if (entry.separator != null && typeof entry.separator !== 'string') throw new Error('提示词分隔符无效');
      if (entry.trimOutput != null && typeof entry.trimOutput !== 'boolean') throw new Error('提示词条目去空白选项无效');
    }
  }
  if (!ids.has(activeId)) throw new Error('找不到当前选中的提示词组合');
}

// 主模型宏按原样交给酒馆，不使用生图模板的变量。
export function composePrompt(profile) {
  const trace = [];
  let parts = [];
  let text = '';
  for (const entry of profile.entries) {
    const step = { id: entry.id, name: entry.name, kind: entry.kind, condition: entry.condition, status: 'applied', text: '' };
    trace.push(step);
    if (!entry.enabled) { step.status = 'disabled'; continue; }
    const content = entry.content;
    step.text = content;
    if (!content.trim()) { step.status = 'empty'; continue; }
    const separator = text ? (entry.separator ?? '\n\n') : '';
    if (entry.placement === 'prepend') {
      if (entry.trimOutput && text !== text.trim()) {
        text = text.trim();
        const source = parts.findLast(part => part.id) ?? entry;
        parts = [{ id: source.id, name: source.name, text }];
      }
      text = content + separator + text;
      parts = [{ id: entry.id, name: entry.name, text: content }, { text: separator }, ...parts];
    } else {
      text += separator + content;
      parts.push({ text: separator }, { id: entry.id, name: entry.name, text: content });
    }
    step.after = text;
  }
  return { text, trace, parts, profile: structuredClone(profile) };
}

export function migratePromptCompositions(settings, saved = settings) {
  const next = { ...settings };
  let changed = false;
  if (!Object.hasOwn(saved, 'mainPromptProfiles')) {
    const profile = createDefaultMainPromptProfile();
    let content = String(saved.mainPrompt ?? settings.mainPrompt ?? profile.entries[0].content);
    if (content.trimEnd().endsWith(IMAGE_PROMPT_WORDING_RULES)) content = content.trimEnd().slice(0, -IMAGE_PROMPT_WORDING_RULES.length).trimEnd();
    profile.entries[0].content = content;
    next.mainPromptProfiles = [profile];
    next.activeMainPromptProfileId = profile.id;
    changed = true;
  }
  return { settings: next, changed };
}

export function activePromptProfile(settings) {
  const profile = settings.mainPromptProfiles?.find(item => item.id === settings.activeMainPromptProfileId);
  if (!profile) throw new Error('找不到当前选中的提示词组合');
  return profile;
}

export function validateImagePromptTemplates(templates, activeId = DEFAULT_IMAGE_PROMPT_TEMPLATE.id) {
  if (!Array.isArray(templates)) throw new Error('生图 Prompt 模板必须是数组');
  const ids = new Set([DEFAULT_IMAGE_PROMPT_TEMPLATE.id]);
  for (const item of templates) {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || typeof item.name !== 'string' || !item.name.trim() || typeof item.template !== 'string') throw new Error('生图 Prompt 模板需要 ID、名称和正文');
    if (ids.has(item.id)) throw new Error('生图 Prompt 模板 ID 重复，或使用了内置模板 ID');
    ids.add(item.id);
  }
  if (!ids.has(activeId)) throw new Error('找不到当前选中的生图 Prompt 模板');
}

export function activeImagePromptTemplate(settings) {
  const id = settings.activeImagePromptTemplateId ?? DEFAULT_IMAGE_PROMPT_TEMPLATE.id;
  if (id === DEFAULT_IMAGE_PROMPT_TEMPLATE.id) return DEFAULT_IMAGE_PROMPT_TEMPLATE;
  const template = settings.imagePromptTemplates?.find(item => item.id === id);
  if (!template) throw new Error('找不到当前选中的生图 Prompt 模板');
  return template;
}

export function imagePromptComposition(prompt, settings, references, template = activeImagePromptTemplate(settings)) {
  const characterLines = [];
  const styleLines = [];
  for (const [index, image] of (references?.images ?? []).entries()) {
    const number = `图${index + 1}`;
    if (image.kind === 'style') {
      styleLines.push(`${number}：${image.name ?? references.styleName ?? ''}`);
    } else {
      const group = image.style ? `（${image.style}）` : '';
      characterLines.push(`${number}：${image.characterName ?? ''}${group}`);
    }
  }
  const values = {
    prompt: prompt ?? '',
    style: references?.styleDescription ?? '',
    character_refs: characterLines.join('\n'),
    character_notes: (references?.characters ?? [])
      .filter(character => character.notes?.trim())
      .map(character => `${character.name}：${character.notes.trim()}`)
      .join('\n'),
    style_refs: styleLines.join('\n'),
  };
  const text = template.template.replace(/\{\{(prompt|style|character_refs|character_notes|style_refs)\}\}/g, (_, key) => values[key]);
  return { text, profile: { ...template } };
}

export function requestPreviewBody(body) {
  function clean(value, key = '') {
    if (/key|token|secret|password|authorization|headers/i.test(key)) return '[已隐藏]';
    if (typeof value === 'string' && /^data:image\//.test(value)) return '[参考图数据]';
    if (value == null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(item => clean(item));
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, clean(item, name)]));
  }
  return clean(body);
}
