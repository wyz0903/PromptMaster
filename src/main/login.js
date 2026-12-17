'use strict';

function applyLogin(app, enabled) {
  if (!app.isPackaged || process.platform !== 'win32' || process.env.PM_SMOKE) return;
  const path = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  const options = { name: 'PromptMaster', path, args: [] };
  app.setLoginItemSettings({ ...options, openAtLogin: enabled });
  if (enabled && !app.getLoginItemSettings(options).openAtLogin) {
    throw new Error('Windows 未启用启动项，请检查系统启动设置');
  }
}

module.exports = { applyLogin };
