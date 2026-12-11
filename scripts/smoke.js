'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 4199;
const FULL = '请帮我定位并修复下面这个报错，使程序能够正常运行。\n\n---SUGGESTIONS---\n- 报错信息或复现步骤能否一并提供？\n- 期望的运行结果是什么？\n---TERMS---\n- 最小改动原则：遵循最小改动原则，只修改定位到的必要代码\n- 先定根因再改：先定位并说明报错的根本原因，再给出修复代码\n';

const WORK = path.join(ROOT, '.smoke');
const USER_DATA = path.join(WORK, 'userData');
const SHOT = path.join(WORK, 'app.png');
const BALL_SHOT = path.join(WORK, 'ball.png');

fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(USER_DATA, { recursive: true });
fs.writeFileSync(
  path.join(USER_DATA, 'settings.json'),
  JSON.stringify({
    baseUrl: `http://127.0.0.1:${PORT}/v1`,
    apiKey: 'plain:smoke-key',
    model: 'smoke-model',
    hotkey: 'Alt+F9',
    theme: 'light',
    openAtLogin: false,
    autoLoadClipboard: false,
    ballVisible: true
  }, null, 2),
  'utf8'
);

const server = http.createServer((request, response) => {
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
      }, 28);
      response.on('close', () => clearInterval(timer));
      return;
    }

    response.writeHead(404);
    response.end();
  });
});

server.listen(PORT, '127.0.0.1', () => {
  const packaged = process.env.PM_SMOKE_EXE;
  const executable = packaged ? path.resolve(ROOT, packaged) : require('electron');
  const args = packaged ? [] : ['.'];
  const child = spawn(executable, args, {
    cwd: ROOT,
    env: {
      ...process.env,
      PM_USER_DATA: USER_DATA,
      PM_SMOKE: SHOT,
      PM_SMOKE_BALL: BALL_SHOT,
      PM_SMOKE_ACTION: 'optimize',
      PM_SMOKE_DELAY: '3200'
    },
    stdio: 'inherit'
  });

  child.on('exit', (code) => {
    server.close();
    if (!fs.existsSync(SHOT)) {
      console.error('smoke failed: screenshot missing, exit code', code);
      process.exitCode = 1;
      return;
    }
    console.log('smoke screenshot:', SHOT);
  });
});
