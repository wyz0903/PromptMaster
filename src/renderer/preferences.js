'use strict';

window.createPreferences = function ({
  state, pm, el, DEFAULT_BASE_URL, DEFAULT_MODEL, defaultSettings,
  syncHeight, renderFooter, closeSettings, setStatus
}) {
  function bindPreferences() {
    el('btn-test').addEventListener('click', testConnection);
    el('btn-check-update').addEventListener('click', checkUpdate);
    el('btn-download-update').addEventListener('click', downloadOrRevealUpdate);
    el('btn-open-release').addEventListener('click', openReleasePage);
    el('hotkey-btn').addEventListener('click', startHotkeyCapture);
    el('btn-advanced').addEventListener('click', toggleAdvanced);
    el('base-url').addEventListener('input', updateAdvancedSummary);
    el('model').addEventListener('input', updateAdvancedSummary);
    el('session-key').onchange = refreshKey;
    el('clear-key').onclick = () => {
      state.clearKey = !state.clearKey;
      setTestStatus('');
      el('api-key').value = '';
      refreshKey();
    };
    el('api-key').oninput = () => {
      state.clearKey = false;
      refreshKey();
      setTestStatus('');
    };
    for (const b of el('mode-group').querySelectorAll('button')) {
      b.onclick = () => { state.quality = b.dataset.mode; updateAdvancedSummary(); };
    }
    for (const btn of el('theme-group').querySelectorAll('.seg-btn')) {
      btn.addEventListener('click', () => {
        const next = btn.dataset.theme || 'system';
        state.themePref = next;
        renderThemeGroup();
        applyResolvedTheme(resolveTheme(next));
      });
    }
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
    let host = url;
    let official = false;
    try {
      const parsed = new URL(url);
      official = parsed.origin === 'https://api.deepseek.com';
      host = official ? 'DeepSeek' : parsed.host;
    } catch { host = '地址有误'; }
    for (const b of el('mode-group').querySelectorAll('button')) {
      const active = official && b.dataset.mode === state.quality;
      b.disabled = !official;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    }
    el('mode-note').textContent = official ? (state.quality === 'deep' ? '开启思考' : '关闭思考') : '跟随接口';
    setTestStatus('');
    el('advanced-summary').textContent = `${host} · ${model}`;
  }

  function applySettingsToForm(settings) {
    const source = settings || defaultSettings();
    el('base-url').value = source.baseUrl || DEFAULT_BASE_URL;
    state.quality = source.mode || 'fast';
    state.clearKey = false;
    el('api-key').value = '';
    el('session-key').checked = !!source.sessionOnly;
    refreshKey();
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

  function refreshKey() {
    const s = state.settings || {};
    const exists = !!(s.hasApiKey || s.hasStoredKey);
    el('clear-key').classList.toggle('is-hidden', !exists);
    el('clear-key').textContent = state.clearKey ? '取消清除' : '清除密钥';
    el('api-key').placeholder = state.clearKey ? '保存后清除' : s.hasApiKey ? '已设置 · 输入新密钥替换' : 'sk-…';
    el('session-key').disabled = !el('api-key').value.trim();
    const note = state.clearKey ? '保存后移除密钥' : s.keyWarning || s.loginWarning ||
      (el('session-key').checked && el('api-key').value.trim() ? '保存后移除磁盘密钥' :
        s.sessionOnly ? '仅本次运行有效' : exists ? '留空保留现有密钥' : '在本机加密保存');
    el('key-state').textContent = note;
    el('key-state').title = note;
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
      clearKey: state.clearKey,
      sessionOnly: el('session-key').checked,
      mode: state.quality,
      hotkey: state.pendingHotkey || (state.settings && state.settings.hotkey) || 'Alt+P',
      theme: state.themePref || 'system',
      openAtLogin: el('toggle-login').checked,
      autoLoadClipboard: el('toggle-clipboard').checked,
      ballVisible: el('toggle-ball').checked
    };

    el('save-error').textContent = '';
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
    if (!payload.apiKey && (!state.settings?.hasApiKey || state.clearKey)) {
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

    if (!state.settingsOpen || state.clearKey || payload.apiKey !== el('api-key').value.trim() ||
        payload.model !== (el('model').value.trim() || DEFAULT_MODEL) ||
        payload.baseUrl !== (el('base-url').value.trim() || DEFAULT_BASE_URL)) return;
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

  /* ---------- 版本与更新 ---------- */

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
  }

  function renderUpdateState(update) {
    const info = update || state.update || {
      status: 'idle',
      currentVersion: (state.meta && state.meta.version) || '0.9.1',
      hasUpdate: false
    };
    state.update = info;

    const currentVersion = info.currentVersion || (state.meta && state.meta.version) || '0.9.1';
    el('app-version').textContent = `v${currentVersion}`;

    const settingsBtn = el('btn-settings');
    const hasNew = !!info.hasUpdate && !!info.latestVersion;
    settingsBtn.classList.toggle('has-update', hasNew);
    settingsBtn.title = hasNew ? `设置（发现新版本 v${info.latestVersion}）` : '设置';

    const statusNode = el('update-status');
    const checkBtn = el('btn-check-update');
    const card = el('update-card');
    const downloadBtn = el('btn-download-update');

    let statusText = '';
    let statusKind = '';
    if (info.status === 'checking') {
      statusText = '检查中…';
    } else if (info.status === 'latest') {
      statusText = '已是最新版本';
    } else if (info.status === 'error') {
      statusText = info.error || '检查更新失败';
      statusKind = 'error';
    } else if (info.status === 'downloading') {
      const p = info.progress;
      if (p && p.phase === 'verifying') {
        statusText = '校验 SHA-256…';
      } else if (p && Number.isFinite(p.percent)) {
        statusText = `下载中 ${p.percent}%`;
      } else {
        statusText = '下载中…';
      }
      statusKind = 'accent';
    } else if (info.status === 'downloaded') {
      statusText = info.verified ? '已下载 · SHA-256 已校验' : '已下载到“下载”目录';
      statusKind = 'accent';
    } else if (hasNew) {
      statusText = info.error ? info.error : `发现新版本 v${info.latestVersion}`;
      statusKind = info.error ? 'error' : 'accent';
    }

    statusNode.textContent = statusText;
    statusNode.className = 'update-status' + (statusKind ? ` is-${statusKind}` : '');
    statusNode.title = statusText;

    const busy = info.status === 'checking' || info.status === 'downloading';
    checkBtn.disabled = busy;
    checkBtn.textContent = info.status === 'checking' ? '检查中…' : '检查更新';

    card.classList.toggle('is-hidden', !hasNew);
    if (hasNew) {
      el('update-title').textContent = `发现新版本 v${info.latestVersion}`;
      el('update-meta').textContent = info.asset && info.asset.size ? formatBytes(info.asset.size) : '';
      const notesNode = el('update-notes');
      notesNode.textContent = info.notes || '';
      notesNode.classList.toggle('is-hidden', !info.notes);

      const canDownload = !!info.asset;
      downloadBtn.classList.toggle('is-hidden', !canDownload);
      if (info.status === 'downloading') {
        downloadBtn.disabled = true;
        const p = info.progress;
        downloadBtn.textContent = p && p.phase === 'verifying'
          ? '校验中…'
          : (p && Number.isFinite(p.percent) ? `下载中 ${p.percent}%` : '下载中…');
      } else if (info.status === 'downloaded') {
        downloadBtn.disabled = false;
        downloadBtn.textContent = '打开所在文件夹';
      } else {
        downloadBtn.disabled = false;
        downloadBtn.textContent = '下载更新包';
      }
    }

    if (state.settingsOpen) syncHeight();
  }

  function onUpdate(payload) {
    if (!payload) return;
    renderUpdateState(payload);
  }

  async function checkUpdate() {
    if (!pm.checkUpdate) return;
    if (state.update && (state.update.status === 'checking' || state.update.status === 'downloading')) return;
    renderUpdateState({ ...(state.update || {}), status: 'checking', error: '' });
    try {
      const next = await pm.checkUpdate();
      if (next) renderUpdateState(next);
    } catch (error) {
      renderUpdateState({ ...(state.update || {}), status: 'error', error: (error && error.message) || '检查更新失败' });
    }
  }

  async function downloadOrRevealUpdate() {
    if (!state.update || state.update.status === 'downloading') return;
    if (state.update.status === 'downloaded') {
      if (pm.revealUpdate) await pm.revealUpdate().catch(() => {});
      return;
    }
    if (!pm.downloadUpdate) return;
    try {
      const next = await pm.downloadUpdate();
      if (next) renderUpdateState(next);
    } catch (error) {
      renderUpdateState({ ...(state.update || {}), status: 'available', progress: null, error: (error && error.message) || '下载失败' });
    }
  }

  async function openReleasePage() {
    if (pm.openReleasePage) await pm.openReleasePage().catch(() => {});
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

  return {
    bindPreferences, setAdvancedOpen, saveSettings, applySettingsToForm, renderHotkeyStatus,
    stopHotkeyCapture, onBallVisibility, onTheme, applyResolvedTheme, resolveTheme, setTestStatus,
    renderUpdateState, onUpdate
  };
};
