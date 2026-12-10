import { DEFAULT_REFERENCE_LABELS, IMAGE_PROMPT_WORDING_RULES, createDefaultImagePromptProfile, createDefaultMainPromptProfile } from './defaults.js';

export const PROMPT_CONDITIONS = { always: '始终', references: '有参考图', characters: '有角色参考', styles: '有风格参考' };
export const PROMPT_KINDS = { text: '文字', description: '画面描述', references: '参考图对应关系', wrapper: '兼容模板（包裹前文）' };

export function validatePromptProfiles(profiles, activeId, target = 'image') {
  if (!Array.isArray(profiles) || !profiles.length) throw new Error('请至少保留一个 Prompt 组合');
  const ids = new Set();
  for (const profile of profiles) {
    if (!profile || typeof profile.id !== 'string' || !profile.id || typeof profile.name !== 'string' || !profile.name.trim() || !Array.isArray(profile.entries)) throw new Error('Prompt 组合需要 ID、名称和条目列表');
    if (ids.has(profile.id)) throw new Error('Prompt 组合 ID 重复');
    ids.add(profile.id);
    const entryIds = new Set();
    for (const entry of profile.entries) {
      if (!entry || typeof entry.id !== 'string' || !entry.id || typeof entry.name !== 'string' || !entry.name.trim() || typeof entry.enabled !== 'boolean' || typeof entry.content !== 'string' || !Object.hasOwn(PROMPT_KINDS, entry.kind) || !Object.hasOwn(PROMPT_CONDITIONS, entry.condition)) throw new Error('Prompt 条目的名称、类型、开关或生效条件无效');
      if (target === 'main' && (entry.kind !== 'text' || entry.condition !== 'always')) throw new Error('主模型组合只支持文字条目');
      if (entryIds.has(entry.id)) throw new Error('Prompt 条目 ID 重复');
      entryIds.add(entry.id);
      if (entry.kind === 'references' && !Object.keys(DEFAULT_REFERENCE_LABELS).every(key => typeof entry.labels?.[key] === 'string')) throw new Error('参考图对应关系需要完整的说明模板');
      if (entry.placement != null && !['append', 'prepend'].includes(entry.placement)) throw new Error('Prompt 插入位置无效');
      if (entry.separator != null && typeof entry.separator !== 'string') throw new Error('Prompt 分隔符无效');
      if (entry.trimOutput != null && typeof entry.trimOutput !== 'boolean') throw new Error('兼容模板选项无效');
    }
  }
  if (!ids.has(activeId)) throw new Error('找不到当前选中的 Prompt 组合');
}

function expand(text, values) {
  return String(text).replace(/\{\{(prompt|characters|character_names|reference_count|reference_notes|index|character_name|style_name)\}\}/g, (token, key) => Object.hasOwn(values, key) ? values[key] : token);
}

// Pure composition: no chat reads, macro side effects or network requests.
export function composePrompt(profile, { prompt = '', references = { characters: [], images: [] }, expandVariables = true } = {}) {
  const { characters, images } = references;
  const values = {
    prompt,
    characters: characters.map(item => item.name).join('、') || '无',
    character_names: characters.map(item => item.name).join('、') || '无',
    reference_count: String(images.length),
    reference_notes: characters.filter(item => item.notes).map(item => `${item.name}：${item.notes}`).join('\n') || '无',
  };
  const conditions = { always: true, references: images.length > 0, characters: characters.length > 0, styles: images.some(item => item.kind === 'style') };
  const trace = [];
  let parts = [];
  let text = '';
  for (const entry of profile.entries) {
    const step = { id: entry.id, name: entry.name, kind: entry.kind, condition: entry.condition, status: 'applied', text: '' };
    trace.push(step);
    if (!entry.enabled || !conditions[entry.condition]) {
      step.status = entry.enabled ? 'condition' : 'disabled';
      continue;
    }
    let content;
    if (entry.kind === 'description') content = prompt;
    else if (entry.kind === 'references') {
      const labels = entry.labels;
      content = [expand(characters.length ? labels.headerCharacters : labels.headerOther, values), ...images.map((item, index) => expand(item.kind === 'style' ? labels.styleLine : labels.characterLine, {
        ...values, index: String(index + 1), character_name: item.characterName || '', style_name: item.name || '',
      }))].filter(Boolean).join('\n');
    } else {
      content = expandVariables ? expand(entry.content, entry.kind === 'wrapper' ? { ...values, prompt: text } : values) : entry.content;
      if (entry.kind === 'wrapper') {
        // Preserve old templates that omitted {{prompt}} (or inserted an empty template).
        if (entry.trimOutput ? !content.includes(text) : !entry.content.includes('{{prompt}}')) content += `\n\n${text}`;
        if (entry.trimOutput) content = content.trim();
      }
    }
    step.text = content;
    if (!content.trim()) { step.status = 'empty'; continue; }
    if (entry.kind === 'wrapper') {
      text = content;
      parts = [{ id: entry.id, name: entry.name, text: content }];
    } else {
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
    }
    step.after = text;
  }
  return { text, trace, parts, profile: structuredClone(profile) };
}

export function legacyImagePromptProfiles(settings) {
  const presets = settings.promptPreprocessorPresets ?? [];
  const usedIds = new Set(['image-legacy-plain']);
  const profileIds = new Map();
  const profiles = [...presets, { id: '', name: '原样', template: '' }].map((preset, index) => ({
    id: (() => {
      let id = 'image-legacy-plain';
      if (preset.id) {
        id = `image-legacy-${preset.id}`;
        while (usedIds.has(id)) id += '-copy';
        usedIds.add(id);
      }
      profileIds.set(preset.id, id);
      return id;
    })(), name: preset.name || `旧组合 ${index + 1}`, entries: [
      { id: 'description', name: '画面描述', kind: 'description', enabled: true, condition: 'always', content: '' },
      ...(preset.template?.trim() ? [{ id: 'preprocessor', name: `兼容前处理：${preset.name}`, kind: 'wrapper', enabled: true, condition: 'always', content: preset.template }] : []),
      { id: 'character-template', name: '兼容角色参考模板', kind: 'wrapper', enabled: true, condition: 'characters', content: settings.referencePromptTemplate || '', trimOutput: true },
      { id: 'reference-labels', name: '参考图对应关系', kind: 'references', enabled: true, condition: 'references', content: '', placement: 'prepend', trimOutput: true, labels: { ...DEFAULT_REFERENCE_LABELS } },
    ],
  }));
  return { profiles, activeId: profileIds.get(settings.activePromptPreprocessorId) ?? 'image-legacy-plain' };
}

// Run once on upgrade; never reinsert deleted entries into an existing composition.
export function migratePromptCompositions(settings, saved = settings) {
  const next = { ...settings };
  let changed = false;
  if (!Object.hasOwn(saved, 'imagePromptProfiles')) {
    if (['promptPreprocessorPresets', 'activePromptPreprocessorId', 'promptTemplate', 'referencePromptTemplate'].some(key => Object.hasOwn(saved, key))) {
      const legacy = legacyImagePromptProfiles(settings);
      next.imagePromptProfiles = legacy.profiles;
      next.activeImagePromptProfileId = legacy.activeId;
    } else {
      next.imagePromptProfiles = [createDefaultImagePromptProfile()];
      next.activeImagePromptProfileId = next.imagePromptProfiles[0].id;
    }
    const extras = (() => { try { return JSON.parse(settings.extraBody || '{}'); } catch { return {}; } })();
    if (!Object.hasOwn(saved, 'allowPromptOverride')) next.allowPromptOverride = Boolean(extras && (Object.hasOwn(extras, 'prompt') || Object.hasOwn(extras, 'messages')));
    changed = true;
  }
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

export function activePromptProfile(settings, target = 'image') {
  const profiles = settings[`${target}PromptProfiles`];
  const id = settings[target === 'image' ? 'activeImagePromptProfileId' : 'activeMainPromptProfileId'];
  const profile = profiles?.find(item => item.id === id);
  if (!profile) throw new Error('找不到当前选中的 Prompt 组合');
  return profile;
}

export function imagePromptComposition(prompt, settings, references) {
  // Compatibility for older callers/configs; the UI always saves explicit profiles.
  const profile = settings.imagePromptProfiles
    ? activePromptProfile(settings)
    : (() => { const legacy = legacyImagePromptProfiles(settings); return legacy.profiles.find(item => item.id === legacy.activeId); })();
  return composePrompt(profile, { prompt, references });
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
