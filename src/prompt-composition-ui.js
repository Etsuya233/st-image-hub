import { DEFAULT_IMAGE_PROMPT_TEMPLATE, IMAGE_PROMPT_WORDING_RULES, createDefaultMainPromptProfile } from './defaults.js';
import { PROMPT_KINDS, activeImagePromptTemplate, activePromptProfile, composePrompt, requestPreviewBody, validateImagePromptTemplates, validatePromptProfiles } from './prompt-composer.js';

const TARGET_KEYS = {
  image: ['imagePromptTemplates', 'activeImagePromptTemplateId'],
  main: ['mainPromptProfiles', 'activeMainPromptProfileId'],
};

export function createPromptCompositionControls(panel, { getSettings, readSettings, saveSelection, previewRequest, submittedText, createId, download, setStatus }) {
  const doc = panel.ownerDocument;
  const find = selector => panel.querySelector(selector);
  const root = find('#oair_composition_editor');
  const templateText = find('#oair_image_template_text');
  const images = find('#oair_composition_images');
  const imageSkipped = find('#oair_composition_image_skipped');
  const mainSkipped = find('#oair_composition_main_skipped');
  const select = find('#oair_composition_select');
  const name = find('#oair_composition_name');
  const list = find('#oair_composition_entries');
  const saveState = find('#oair_composition_save_state');
  const final = find('#oair_composition_final');
  const structure = find('#oair_composition_request');
  const hint = find('#oair_composition_hint');
  const disposers = [];
  let target = 'image';
  let drafts;
  let dirty = false;
  let expanded = new Set();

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
  function profile() {
    return target === 'image' ? activeImagePromptTemplate(settings()) : activePromptProfile(settings());
  }
  function fail(error) { setStatus(error.message, 'error'); }
  function changed() {
    dirty = true;
    saveState.textContent = '草稿 · 保存后生效';
    saveState.dataset.tone = 'pending';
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
    const meta = el('div', 'oair-prompt-preview', `类型：${PROMPT_KINDS[entry.kind]}`);
    body.append(textEditor(entry.content, value => { entry.content = value; }, entry.name + ' 正文'));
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
    const isImage = target === 'image';
    const [profilesKey, activeKey] = TARGET_KEYS[target];
    const items = isImage ? [DEFAULT_IMAGE_PROMPT_TEMPLATE, ...drafts[profilesKey]] : drafts[profilesKey];
    options(select, Object.fromEntries(items.map(item => [item.id, item.name])), drafts[activeKey]);
    const current = profile();
    const builtIn = isImage && current.id === DEFAULT_IMAGE_PROMPT_TEMPLATE.id;
    name.value = current.name;
    name.readOnly = builtIn;
    find('#oair_composition_select_label').textContent = isImage ? '选择模板' : '选择组合';
    find('#oair_composition_name_label').textContent = isImage ? '重命名当前模板' : '重命名当前组合';
    find('#oair_composition_new').textContent = isImage ? '新建模板' : '新建组合';
    find('#oair_composition_copy').textContent = isImage ? '复制模板' : '复制组合';
    const deleteButton = find('#oair_composition_delete');
    deleteButton.textContent = isImage ? '删除模板' : '删除组合';
    deleteButton.disabled = isImage ? builtIn : items.length <= 1;
    find('#oair_composition_save').textContent = isImage ? '保存模板' : '保存组合';
    find('#oair_image_template_editor').hidden = !isImage;
    find('#oair_main_composition_help').hidden = isImage;
    list.hidden = isImage;
    find('#oair_composition_add_field').hidden = isImage;
    find('#oair_composition_add').hidden = isImage;
    find('#oair_composition_items_title').textContent = isImage ? '模板正文' : '提示词条目';
    if (isImage) {
      templateText.value = current.template;
      templateText.readOnly = builtIn;
      find('#oair_image_template_builtin').hidden = !builtIn;
      return;
    }
    list.replaceChildren(...current.entries.map((entry, index, entries) => renderEntry(entry, index, entries.length)));
    options(find('#oair_composition_add_kind'), { text: '自定义文字', wording: '内置措辞控制规则（默认关闭）', main: '内置配图规则' }, 'text');
  }
  function showTarget(value) {
    const layout = find('.oair-prompt-layout');
    if (layout) layout.dataset.target = value;
    if (value !== 'summary') target = value;
    find('#oair_prompt_summary').hidden = value !== 'summary';
    root.hidden = value === 'summary';
    find('#oair_composition_image_preview').hidden = value !== 'image';
    find('#oair_composition_main_preview').hidden = value !== 'main';
    const profilePreview = find('#oair_profile_preview');
    if (profilePreview) profilePreview.hidden = value !== 'summary' || !profilePreview.childElementCount;
    if (value !== 'summary') { renderEditor(); renderPreview(); }
  }
  function renderMainSkipped(trace) {
    if (!mainSkipped) return;
    const skipped = trace.filter(step => step.status === 'disabled' || step.status === 'empty');
    mainSkipped.hidden = !skipped.length;
    mainSkipped.textContent = skipped.length
      ? `未发送：${skipped.map(step => `${step.name}（${step.status === 'disabled' ? '已关闭' : '没有内容'}）`).join('、')}`
      : '';
  }
  function renderAttachments(referenceContext) {
    images.replaceChildren();
    const groups = [
      { kind: 'character', label: '角色参考', items: referenceContext.images.filter(image => image.kind !== 'style') },
      { kind: 'style', label: '画风参考', items: referenceContext.images.filter(image => image.kind === 'style') },
    ];
    let offset = 1;
    for (const group of groups) {
      if (!group.items.length) continue;
      const section = el('section', 'oair-attachment-group');
      section.dataset.group = group.kind;
      const head = el('div', 'oair-attachment-title');
      head.append(el('strong', '', group.label), el('span', 'oair-pill', `${group.items.length} 张`));
      section.append(head);
      const list = el('ol');
      list.start = offset;
      for (const image of group.items) {
        const item = el('li');
        const thumbnail = image.thumbnailDataUrl || image.dataUrl;
        if (thumbnail) {
          const img = el('img');
          img.src = thumbnail;
          img.alt = '';
          img.loading = 'lazy';
          item.append(img);
        }
        const label = group.kind === 'style'
          ? (image.name || referenceContext.styleName || '画风')
          : `${image.characterName || '角色'}${image.style ? `（${image.style}）` : ''}`;
        const caption = [label, image.fileName].filter(Boolean).join(' · ');
        item.append(el('span', '', caption));
        list.append(item);
        offset += 1;
      }
      section.append(list);
      images.append(section);
    }

    const characterCount = referenceContext.images.filter(image => image.kind !== 'style').length;
    const styleCount = referenceContext.images.filter(image => image.kind === 'style').length;
    hint.textContent = referenceContext.images.length ? '' : '本次无参考图。';
    if (imageSkipped) {
      const notes = [];
      if (!characterCount) notes.push(referenceContext.characters.length ? '匹配到角色，但没有对应造型的可用图片' : '未匹配到角色参考图');
      if (!styleCount) notes.push('未选择画风参考图');
      imageSkipped.hidden = !notes.length;
      imageSkipped.textContent = notes.length ? `未发送：${notes.join('；')}。` : '';
    }
  }
  function renderPreview() {
    if (!drafts) return;
    const current = settings();
    const targetValue = find('#oair_prompt_target').value;
    try {
      const mainComposition = composePrompt(activePromptProfile(current));
      find('#oair_composition_main_text').textContent = mainComposition.text;
      renderMainSkipped(mainComposition.trace);
    } catch (error) {
      find('#oair_composition_main_text').textContent = '';
      if (mainSkipped) {
        mainSkipped.hidden = false;
        mainSkipped.textContent = `无法预览：${error.message}`;
      }
    }

    let request = null;
    let requestError = null;
    try {
      request = previewRequest(current);
      structure.textContent = JSON.stringify(requestPreviewBody(request.bodyForLog), null, 2);
    } catch (error) {
      requestError = error;
      structure.textContent = `无法生成请求结构预览：${error.message}`;
    }
    if (targetValue !== 'image') return;

    if (requestError || !request) {
      hint.textContent = `无法预览：${requestError?.message || '没有请求数据'}`;
      images.replaceChildren();
      final.textContent = '';
      if (imageSkipped) {
        imageSkipped.hidden = true;
        imageSkipped.textContent = '';
      }
      return;
    }
    final.textContent = submittedText(request);
    renderAttachments(request.referenceContext);
  }
  function validate(scope, items, activeId) {
    if (scope === 'image') validateImagePromptTemplates(items, activeId);
    else validatePromptProfiles(items, activeId);
  }
  function save() {
    try {
      for (const scope of ['image', 'main']) {
        const [profilesKey, activeKey] = TARGET_KEYS[scope];
        validate(scope, drafts[profilesKey], drafts[activeKey]);
      }
      saveSelection(structuredClone(drafts));
      dirty = false;
      saveState.textContent = '已保存'; saveState.dataset.tone = 'ok';
      return true;
    } catch (error) { fail(error); return false; }
  }
  function writeSettings() {
    drafts = Object.fromEntries(Object.values(TARGET_KEYS).flat().map(key => [key, structuredClone(getSettings()[key])]));
    dirty = false;
    saveState.textContent = '已保存'; saveState.dataset.tone = 'ok';
    renderEditor(); renderPreview();
  }

  listen(find('#oair_prompt_target'), 'change', event => showTarget(event.target.value));
  listen(select, 'change', () => {
    const activeKey = TARGET_KEYS[target][1];
    drafts[activeKey] = select.value;
    const savedImageTemplate = target === 'image' && (
      select.value === DEFAULT_IMAGE_PROMPT_TEMPLATE.id ||
      getSettings().imagePromptTemplates.some(template => template.id === select.value)
    );
    if (savedImageTemplate) {
      saveSelection({ [activeKey]: select.value });
      renderPreview();
    } else {
      changed();
    }
    renderEditor();
  });
  listen(name, 'input', () => {
    if (name.readOnly) return;
    profile().name = name.value;
    changed();
    const option = select.selectedOptions[0];
    if (option) option.textContent = name.value;
  });
  listen(templateText, 'input', () => {
    if (target !== 'image' || templateText.readOnly) return;
    profile().template = templateText.value;
    changed();
  });
  listen(find('#oair_composition_save'), 'click', () => {
    if (save()) setStatus(target === 'image' ? '生图模板已保存' : '提示词组合已保存', 'ok');
  });
  listen(find('#oair_composition_new'), 'click', () => {
    const next = target === 'image'
      ? { id: createId(), name: '新模板', template: '{{prompt}}' }
      : { ...createDefaultMainPromptProfile(), id: createId(), name: '新组合' };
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
    const current = profile();
    if (target === 'image' ? current.id === DEFAULT_IMAGE_PROMPT_TEMPLATE.id : drafts[profilesKey].length < 2) return;
    const win = doc.defaultView || window;
    if (typeof win.confirm === 'function' && !win.confirm(`删除${target === 'image' ? '模板' : '组合'}“${current.name || current.id}”？`)) return;
    drafts[profilesKey] = drafts[profilesKey].filter(item => item.id !== current.id);
    drafts[activeKey] = target === 'image' ? DEFAULT_IMAGE_PROMPT_TEMPLATE.id : drafts[profilesKey][0].id;
    changed(); renderEditor();
  });
  listen(find('#oair_composition_add'), 'click', () => {
    if (target !== 'main') return;
    const kind = find('#oair_composition_add_kind').value;
    let entry = { id: createId(), name: '自定义文字', kind: 'text', enabled: true, condition: 'always', content: '' };
    if (kind === 'wording') Object.assign(entry, { name: '措辞控制规则', enabled: false, content: IMAGE_PROMPT_WORDING_RULES });
    else if (kind === 'main') Object.assign(entry, { name: '配图规则', content: createDefaultMainPromptProfile().entries[0].content });
    profile().entries.push(entry); expanded.add(entry.id); changed(); renderEditor();
  });
  listen(find('#oair_composition_export'), 'click', () => {
    try {
      const [profilesKey, activeKey] = TARGET_KEYS[target];
      const items = drafts[profilesKey];
      const activeId = drafts[activeKey];
      validate(target, items, activeId);
      const isImage = target === 'image';
      const payload = isImage
        ? { type: 'st-image-hub-image-prompt-templates', version: 1, templates: items, activeId }
        : { type: 'st-image-hub-prompt-compositions', version: 1, target, profiles: items, activeId };
      download(isImage ? 'st-image-hub-image-templates.json' : 'st-image-hub-main-prompts.json', JSON.stringify(payload, null, 2));
    } catch (error) { fail(error); }
  });
  listen(find('#oair_composition_import'), 'click', () => find('#oair_composition_file').click());
  listen(find('#oair_composition_file'), 'change', async event => {
    const file = event.target.files?.[0]; if (!file) return;
    const scope = target;
    try {
      const payload = JSON.parse(await file.text());
      const isImage = scope === 'image';
      const type = isImage ? 'st-image-hub-image-prompt-templates' : 'st-image-hub-prompt-compositions';
      if (payload.type !== type || payload.version !== 1 || (!isImage && payload.target !== scope)) {
        throw new Error(isImage ? '请选择生图模板文件' : '请选择当前目标的提示词组合文件');
      }
      const items = isImage ? payload.templates : payload.profiles;
      validate(scope, items, payload.activeId);
      const [profilesKey, activeKey] = TARGET_KEYS[scope];
      // Import copies so the current library remains available.
      for (const imported of items) {
        const copy = structuredClone(imported);
        copy.id = createId();
        drafts[profilesKey].push(copy);
        if (imported.id === payload.activeId) drafts[activeKey] = copy.id;
      }
      if (isImage && payload.activeId === DEFAULT_IMAGE_PROMPT_TEMPLATE.id) drafts[activeKey] = payload.activeId;
      changed(); renderEditor(); setStatus('已导入为草稿，保存后生效', 'ok');
    } catch (error) { fail(error); }
    finally { event.target.value = ''; }
  });
  listen(panel, 'input', event => {
    if (event.target.matches('#oair_test_prompt, #oair_test_message, [data-oair-setting]')) renderPreview();
  });
  listen(panel, 'change', event => {
    if (event.target.matches('[data-oair-setting]')) renderPreview();
  });

  return {
    save, writeSettings, renderPreview,
    inputChanged: renderPreview,
    get dirty() { return dirty; },
    showTarget(value) { find('#oair_prompt_target').value = value; showTarget(value); },
    dispose() { disposers.forEach(dispose => dispose()); },
  };
}
