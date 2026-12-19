'use strict';

const settingsStore = require('./settings');

module.exports = function registerRequests(handle) {
  let active;
  handle('opt:start', async ({ sender }, message) => {
    const { draft, token } = message || {};
    if (typeof token !== 'string' || !token || typeof draft !== 'string') return { ok: false, error: '缺少请求标识' };
    if (!draft.trim()) return { ok: false, error: '草稿是空的' };
    active?.abort();
    const request = active = new AbortController();
    const current = () => active === request && !sender.isDestroyed();
    const stop = () => request.abort();
    sender.once('destroyed', stop);
    let timedOut = false, pending = '', timer, first = true;
    const idle = setTimeout(() => { timedOut = true; stop(); }, 120000);
    const send = (channel, data) => {
      if (current()) sender.send('opt:' + channel, { token, ...data });
    };
    function flush() {
      clearTimeout(timer);
      timer = null;
      if (pending) send('delta', { text: pending });
      pending = '';
    }

    // Acknowledge immediately. Cancellation also covers a queued settings read.
    async function run() {
      try {
        const settings = await settingsStore.load();
        request.signal.throwIfAborted();
        const { settingsReady, optimizeDraft } = require('./api');
        const missing = settingsReady(settings);
        if (missing.length) throw new Error('请先在设置里填写：' + missing.join('、'));
        const text = await optimizeDraft({
          draft, settings, signal: request.signal,
          onActivity: () => idle.refresh(),
          onDelta(chunk) {
            pending += chunk;
            if (first) { first = false; flush(); }
            else timer ||= setTimeout(flush, 16);
          }
        });
        request.signal.throwIfAborted();
        send('done', { text });
      } catch (error) {
        flush();
        if (request.signal.aborted && !timedOut) send('aborted');
        else send('error', { message: timedOut ? '等待接口响应超时' : error.message || '整理失败' });
      } finally {
        clearTimeout(timer);
        clearTimeout(idle);
        sender.off('destroyed', stop);
        if (active === request) active = null;
      }
    }
    run();
    return { ok: true };
  });
  handle('opt:abort', () => active?.abort());
};
