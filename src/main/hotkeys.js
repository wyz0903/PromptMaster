'use strict';

const { globalShortcut } = require('electron');

function createHotkeys(togglePanel) {
  let currentHotkey = '';

  const COMMON_CTRL_KEYS = new Set([
    'C', 'V', 'X', 'A', 'Z', 'Y', 'S', 'W', 'F', 'P', 'N', 'T', 'R', 'O',
    'Tab', 'Backspace', 'Delete', 'Enter', 'Space'
  ]);
  const COMMON_ALT_KEYS = new Set(['F4', 'Tab', 'Space']);

  function validateHotkeyCombo(accelerator) {
    const raw = String(accelerator || '').trim();
    if (!raw) return { ok: false, error: '快捷键不能为空' };

    const parts = raw.split('+').filter(Boolean);
    if (parts.length < 2) return { ok: false, error: '至少需要一个修饰键加一个主键' };

    const key = parts[parts.length - 1];
    const mods = parts.slice(0, -1);

    if (mods.includes('Meta')) {
      return { ok: false, error: 'Win 键组合通常被系统保留，建议改用 Alt+字母' };
    }
    if (mods.length === 1 && mods[0] === 'Shift') {
      return { ok: false, error: '不能仅用 Shift 搭配按键，会影响正常打字' };
    }
    if (mods.length === 1 && mods[0] === 'Control' && COMMON_CTRL_KEYS.has(key)) {
      return { ok: false, error: '会拦截系统常用快捷键，建议改用 Alt+字母' };
    }
    if (mods.length === 1 && mods[0] === 'Alt' && COMMON_ALT_KEYS.has(key)) {
      return { ok: false, error: '与 Windows 系统快捷键冲突，请换一个组合' };
    }
    return { ok: true, keyCount: parts.length };
  }

  function checkHotkeyAvailability(accelerator) {
    const valid = validateHotkeyCombo(accelerator);
    if (!valid.ok) return valid;

    if (accelerator === currentHotkey && globalShortcut.isRegistered(accelerator)) {
      return { ok: true, status: '当前正在使用' };
    }

    try {
      const ok = globalShortcut.register(accelerator, () => {});
      if (!ok) return { ok: false, error: '已被其他程序占用，请换一个组合' };
      globalShortcut.unregister(accelerator);
      return { ok: true, status: valid.keyCount === 2 ? '可用（两键快捷）' : '可用' };
    } catch (error) {
      return { ok: false, error: '快捷键格式不受支持' };
    }
  }

  function registerHotkey(accelerator) {
    globalShortcut.unregisterAll();
    if (!accelerator) {
      currentHotkey = '';
      return false;
    }
    try {
      const ok = globalShortcut.register(accelerator, () => togglePanel());
      if (ok) currentHotkey = accelerator;
      return ok;
    } catch (error) {
      console.error('[PromptMaster] 注册快捷键出错：', error);
      return false;
    }
  }


  return { registerHotkey, validateHotkeyCombo, checkHotkeyAvailability };
}

module.exports = { createHotkeys };
