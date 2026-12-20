'use strict';

(() => {
  const DEFAULT_BASE_URL = 'https://api.deepseek.com';
  const DEFAULT_MODEL = 'deepseek-flash';
  const BAR_SHEET_HEIGHT = 44;
  const WINDOW_INSET = 24;
  const PANEL_CHROME_HEIGHT = 92;
  const PANEL_CHROME_NO_FOOT = 58;
  const MIN_EDITOR_HEIGHT = 27;
  const MAX_EDITOR_HEIGHT = 234;

  const pm = window.pm || window.createMockBridge(defaultSettings);
  const el = (id) => document.getElementById(id);
  let renderQueued = false;
  let openTimer = null;
  let autoCollapseTimer = null;
  let holdUntil = 0;
  let lastSentHeight = 0;
  let lastWindowWidth = window.innerWidth;

  const state = {
    meta: null,
    settings: null,
    mode: 'bar',
    view: 'draft',
    settingsOpen: false,
    streaming: false,
    composing: false,
    panelDragging: false,
    panelResizing: false,
    pointerInside: false,
    hasEnteredSinceOpen: false,
    token: null,
    seq: 0,
    fullText: '',
    suggestions: [],
    terms: [],
    activeSuggestionIndex: -1,
    libraryOpen: false,
    snapshot: null,
    undo: null,
    previous: null,
    retry: false,
    pendingBase: null,
    clearKey: false,
    quality: 'fast',
    slashMatches: [],
    slashIndex: 0,
    slashRange: null,
    advancedOpen: false,
    backup: null,
    statusText: '',
    hotkeyCapturing: false,
    pendingHotkey: null,
    hotkeyCheck: null,
    themePref: 'system',
    systemTheme: 'light',
    saving: false,
    testing: false,
    update: null,
    lastCopiedText: ''
  };

  const libraryUI = window.createLibrary({
    el, state, pm, syncHeight, append: appendToDraft, selectField, status: setStatus, close: closeLibrary
  });
  const {
    bindPreferences, setAdvancedOpen, saveSettings, applySettingsToForm, renderHotkeyStatus,
    stopHotkeyCapture, onBallVisibility, onTheme, applyResolvedTheme, resolveTheme, setTestStatus,
    renderUpdateState, onUpdate
  } = window.createPreferences({
    state, pm, el, DEFAULT_BASE_URL, DEFAULT_MODEL, defaultSettings,
    syncHeight, renderFooter, closeSettings, setStatus
  });
  init();

  async function init() {
    bind();

    let settings = defaultSettings();
    let library = [], personal = null;
    try {
      const [meta, loaded, lib, mine] = await Promise.all([
        pm.meta(),
        pm.loadSettings(),
        pm.loadLibrary(),
        pm.personal().catch(() => { setStatus('个人词库读取失败，已保留原文件', 'error'); return null; })
      ]);
      personal = mine;
      state.meta = meta;
      settings = loaded || settings;
      library = Array.isArray(lib) ? lib : [];
    } catch (error) {
      console.error('读取设置失败', error);
    }

    libraryUI.init(library, personal);
    state.settings = settings;
    state.systemTheme = (state.meta && state.meta.systemTheme === 'dark') ? 'dark' : 'light';
    applyResolvedTheme((state.meta && state.meta.resolvedTheme) || resolveTheme(settings.theme));
    applySettingsToForm(settings);
    renderHotkeyStatus();
    renderUpdateState(state.meta && state.meta.update);

    pm.onSummon(onSummon);
    pm.onNav(onNav);
    pm.onMode(onMode);
    pm.onCollapsing(onCollapsing);
    pm.onSettled(onSettled);
    pm.onDelta(onDelta);
    pm.onDone(onDone);
    pm.onError(onStreamError);
    pm.onAborted(onAborted);
    pm.onBallVisibility(onBallVisibility);
    pm.onTheme(onTheme);
    if (pm.onUpdate) pm.onUpdate(onUpdate);

    applyMode('bar', { focus: false });
    applyView('draft', { focus: false });

    reportUi();
    await pm.ready?.();
  }

  let pendingLayout = false;
  function queueLayout() {
    if (pendingLayout) return;
    pendingLayout = true;
    requestAnimationFrame(() => {
      pendingLayout = false;
      syncHeight();
      reportUi();
    });
  }

  function bind() {
    el('btn-primary').addEventListener('click', primaryAction);
    el('btn-stop').addEventListener('click', abortOptimize);
    el('btn-view').addEventListener('click', toggleView);
    el('btn-library').addEventListener('click', toggleLibrary);
    el('btn-new').addEventListener('click', newTask);
    el('btn-restore').onclick = restoreTask;
    el('btn-connect').onclick = openSettings;
    el('btn-copy-draft').onclick = copyCurrent;
    el('btn-settings').addEventListener('click', toggleSettings);
    el('btn-collapse').addEventListener('click', toggleSize);
    el('btn-suggest').addEventListener('click', togglePopover);

    el('btn-undo').onclick = undo;
    el('btn-diff').onclick = compare;
    el('close-diff').onclick = closeDialogs;
    el('btn-retry').onclick = () => startOptimize();
    el('from-draft').onclick = () => commitAddition(el('draft').value);
    el('from-result').onclick = () => commitAddition(el('result').value);
    el('cancel-base').onclick = closeDialogs;
    el('draft').addEventListener('selectionchange', () => {
      if (state.slashRange && !slashValid()) closeSlashMenu();
    });
    el('draft').addEventListener('input', (event) => {
      state.retry = false;
      setStatus('');
      if (!isAutoCollapseEligible()) clearAutoCollapse();
      if (!event.isComposing) {
        maybeExpandFromOverflow();
        updateSlashMenu();
      }
      queueLayout();
    });
    el('draft').addEventListener('compositionstart', () => {
      state.composing = true;
      clearAutoCollapse();
    });
    el('draft').addEventListener('compositionend', () => {
      state.composing = false;
      maybeExpandFromOverflow();
      updateSlashMenu();
      syncHeight();
      reportUi();
    });
    el('result').addEventListener('input', () => {
      state.retry = false;
      setStatus('');
      if (!isAutoCollapseEligible()) clearAutoCollapse();
      queueLayout();
    });

    const sheet = el('sheet');
    const markPointerInside = () => {
      state.pointerInside = true;
      state.hasEnteredSinceOpen = true;
      clearAutoCollapse();
    };
    sheet.addEventListener('pointerenter', markPointerInside);
    sheet.addEventListener('pointermove', markPointerInside);
    sheet.addEventListener('pointerleave', () => {
      state.pointerInside = false;
      if (!state.panelDragging && !state.panelResizing) scheduleAutoCollapse(900);
    });

    sheet.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      if (event.target.closest('textarea, input, button, label, .popover')) return;
      event.preventDefault();
      state.panelDragging = true;
      clearAutoCollapse();
      sheet.classList.add('is-dragging');
      sheet.setPointerCapture(event.pointerId);
      pm.panelDragStart();
    });

    const endPanelDrag = (event) => {
      if (!state.panelDragging) return;
      state.panelDragging = false;
      sheet.classList.remove('is-dragging');
      if (event && sheet.hasPointerCapture(event.pointerId)) {
        sheet.releasePointerCapture(event.pointerId);
      }
      pm.panelDragEnd();
    };

    for (const handle of document.querySelectorAll('.resize-handle')) {
      handle.addEventListener('pointerenter', markPointerInside);
      handle.addEventListener('pointermove', markPointerInside);
      handle.addEventListener('pointerleave', () => {
        state.pointerInside = false;
        if (!state.panelDragging && !state.panelResizing) scheduleAutoCollapse(900);
      });
      handle.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        state.panelResizing = true;
        clearAutoCollapse();
        handle.classList.add('is-active');
        document.body.classList.add('is-resizing');
        handle.setPointerCapture(event.pointerId);
        pm.panelResizeStart(handle.dataset.edge);
      });
    }

    const endPanelResize = (event) => {
      if (!state.panelResizing) return;
      state.panelResizing = false;
      document.body.classList.remove('is-resizing');
      for (const handle of document.querySelectorAll('.resize-handle')) {
        handle.classList.remove('is-active');
        if (event && handle.hasPointerCapture(event.pointerId)) {
          handle.releasePointerCapture(event.pointerId);
        }
      }
      pm.panelResizeEnd();
      syncHeight({ immediate: true });
      reportUi();
    };

    window.addEventListener('pointerup', (event) => {
      endPanelDrag(event);
      endPanelResize(event);
    });
    window.addEventListener('pointercancel', (event) => {
      endPanelDrag(event);
      endPanelResize(event);
    });
    window.addEventListener('resize', () => {
      if (window.innerWidth === lastWindowWidth) return;
      lastWindowWidth = window.innerWidth;
      if (state.mode === 'bar') maybeExpandFromOverflow();
      syncHeight({ immediate: true });
      reportUi();
    });

    bindPreferences();
    el('btn-suggest-apply').addEventListener('click', applySuggestionReply);
    el('suggest-input').addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        applySuggestionReply();
      }
    });

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('click', (event) => {
      const target = event.target;
      if (!target.closest('#choose-base,#comparison,#btn-diff,#suggest-popover') && !state.streaming) closeDialogs();
      if (!el('suggest-popover').classList.contains('is-hidden')) {
        if (!el('suggest-popover').contains(target) && !el('btn-suggest').contains(target)) {
          closePopover();
        }
      }
      if (state.libraryOpen) {
        if (!event.composedPath().includes(el('library-popover')) && !event.composedPath().includes(el('btn-library'))) {
          closeLibrary();
        }
      }
      if (state.slashRange) {
        if (!el('slash-menu').contains(target) && target !== el('draft')) {
          closeSlashMenu();
        }
      }
    });
    window.addEventListener('focus', () => {
      if (document.activeElement === document.body) focusCurrent();
    });
    window.addEventListener('blur', () => {
      endPanelDrag(null);
      endPanelResize(null);
      if (!state.pointerInside && isAutoCollapseEligible()) {
        scheduleAutoCollapse(900);
      }
    });
  }

  function onKeyDown(event) {
    if (event.defaultPrevented || state.hotkeyCapturing || event.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;

    if (state.libraryOpen && libraryUI.key(event)) return;
    if (!state.settingsOpen && !state.streaming && !state.libraryOpen && state.pendingBase === null && el('comparison').classList.contains('is-hidden')) {
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openLibrary();
        return;
      }
      if (mod && event.shiftKey && ['c', 't'].includes(event.key.toLowerCase())) {
        event.preventDefault();
        if (event.key.toLowerCase() === 'c') copyCurrent();
        else restoreTask();
        return;
      }
      if (event.target === el('draft') && event.key === 'Tab' && !mod && !state.slashRange &&
          selectField(event.shiftKey ? -1 : 1)) {
        event.preventDefault();
        return;
      }
    }
    if (state.pendingBase !== null || !el('comparison').classList.contains('is-hidden')) {
      if (event.key === 'Escape') { event.preventDefault(); closeDialogs(); }
      return;
    }
    if (state.slashRange && !slashValid()) closeSlashMenu();
    if (state.slashRange && state.slashMatches.length) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        state.slashIndex = (state.slashIndex + 1) % state.slashMatches.length;
        renderSlashMenu();
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        state.slashIndex = (state.slashIndex - 1 + state.slashMatches.length) % state.slashMatches.length;
        renderSlashMenu();
        return;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !mod && !event.shiftKey) {
        event.preventDefault();
        applySlashMatch(state.slashIndex);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        closeSlashMenu();
        return;
      }
    }

    if (event.key === 'Escape') {
      if (state.libraryOpen) {
        closeLibrary();
        event.preventDefault();
        return;
      }
      if (!el('suggest-popover').classList.contains('is-hidden')) {
        closePopover();
        event.preventDefault();
        return;
      }
      if (state.settingsOpen) {
        closeSettings();
        event.preventDefault();
        return;
      }
      event.preventDefault();
      collapse();
      return;
    }

    if (mod && event.key === 'Enter') {
      event.preventDefault();
      if (state.settingsOpen) saveSettings();
      else if (!state.streaming) primaryAction();
      return;
    }

    if (
      event.key === 'Enter'
      && !event.shiftKey
      && !mod
      && event.target === el('draft')
      && state.mode === 'bar'
      && state.view === 'draft'
      && !state.settingsOpen
      && !state.streaming
    ) {
      event.preventDefault();
      primaryAction();
      return;
    }

    if (
      event.key === 'Enter'
      && event.shiftKey
      && !mod
      && state.mode === 'bar'
      && state.view === 'draft'
      && !state.settingsOpen
    ) {
      expandToPanel();
      return;
    }

    if (mod && !event.shiftKey && event.key.toLowerCase() === 'n') {
      if (!state.settingsOpen) {
        event.preventDefault();
        newTask();
      }
    }
  }

  /* ---------- 模式与视图 ---------- */

  function onMode(payload) {
    if (!payload || (payload.mode !== 'bar' && payload.mode !== 'panel')) return;
    if (payload.opening) {
      clearAutoCollapse();
      state.pointerInside = !!payload.cursorInside;
      state.hasEnteredSinceOpen = !!(payload.byPointer || payload.cursorInside);
      holdAutoCollapse(2400, false);
    } else if (state.mode === 'panel' && payload.mode === 'bar') {
      holdAutoCollapse(3000, true);
    }
    applyMode(payload.mode, {
      opening: !!payload.opening,
      anchorRight: payload.anchorRight !== false
    });
  }

  function applyMode(mode, options = {}) {
    const focus = options.focus !== false;
    state.mode = mode;
    const sheet = el('sheet');
    sheet.classList.remove('is-collapsing');

    if (typeof options.anchorRight === 'boolean') {
      sheet.dataset.anchor = options.anchorRight ? 'right' : 'left';
    }

    if (options.opening) {
      sheet.classList.remove('is-opening');
      sheet.classList.add('is-instant');
      sheet.dataset.mode = mode;
      el('draft').setAttribute('wrap', mode === 'bar' ? 'off' : 'soft');
      resetSheetScroll();
      void sheet.offsetWidth;
      sheet.classList.remove('is-instant');
      sheet.classList.add('is-opening');
      clearTimeout(openTimer);
      openTimer = setTimeout(() => {
        sheet.classList.remove('is-opening');
        openTimer = null;
      }, 450);
    } else {
      clearTimeout(openTimer);
      openTimer = null;
      sheet.classList.remove('is-opening');
      sheet.dataset.mode = mode;
      el('draft').setAttribute('wrap', mode === 'bar' ? 'off' : 'soft');
      resetSheetScroll();
    }

    const sizeBtn = el('btn-collapse');
    const isBar = mode === 'bar';
    sizeBtn.title = isBar ? '展开编辑（Shift+Enter）' : '收起（Esc）';
    sizeBtn.setAttribute('aria-label', isBar ? '展开编辑' : '收起');

    if (mode === 'bar') {
      el('draft').classList.remove('is-scrollable');
      closePopover();
      closeLibrary();
      closeSlashMenu();
    }

    syncHeight({ immediate: !!options.opening });

    if (focus) {
      requestAnimationFrame(() => {
        resetSheetScroll();
        const active = document.activeElement;
        if (state.libraryOpen) { libraryUI.focus(); return; }
        if (active === el('draft') || active === el('result')) return;
        focusCurrent();
      });
    }
  }

  function resetSheetScroll() {
    const sheet = el('sheet');
    sheet.scrollTop = 0;
    sheet.scrollLeft = 0;
  }

  function onCollapsing() {
    clearAutoCollapse();
    el('sheet').classList.add('is-collapsing');
    const active = document.activeElement;
    if (active && typeof active.blur === 'function') active.blur();
  }

  function onSettled(payload) {
    clearTimeout(openTimer);
    openTimer = null;
    el('sheet').classList.remove('is-opening');
    resetSheetScroll();

    if (payload && typeof payload.cursorInside === 'boolean') {
      state.pointerInside = payload.cursorInside;
      if (payload.cursorInside) state.hasEnteredSinceOpen = true;
    }
    if (!state.pointerInside && state.hasEnteredSinceOpen && isAutoCollapseEligible()) {
      scheduleAutoCollapse(900);
    }
  }

  function isAutoCollapseEligible() {
    return !state.settingsOpen
      && !state.streaming
      && !state.hotkeyCapturing
      && !state.composing
      && !state.panelDragging
      && !state.panelResizing
      && !state.libraryOpen
      && !state.slashRange
      && !el('draft').value.trim()
      && !el('result').value.trim();
  }

  function clearAutoCollapse() {
    if (autoCollapseTimer) {
      clearTimeout(autoCollapseTimer);
      autoCollapseTimer = null;
    }
  }

  function holdAutoCollapse(ms, armIfOutside) {
    holdUntil = Math.max(holdUntil, Date.now() + ms);
    clearAutoCollapse();
    if (armIfOutside && !state.pointerInside && isAutoCollapseEligible()) {
      scheduleAutoCollapse(ms);
    }
  }

  function scheduleAutoCollapse(delay = 900) {
    clearAutoCollapse();
    if (!isAutoCollapseEligible()) return;
    const waitMs = Math.max(delay, holdUntil - Date.now());
    autoCollapseTimer = setTimeout(() => {
      autoCollapseTimer = null;
      if (!state.pointerInside && isAutoCollapseEligible()) {
        closePopover();
        pm.autoCollapse();
      }
    }, waitMs);
  }

  function applyView(view, options = {}) {
    state.view = view;
    syncChrome();
    if (options.focus !== false) focusCurrent();
    reportUi();
  }

  function setView(view, options = {}) {
    if (state.streaming && view !== state.view) return;
    applyView(view, options);
  }

  function syncChrome() {
    const sheet = el('sheet');
    sheet.dataset.view = state.settingsOpen ? 'settings' : state.view;
    el('view-settings').classList.toggle('is-hidden', !state.settingsOpen);
    el('btn-settings').classList.toggle('is-active', state.settingsOpen);
    renderFooter();
    syncHeight();
  }

  function primaryAction() {
    if (state.libraryOpen) return closeLibrary();
    if (state.settingsOpen) {
      saveSettings();
      return;
    }
    if (state.streaming) return;
    if (state.view === 'result' || !isConfigured(state.settings)) copyCurrent();
    else startOptimize();
  }

  function toggleView() {
    if (state.streaming) return;
    if (state.view === 'result') setView('draft');
    else if (el('result').value.trim()) setView('result');
  }

  function hasFooter() {
    return !state.settingsOpen
      && (state.streaming
        || !isConfigured(state.settings)
        || !!state.statusText
        || state.view === 'result'
        || !!el('result').value.trim());
  }

  function renderFooter() {
    const busy = state.streaming;
    const isResult = state.view === 'result';
    const hasResult = !!el('result').value.trim();
    const primary = el('btn-primary');
    const local = !isConfigured(state.settings);
    const empty = !hasResult && !el('draft').value;
    el('btn-restore').classList.toggle('is-hidden', !empty || !state.previous || state.settingsOpen || state.libraryOpen || busy);
    el('btn-connect').classList.toggle('is-hidden', !local || busy || !!state.statusText);
    el('btn-copy-draft').classList.toggle('is-hidden', local || busy || isResult || !el('draft').value.trim());
    el('draft').placeholder = local ? '写草稿，/ 查词 · 本地' : '写草稿，/ 查词';
    if (!state.update?.hasUpdate) el('btn-settings').title = local ? '设置模型以启用 AI 整理' : '设置';
    el('sheet').classList.toggle('library-open', state.libraryOpen);
    el('view-label').textContent = state.libraryOpen ? '词库' : state.settingsOpen ? '设置' : isResult ? '结果' : '草稿';
    el('btn-library').disabled = busy;
    const available = !state.settingsOpen && !busy;
    el('btn-undo').classList.toggle('is-hidden', !available || !state.undo);
    el('btn-diff').classList.toggle('is-hidden', !available || !isResult || !hasResult || !state.snapshot);
    el('btn-retry').classList.toggle('is-hidden', !available || !state.retry);

    el('sheet').dataset.foot = hasFooter() ? '1' : '0';

    primary.classList.toggle('is-hidden', state.settingsOpen ? false : busy);
    el('btn-stop').classList.toggle('is-hidden', !busy || state.settingsOpen);

    if (state.settingsOpen) {
      primary.textContent = '保存';
      primary.disabled = state.saving;
      primary.title = '保存设置（Ctrl+Enter）';
      el('btn-view').classList.add('is-hidden');
      el('btn-suggest').classList.add('is-hidden');
    } else if (!busy) {
      if (state.libraryOpen) {
        primary.textContent = '返回';
        primary.title = '返回草稿（Esc）';
        primary.disabled = false;
        return;
      }
      primary.textContent = isResult || local ? '复制' : '整理';
      primary.disabled = isResult ? !hasResult : !el('draft').value.trim();
      primary.title = isResult || local
        ? '复制并收起（Ctrl+Enter）'
        : state.mode === 'bar'
          ? '整理草稿（Enter）'
          : '整理草稿（Ctrl+Enter）';

      const canToggle = isResult || hasResult;
      el('btn-view').classList.toggle('is-hidden', !canToggle);
      el('btn-view').textContent = isResult ? '草稿' : '结果';
    } else {
      el('btn-view').classList.add('is-hidden');
    }

    const totalTips = state.suggestions.length + state.terms.length;
    const showChip = !busy && !state.settingsOpen && isResult && totalTips > 0 && !state.statusText;
    el('btn-suggest').classList.toggle('is-hidden', !showChip);
    if (showChip) {
      el('suggest-count').textContent = String(totalTips);
    } else {
      closePopover();
    }
  }

  function setStatus(text, kind) {
    if (!text && !state.statusText) { renderFooter(); return; }
    state.statusText = text || '';
    const node = el('status');
    node.textContent = state.statusText;
    node.className = 'status' + (kind ? ` is-${kind}` : '');
    node.title = kind === 'error' ? state.statusText : '';
    renderFooter();
    if (state.mode === 'panel') syncHeight();
  }

  function focusCurrent() {
    if (state.libraryOpen) { libraryUI.focus(); return; }
    if (state.settingsOpen) {
      el('api-key').focus({ preventScroll: true });
      resetSheetScroll();
      return;
    }
    if (state.mode === 'bar') {
      focusEnd(el('draft'));
      return;
    }
    if (state.view === 'result') {
      focusEnd(el('result'));
      return;
    }
    focusEnd(el('draft'));
  }

  function focusEnd(node) {
    node.focus({ preventScroll: true });
    const end = node.value.length;
    node.setSelectionRange(end, end);
    resetSheetScroll();
  }

  let measurement = null;
  function measureEditorHeight(node, isResult) {
    const sheetWidth = Math.max(292, el('sheet').clientWidth || (window.innerWidth - WINDOW_INSET));
    const horizontalInset = isResult ? 39 : 36;
    const mirror = el('editor-mirror');
    const width = Math.max(120, sheetWidth - horizontalInset);
    if (measurement?.width === width && measurement.text === node.value) return measurement.height;
    if (mirror.style.width !== width + 'px') mirror.style.width = width + 'px';
    const value = node.value;
    const text = !value ? '\u200b' : (value.endsWith('\n') ? value + '\u200b' : value);
    if (mirror.textContent !== text) mirror.textContent = text;
    measurement = { width, text: value, height: mirror.offsetHeight };
    return measurement.height;
  }

  function computePanelSheetHeight() {
    if (state.settingsOpen) {
      const settingsNode = el('view-settings');
      const wasHidden = settingsNode.classList.contains('is-hidden');
      if (wasHidden) settingsNode.classList.remove('is-hidden');
      const h = settingsNode.offsetHeight;
      if (wasHidden) settingsNode.classList.add('is-hidden');
      return Math.max(220, 43 + (h || 232));
    }

    if (state.libraryOpen) return el('library-popover').offsetHeight + 60;

    const isResult = state.view === 'result';
    const editor = isResult ? el('result') : el('draft');
    const rawHeight = measureEditorHeight(editor, isResult);
    if (state.mode === 'panel') {
      editor.classList.toggle('is-scrollable', rawHeight > MAX_EDITOR_HEIGHT);
    }

    const chrome = hasFooter() ? PANEL_CHROME_HEIGHT : PANEL_CHROME_NO_FOOT;
    let sheetHeight = chrome + Math.min(MAX_EDITOR_HEIGHT, Math.max(MIN_EDITOR_HEIGHT, rawHeight));
    const popover = el('suggest-popover');
    if (!popover.classList.contains('is-hidden')) {
      sheetHeight = Math.max(sheetHeight, 52 + popover.offsetHeight + 48);
    }
    if (!el('comparison').classList.contains('is-hidden')) sheetHeight = Math.max(sheetHeight, 100 + el('comparison').offsetHeight);
    if (state.pendingBase !== null) sheetHeight = Math.max(sheetHeight, 202);
    if (state.slashRange && !el('slash-menu').classList.contains('is-hidden')) {
      const slash = el('slash-menu');
      sheetHeight = Math.max(sheetHeight, 56 + slash.offsetHeight + 48);
    }
    return Math.min(482, Math.round(sheetHeight));
  }

  function computeDesiredSheetHeight() {
    return state.mode === 'bar' ? BAR_SHEET_HEIGHT : computePanelSheetHeight();
  }

  function syncHeight(options = {}) {
    const sheetHeight = computeDesiredSheetHeight();
    document.documentElement.style.setProperty('--sheet-h', `${sheetHeight}px`);
    const windowHeight = sheetHeight + WINDOW_INSET;
    const immediate = !!options.immediate || state.panelResizing;
    if (windowHeight !== lastSentHeight || immediate) {
      lastSentHeight = windowHeight;
      pm.setHeight(windowHeight, immediate);
    }
    return windowHeight;
  }

  function expandToPanel(options = {}) {
    const targetWindowHeight = computePanelSheetHeight() + WINDOW_INSET;
    lastSentHeight = targetWindowHeight;
    applyMode('panel', options);
    pm.expand(targetWindowHeight);
  }

  let lastReport = '';
  function reportUi() {
    const preferPanel = state.settingsOpen
      || state.streaming
      || !!el('result').value.trim()
      || draftNeedsPanel(el('draft').value);
    const panelHeight = computePanelSheetHeight() + WINDOW_INSET;
    const next = preferPanel + '/' + panelHeight;
    if (next === lastReport) return;
    lastReport = next;
    pm.reportUi({ preferPanel, panelHeight });
  }

  function draftNeedsPanel(text) {
    if (!text) return false;
    if (text.includes('\n')) return true;
    const sheetWidth = Math.max(292, el('sheet').clientWidth || (window.innerWidth - WINDOW_INSET));
    const available = Math.max(96, sheetWidth - 48 - 158 - 6);
    const measure = el('measure');
    if (measure.textContent !== text) measure.textContent = text;
    return measure.offsetWidth > available;
  }

  function maybeExpandFromOverflow() {
    if (state.mode !== 'bar' || state.settingsOpen || state.view !== 'draft' || state.streaming || state.libraryOpen) return;
    const node = el('draft');
    if (!node.value) return;
    const overflow = node.scrollWidth > node.clientWidth + 1;
    if (overflow || node.value.includes('\n')) expandToPanel();
  }

  /* ---------- 词库与 / 速查 ---------- */

  function toggleLibrary() {
    if (state.settingsOpen || state.streaming) return;
    if (state.libraryOpen) closeLibrary();
    else openLibrary();
  }

  function openLibrary() {
    closeDialogs();
    clearAutoCollapse();
    closePopover();
    closeSlashMenu();
    if (state.view === 'result' && !state.streaming) applyView('draft', { focus: false });
    state.libraryOpen = true;
    el('library-popover').classList.remove('is-hidden');
    el('btn-library').classList.add('is-active');
    el('btn-library').setAttribute('aria-expanded', 'true');
    libraryUI.open();
    if (state.mode !== 'panel') {
      expandToPanel({ focus: false });
    } else {
      syncHeight();
    }
    renderFooter();
    el('library-search').focus({ preventScroll: true });
  }

  function closeLibrary() {
    if (!state.libraryOpen) return;
    state.libraryOpen = false;
    libraryUI.clearFields();
    renderFooter();
    el('library-popover').classList.add('is-hidden');
    el('btn-library').classList.remove('is-active');
    el('btn-library').setAttribute('aria-expanded', 'false');
    if (state.mode === 'panel') syncHeight();
    if (!state.settingsOpen && !state.streaming) focusCurrent();
  }

  function appendToDraft(text) {
    const draft = el('draft');
    const current = draft.value.trimEnd();
    if (!current) {
      draft.value = text;
    } else if (text.includes('\n') || current.includes('\n')) {
      draft.value = `${current}\n${text}`;
    } else {
      draft.value = `${current}；${text}`;
    }
    renderFooter();
    syncHeight();
    reportUi();
    return draft.value.length - text.length;
  }

  function selectField(direction = 1, from) {
    const draft = el('draft');
    if (!draft.value.includes('{{')) return false;
    const fields = [...draft.value.matchAll(/\{\{[^{}\n]{1,60}\}\}/g)];
    const next = direction > 0
      ? fields.find(m => m.index >= (from ?? draft.selectionEnd))
      : fields.findLast(m => m.index + m[0].length <= draft.selectionStart);
    if (!next) return false;
    draft.focus({ preventScroll: true });
    draft.setSelectionRange(next.index, next.index + next[0].length);
    return true;
  }

  function slashValid() {
    const draft = el('draft'), r = state.slashRange;
    return r && draft.selectionStart === r.end && draft.selectionEnd === r.end &&
      draft.value.slice(r.start, r.end) === r.text;
  }

  function updateSlashMenu() {
    if (state.settingsOpen || state.view !== 'draft' || state.streaming) {
      closeSlashMenu();
      return;
    }
    const draft = el('draft');
    const pos = draft.selectionStart;
    if (pos !== draft.selectionEnd) {
      closeSlashMenu();
      return;
    }
    const before = draft.value.slice(0, pos);
    const match = before.match(/(?:^|[\s，。；、])\/([^\s/]*)$/);
    if (!match) {
      closeSlashMenu();
      return;
    }
    const query = match[1].toLowerCase();
    const slashStart = pos - match[1].length - 1;
    const matches = libraryUI.matches(query).slice(0, 6);

    if (!matches.length) {
      closeSlashMenu();
      return;
    }

    state.slashRange = { start: slashStart, end: pos, text: before.slice(slashStart) };
    state.slashMatches = matches;
    state.slashIndex = Math.min(state.slashIndex, matches.length - 1);
    el('slash-menu').classList.remove('is-hidden');
    renderSlashMenu();
    if (state.mode !== 'panel') {
      expandToPanel({ focus: false });
    } else {
      syncHeight();
    }
  }

  function renderSlashMenu() {
    const node = el('slash-menu');
    const frag = document.createDocumentFragment();
    state.slashMatches.forEach((item, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'slash-item' + (index === state.slashIndex ? ' is-active' : '');
      const main = document.createElement('span');
      main.className = 'slash-main';
      const label = document.createElement('span');
      label.className = 'slash-label';
      label.textContent = item.label;
      const hint = document.createElement('span');
      hint.className = 'slash-hint';
      hint.textContent = item.hint;
      main.append(label, hint);
      const group = document.createElement('span');
      group.className = 'slash-group';
      group.textContent = item.groupName;
      btn.append(main, group);
      btn.addEventListener('mousedown', (event) => {
        event.preventDefault();
        applySlashMatch(index);
      });
      frag.appendChild(btn);
    });
    node.replaceChildren(frag);
    node.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
  }

  function applySlashMatch(index) {
    const item = state.slashMatches[index];
    const range = state.slashRange;
    if (!item || !slashValid()) { closeSlashMenu(); return; }
    libraryUI.used([item.id]);
    const draft = el('draft');
    const before = draft.value.slice(0, range.start);
    const after = draft.value.slice(range.end);
    draft.value = before + item.insert + after;
    const nextPos = before.length + item.insert.length;
    closeSlashMenu();
    draft.focus({ preventScroll: true });
    draft.setSelectionRange(nextPos, nextPos);
    if (item.insert.includes('{{')) selectField(1, before.length);
    renderFooter();
    syncHeight();
    reportUi();
  }

  function closeSlashMenu() {
    if (!state.slashRange && el('slash-menu').classList.contains('is-hidden')) return;
    state.slashRange = null;
    state.slashMatches = [];
    state.slashIndex = 0;
    el('slash-menu').classList.add('is-hidden');
    if (state.mode === 'panel') syncHeight();
  }

  /* ---------- 遗漏与专业词推荐 ---------- */

  function togglePopover() {
    closeDialogs();
    if (!state.suggestions.length && !state.terms.length) return;
    if (el('suggest-popover').classList.contains('is-hidden')) {
      closeLibrary();
      closeSlashMenu();
      el('suggest-popover').classList.remove('is-hidden');
      el('btn-suggest').setAttribute('aria-expanded', 'true');
      syncHeight();
    } else {
      closePopover();
    }
  }

  function closePopover() {
    const wasOpen = !el('suggest-popover').classList.contains('is-hidden');
    el('suggest-popover').classList.add('is-hidden');
    el('btn-suggest').setAttribute('aria-expanded', 'false');
    resetSuggestionReply();
    if (wasOpen && state.mode === 'panel') syncHeight();
  }

  function resetSuggestionReply() {
    state.activeSuggestionIndex = -1;
    el('suggest-reply').classList.add('is-hidden');
    el('suggest-reply-q').textContent = '';
    el('suggest-input').value = '';
    for (const btn of el('suggest-list').querySelectorAll('.suggest-item')) {
      btn.classList.remove('is-selected');
    }
  }

  function selectSuggestion(index) {
    const question = state.suggestions[index];
    if (!question) return;
    if (state.activeSuggestionIndex === index) {
      resetSuggestionReply();
      syncHeight();
      return;
    }
    state.activeSuggestionIndex = index;
    const buttons = el('suggest-list').querySelectorAll('.suggest-item');
    buttons.forEach((btn, i) => btn.classList.toggle('is-selected', i === index));
    el('suggest-reply-q').textContent = question;
    el('suggest-reply').classList.remove('is-hidden');
    el('suggest-input').value = '';
    syncHeight();
    el('suggest-input').focus({ preventScroll: true });
  }

  function applySuggestionReply() {
    if (state.streaming) return;
    const question = state.suggestions[state.activeSuggestionIndex];
    const answer = el('suggest-input').value.trim();
    if (!question || !answer) {
      el('suggest-input').focus({ preventScroll: true });
      return;
    }

    const cleanQ = question.replace(/[？?]+$/, '');
    queueAddition('补充（' + cleanQ + '）：' + answer);
  }

  function applyRecommendedTerm(term) {
    if (!state.streaming && term?.insert) queueAddition(term.insert);
  }

  function queueAddition(text) {
    closePopover();
    state.pendingBase = text;
    const draft = el('draft').value.trim(), result = el('result').value.trim();
    const resultEdited = state.snapshot && result !== state.snapshot.result;
    if (resultEdited && draft !== state.snapshot.draft && result && draft && result !== draft) {
      el('choose-base').classList.remove('is-hidden');
      syncHeight();
      el('from-result').focus();
      return;
    }
    commitAddition((resultEdited && result) || draft || result);
  }

  function commitAddition(base) {
    if (state.pendingBase === null || state.streaming) return;
    const before = captureTask();
    const text = state.pendingBase;
    closeDialogs();
    el('draft').value = [base.trim(), text].filter(Boolean).join('\n');
    startOptimize(before);
  }

  function captureTask() {
    return {
      draft: el('draft').value, result: el('result').value,
      view: state.view, snapshot: state.snapshot,
      suggestions: state.suggestions.slice(), terms: state.terms.slice()
    };
  }

  function closeDialogs() {
    const open = state.pendingBase !== null || !el('comparison').classList.contains('is-hidden');
    state.pendingBase = null;
    el('comparison').classList.add('is-hidden');
    el('choose-base').classList.add('is-hidden');
    el('changes').replaceChildren();
    if (open) syncHeight();
  }

  function compare() {
    if (!state.snapshot) return;
    if (!el('comparison').classList.contains('is-hidden')) return closeDialogs();
    closeLibrary();
    closePopover();
    const counts = { del: 0, ins: 0 };
    const nodes = window.PMText.diff(state.snapshot.draft, el('result').value).map(part => {
      if (part.kind !== 'span') counts[part.kind] += Array.from(part.text).length;
      const node = document.createElement(part.kind);
      node.textContent = part.text;
      return node;
    });
    el('removed').textContent = '删去 ' + counts.del;
    el('added').textContent = '新增 ' + counts.ins;
    el('changes').replaceChildren(...nodes);
    el('comparison').classList.remove('is-hidden');
    el('changes').scrollTop = 0;
    syncHeight();
    el('changes').focus({ preventScroll: true });
  }

  function undo() {
    if (!state.undo || state.streaming) return;
    closeDialogs();
    closeLibrary();
    closePopover();
    closeSlashMenu();
    const before = state.undo;
    state.undo = null;
    state.retry = false;
    state.fullText = '';
    el('draft').value = before.draft;
    el('result').value = before.result;
    Object.assign(state, { snapshot: before.snapshot, suggestions: before.suggestions, terms: before.terms });
    renderSuggestions();
    setStatus('');
    applyView(before.view);
  }

  function renderSuggestions() {
    const termsWrap = el('suggest-terms-wrap');
    const termsNode = el('suggest-terms');
    const termsFrag = document.createDocumentFragment();
    for (const term of state.terms) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'term-chip';
      chip.textContent = term.label;
      chip.title = term.insert;
      chip.addEventListener('click', () => applyRecommendedTerm(term));
      termsFrag.appendChild(chip);
    }
    termsNode.replaceChildren(termsFrag);
    termsWrap.classList.toggle('is-hidden', state.terms.length === 0);

    const qWrap = el('suggest-questions-wrap');
    const list = el('suggest-list');
    const fragment = document.createDocumentFragment();
    state.suggestions.forEach((item, index) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'suggest-item';
      const text = document.createElement('span');
      text.className = 'suggest-item-text';
      text.textContent = item;
      const tag = document.createElement('span');
      tag.className = 'suggest-item-tag';
      tag.textContent = '补充';
      btn.append(text, tag);
      btn.addEventListener('click', () => selectSuggestion(index));
      li.appendChild(btn);
      fragment.appendChild(li);
    });
    list.replaceChildren(fragment);
    qWrap.classList.toggle('is-hidden', state.suggestions.length === 0);
    resetSuggestionReply();
    if (!state.suggestions.length && !state.terms.length) closePopover();
    renderFooter();
  }

  /* ---------- 整理流程 ---------- */

  async function startOptimize(before = captureTask()) {
    if (state.streaming || state.settingsOpen) return;

    const draft = el('draft').value.trim();
    if (!draft) {
      setStatus('先写草稿');
      el('draft').focus();
      return;
    }
    if (!isConfigured(state.settings)) {
      setStatus('先填 API 信息', 'error');
      openSettings();
      return;
    }

    if (state.mode !== 'panel') {
      expandToPanel({ focus: false });
    }
    closePopover();
    closeLibrary();
    closeSlashMenu();

    const token = `${Date.now()}.${++state.seq}`;
    beginStreaming(token, before, draft);

    let response;
    try {
      response = await pm.optimize(draft, token);
    } catch (error) {
      if (state.token !== token) return;
      finishWithError((error && error.message) || '无法开始');
      return;
    }
    if (state.token !== token) return;
    if (!response || response.ok === false) {
      finishWithError((response && response.error) || '无法开始');
    }
  }

  function beginStreaming(token, before, draft) {
    clearAutoCollapse();
    closeDialogs();
    if (!state.retry) state.backup = before;
    else state.backup = state.undo || before;
    state.retry = false;
    state.requestDraft = draft;
    state.markers = window.PMText.markers(draft);
    state.fullText = '';
    state.suggestions = [];
    state.terms = [];

    state.streaming = true;
    state.token = token;
    el('result').value = '';
    el('result').scrollTop = 0;
    el('result').readOnly = true;
    el('sheet').classList.add('is-streaming');
    applyView('result', { focus: false });
    setStatus('整理中', 'busy');
    reportUi();
  }

  function onDelta(payload) {
    if (!payload || payload.token !== state.token || !state.streaming) return;
    if (typeof payload.text === 'string' && payload.text) {
      state.fullText += payload.text;
      scheduleStreamRender();
    }
  }

  function scheduleStreamRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      if (state.streaming) renderResult(false);
    });
  }

  function renderResult(final) {
    const [body, suggestionsTail, termsTail] = window.PMText.splitResponse(state.fullText, state.markers, final);
    const area = el('result');
    if (area.value !== body) {
      const follow = area.scrollHeight - area.clientHeight - area.scrollTop < 32;
      const top = area.scrollTop;
      area.value = body;
      syncHeight();
      area.scrollTop = follow ? area.scrollHeight : top;
    }
    if (!final) return;
    state.suggestions = parseSuggestions(suggestionsTail);
    state.terms = parseTerms(termsTail);

    renderSuggestions();
  }

  function parseTerms(tail) {
    const items = [];
    for (const line of String(tail || '').split('\n')) {
      let text = line.trim();
      if (!text) continue;
      text = text.replace(/^[-*•·]\s*/, '').replace(/^\d+[.、)]\s*/, '').trim();
      if (!text) continue;
      const sep = text.match(/[:：]/);
      if (sep) {
        const label = text.slice(0, sep.index).trim();
        const insert = text.slice(sep.index + 1).trim();
        if (label && insert) items.push({ label, insert });
      } else {
        items.push({ label: text.slice(0, 12), insert: text });
      }
      if (items.length >= 3) break;
    }
    return items;
  }

  function parseSuggestions(tail) {
    const items = [];
    for (const line of String(tail || '').split('\n')) {
      let text = line.trim();
      if (!text) continue;
      text = text.replace(/^[-*•·]\s*/, '').replace(/^\d+[.、)]\s*/, '').trim();
      if (!text) continue;
      items.push(text);
      if (items.length >= 2) break;
    }
    return items;
  }

  function onDone(payload) {
    if (!payload || payload.token !== state.token || !state.streaming) return;
    if (typeof payload.text === 'string') state.fullText = payload.text;

    if (!state.fullText.trim()) {
      finishWithError('没有收到内容');
      return;
    }

    state.streaming = false;
    state.token = null;
    el('sheet').classList.remove('is-streaming');
    renderResult(true);

    if (!el('result').value.trim()) {
      state.fullText = '';
      finishWithError('没有收到内容');
      return;
    }

    el('result').readOnly = false;
    state.undo = state.backup;
    state.snapshot = { draft: state.requestDraft, result: el('result').value.trim() };
    state.backup = null;
    setStatus('');
    renderFooter();
    reportUi();
    if (!state.settingsOpen) {
      focusCurrent();
    }
  }

  function onStreamError(payload) {
    if (!payload || payload.token !== state.token) return;
    finishWithError(payload.message || '整理失败');
  }

  function onAborted(payload) {
    if (payload?.token === state.token && state.streaming) finishWithError('已停止', true);
  }

  function finishWithError(message, stopped = false) {
    state.streaming = false;
    state.token = null;
    state.retry = true;
    el('sheet').classList.remove('is-streaming');
    el('result').readOnly = false;
    renderResult(true);
    const partial = !!el('result').value.trim();
    if (partial) {
      state.snapshot = { draft: state.requestDraft, result: el('result').value.trim() };
    } else if (state.backup) {
      el('result').value = state.backup.result;
      state.suggestions = state.backup.suggestions;
      state.terms = state.backup.terms;
      state.snapshot = state.backup.snapshot;
      renderSuggestions();
    }
    state.undo = state.backup;
    state.backup = null;
    applyView(partial ? 'result' : 'draft', { focus: false });
    setStatus((partial ? '未完成 · ' : '') + message, stopped ? '' : 'error');
    reportUi();
    if (!state.settingsOpen) focusCurrent();
  }

  function abortOptimize() {
    if (!state.streaming) return;
    setStatus('停止中', 'busy');
    pm.abort();
  }

  async function copyCurrent() {
    if (state.streaming || state.settingsOpen || state.libraryOpen) return;
    const text = el(state.view).value.trim();
    if (!text) {
      setStatus('没有可复制的内容');
      return;
    }
    closePopover();
    try {
      const reply = await pm.copyAndCollapse(text);
      if (reply && reply.ok === false) throw new Error(reply.error || '复制失败');
      state.lastCopiedText = text;
    } catch (error) {
      setStatus('复制失败', 'error');
    }
  }

  function restoreTask() {
    if (!state.previous || state.streaming || state.libraryOpen || state.settingsOpen || el('draft').value || el('result').value) return;
    state.undo = state.previous;
    state.previous = null;
    undo();
    if (state.mode === 'bar' && !canUseBar()) expandToPanel();
  }

  function newTask() {
    if (state.settingsOpen || state.libraryOpen) return;
    if (el('draft').value || el('result').value) {
      state.previous = captureTask();
      if (!state.previous.result) state.previous.view = 'draft';
    }
    if (state.streaming) pm.abort();

    state.streaming = false;
    state.token = null;
    state.fullText = '';
    state.suggestions = [];
    state.terms = [];
    state.backup = null;
    state.undo = state.snapshot = null;
    state.requestDraft = '';
    state.retry = false;
    closeDialogs();
    closePopover();
    closeLibrary();
    closeSlashMenu();
    el('draft').value = '';
    el('result').value = '';
    el('result').readOnly = false;
    el('sheet').classList.remove('is-streaming', 'is-collapsing');
    setStatus('');
    applyView('draft', { focus: false });
    reportUi();
    if (canUseBar()) {
      holdAutoCollapse(3000, true);
      applyMode('bar', { focus: false });
      pm.toBar();
    }
    focusCurrent();
  }

  async function onSummon(payload) {
    if (state.settingsOpen) {
      setTimeout(() => el('api-key').focus({ preventScroll: true }), 20);
      return;
    }

    if (state.settings?.autoLoadClipboard && state.view === 'draft' &&
        !state.streaming && !el('draft').value.trim() && !state.libraryOpen) {
      const clipboardText = payload?.clipboardText ?? await pm.readForSummon(payload?.token).catch(() => '');
      if (state.streaming || state.settingsOpen || state.libraryOpen || state.view !== 'draft' || !state.settings.autoLoadClipboard) return;
      const owned = state.lastCopiedText && clipboardText.trim() === state.lastCopiedText.trim();
      if (clipboardText.trim() && !el('draft').value.trim() && !owned) {
        el('draft').value = clipboardText;
        clearAutoCollapse();
        reportUi();
        renderFooter();
      }
    }
    focusCurrent();
    requestAnimationFrame(maybeExpandFromOverflow);
  }

  function collapse() {
    clearAutoCollapse();
    closePopover();
    closeLibrary();
    closeSlashMenu();
    pm.collapse();
  }

  function toggleSize() {
    if (state.mode === 'bar') {
      expandToPanel();
      return;
    }
    if (state.settingsOpen) {
      closeSettings();
      return;
    }
    if (canUseBar()) {
      holdAutoCollapse(3000, true);
      applyMode('bar');
      pm.toBar();
      return;
    }
    collapse();
  }

  /* ---------- 设置 ---------- */

  function toggleSettings() {
    if (state.settingsOpen) closeSettings();
    else openSettings();
  }

  function openSettings() {
    if (state.settingsOpen) return;
    clearAutoCollapse();
    closeDialogs();
    state.settingsOpen = true;
    applySettingsToForm(state.settings);
    setAdvancedOpen(false);
    el('save-error').textContent = '';
    setTestStatus('', '');
    closePopover();
    closeLibrary();
    closeSlashMenu();
    syncChrome();
    if (state.mode !== 'panel') {
      expandToPanel({ focus: false });
    } else {
      syncHeight();
    }
    reportUi();
    setTimeout(() => el('api-key').focus({ preventScroll: true }), 40);
  }

  function closeSettings() {
    if (!state.settingsOpen) return;
    if (state.hotkeyCapturing) stopHotkeyCapture();
    el('api-key').value = '';
    state.settingsOpen = false;
    state.hotkeyCheck = null;
    if (state.settings) {
      state.themePref = state.settings.theme || 'system';
      applyResolvedTheme(resolveTheme(state.themePref));
    }
    syncChrome();
    reportUi();
    if (canUseBar()) {
      holdAutoCollapse(3000, true);
      applyMode('bar', { focus: false });
      pm.toBar();
    }
    focusCurrent();
  }

  function canUseBar() {
    return state.view === 'draft'
      && !state.streaming
      && !state.settingsOpen
      && !el('result').value.trim()
      && !draftNeedsPanel(el('draft').value);
  }

  function onNav(payload) {
    if (payload && payload.view === 'settings') {
      openSettings();
      if (payload.focusUpdate) {
        requestAnimationFrame(() => {
          el('update-section')?.scrollIntoView({ block: 'nearest' });
        });
      }
    }
  }

  function isConfigured(settings) {
    return !!(settings && settings.baseUrl && (settings.hasApiKey || settings.apiKey) && settings.model);
  }

  function defaultSettings() {
    return {
      baseUrl: DEFAULT_BASE_URL,
      apiKey: '',
      mode: 'fast',
      model: DEFAULT_MODEL,
      hotkey: 'Alt+P',
      theme: 'system',
      openAtLogin: false,
      autoLoadClipboard: false,
      ballVisible: true
    };
  }

})();
