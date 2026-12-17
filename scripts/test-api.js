'use strict';

const http = require('node:http');
const assert = require('node:assert/strict');
const { optimizeDraft, testConnection } = require('../src/main/api');

let PORT;
const FULL = '请帮我定位并修复下面这个报错。\n---SUGGESTIONS---\n- 报错信息能否提供？\n';

let attempts = 0;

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

    if (request.url === '/stream/chat/completions') {
      assert.equal(payload.stream, true);
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const chunks = FULL.match(/[\s\S]{1,5}/g) || [];
      for (const chunk of chunks) {
        response.write('data: ' + JSON.stringify({ choices: [{ delta: { content: chunk } }] }) + '\n\n');
      }
      response.write('data: [DONE]\n\n');
      response.end();
      return;
    }

    if (request.url === '/error/chat/completions') {
      response.writeHead(401, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'invalid api key' } }));
      return;
    }

    if (request.url === '/retry/chat/completions') {
      attempts += 1;
      if (Object.prototype.hasOwnProperty.call(payload, 'temperature')) {
        response.writeHead(400, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'Unsupported parameter: temperature' } }));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('data: ' + JSON.stringify({ choices: [{ delta: { content: FULL } }] }) + '\n\n');
      response.write('data: [DONE]\n\n');
      response.end();
      return;
    }

    if (request.url === '/plain/chat/completions') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
      return;
    }

    response.writeHead(404);
    response.end();
  });
});

function settingsFor(route) {
  return {
    baseUrl: `http://127.0.0.1:${PORT}/${route}`,
    apiKey: 'test-key',
    model: 'test-model'
  };
}

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  PORT = server.address().port;

  const deltas = [];
  const full = await optimizeDraft({
    draft: '修一下这个报错',
    settings: settingsFor('stream'),
    onDelta: (text) => deltas.push(text)
  });
  assert.equal(full, FULL);
  assert.equal(deltas.join(''), full);

  await assert.rejects(
    () => optimizeDraft({ draft: '修一下', settings: settingsFor('error'), onDelta: () => {} }),
    /invalid api key/
  );

  const retryFull = await optimizeDraft({
    draft: '修一下',
    settings: settingsFor('retry'),
    onDelta: () => {}
  });
  assert.equal(retryFull, FULL);
  assert.equal(attempts, 2);

  const reply = await testConnection({ settings: settingsFor('plain') });
  assert.equal(reply, 'ok');

  console.log('api tests passed');
  server.close();
}

main().catch((error) => {
  console.error('api tests failed:', error);
  server.close();
  process.exitCode = 1;
});
