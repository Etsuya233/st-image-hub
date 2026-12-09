export function createPromptPreprocessorControls(panel, { getSettings, saveSelection, previewRequest, createId, setStatus }) {
  const doc = panel.ownerDocument;
  const find = selector => panel.querySelector(selector);
  const active = find('#oair_preprocessor_active');
  const editor = find('#oair_preprocessor_editor');
  const editButton = find('#oair_preprocessor_edit');
  const name = find('#oair_preprocessor_name');
  const template = find('#oair_preprocessor_template');
  const removeButton = find('#oair_preprocessor_delete');
  const errorMessage = find('#oair_preprocessor_error');
  const prompt = find('#oair_test_prompt');
  const floor = find('#oair_test_message');
  const preview = find('#oair_test_request_preview');
  const previewText = find('#oair_test_request_text');
  const previewHint = find('#oair_test_request_hint');
  const disposers = [];
  let editingId = '';

  function listen(element, event, handler) {
    element.addEventListener(event, handler);
    disposers.push(() => element.removeEventListener(event, handler));
  }

  function setError(message = '') {
    errorMessage.textContent = message;
    errorMessage.hidden = !message;
  }

  function closeEditor() {
    editingId = '';
    editor.hidden = true;
    editButton.setAttribute('aria-expanded', 'false');
    setError();
  }

  function openEditor(preset) {
    editingId = preset?.id ?? '';
    name.value = preset?.name ?? '';
    template.value = preset?.template ?? '{{prompt}}';
    removeButton.hidden = !preset;
    editor.hidden = false;
    editButton.setAttribute('aria-expanded', String(Boolean(preset)));
    setError();
    name.focus();
  }

  function renderPreview() {
    if (!preview.open) return;
    let message = '';
    let text = '';
    try {
      text = previewRequest(prompt.value.trim());
    } catch (error) {
      message = `无法预览发送文本：${error.message}`;
    }
    previewText.textContent = text;
    previewText.hidden = Boolean(message);
    previewHint.textContent = message;
    previewHint.hidden = !message;
  }

  function renderSelection() {
    const { promptPreprocessorPresets, activePromptPreprocessorId } = getSettings();
    const options = [{ id: '', name: '原样' }, ...promptPreprocessorPresets].map(preset => {
      const option = doc.createElement('option');
      option.value = preset.id;
      option.textContent = preset.name;
      return option;
    });
    active.replaceChildren(...options);
    active.value = activePromptPreprocessorId;
    editButton.disabled = !active.value;
    renderPreview();
  }

  function commit(presets, id) {
    saveSelection({
      promptPreprocessorPresets: presets,
      activePromptPreprocessorId: id,
    });
    closeEditor();
    renderSelection();
  }

  listen(active, 'change', () => {
    try {
      commit(getSettings().promptPreprocessorPresets, active.value);
    } catch (error) {
      renderSelection();
      setStatus(`切换模板失败：${error.message}`, 'error');
    }
  });
  listen(find('#oair_preprocessor_new'), 'click', () => openEditor());
  listen(editButton, 'click', () => {
    openEditor(getSettings().promptPreprocessorPresets.find(preset => preset.id === active.value));
  });
  listen(find('#oair_preprocessor_cancel'), 'click', () => {
    closeEditor();
    active.focus();
  });
  listen(find('#oair_preprocessor_save'), 'click', () => {
    const presetName = name.value.trim();
    if (!presetName) {
      setError('请输入模板名称。');
      name.focus();
      return;
    }
    if (!template.value.trim()) {
      setError('请输入模板内容。');
      template.focus();
      return;
    }
    const preset = {
      id: editingId || createId(),
      name: presetName,
      template: template.value,
    };
    const current = getSettings().promptPreprocessorPresets;
    const next = editingId
      ? current.map(item => item.id === editingId ? preset : item)
      : [...current, preset];
    try {
      commit(next, preset.id);
      active.focus();
      setStatus('前处理模板已保存并启用', 'ok');
    } catch (error) {
      setError(`保存模板失败：${error.message}`);
    }
  });
  listen(removeButton, 'click', () => {
    try {
      commit(getSettings().promptPreprocessorPresets.filter(preset => preset.id !== editingId), '');
      active.focus();
      setStatus('前处理模板已删除，已恢复原样', 'ok');
    } catch (error) {
      setError(`删除模板失败：${error.message}`);
    }
  });
  listen(preview, 'toggle', renderPreview);
  listen(panel, 'input', event => {
    if (event.target === prompt || event.target === floor || event.target.matches('[data-oair-setting]')) renderPreview();
  });

  return {
    renderPreview,
    writeSettings() {
      closeEditor();
      renderSelection();
    },
    dispose() {
      disposers.forEach(dispose => dispose());
    },
  };
}
