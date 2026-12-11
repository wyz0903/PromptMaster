'use strict';

(() => {
  const MARKER = '---SUGGESTIONS---';
  const TERMS_MARKER = '---TERMS---';
  const DEFAULT_BASE_URL = 'https://api.deepseek.com';
  const DEFAULT_MODEL = 'deepseek-flash';
  const BAR_SHEET_HEIGHT = 44;
  const WINDOW_INSET = 24;
  const PANEL_CHROME_HEIGHT = 92;
  const PANEL_CHROME_NO_FOOT = 58;
  const MIN_EDITOR_HEIGHT = 27;
  const MAX_EDITOR_HEIGHT = 234;

  const hasBridge = !!window.pm;
  const pm = window.pm || createMockBridge();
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
    library: [],
    libraryFlat: [],
    libraryOpen: false,
    libraryDomain: 'dev',
    libraryGroup: '',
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
    lastCopiedText: ''
  };

  init();

  async function init() {
    bind();

    let settings = defaultSettings();
    let library = [];
    try {
      const [meta, loaded, lib] = await Promise.all([
        pm.meta(),
        pm.loadSettings(),
        pm.loadLibrary ? pm.loadLibrary() : Promise.resolve([])
      ]);
      state.meta = meta;
      settings = loaded || settings;
      library = Array.isArray(lib) ? lib : [];
    } catch (error) {
      console.error('读取设置失败', error);
    }

    initLibraryData(library);
    state.settings = settings;
    state.systemTheme = (state.meta && state.meta.systemTheme === 'dark') ? 'dark' : 'light';
    applyResolvedTheme((state.meta && state.meta.resolvedTheme) || resolveTheme(settings.theme));
    applySettingsToForm(settings);
    renderHotkeyStatus();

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

    applyMode('bar', { focus: false });
    applyView('draft', { focus: false });

    if (!isConfigured(settings)) {
      openSettings();
    } else {
      reportUi();
    }
  }

  function bind() {
    el('btn-primary').addEventListener('click', primaryAction);
    el('btn-stop').addEventListener('click', abortOptimize);
    el('btn-view').addEventListener('click', toggleView);
    el('btn-library').addEventListener('click', toggleLibrary);
    el('btn-new').addEventListener('click', newTask);
    el('btn-settings').addEventListener('click', toggleSettings);
    el('btn-collapse').addEventListener('click', toggleSize);
    el('btn-suggest').addEventListener('click', togglePopover);

    el('draft').addEventListener('input', (event) => {
      setStatus('');
      if (!isAutoCollapseEligible()) clearAutoCollapse();
      if (!event.isComposing) {
        maybeExpandFromOverflow();
        updateSlashMenu();
      }
      syncHeight();
      reportUi();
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
      setStatus('');
      if (!isAutoCollapseEligible()) clearAutoCollapse();
      syncHeight();
      reportUi();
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

    el('btn-test').addEventListener('click', testConnection);
    el('hotkey-btn').addEventListener('click', startHotkeyCapture);
    el('btn-advanced').addEventListener('click', toggleAdvanced);
    el('base-url').addEventListener('input', updateAdvancedSummary);
    el('model').addEventListener('input', updateAdvancedSummary);
    el('library-search').addEventListener('input', () => renderLibraryItems());
    el('btn-suggest-apply').addEventListener('click', applySuggestionReply);
    el('suggest-input').addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        applySuggestionReply();
      }
    });

    for (const btn of el('theme-group').querySelectorAll('.seg-btn')) {
      btn.addEventListener('click', () => {
        const next = btn.dataset.theme || 'system';
        state.themePref = next;
        renderThemeGroup();
        applyResolvedTheme(resolveTheme(next));
      });
    }

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('click', (event) => {
      const target = event.target;
      if (!el('suggest-popover').classList.contains('is-hidden')) {
        if (!el('suggest-popover').contains(target) && !el('btn-suggest').contains(target)) {
          closePopover();
        }
      }
      if (state.libraryOpen) {
        if (!el('library-popover').contains(target) && !el('btn-library').contains(target)) {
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
    if (state.hotkeyCapturing || event.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;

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
    el('view-label').textContent = state.settingsOpen
      ? '设置'
      : state.view === 'result'
        ? '结果'
        : '草稿';
    el('view-settings').classList.toggle('is-hidden', !state.settingsOpen);
    el('btn-settings').classList.toggle('is-active', state.settingsOpen);
    renderFooter();
    syncHeight();
  }

  function primaryAction() {
    if (state.settingsOpen) {
      saveSettings();
      return;
    }
    if (state.streaming) return;
    if (state.view === 'result') copyResult();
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
        || !!state.statusText
        || state.view === 'result'
        || !!el('result').value.trim());
  }

  function renderFooter() {
    const busy = state.streaming;
    const isResult = state.view === 'result';
    const hasResult = !!el('result').value.trim();
    const primary = el('btn-primary');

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
      primary.textContent = isResult ? '复制' : '整理';
      primary.disabled = isResult ? !hasResult : !el('draft').value.trim();
      primary.title = isResult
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
    state.statusText = text || '';
    const node = el('status');
    node.textContent = state.statusText;
    node.className = 'status' + (kind ? ` is-${kind}` : '');
    node.title = kind === 'error' ? state.statusText : '';
    renderFooter();
    if (state.mode === 'panel') syncHeight();
  }

  function focusCurrent() {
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

  function measureEditorHeight(node, isResult) {
    const sheetWidth = Math.max(292, el('sheet').clientWidth || (window.innerWidth - WINDOW_INSET));
    const horizontalInset = isResult ? 39 : 36;
    const mirror = el('editor-mirror');
    mirror.style.width = `${Math.max(120, sheetWidth - horizontalInset)}px`;
    const value = node.value;
    mirror.textContent = !value ? '\u200b' : (value.endsWith('\n') ? value + '\u200b' : value);
    return mirror.offsetHeight;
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
    if (state.libraryOpen) {
      const lib = el('library-popover');
      sheetHeight = Math.max(sheetHeight, 56 + lib.offsetHeight + 16);
    }
    if (state.slashRange && !el('slash-menu').classList.contains('is-hidden')) {
      const slash = el('slash-menu');
      sheetHeight = Math.max(sheetHeight, 56 + slash.offsetHeight + 48);
    }
    return Math.round(sheetHeight);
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

  function reportUi() {
    const preferPanel = state.settingsOpen
      || state.streaming
      || !!el('result').value.trim()
      || draftNeedsPanel(el('draft').value);
    const panelHeight = computePanelSheetHeight() + WINDOW_INSET;
    pm.reportUi({ preferPanel, panelHeight });
  }

  function draftNeedsPanel(text) {
    if (!text) return false;
    if (text.includes('\n')) return true;
    const sheetWidth = Math.max(292, el('sheet').clientWidth || (window.innerWidth - WINDOW_INSET));
    const available = Math.max(96, sheetWidth - 48 - 158 - 6);
    const measure = el('measure');
    measure.textContent = text;
    return measure.offsetWidth > available;
  }

  function maybeExpandFromOverflow() {
    if (state.mode !== 'bar' || state.settingsOpen || state.view !== 'draft' || state.streaming) return;
    const node = el('draft');
    if (!node.value) return;
    const overflow = node.scrollWidth > node.clientWidth + 1;
    if (overflow || node.value.includes('\n')) expandToPanel();
  }

  /* ---------- 词库与 / 速查 ---------- */

  function initLibraryData(domains) {
    state.library = Array.isArray(domains) ? domains : [];
    const flat = [];
    for (const domain of state.library) {
      for (const group of domain.groups || []) {
        for (const item of group.items || []) {
          flat.push({
            ...item,
            domainId: domain.id,
            domainName: domain.name,
            groupId: group.id,
            groupName: group.name,
            searchKey: [
              item.label,
              item.hint,
              ...(item.tags || []),
              group.name,
              domain.name
            ].join(' ').toLowerCase()
          });
        }
      }
    }
    state.libraryFlat = flat;
    if (state.library.length) {
      state.libraryDomain = state.library[0].id;
      const firstGroup = state.library[0].groups && state.library[0].groups[0];
      state.libraryGroup = firstGroup ? firstGroup.id : '';
    }
  }

  function toggleLibrary() {
    if (state.settingsOpen) return;
    if (state.libraryOpen) closeLibrary();
    else openLibrary();
  }

  function openLibrary() {
    if (!state.library.length) return;
    clearAutoCollapse();
    closePopover();
    closeSlashMenu();
    if (state.view === 'result' && !state.streaming) applyView('draft', { focus: false });
    state.libraryOpen = true;
    el('library-popover').classList.remove('is-hidden');
    el('btn-library').classList.add('is-active');
    el('btn-library').setAttribute('aria-expanded', 'true');
    el('library-search').value = '';
    renderLibrary();
    if (state.mode !== 'panel') {
      expandToPanel({ focus: false });
    } else {
      syncHeight();
    }
    el('library-search').focus({ preventScroll: true });
  }

  function closeLibrary() {
    if (!state.libraryOpen) return;
    state.libraryOpen = false;
    el('library-popover').classList.add('is-hidden');
    el('btn-library').classList.remove('is-active');
    el('btn-library').setAttribute('aria-expanded', 'false');
    if (state.mode === 'panel') syncHeight();
  }

  function renderLibrary() {
    const domainsNode = el('library-domains');
    const frag = document.createDocumentFragment();
    for (const domain of state.library) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lib-tab' + (domain.id === state.libraryDomain ? ' is-active' : '');
      btn.textContent = domain.name;
      btn.addEventListener('click', () => {
        state.libraryDomain = domain.id;
        const firstGroup = domain.groups && domain.groups[0];
        state.libraryGroup = firstGroup ? firstGroup.id : '';
        el('library-search').value = '';
        renderLibrary();
      });
      frag.appendChild(btn);
    }
    domainsNode.replaceChildren(frag);
    renderLibraryGroups();
    renderLibraryItems();
  }

  function renderLibraryGroups() {
    const groupsNode = el('library-groups');
    const query = el('library-search').value.trim();
    if (query) {
      groupsNode.classList.add('is-hidden');
      return;
    }
    groupsNode.classList.remove('is-hidden');
    const domain = state.library.find((d) => d.id === state.libraryDomain) || state.library[0];
    const frag = document.createDocumentFragment();
    for (const group of (domain && domain.groups) || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lib-subtab' + (group.id === state.libraryGroup ? ' is-active' : '');
      btn.textContent = group.name;
      btn.addEventListener('click', () => {
        state.libraryGroup = group.id;
        renderLibraryGroups();
        renderLibraryItems();
      });
      frag.appendChild(btn);
    }
    groupsNode.replaceChildren(frag);
  }

  function renderLibraryItems() {
    renderLibraryGroups();
    const listNode = el('library-items');
    const query = el('library-search').value.trim().toLowerCase();
    let items = [];
    if (query) {
      items = state.libraryFlat.filter((it) => it.searchKey.includes(query));
    } else {
      items = state.libraryFlat.filter(
        (it) => it.domainId === state.libraryDomain && (!state.libraryGroup || it.groupId === state.libraryGroup)
      );
    }

    const frag = document.createDocumentFragment();
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'lib-empty';
      empty.textContent = '没有匹配的词条';
      frag.appendChild(empty);
    } else {
      for (const item of items) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'lib-card' + (item.type === 'block' ? ' is-block' : '');
        const head = document.createElement('div');
        head.className = 'lib-card-head';
        const label = document.createElement('span');
        label.className = 'lib-card-label';
        label.textContent = item.label;
        head.appendChild(label);
        if (item.type === 'block') {
          const badge = document.createElement('span');
          badge.className = 'lib-card-badge';
          badge.textContent = '指令块';
          head.appendChild(badge);
        }
        const hint = document.createElement('span');
        hint.className = 'lib-card-hint';
        hint.textContent = item.hint;
        card.append(head, hint);
        card.title = item.insert;
        card.addEventListener('click', () => insertLibraryItem(item));
        frag.appendChild(card);
      }
    }
    listNode.replaceChildren(frag);
    if (state.libraryOpen) syncHeight();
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
  }

  function insertLibraryItem(item) {
    if (state.view === 'result' && !state.streaming) applyView('draft', { focus: false });
    appendToDraft(item.insert);
    setStatus(`已加入「${item.label}」`);
  }

  function updateSlashMenu() {
    if (state.settingsOpen || state.view !== 'draft' || state.streaming || !state.libraryFlat.length) {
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
    const matches = (query
      ? state.libraryFlat.filter((it) => it.searchKey.includes(query))
      : state.libraryFlat
    ).slice(0, 6);

    if (!matches.length) {
      closeSlashMenu();
      return;
    }

    state.slashRange = { start: slashStart, end: pos };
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
  }

  function applySlashMatch(index) {
    const item = state.slashMatches[index];
    const range = state.slashRange;
    if (!item || !range) return;
    const draft = el('draft');
    const before = draft.value.slice(0, range.start);
    const after = draft.value.slice(range.end);
    draft.value = before + item.insert + after;
    const nextPos = before.length + item.insert.length;
    closeSlashMenu();
    draft.focus({ preventScroll: true });
    draft.setSelectionRange(nextPos, nextPos);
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

    const baseDraft = el('draft').value.trim();
    const cleanQ = question.replace(/[？?]+$/, '');
    el('draft').value = baseDraft
      ? `${baseDraft}\n补充（${cleanQ}）：${answer}`
      : `${cleanQ}：${answer}`;
    closePopover();
    startOptimize();
  }

  function applyRecommendedTerm(term) {
    if (state.streaming || !term || !term.insert) return;
    appendToDraft(term.insert);
    closePopover();
    startOptimize();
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

  async function startOptimize() {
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
    beginStreaming(token);

    let response;
    try {
      response = await pm.optimize(draft, token);
    } catch (error) {
      finishWithError((error && error.message) || '无法开始');
      return;
    }
    if (!response || response.ok === false) {
      finishWithError((response && response.error) || '无法开始');
    }
  }

  function beginStreaming(token) {
    clearAutoCollapse();
    state.backup = {
      result: el('result').value,
      suggestions: state.suggestions.slice(),
      terms: state.terms.slice()
    };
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
    const raw = state.fullText || '';
    const markIndex = raw.indexOf(MARKER);
    const termsOnlyIndex = markIndex === -1 ? raw.indexOf(TERMS_MARKER) : -1;
    const cutIndex = markIndex !== -1 ? markIndex : termsOnlyIndex;

    let body = cutIndex === -1 ? stripPartialMarker(raw) : raw.slice(0, cutIndex);
    let suggestionsTail = '';
    let termsTail = '';

    if (markIndex !== -1) {
      const afterSuggest = raw.slice(markIndex + MARKER.length);
      const tIndex = afterSuggest.indexOf(TERMS_MARKER);
      if (tIndex === -1) {
        suggestionsTail = afterSuggest;
      } else {
        suggestionsTail = afterSuggest.slice(0, tIndex);
        termsTail = afterSuggest.slice(tIndex + TERMS_MARKER.length);
      }
    } else if (termsOnlyIndex !== -1) {
      termsTail = raw.slice(termsOnlyIndex + TERMS_MARKER.length);
    }

    body = body.replace(/^\s+/, '');
    if (final) body = body.replace(/\s+$/, '');

    const area = el('result');
    area.value = body;
    syncHeight();
    area.scrollTop = area.scrollHeight;
    state.suggestions = parseSuggestions(suggestionsTail);
    state.terms = parseTerms(termsTail);

    if (final) renderSuggestions();
  }

  function stripPartialMarker(text) {
    for (const marker of [MARKER, TERMS_MARKER]) {
      for (let count = Math.min(marker.length - 1, text.length); count >= 2; count -= 1) {
        if (text.endsWith(marker.slice(0, count))) return text.slice(0, -count);
      }
    }
    return text;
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
      if (items.length >= 4) break;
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
    if (!state.fullText && typeof payload.text === 'string') state.fullText = payload.text;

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
    if (!payload || payload.token !== state.token || !state.streaming) return;

    const hadOutput = !!state.fullText.trim();
    state.streaming = false;
    state.token = null;
    el('sheet').classList.remove('is-streaming');

    if (hadOutput) {
      renderResult(true);
      el('result').readOnly = false;
      state.backup = null;
      setStatus('已停止');
      renderFooter();
      reportUi();
      if (!state.settingsOpen) focusCurrent();
    } else {
      restoreBackup();
      el('result').readOnly = false;
      applyView('draft');
      setStatus('已停止');
      reportUi();
      if (!state.settingsOpen) focusCurrent();
    }
  }

  function finishWithError(message) {
    const hadOutput = !!state.fullText.trim();
    state.streaming = false;
    state.token = null;
    el('sheet').classList.remove('is-streaming');

    if (hadOutput) {
      renderResult(true);
      el('result').readOnly = false;
      state.backup = null;
      applyView('result', { focus: false });
      setStatus(message, 'error');
      reportUi();
      if (!state.settingsOpen) focusCurrent();
    } else {
      restoreBackup();
      el('result').readOnly = false;
      applyView('draft', { focus: false });
      setStatus(message, 'error');
      reportUi();
      if (!state.settingsOpen) focusCurrent();
    }
  }

  function restoreBackup() {
    if (!state.backup) {
      el('result').value = '';
      state.suggestions = [];
      state.terms = [];
      return;
    }
    el('result').value = state.backup.result;
    state.suggestions = state.backup.suggestions;
    state.terms = state.backup.terms || [];
    state.backup = null;
  }

  function abortOptimize() {
    if (!state.streaming) return;
    setStatus('停止中', 'busy');
    pm.abort();
  }

  async function copyResult() {
    const text = el('result').value.trim();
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

  function newTask() {
    if (state.settingsOpen) return;
    if (state.streaming) pm.abort();

    state.streaming = false;
    state.token = null;
    state.fullText = '';
    state.suggestions = [];
    state.terms = [];
    state.backup = null;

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

  function onSummon(payload) {
    if (state.settingsOpen) {
      setTimeout(() => el('api-key').focus({ preventScroll: true }), 20);
      return;
    }

    const clipboardText = payload && typeof payload.clipboardText === 'string' ? payload.clipboardText : '';
    if (
      state.settings
      && state.settings.autoLoadClipboard
      && state.view === 'draft'
      && !state.streaming
    ) {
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

  function setAdvancedOpen(open) {
    state.advancedOpen = !!open;
    el('btn-advanced').setAttribute('aria-expanded', state.advancedOpen ? 'true' : 'false');
    el('advanced-fields').classList.toggle('is-hidden', !state.advancedOpen);
    if (state.settingsOpen) syncHeight();
  }

  function toggleAdvanced() {
    setAdvancedOpen(!state.advancedOpen);
  }

  function updateAdvancedSummary() {
    const url = (el('base-url').value || DEFAULT_BASE_URL).trim();
    const model = (el('model').value || DEFAULT_MODEL).trim();
    let host = '自定义接口';
    if (/deepseek\.com/i.test(url)) {
      host = 'DeepSeek';
    } else {
      try {
        host = new URL(url).hostname;
      } catch (error) {
        host = url || 'DeepSeek';
      }
    }
    el('advanced-summary').textContent = `${host} · ${model}`;
  }

  function closeSettings() {
    if (!state.settingsOpen) return;
    if (state.hotkeyCapturing) stopHotkeyCapture();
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

  function applySettingsToForm(settings) {
    const source = settings || defaultSettings();
    el('base-url').value = source.baseUrl || DEFAULT_BASE_URL;
    el('api-key').value = source.apiKey || '';
    el('model').value = source.model || DEFAULT_MODEL;
    el('toggle-ball').checked = source.ballVisible !== false;
    el('toggle-clipboard').checked = !!source.autoLoadClipboard;
    el('toggle-login').checked = !!source.openAtLogin;
    state.themePref = ['system', 'light', 'dark'].includes(source.theme) ? source.theme : 'system';
    renderThemeGroup();
    updateAdvancedSummary();
    state.pendingHotkey = null;
    state.hotkeyCheck = null;
    renderHotkeyButton();
    renderHotkeyStatus();
  }

  function renderThemeGroup() {
    for (const btn of el('theme-group').querySelectorAll('.seg-btn')) {
      const active = btn.dataset.theme === state.themePref;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function resolveTheme(pref) {
    if (pref === 'dark' || pref === 'light') return pref;
    return state.systemTheme === 'dark' ? 'dark' : 'light';
  }

  function applyResolvedTheme(theme) {
    document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
  }

  function onTheme(payload) {
    if (!payload) return;
    if (payload.systemTheme === 'dark' || payload.systemTheme === 'light') {
      state.systemTheme = payload.systemTheme;
    }
    if (!state.settingsOpen && (payload.theme === 'dark' || payload.theme === 'light')) {
      applyResolvedTheme(payload.theme);
    } else if (state.settingsOpen) {
      applyResolvedTheme(resolveTheme(state.themePref));
    }
  }

  async function saveSettings() {
    if (state.saving) return;
    if (state.hotkeyCapturing) stopHotkeyCapture();

    const payload = {
      baseUrl: el('base-url').value.trim() || DEFAULT_BASE_URL,
      apiKey: el('api-key').value.trim(),
      model: el('model').value.trim() || DEFAULT_MODEL,
      hotkey: state.pendingHotkey || (state.settings && state.settings.hotkey) || 'Alt+P',
      theme: state.themePref || 'system',
      openAtLogin: el('toggle-login').checked,
      autoLoadClipboard: el('toggle-clipboard').checked,
      ballVisible: el('toggle-ball').checked
    };

    el('save-error').textContent = '';
    if (!payload.apiKey) {
      el('save-error').textContent = '请填写 API Key';
      renderFooter();
      return;
    }
    if (state.pendingHotkey && state.hotkeyCheck && !state.hotkeyCheck.ok) {
      el('save-error').textContent = state.hotkeyCheck.error || '快捷键不可用，请换一个组合';
      return;
    }

    state.saving = true;
    renderFooter();

    let response;
    try {
      response = await pm.saveSettings(payload);
    } catch (error) {
      response = { ok: false, error: (error && error.message) || '保存失败' };
    }

    state.saving = false;
    renderFooter();

    if (!response || response.ok === false) {
      el('save-error').textContent = (response && response.error) || '保存失败';
      el('save-error').title = el('save-error').textContent;
      return;
    }

    state.settings = response.settings;
    if (state.meta) state.meta.hotkeyOk = true;
    applySettingsToForm(state.settings);
    setStatus('');
    closeSettings();
  }

  async function testConnection() {
    if (state.testing) return;

    const payload = {
      baseUrl: el('base-url').value.trim() || DEFAULT_BASE_URL,
      apiKey: el('api-key').value.trim(),
      model: el('model').value.trim() || DEFAULT_MODEL
    };
    if (!payload.apiKey) {
      setTestStatus('请先填 API Key', 'error');
      return;
    }

    state.testing = true;
    el('btn-test').disabled = true;
    setTestStatus('连接中…');

    let response;
    try {
      response = await pm.testConnection(payload);
    } catch (error) {
      response = { ok: false, error: (error && error.message) || '连接失败' };
    }

    state.testing = false;
    el('btn-test').disabled = false;

    if (response && response.ok) {
      setTestStatus('连接成功', 'ok');
    } else {
      setTestStatus((response && response.error) || '连接失败', 'error');
    }
  }

  function setTestStatus(text, kind) {
    const node = el('test-status');
    node.textContent = text || '';
    node.className = 'test-status' + (kind ? ` is-${kind}` : '');
    node.title = kind === 'error' ? (text || '') : '';
  }

  function onBallVisibility(payload) {
    if (!payload || !state.settings) return;
    state.settings.ballVisible = !!payload.visible;
    if (state.settingsOpen) el('toggle-ball').checked = !!payload.visible;
  }

  function onNav(payload) {
    if (payload && payload.view === 'settings') openSettings();
  }

  /* ---------- 快捷键录制 ---------- */

  function renderHotkeyButton() {
    const value = state.pendingHotkey || (state.settings && state.settings.hotkey) || 'Alt+P';
    el('hotkey-btn').textContent = prettifyAccelerator(value);
    el('hotkey-btn').title = '点击录制两键或三键快捷键';
  }

  function renderHotkeyStatus() {
    const node = el('hotkey-status');
    node.classList.remove('is-ok');
    if (state.hotkeyCheck) {
      if (state.hotkeyCheck.ok) {
        node.textContent = state.hotkeyCheck.status || '可用';
        node.classList.add('is-ok');
        node.classList.remove('is-hidden');
      } else {
        node.textContent = state.hotkeyCheck.error || '快捷键冲突，请换一个组合';
        node.classList.remove('is-hidden');
      }
    } else if (state.meta && state.meta.hotkeyOk === false) {
      node.textContent = '当前快捷键被占用，请换一个组合';
      node.classList.remove('is-hidden');
    } else {
      node.textContent = '';
      node.classList.add('is-hidden');
    }
    if (state.settingsOpen) syncHeight();
  }

  async function verifyPendingHotkey(combo) {
    state.hotkeyCheck = null;
    renderHotkeyStatus();
    let result;
    try {
      result = await pm.checkHotkey(combo);
    } catch (error) {
      result = { ok: false, error: '快捷键检测失败' };
    }
    if (state.pendingHotkey !== combo) return;
    state.hotkeyCheck = result;
    renderHotkeyStatus();
  }

  function startHotkeyCapture() {
    if (state.hotkeyCapturing) {
      stopHotkeyCapture();
      return;
    }
    state.hotkeyCapturing = true;
    el('hotkey-btn').classList.add('is-capturing');
    el('hotkey-btn').textContent = '按下组合键…';
    window.addEventListener('keydown', captureHotkey, true);
  }

  function stopHotkeyCapture() {
    state.hotkeyCapturing = false;
    el('hotkey-btn').classList.remove('is-capturing');
    window.removeEventListener('keydown', captureHotkey, true);
    renderHotkeyButton();
  }

  function captureHotkey(event) {
    event.preventDefault();
    event.stopPropagation();

    if (event.key === 'Escape' && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
      stopHotkeyCapture();
      return;
    }

    const modifiers = [];
    if (event.ctrlKey) modifiers.push('Control');
    if (event.altKey) modifiers.push('Alt');
    if (event.shiftKey) modifiers.push('Shift');
    if (event.metaKey) modifiers.push('Meta');

    const key = keyFromEvent(event);
    if (!key) return;
    if (!modifiers.length) {
      el('hotkey-btn').textContent = '需要修饰键';
      return;
    }

    const combo = modifiers.concat(key).join('+');
    state.pendingHotkey = combo;
    stopHotkeyCapture();
    verifyPendingHotkey(combo);
  }

  function keyFromEvent(event) {
    const code = event.code || '';
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit\d$/.test(code)) return code.slice(5);
    if (/^F([1-9]|1[0-2])$/.test(code)) return code;

    const named = {
      Space: 'Space',
      Enter: 'Enter',
      Tab: 'Tab',
      Backspace: 'Backspace',
      Delete: 'Delete',
      Home: 'Home',
      End: 'End',
      PageUp: 'PageUp',
      PageDown: 'PageDown',
      Insert: 'Insert',
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      ArrowLeft: 'Left',
      ArrowRight: 'Right'
    };
    return named[code] || null;
  }

  function prettifyAccelerator(value) {
    if (!value) return '未设置';
    const labels = { Control: 'Ctrl', CommandOrControl: 'Ctrl', Meta: 'Win', Alt: 'Alt', Shift: 'Shift' };
    return String(value)
      .split('+')
      .map((part) => labels[part] || part)
      .join('+');
  }

  function isConfigured(settings) {
    return !!(settings && settings.baseUrl && settings.apiKey && settings.model);
  }

  function defaultSettings() {
    return {
      baseUrl: DEFAULT_BASE_URL,
      apiKey: '',
      model: DEFAULT_MODEL,
      hotkey: 'Alt+P',
      theme: 'system',
      openAtLogin: false,
      autoLoadClipboard: false,
      ballVisible: true
    };
  }

  /* ---------- 浏览器预览用的模拟实现 ---------- */

  function createMockBridge() {
    console.warn('PromptMaster: 未检测到 Electron 桥接，使用浏览器模拟接口');

    const listeners = new Map();
    const emit = (channel, payload) => {
      for (const listener of listeners.get(channel) || []) listener(payload);
    };
    const subscribe = (channel) => (callback) => {
      const list = listeners.get(channel) || [];
      list.push(callback);
      listeners.set(channel, list);
    };

    const defaults = {
      ...defaultSettings(),
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-demo-key',
      model: 'demo-model'
    };
    let saved = { ...defaults, ...readMockSettings() };
    let timer = null;
    let activeToken = null;
    const demo = '请帮我定位并修复下面这个报错，使程序能够正常运行。\n\n---SUGGESTIONS---\n- 报错信息或复现步骤能否一并提供？\n- 期望的运行结果是什么？\n';
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    const bridge = {
      meta: async () => ({ hotkeyOk: true, resolvedTheme: 'light', systemTheme: 'light' }),
      loadLibrary: async () => [],
      loadSettings: async () => ({ ...saved }),
      saveSettings: async (payload) => {
        saved = { ...saved, ...(payload || {}) };
        window.localStorage.setItem('pm.mock.settings', JSON.stringify(saved));
        return { ok: true, settings: { ...saved } };
      },
      checkHotkey: async () => ({ ok: true, status: '可用' }),
      testConnection: async (payload) => {
        await delay(450);
        if (!payload || !payload.baseUrl || !payload.apiKey || !payload.model) {
          return { ok: false, error: '请先填写地址、Key 和模型' };
        }
        if (/bad/i.test(payload.model)) return { ok: false, error: '模型不存在（模拟错误）' };
        return { ok: true, reply: 'ok' };
      },
      optimize: async (draft, token) => {
        clearInterval(timer);
        activeToken = token;
        if (!String(draft || '').trim()) return { ok: false, error: '草稿是空的' };
        if (String(draft).includes('::error')) {
          setTimeout(() => emit('opt:error', { token, message: '模拟错误：接口请求失败（HTTP 401）：invalid api key' }), 500);
          return { ok: true };
        }
        const chunks = demo.match(/[\s\S]{1,7}/g) || [];
        let index = 0;
        timer = setInterval(() => {
          if (index >= chunks.length) {
            clearInterval(timer);
            emit('opt:done', { token, text: demo });
            return;
          }
          if (token === activeToken) emit('opt:delta', { token, text: chunks[index] });
          index += 1;
        }, 30);
        return { ok: true };
      },
      abort: async () => {
        clearInterval(timer);
        emit('opt:aborted', { token: activeToken });
      },
      copyAndCollapse: async (text) => {
        await navigator.clipboard.writeText(text).catch(() => {});
        return { ok: true };
      },
      collapse: async () => emit('app:collapsing'),
      autoCollapse: async () => emit('app:collapsing'),
      expand: async () => emit('app:mode', { mode: 'panel' }),
      toBar: async () => emit('app:mode', { mode: 'bar' }),
      setHeight: async () => {},
      reportUi: async () => {},
      panelDragStart: async () => {},
      panelDragEnd: async () => {},
      panelResizeStart: async () => {},
      panelResizeEnd: async () => {},
      ballDragStart: async () => {},
      ballDragEnd: async () => {},
      ballMenu: async () => {},
      onSummon: subscribe('app:summon'),
      onNav: subscribe('app:nav'),
      onMode: subscribe('app:mode'),
      onCollapsing: subscribe('app:collapsing'),
      onSettled: subscribe('app:settled'),
      onBallPop: subscribe('ball:pop'),
      onDelta: subscribe('opt:delta'),
      onDone: subscribe('opt:done'),
      onError: subscribe('opt:error'),
      onAborted: subscribe('opt:aborted'),
      onBallVisibility: subscribe('app:ball-visibility'),
      onTheme: subscribe('app:theme')
    };

    window.__pmMock = {
      summon: (clipboardText = '') => emit('app:summon', { clipboardText }),
      settings: () => emit('app:nav', { view: 'settings' }),
      mode: (mode) => emit('app:mode', { mode })
    };

    return bridge;
  }

  function readMockSettings() {
    try {
      return JSON.parse(window.localStorage.getItem('pm.mock.settings') || '{}');
    } catch (error) {
      return {};
    }
  }
})();
