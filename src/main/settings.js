'use strict';

const path = require('node:path');
const { jsonFile } = require('./storage');

const defaults = {
  baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', mode: 'fast',
  hotkey: 'Alt+P', theme: 'system', openAtLogin: false, autoLoadClipboard: false,
  ballVisible: true, panelWidth: 444, ballX: null, ballY: null
};

function prefs(record) {
  const next = { ...defaults };
  for (const k of Object.keys(next)) {
    const v = record[k];
    if (typeof next[k] === 'boolean' && typeof v === 'boolean') next[k] = v;
    if (typeof next[k] === 'string' && typeof v === 'string' && v.trim()) next[k] = v.trim();
    if (['ballX', 'ballY', 'panelWidth'].includes(k) && Number.isFinite(v)) next[k] = Math.round(v);
  }
  next.panelWidth = Math.min(960, Math.max(340, next.panelWidth));
  if (!['light', 'dark'].includes(next.theme)) next.theme = 'system';
  if (next.mode !== 'deep') next.mode = 'fast';
  return next;
}

function endpoint(s) {
  let url;
  try { url = new URL(s); } catch { throw new Error('请填写正确的 API 地址'); }
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('请使用 HTTPS 地址，本机可使用 HTTP。地址中不能包含认证信息、查询或片段');
  }
  return url.origin;
}

function publicSettings({ apiKey, ...rest }) {
  return { ...rest, hasApiKey: !!apiKey };
}

function createStore(file, safeStorage) {
  const db = jsonFile(file);
  let current;
  let encoded = '';
  let diskOrigin = '';
  let readFailure = '';
  async function encrypt(key) {
    try {
      if (await safeStorage.isAsyncEncryptionAvailable()) {
        return 'enc:' + (await safeStorage.encryptStringAsync(key)).toString('base64');
      }
    } catch { /* Offer session-only storage on failure. */ }
    throw new Error('系统加密不可用，可选择“仅本次”后重试');
  }
  async function init() {
    if (current) return;
    let data = {};
    try { data = await db.read(); } catch (e) { readFailure = e.message; }
    const settings = prefs(data);
    let key = '';
    let warning = readFailure;
    encoded = typeof data.apiKey === 'string' ? data.apiKey : '';
    try { diskOrigin = data.keyOrigin || endpoint(settings.baseUrl); } catch { diskOrigin = ''; }
    if (encoded) {
      try {
        if (!diskOrigin || diskOrigin !== endpoint(settings.baseUrl)) throw new Error();
        if (encoded.startsWith('plain:')) {
          key = encoded.slice(6);
          try {
            const next = await encrypt(key);
            await db.write({ ...settings, apiKey: next, keyOrigin: diskOrigin });
            encoded = next;
          } catch { warning = '旧密钥仍为明文，请更换或清除'; }
        } else {
          if (!encoded.startsWith('enc:')) throw new Error();
          key = (await safeStorage.decryptStringAsync(Buffer.from(encoded.slice(4), 'base64'))).result;
        }
      } catch { warning = '原密钥不可用，已保留，可更换或清除'; }
    }
    current = { ...settings, apiKey: key, keyWarning: warning, sessionOnly: false, hasStoredKey: !!encoded };
  }
  return {
    load: () => db.serial(async () => { await init(); return { ...current }; }),
    save: (patch) => db.serial(async () => {
      await init();
      if (readFailure) throw new Error(readFailure);
      const next = prefs({ ...current, ...patch });
      let { apiKey, keyWarning, sessionOnly } = current;
      let nextEncoded = encoded;
      let nextOrigin = diskOrigin;
      if (patch.clearKey) {
        apiKey = nextEncoded = nextOrigin = keyWarning = '';
        sessionOnly = false;
      } else if (patch.apiKey) {
        apiKey = patch.apiKey.trim();
        if (!apiKey) throw new Error('密钥不能为空');
        nextOrigin = endpoint(next.baseUrl);
        sessionOnly = !!patch.sessionOnly;
        nextEncoded = sessionOnly ? '' : await encrypt(apiKey);
        keyWarning = '';
      } else if (next.baseUrl !== current.baseUrl && (apiKey || encoded) &&
                 endpoint(next.baseUrl) !== (diskOrigin || endpoint(current.baseUrl))) {
        throw new Error('更换服务地址后请重新填写 API Key');
      }
      if (nextEncoded.startsWith('plain:')) {
        throw new Error('旧密钥无法加密，请重新输入并选择仅本次，或清除密钥');
      }
      await db.write({ ...next, apiKey: nextEncoded, keyOrigin: nextOrigin });
      encoded = nextEncoded;
      diskOrigin = nextOrigin;
      current = { ...next, apiKey, sessionOnly, keyWarning, hasStoredKey: !!encoded };
      return { ...current };
    })
  };
}

let store;
function instance() {
  const { app, safeStorage } = require('electron');
  return store ||= createStore(path.join(app.getPath('userData'), 'settings.json'), safeStorage);
}
module.exports = { createStore, publicSettings, endpoint, load: () => instance().load(), save: p => instance().save(p) };
