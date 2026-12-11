'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');

const DEFAULTS = Object.freeze({
  baseUrl: 'https://api.deepseek.com',
  apiKey: '',
  model: 'deepseek-flash',
  hotkey: 'Alt+P',
  theme: 'system',
  openAtLogin: false,
  autoLoadClipboard: false,
  ballVisible: true,
  panelWidth: 444,
  ballX: null,
  ballY: null
});

let cache = null;

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

async function decodeKey(value) {
  if (typeof value !== 'string') return '';
  if (value.startsWith('plain:')) return value.slice(6);
  if (!value.startsWith('enc:')) return '';
  try {
    const decrypted = await safeStorage.decryptStringAsync(Buffer.from(value.slice(4), 'base64'));
    return decrypted.result;
  } catch (error) {
    console.error('[PromptMaster] 无法解密 API Key：', error.message);
    return '';
  }
}

async function encodeKey(key) {
  if (!key) return '';
  try {
    if (await safeStorage.isAsyncEncryptionAvailable()) {
      const encrypted = await safeStorage.encryptStringAsync(key);
      return 'enc:' + encrypted.toString('base64');
    }
  } catch (error) {
    console.error('[PromptMaster] 无法加密 API Key：', error.message);
  }
  return 'plain:' + key;
}

async function load() {
  if (cache) return { ...cache };

  let stored = {};
  try {
    stored = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
  } catch (error) {
    stored = {};
  }

  cache = {
    baseUrl: typeof stored.baseUrl === 'string' && stored.baseUrl.trim() ? stored.baseUrl : DEFAULTS.baseUrl,
    apiKey: await decodeKey(stored.apiKey),
    model: typeof stored.model === 'string' && stored.model.trim() ? stored.model : DEFAULTS.model,
    hotkey: typeof stored.hotkey === 'string' && stored.hotkey ? stored.hotkey : DEFAULTS.hotkey,
    theme: ['system', 'light', 'dark'].includes(stored.theme) ? stored.theme : DEFAULTS.theme,
    openAtLogin: typeof stored.openAtLogin === 'boolean' ? stored.openAtLogin : DEFAULTS.openAtLogin,
    autoLoadClipboard: typeof stored.autoLoadClipboard === 'boolean'
      ? stored.autoLoadClipboard
      : DEFAULTS.autoLoadClipboard,
    ballVisible: typeof stored.ballVisible === 'boolean' ? stored.ballVisible : DEFAULTS.ballVisible,
    panelWidth: Number.isFinite(stored.panelWidth)
      ? Math.round(Math.min(960, Math.max(340, stored.panelWidth)))
      : DEFAULTS.panelWidth,
    ballX: Number.isFinite(stored.ballX) ? stored.ballX : null,
    ballY: Number.isFinite(stored.ballY) ? stored.ballY : null
  };
  return { ...cache };
}

async function save(next) {
  const merged = { ...(await load()), ...next };
  const file = settingsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({ ...merged, apiKey: await encodeKey(merged.apiKey) }, null, 2),
    'utf8'
  );
  cache = merged;
  return { ...merged };
}

module.exports = { load, save };
