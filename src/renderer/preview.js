'use strict';

window.createMockBridge = function (defaultSettings) {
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
      apiKey: '',
      model: 'demo-model'
    };
    let saved = { ...defaults, hasApiKey: true };
    let timer = null;
    let activeToken = null;
    const demo = '请帮我定位并修复下面这个报错，使程序能够正常运行。\n\n---SUGGESTIONS---\n- 报错信息或复现步骤能否一并提供？\n- 期望的运行结果是什么？\n';
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    const personal = { custom: [], favorites: [], recent: [] };
    let updateState = {
      status: 'idle',
      currentVersion: window.PMPreviewVersion,
      latestVersion: null,
      hasUpdate: false,
      releaseUrl: 'https://github.com/wyz0903/PromptMaster/releases',
      notes: '',
      asset: null,
      hasChecksum: false,
      progress: null,
      downloadedPath: '',
      verified: false,
      error: ''
    };
    const bridge = {
      meta: async () => ({ hotkeyOk: true, resolvedTheme: 'light', systemTheme: 'light', version: window.PMPreviewVersion, update: { ...updateState } }),
      loadLibrary: async () => window.PMPreviewItems || [],
      readForSummon: async () => '',
      personal: async action => {
        if (action?.type === 'save') {
          const id = action.id || crypto.randomUUID();
          personal.custom = [{ ...action, id, hint: action.insert }, ...personal.custom.filter(i => i.id !== id)];
        }
        if (action?.type === 'delete') personal.custom = personal.custom.filter(i => i.id !== action.id);
        if (action?.type === 'favorite') personal.favorites = personal.favorites.includes(action.id)
          ? personal.favorites.filter(id => id !== action.id) : [action.id, ...personal.favorites];
        if (action?.type === 'used') personal.recent = [...new Set([...action.ids, ...personal.recent])];
        return structuredClone(personal);
      },
      loadSettings: async () => ({ ...saved }),
      saveSettings: async (payload) => {
        saved = { ...saved, ...(payload || {}) };
        saved.hasApiKey = !payload.clearKey; saved.apiKey = '';
        return { ok: true, settings: { ...saved } };
      },
      checkHotkey: async () => ({ ok: true, status: '可用' }),
      testConnection: async (payload) => {
        await delay(450);
        if (!payload || !payload.baseUrl || (!payload.apiKey && !saved.hasApiKey) || !payload.model) {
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
      getUpdateState: async () => ({ ...updateState }),
      checkUpdate: async () => {
        await delay(300);
        updateState = { ...updateState, status: 'latest', latestVersion: window.PMPreviewVersion, hasUpdate: false, error: '' };
        emit('update:changed', { ...updateState });
        return { ...updateState };
      },
      downloadUpdate: async () => ({ ...updateState }),
      openReleasePage: async () => ({ ok: true }),
      revealUpdate: async () => ({ ok: true }),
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
      onTheme: subscribe('app:theme'),
      onUpdate: subscribe('update:changed')
    };

    window.__pmMock = {
      summon: (clipboardText = '') => emit('app:summon', { clipboardText }),
      settings: () => emit('app:nav', { view: 'settings' }),
      mode: (mode) => emit('app:mode', { mode })
    };

    return bridge;
  };
