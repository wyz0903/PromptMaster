'use strict';

const { settingsReady, optimizeDraft } = require('./api');
const settingsStore = require('./settings');

module.exports = function registerRequests(handle) {
  let active = null;
  handle('opt:start', async (event, message) => {
    const token = message && message.token;
    const draft = message && message.draft;
    if (typeof token !== 'string' || !token || typeof draft !== 'string') return { ok: false, error: '内部错误：缺少请求标识' };

    const settings = await settingsStore.load();
    const missing = settingsReady(settings);
    if (missing.length) return { ok: false, error: `请先在设置里填写：${missing.join('、')}` };
    if (!String(draft || '').trim()) return { ok: false, error: '草稿是空的' };

    active?.controller.abort();

    const controller = new AbortController();
    let idleTimer = null;
    let timedOut = false;
    const armIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 120000);
    };
    armIdle();

    active = { token, controller };
    const sender = event.sender;
    const isCurrent = () => active && active.token === token;

    optimizeDraft({
      draft,
      settings,
      signal: controller.signal,
      onActivity: armIdle,
      onDelta: (text) => {
        if (isCurrent() && !sender.isDestroyed()) sender.send('opt:delta', { token, text });
      }
    })
      .then((full) => {
        if (isCurrent() && !sender.isDestroyed()) sender.send('opt:done', { token, text: full });
      })
      .catch((error) => {
        if (!isCurrent() || sender.isDestroyed()) return;
        if (timedOut) {
          sender.send('opt:error', { token, message: '等待接口响应超时' });
        } else if (controller.signal.aborted) {
          sender.send('opt:aborted', { token });
        } else {
          sender.send('opt:error', { token, message: error.message || '整理失败' });
        }
      })
      .finally(() => {
        clearTimeout(idleTimer);
        if (isCurrent()) active = null;
      });

    return { ok: true };
  });

  handle('opt:abort', () => {
    active?.controller.abort();
  });
};
