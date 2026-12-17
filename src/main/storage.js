'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function jsonFile(file) {
  let pending = Promise.resolve();
  return {
    serial(task) {
      const result = pending.then(task);
      pending = result.catch(() => {});
      return result;
    },
    async read() {
      try {
        const value = JSON.parse(await fs.readFile(file, 'utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('格式错误');
        return value;
      } catch (e) {
        if (e.code === 'ENOENT') return {};
        throw new Error(path.basename(file) + ' 读取失败，已保留原文件。');
      }
    },
    async write(value) {
      const temp = file + '.' + randomUUID() + '.tmp';
      await fs.mkdir(path.dirname(file), { recursive: true });
      try {
        await fs.writeFile(temp, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600, flush: true });
        await fs.rename(temp, file);
      } finally {
        await fs.unlink(temp).catch(() => {});
      }
    }
  };
}

module.exports = { jsonFile };
