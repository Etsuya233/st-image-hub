import { DEFAULT_REFERENCE_LABELS, IMAGE_PROMPT_WORDING_RULES, createDefaultImagePromptProfile, createDefaultMainPromptProfile } from './defaults.js';
import { PROMPT_CONDITIONS, PROMPT_KINDS, activePromptProfile, composePrompt, requestPreviewBody, validatePromptProfiles } from './prompt-composer.js';

const TARGET_KEYS = {
  image: ['imagePromptProfiles', 'activeImagePromptProfileId'],
  main: ['mainPromptProfiles', 'activeMainPromptProfileId'],
};
const SKIPPED = { disabled: '已关闭', condition: '生效条件未满足', empty: '内容为空' };

export function createPromptCompositionControls(panel, { getSettings, readSettings, saveSelection, previewRequest, buildEditedRequest, submittedText, createId, download, setStatus }) {
  const doc = panel.ownerDocument;
  const find = selector => panel.querySelector(selector);
  const root = find('#oair_composition_editor');
  const select = find('#oair_composition_select');
  const name = find('#oair_composition_name');
  const list = find('#oair_composition_entries');
  const saveState = find('#oair_composition_save_state');
  const trace = find('#oair_composition_trace');
  const final = find('#oair_composition_final');
  const structure = find('#oair_composition_request');
  const hint = find('#oair_composition_hint');
  const editText = find('#oair_composition_edit_text');
  const editPanel = find('#oair_composition_edit_panel');
  const disposers = [];
  let target = 'image';
  let drafts;
  let dirty = false;
  let expanded = new Set();
  let editedRequest = null;
  let inputVersion = 0;
  let renderedRequest = null;

  const el = (tag, className, text) => {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = text;
    return element;
  };
  function listen(element, event, callback) {
    element.addEventListener(event, callback);
    disposers.push(() => element.removeEventListener(event, callback));
  }
  function button(label, callback, disabled = false) {
    const element = el('button', 'oair-btn secondary oair-prompt-action', label);
    element.type = 'button'; element.disabled = disabled;
    element.addEventListener('click', callback);
    return element;
  }
  function options(element, values, selected) {
    element.replaceChildren(...Object.entries(values).map(([value, label]) => {
      const option = el('option', '', label); option.value = value; return option;
    }));
    element.value = selected;
  }
  function settings() { return { ...readSettings(), ...drafts }; }
  function inputSnapshot() {
    return JSON.stringify({ prompt: find('#oair_test_prompt').value, floor: find('#oair_test_message').value, settings: settings() });
  }
  function profile() { return activePromptProfile(settings(), target); }
  function fail(error) { setStatus(error.message, 'error'); }
  function invalidateEdit() {
    inputVersion++;
    editedRequest = null;
    editPanel.hidden = true;
  }
  function changed() {
    dirty = true;
    saveState.textContent = '草稿 · 保存后用于自动生图';
    saveState.dataset.tone = 'pending';
    invalidateEdit();
    renderPreview();
  }
  function field(label, element) {
    const wrapper = el('label', 'oair-field');
    wrapper.append(el('span', '', label), element); return wrapper;
  }
  function textEditor(value, callback, label, rows = 4) {
    const input = el('textarea', 'oair-prompt-content');
    input.rows = rows; input.value = value; input.setAttribute('aria-label', label); input.spellcheck = false;
    input.addEventListener('input', () => { callback(input.value); changed(); });
    return input;
  }
  function move(index, delta) {
    const entries = profile().entries;
    [entries[index], entries[index + delta]] = [entries[index + delta], entries[index]];
    changed(); renderEditor();
  }
  function renderEntry(entry, index, total) {
    const card = el('div', 'oair-prompt-card oair-composition-card');
    card.dataset.entryId = entry.id;
    card.classList.toggle('is-disabled', !entry.enabled);
    const head = el('div', 'oair-prompt-head');
    const enabled = el('input'); enabled.type = 'checkbox'; enabled.checked = entry.enabled;
    enabled.setAttribute('aria-label', `启用 ${entry.name}`);
    enabled.addEventListener('change', () => { entry.enabled = enabled.checked; card.classList.toggle('is-disabled', !entry.enabled); changed(); });
    const title = el('input', 'oair-prompt-name'); title.value = entry.name; title.setAttribute('aria-label', '条目名称');
    title.addEventListener('input', () => { entry.name = title.value; changed(); });
    head.append(el('span', 'oair-prompt-index', String(index + 1)), enabled, title);
    const body = el('div', 'oair-prompt-body'); body.hidden = !expanded.has(entry.id);
    const toggle = button(body.hidden ? '展开' : '收起', () => {
      body.hidden = !body.hidden;
      if (body.hidden) expanded.delete(entry.id); else expanded.add(entry.id);
      toggle.textContent = body.hidden ? '展开' : '收起'; toggle.setAttribute('aria-expanded', String(!body.hidden));
    });
    toggle.setAttribute('aria-expanded', String(!body.hidden));
    const actions = el('div', 'oair-prompt-actions');
    actions.append(toggle, button('↑', () => move(index, -1), index === 0), button('↓', () => move(index, 1), index === total - 1),
      button('复制', () => { const copy = structuredClone(entry); copy.id = createId(); copy.name += ' 副本'; profile().entries.splice(index + 1, 0, copy); changed(); renderEditor(); }),
      button('删除', () => { profile().entries.splice(index, 1); changed(); renderEditor(); }));
    head.append(actions);
    const meta = el('div', 'oair-prompt-preview', `${PROMPT_KINDS[entry.kind]}${target === 'image' ? ` · ${PROMPT_CONDITIONS[entry.condition]}` : ''}`);
    if (target === 'image') {
      const condition = el('select'); condition.setAttribute('aria-label', '生效条件');
      options(condition, PROMPT_CONDITIONS, entry.condition);
      condition.addEventListener('change', () => { entry.condition = condition.value; meta.textContent = `${PROMPT_KINDS[entry.kind]} · ${PROMPT_CONDITIONS[entry.condition]}`; changed(); });
      body.append(field('生效条件', condition));
    }
    if (entry.kind === 'references') {
      const labels = { headerCharacters: '有角色参考时的开头', headerOther: '其他参考图的开头', characterLine: '每张角色图的说明', styleLine: '每张风格图的说明' };
      for (const [key, label] of Object.entries(labels)) body.append(field(label, textEditor(entry.labels[key], value => { entry.labels[key] = value; }, label, 2)));
      body.append(el('div', 'oair-help', '逐图说明支持 {{index}}、{{character_name}}、{{style_name}}。编号与实际上传顺序一致。'));
    } else if (entry.kind === 'description') {
      body.append(el('div', 'oair-help', '填入本次画面描述。可调整顺序或关闭；内容在下方“生图测试”中编辑。'));
    } else {
      body.append(textEditor(entry.content, value => { entry.content = value; }, `${entry.name} 正文`));
      if (entry.kind === 'wrapper') body.append(el('div', 'oair-help', '兼容旧版：{{prompt}} 代表前面已经组合的全部文本，本条会包裹前文。可修改、关闭，或用普通文字条目替代。'));
      else if (target === 'image') body.append(el('div', 'oair-help', '{{prompt}} 是本次画面描述；支持 {{character_names}}、{{reference_count}}、{{reference_notes}}。仅展开一次。'));
    }
    if (entry.placement != null) {
      const placement = el('select'); placement.setAttribute('aria-label', '插入位置');
      options(placement, { append: '按列表顺序', prepend: '插到已组合文本最前面（兼容旧版）' }, entry.placement);
      placement.addEventListener('change', () => { entry.placement = placement.value; changed(); });
      body.append(field('插入位置', placement));
    }
    card.append(head, meta, body);
    return card;
  }
  function renderEditor() {
    const [profilesKey, activeKey] = TARGET_KEYS[target];
    options(select, Object.fromEntries(drafts[profilesKey].map(item => [item.id, item.name])), drafts[activeKey]);
    name.value = profile().name;
    list.replaceChildren(...profile().entries.map((entry, index, entries) => renderEntry(entry, index, entries.length)));
    find('#oair_composition_delete').disabled = drafts[profilesKey].length <= 1;
    options(find('#oair_composition_add_kind'), target === 'image'
      ? { text: '自定义文字', description: '画面描述', references: '参考图对应关系', character: '角色一致性要求', wording: '内置措辞控制规则（默认关闭）' }
      : { text: '自定义文字', wording: '内置措辞控制规则（默认关闭）', main: '内置配图规则' }, 'text');
  }
  function showTarget(value) {
    if (value !== 'summary') target = value;
    find('#oair_prompt_summary').hidden = value !== 'summary';
    root.hidden = value === 'summary';
    find('#oair_prompt_image_test').hidden = value !== 'image';
    find('#oair_composition_image_preview').hidden = value !== 'image';
    find('#oair_composition_main_preview').hidden = value !== 'main';
    if (value !== 'summary') { renderEditor(); renderPreview(); }
  }
  function renderPreview() {
    if (!drafts) return;
    try {
      const current = settings();
      find('#oair_composition_main_text').textContent = composePrompt(activePromptProfile(current, 'main'), { expandVariables: false }).text;
      if (target !== 'image' || find('#oair_prompt_target').value !== 'image') return;
      const request = previewRequest(current);
      renderedRequest = request;
      const composition = request.composition;
      trace.replaceChildren(...composition.trace.map(step => {
        const details = el('details', 'oair-composition-step'); details.dataset.entryId = step.id;
        const status = step.status === 'condition' ? `未满足：${PROMPT_CONDITIONS[step.condition]}` : SKIPPED[step.status];
        details.append(el('summary', '', `${step.name} · ${status || `${step.text.length} 字`}`));
        if (step.status === 'applied') details.append(el('pre', '', step.text));
        if (step.kind === 'wrapper' && step.status === 'applied') details.append(el('div', 'oair-help', '本条包裹前文；此处显示包裹后的文本。'));
        return details;
      }));
      const submitted = submittedText(request);
      final.replaceChildren();
      if (!composition.overrides.length && submitted === composition.text) {
        for (const part of composition.parts) {
          if (!part.id) { final.append(doc.createTextNode(part.text)); continue; }
          const span = el('button', 'oair-composition-source', part.text); span.type = 'button'; span.title = `编辑来源：${part.name}`;
          span.addEventListener('click', () => focusEntry(part.id)); final.append(span);
        }
      } else final.textContent = submitted;
      structure.textContent = JSON.stringify(requestPreviewBody(request.bodyForLog), null, 2);
      const normalized = request.normalized;
      const normalization = el('details', 'oair-composition-step');
      normalization.append(el('summary', '', `画面描述整理 · ${normalized.changed ? `${normalized.originalPrompt.length} → ${normalized.backendPrompt.length} 字${normalized.truncated ? '（已截短）' : ''}` : '未修改'}`));
      normalization.append(el('div', 'oair-help', '原始描述'), el('pre', '', normalized.originalPrompt), el('div', 'oair-help', '整理后描述'), el('pre', '', normalized.backendPrompt));
      trace.prepend(normalization);
      const changes = [];
      if (normalized.changed) changes.push(`描述整理：${normalized.originalPrompt.length} → ${normalized.backendPrompt.length} 字${normalized.truncated ? '（已截短）' : ''}`);
      if (composition.overrides.length) changes.push(`高级覆盖已接管：${composition.overrides.join('、')}。以下为覆盖后的实际文本。`);
      const images = request.referenceContext.images;
      changes.push(images.length ? images.map((image, i) => `图${i + 1}：${image.fileName || image.characterName || image.name || '参考图'}`).join('；') : '本次不附带参考图');
      hint.textContent = changes.join('\n'); hint.dataset.tone = composition.overrides.length ? 'warning' : '';
      find('#oair_composition_edit').disabled = Boolean(composition.overrides.length);
    } catch (error) {
      renderedRequest = null;
      hint.textContent = `无法预览：${error.message}`;
      trace.replaceChildren(); final.textContent = ''; structure.textContent = '';
      find('#oair_composition_edit').disabled = true;
    }
  }
  function focusEntry(id) {
    expanded.add(id); renderEditor();
    const card = [...list.children].find(item => item.dataset.entryId === id);
    card?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    card?.querySelector('textarea, input')?.focus();
  }
  function save() {
    try {
      for (const scope of ['image', 'main']) {
        const [profilesKey, activeKey] = TARGET_KEYS[scope];
        validatePromptProfiles(drafts[profilesKey], drafts[activeKey], scope);
      }
      saveSelection(structuredClone(drafts));
      dirty = false;
      saveState.textContent = '已保存'; saveState.dataset.tone = 'ok';
      return true;
    } catch (error) { fail(error); return false; }
  }
  function writeSettings() {
    drafts = Object.fromEntries(Object.values(TARGET_KEYS).flat().map(key => [key, structuredClone(getSettings()[key])]));
    dirty = false; invalidateEdit();
    saveState.textContent = '已保存'; saveState.dataset.tone = 'ok';
    renderEditor(); renderPreview();
  }

  listen(find('#oair_prompt_target'), 'change', event => { invalidateEdit(); showTarget(event.target.value); });
  listen(select, 'change', () => { drafts[TARGET_KEYS[target][1]] = select.value; changed(); renderEditor(); });
  listen(name, 'input', () => { profile().name = name.value; changed(); const option = select.selectedOptions[0]; if (option) option.textContent = name.value; });
  listen(find('#oair_composition_save'), 'click', () => { if (save()) setStatus('Prompt 组合已保存', 'ok'); });
  listen(find('#oair_composition_new'), 'click', () => {
    const next = target === 'image' ? createDefaultImagePromptProfile() : createDefaultMainPromptProfile();
    next.id = createId(); next.name = '新组合';
    drafts[TARGET_KEYS[target][0]].push(next); drafts[TARGET_KEYS[target][1]] = next.id;
    changed(); renderEditor();
  });
  listen(find('#oair_composition_copy'), 'click', () => {
    const copy = structuredClone(profile()); copy.id = createId(); copy.name += ' 副本';
    drafts[TARGET_KEYS[target][0]].push(copy); drafts[TARGET_KEYS[target][1]] = copy.id;
    changed(); renderEditor();
  });
  listen(find('#oair_composition_delete'), 'click', () => {
    const [profilesKey, activeKey] = TARGET_KEYS[target];
    if (drafts[profilesKey].length < 2) return;
    drafts[profilesKey] = drafts[profilesKey].filter(item => item.id !== profile().id);
    drafts[activeKey] = drafts[profilesKey][0].id;
    changed(); renderEditor();
  });
  listen(find('#oair_composition_add'), 'click', () => {
    const kind = find('#oair_composition_add_kind').value;
    let entry = { id: createId(), name: '自定义文字', kind: 'text', enabled: true, condition: 'always', content: '' };
    if (kind === 'wording') Object.assign(entry, { name: '措辞控制规则', enabled: false, content: IMAGE_PROMPT_WORDING_RULES });
    else if (kind === 'main') Object.assign(entry, { name: '配图规则', content: createDefaultMainPromptProfile().entries[0].content });
    else if (kind === 'character') Object.assign(entry, createDefaultImagePromptProfile().entries[2], { id: entry.id });
    else if (kind === 'description') Object.assign(entry, { kind, name: '画面描述' });
    else if (kind === 'references') Object.assign(entry, { kind, name: '参考图对应关系', condition: 'references', labels: { ...DEFAULT_REFERENCE_LABELS } });
    profile().entries.push(entry); expanded.add(entry.id); changed(); renderEditor();
  });
  listen(find('#oair_composition_export'), 'click', () => {
    try {
      const [profilesKey, activeKey] = TARGET_KEYS[target];
      validatePromptProfiles(drafts[profilesKey], drafts[activeKey], target);
      download(`st-image-hub-${target}-prompts.json`, JSON.stringify({ type: 'st-image-hub-prompt-compositions', version: 1, target, profiles: drafts[profilesKey], activeId: drafts[activeKey] }, null, 2));
    } catch (error) { fail(error); }
  });
  listen(find('#oair_composition_import'), 'click', () => find('#oair_composition_file').click());
  listen(find('#oair_composition_file'), 'change', async event => {
    const file = event.target.files?.[0]; if (!file) return;
    const scope = target;
    try {
      const payload = JSON.parse(await file.text());
      if (payload.type !== 'st-image-hub-prompt-compositions' || payload.version !== 1 || payload.target !== scope) throw new Error('请选择当前目标的 Prompt 组合文件');
      validatePromptProfiles(payload.profiles, payload.activeId, scope);
      const [profilesKey, activeKey] = TARGET_KEYS[scope];
      // Import as copies: keep the current library available for comparison.
      for (const imported of payload.profiles) {
        const copy = structuredClone(imported); const oldId = copy.id; copy.id = createId();
        drafts[profilesKey].push(copy);
        if (oldId === payload.activeId) drafts[activeKey] = copy.id;
      }
      changed(); renderEditor(); setStatus('已导入为草稿，保存后生效', 'ok');
    } catch (error) { fail(error); }
    finally { event.target.value = ''; }
  });
  listen(find('#oair_composition_edit'), 'click', () => {
    if (!renderedRequest) return;
    editedRequest = { prompt: renderedRequest.normalized.originalPrompt, settings: structuredClone(settings()), version: inputVersion, input: inputSnapshot() };
    // Freeze actual attachment selection, including single-image endpoint limits.
    editedRequest.references = structuredClone(renderedRequest.referenceContext);
    editText.value = submittedText(renderedRequest);
    editPanel.hidden = false; editText.focus();
  });
  listen(find('#oair_composition_cancel_edit'), 'click', invalidateEdit);
  listen(panel, 'input', event => {
    if (event.target === editText || root.contains(event.target)) return;
    if (event.target.matches('#oair_test_prompt, #oair_test_message, [data-oair-setting]')) { invalidateEdit(); renderPreview(); }
  });
  listen(panel, 'change', event => {
    if (event.target.matches('[data-oair-setting]')) { invalidateEdit(); renderPreview(); }
  });

  return {
    save, writeSettings, renderPreview,
    inputChanged() { invalidateEdit(); renderPreview(); },
    get dirty() { return dirty; },
    prepareEditedRequest() {
      if (!editedRequest || editedRequest.version !== inputVersion || editedRequest.input !== inputSnapshot()) throw new Error('输入已变化，请重新打开“仅本次编辑”');
      if (!editText.value.trim()) throw new Error('本次最终文本不能为空');
      return buildEditedRequest(editedRequest.prompt, editedRequest.references, editedRequest.settings, editText.value);
    },
    showTarget(value) { find('#oair_prompt_target').value = value; showTarget(value); },
    dispose() { disposers.forEach(dispose => dispose()); },
  };
}
