'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const packed = process.argv.includes('--packed');
const FULL = '请帮我定位并修复下面这个报错，使程序能够正常运行。\n\n---SUGGESTIONS---\n- 报错信息或复现步骤能否一并提供？\n- 期望的运行结果是什么？\n---TERMS---\n- 最小改动原则：遵循最小改动原则，只修改定位到的必要代码\n- 先定根因再改：先定位并说明报错的根本原因，再给出修复代码\n';

const base = path.join(ROOT, '.smoke');
fs.mkdirSync(base, { recursive: true });
const work = fs.mkdtempSync(path.join(base, packed ? 'packed-' : 'run-'));
const userData = path.join(work, 'userData');
fs.mkdirSync(userData);
let requests = [];
let checkedEdits = false;
let checkedRetry = false;

const server = http.createServer((request, response) => {
  request.setEncoding('utf8');
  let body = '';
  request.on('data', (chunk) => {
    body += chunk;
  });
  request.on('end', () => {
    let payload = {};
    try {
      payload = JSON.parse(body || '{}');
    } catch (error) {
      payload = {};
    }

    if (request.url === '/v1/chat/completions' && payload.stream === false) {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
      return;
    }

    if (request.url === '/v1/chat/completions') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      const draft = payload.messages.at(-1).content;
      requests.push(draft);
      if (draft.includes('隐去姓名') && draft.includes('Markdown')) checkedEdits = true;
      if (draft === '模拟截断') {
        if (!checkedRetry) {
          checkedRetry = true;
          response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: '部分结果' }, finish_reason: 'length' }] }) + '\n\ndata: [DONE]\n\n');
          return;
        }
      }
      const chunks = FULL.match(/[\s\S]{1,6}/g) || [];
      let index = 0;
      const timer = setInterval(() => {
        if (index >= chunks.length) {
          clearInterval(timer);
          response.write('data: [DONE]\n\n');
          response.end();
          return;
        }
        response.write('data: ' + JSON.stringify({ choices: [{ delta: { content: chunks[index] } }] }) + '\n\n');
        index += 1;
      }, 12);
      response.on('close', () => clearInterval(timer));
      return;
    }

    response.writeHead(404);
    response.end();
  });
});

server.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    apiKey: 'plain:smoke-key', model: 'smoke-model', hotkey: 'Alt+F9', theme: 'light',
    openAtLogin: false, autoLoadClipboard: false, ballVisible: true
  }));
  const root = packed ? path.join(ROOT, 'release', 'win-unpacked', 'resources', 'app.asar') : ROOT;
  const child = spawn(require('electron'), [path.join(__dirname, 'smoke-entry.js')], {
    cwd: ROOT,
    env: { ...process.env, PM_TEST_ROOT: root, PM_USER_DATA: userData, PM_SMOKE: work },
    stdio: 'inherit'
  });
  const timer = setTimeout(() => { console.error('Smoke timeout'); child.kill(); }, 60000);
  child.on('error', error => { console.error(error); process.exitCode = 1; });
  child.on('close', code => {
    clearTimeout(timer);
    server.close();
    if (code !== 0 || !checkedEdits || !checkedRetry || !fs.existsSync(path.join(work, 'passed'))) {
      console.error('smoke failed', { code, checkedEdits, checkedRetry, calls: requests.length, work });
      process.exitCode = 1;
    } else console.log('smoke passed:', work);
  });
});
