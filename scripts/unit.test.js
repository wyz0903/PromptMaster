'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { getLibrary } = require('../src/library');
const { markers, splitResponse, diff } = require('../src/renderer/text');
const { createStore, publicSettings, endpoint } = require('../src/main/settings');
const { createCollection } = require('../src/main/collection');
const { optimizeDraft } = require('../src/main/api');
const { applyLogin } = require('../src/main/login');
const {
  parseSemver,
  compareSemver,
  isNewerVersion,
  parseSha256Sums,
  parseReleasePayload,
  checkForUpdates,
  downloadUpdate
} = require('../src/main/updater');

async function temp(t) {
  const root = path.resolve(__dirname, '../.smoke');
  await fs.mkdir(root, { recursive: true });
  const folder = await fs.mkdtemp(path.join(root, 'unit-'));
  t.after(async () => {
    assert.equal(path.dirname(folder), root);
    await fs.rm(folder, { recursive: true, force: true });
  });
  return path.join(folder, 'store.json');
}
const storage = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async key => Buffer.from('test:' + key),
  decryptStringAsync: async buf => ({ result: buf.toString().slice(5) })
};
const settings = { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'demo' };
const frame = (content, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason }] }) + '\r\n\r\n';
const done = 'data: [DONE]\r\n\r\n';
function mock(t, value, inspect = () => {}) {
  t.mock.method(globalThis, 'fetch', async (url, p) => {
    inspect(JSON.parse(p.body));
    return new Response(value, { headers: { 'content-type': 'text/event-stream' } });
  });
}
function ask(extra = {}) {
  return optimizeDraft({ settings, draft: '写一篇文章', onDelta() {}, ...extra });
}

test('library has unique IDs, reusable wording and complete metadata', () => {
  const all = getLibrary().flatMap(d => d.groups.flatMap(g => g.items));
  assert.ok(all.length >= 220);
  for (const key of ['id', 'label', 'insert']) assert.equal(new Set(all.map(i => i[key])).size, all.length);
  for (const i of all) {
    assert.ok(i.hint && i.insert && i.tags.length && i.label.length <= 10 && ['term','block'].includes(i.type), i.label);
    assert.ok(i.insert.split('\n').length <= 5);
    assert.doesNotMatch(JSON.stringify(i), /[A-Z]:\\|sk-[a-z0-9]{15}|@\w+\.|https?:\/\//i);
  }
});

test('custom terms, edits, favorites, recent deduplication and removal survive restart', async t => {
  const file = await temp(t);
  const update = createCollection(file);
  const item = { type: 'save', label: '我的格式', insert: '保留所有标题' };
  const { custom: [{id}] } = await update(item);
  await assert.rejects(update(item), /重名/);
  await update({ ...item, id, insert: '更新内容' });
  const builtin = getLibrary()[0].groups[0].items[0].id;
  await Promise.all([update({ type: 'favorite', id }), update({ type: 'used', ids: [builtin,id,id] })]);
  const data = await createCollection(file)();
  assert.equal(data.custom[0].insert, '更新内容');
  assert.deepEqual(data.recent, [id, builtin]);
  assert.deepEqual(data.favorites, [id]);
  assert.deepEqual(await update({ type: 'delete', id }), { favorites: [], custom: [], recent: [builtin] });
  await assert.rejects(update({ type: 'delete', id: builtin }));
});

test('save queue, legacy key migration, redacted settings and origin binding', async t => {
  const file = await temp(t);
  await fs.writeFile(file, JSON.stringify({ apiKey: 'plain:legacy', hotkey: 'Alt+K', ballX: 22 }));
  const s = createStore(file, storage);
  const old = await s.load();
  assert.equal(old.apiKey, 'legacy');
  assert.equal('apiKey' in publicSettings(old), false);
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /plain:|legacy/);
  await Promise.all([s.save({ theme: 'dark' }), s.save({ ballX: 41 }), s.save({ mode: 'deep' })]);
  const latest = await createStore(file, storage).load();
  assert.deepEqual([latest.ballX, latest.theme, latest.mode, latest.hotkey, latest.apiKey], [41,'dark','deep','Alt+K','legacy']);
  await assert.rejects(s.save({ baseUrl: 'https://example.com' }), /重新填写/);
  await s.save({ baseUrl: 'https://example.com', apiKey: 'new' });
  assert.equal((await s.save({clearKey:true})).apiKey, '');
});

test('failed encryption never writes new plaintext, failed decryption preserves ciphertext', async t => {
  const file = await temp(t);
  const s = createStore(file, { isAsyncEncryptionAvailable: async () => false });
  await assert.rejects(s.save({ apiKey: 'private-key' }), /系统加密/);
  await s.save({ apiKey: 'private-key', sessionOnly: true });
  await s.save({ ballX: 99 });
  assert.equal((await s.load()).apiKey, 'private-key');
  assert.doesNotMatch(await fs.readFile(file,'utf8'), /private-key|plain:/);
  const fresh = createStore(file, storage);
  assert.equal((await fresh.load()).apiKey, '');
  await fresh.save({apiKey:'old'});
  const failed = createStore(file, { decryptStringAsync: async () => {throw Error();} });
  assert.ok((await failed.load()).keyWarning);
  await failed.save({ ballX: 42 });
  assert.equal((await createStore(file,storage).load()).apiKey, 'old');
});

test('damaged settings are preserved on unrelated writes', async t => {
  const file = await temp(t);
  await fs.writeFile(file, '{bad');
  const s = createStore(file, storage);
  assert.ok((await s.load()).keyWarning);
  await assert.rejects(s.save({ballX:10}));
  assert.equal(await fs.readFile(file, 'utf8'), '{bad');
});

test('normalization rejects invalid endpoints', () => {
  for (const url of ['http://example.org', 'file:///test', 'https://a:b@example.org', 'https://example.org?key=x']) {
    assert.throws(() => endpoint(url));
  }
  assert.equal(endpoint('http://127.0.0.1:8080/v1'), 'http://127.0.0.1:8080');
});

test('only stand-alone markers are split, incomplete previews restore on completion', () => {
  const pair = markers();
  for (const text of ['保留结尾 --', '第一行\n---', '将 ---TERMS--- 原样输出', '---SUGG']) {
    assert.equal(splitResponse(text, pair, true)[0], text);
  }
  assert.equal(splitResponse('你好\n---SU', pair, false)[0], '你好');
  const draft = '示例\n---TERMS---';
  const safe = markers(draft);
  const response = [draft, safe[0], '- 受众？', safe[1], '- 示例：加一个例子'].join('\r\n');
  assert.deepEqual(splitResponse(response, safe, true), [draft, '- 受众？', '- 示例：加一个例子']);
});

test('diff restores both texts exactly, including long inputs and emoji', () => {
  for (const [a,b] of [['',''],['删掉',''],['','新增'],['规则1\n🧩','规则2\n🎵'],['同文','同文'],['甲'.repeat(5000),'乙'.repeat(5000)]]) {
    const parts = diff(a,b);
    assert.equal(parts.filter(p => p.kind!=='ins').map(p=>p.text).join(''),a);
    assert.equal(parts.filter(p => p.kind!=='del').map(p=>p.text).join(''),b);
  }
});

test('large final paragraphs preserve whole lines without rescanning the tail', () => {
  const before = '旧稿\n保留这行 📚\n' + '甲'.repeat(32000);
  const after = '改稿\n保留这行 📚\n' + '乙'.repeat(32000);
  const start = performance.now();
  const parts = diff(before, after);
  assert.ok(performance.now() - start < 1000, 'diff blocked the renderer for over a second');
  assert.ok(parts.some(p => p.kind === 'span' && p.text.includes('保留这行 📚')));
  assert.equal(parts.filter(p => p.kind !== 'del').map(p => p.text).join(''), after);
  assert.equal(parts.filter(p => p.kind !== 'ins').map(p => p.text).join(''), before);
});

for (const [label, body, pattern] of [
  ['missing terminator', frame('部分'), /提前结束/],
  ['damaged frame', frame('起')+'data: {x\n\n'+frame('终')+done, /损坏/],
  ['truncated response', frame('部分','length')+done, /截断/],
  ['server error', 'data: {"error":{"message":"故障"}}\n', /故障/]
]) {
  test(label, async t => { mock(t,body); await assert.rejects(ask(), pattern); });
}
test('accepts stop without DONE and handles UTF-8 fragmentation', async t => {
  const bytes = Buffer.from(frame('准确拼接😀','stop'));
  const stream = new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(Uint8Array.of(b)); c.close(); } });
  mock(t, stream);
  assert.equal(await ask(), '准确拼接😀');
});
test('DeepSeek modes and third-party payload isolation', async t => {
  const calls = [];
  mock(t,frame('ok')+done, b => calls.push(b));
  for (const extra of [{mode:'fast'}, {mode:'deep'}, {baseUrl:'https://example.org'}]) {
    await ask({settings:{...settings,...extra},draft:'测试 ---TERMS---'});
  }
  assert.equal(calls[0].thinking.type,'disabled');
  assert.equal(calls[1].thinking.type,'enabled');
  assert.ok(!('temperature' in calls[1]));
  assert.ok(!('thinking' in calls[2]));
  assert.match(calls[0].messages[0].content,/---TERMS1---/);
});

test('Windows login registration targets portable executable and verifies result', {skip:process.platform!=='win32'}, () => {
  const before = process.env.PORTABLE_EXECUTABLE_FILE;
  try {
    const file = 'C:/App Folder/App.exe';
    process.env.PORTABLE_EXECUTABLE_FILE = file;
    let saved;
    const app = { isPackaged:true, setLoginItemSettings(v){saved=v;}, getLoginItemSettings(){return saved;} };
    applyLogin(app,true);
    assert.equal(saved.path,file);
    applyLogin(app,false);
    assert.equal(saved.openAtLogin,false);
    app.getLoginItemSettings=()=>({openAtLogin:false});
    assert.throws(()=>applyLogin(app,true));
  } finally {
    if (before===undefined) delete process.env.PORTABLE_EXECUTABLE_FILE;
    else process.env.PORTABLE_EXECUTABLE_FILE=before;
  }
});

test('SemVer parsing and comparison handles releases, prereleases and invalid strings', () => {
  assert.equal(compareSemver('0.9.1', '0.9.0'), 1);
  assert.equal(compareSemver('v0.10.0', 'v0.9.9'), 1);
  assert.equal(compareSemver('1.0.0', 'v1.0.0+build.5'), 0);
  assert.equal(compareSemver('1.0.0-beta.2', '1.0.0-beta.10'), -1);
  assert.equal(compareSemver('1.0.0-rc.1', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0', '1.0.0-alpha'), 1);
  assert.equal(isNewerVersion('v0.9.2', '0.9.1'), true);
  assert.equal(isNewerVersion('0.9.1', '0.9.1'), false);
  assert.equal(isNewerVersion('0.9.0', '0.9.1'), false);
  assert.equal(parseSemver('latest'), null);
  assert.equal(compareSemver('invalid', '0.9.1'), null);
  assert.equal(isNewerVersion('invalid', '0.9.1'), false);
});

test('SHA256SUMS parser matches target filename and ignores unrelated files', () => {
  const hashA = 'a'.repeat(64);
  const hashB = 'b'.repeat(64);
  const sums = [
    `${hashA}  release/PromptMaster-0.9.2.exe`,
    `${hashB} *other.zip`
  ].join('\r\n');
  assert.equal(parseSha256Sums(sums, 'PromptMaster-0.9.2.exe'), hashA);
  assert.equal(parseSha256Sums(sums, 'other.zip'), hashB);
  assert.equal(parseSha256Sums(sums, 'missing.exe'), null);
  assert.equal(parseSha256Sums(hashA + '\n', 'PromptMaster-0.9.2.exe'), hashA);
});

test('release payload parsing extracts exe asset, checksum file and safe URLs', () => {
  const parsed = parseReleasePayload({
    tag_name: 'v0.9.2',
    html_url: 'https://github.com/wyz0903/PromptMaster/releases/tag/v0.9.2',
    body: '## Highlights\n- Added **in-app updates** and [docs](https://example.com)',
    assets: [
      {
        name: 'PromptMaster-0.9.2.exe',
        size: 102400,
        browser_download_url: 'https://github.com/wyz0903/PromptMaster/releases/download/v0.9.2/PromptMaster-0.9.2.exe'
      },
      {
        name: 'SHA256SUMS.txt',
        size: 90,
        browser_download_url: 'https://github.com/wyz0903/PromptMaster/releases/download/v0.9.2/SHA256SUMS.txt'
      },
      {
        name: 'untrusted.exe',
        size: 10,
        browser_download_url: 'http://evil.example/untrusted.exe'
      }
    ]
  }, '0.9.1');

  assert.equal(parsed.ok, true);
  assert.equal(parsed.hasUpdate, true);
  assert.equal(parsed.latestVersion, '0.9.2');
  assert.equal(parsed.asset.name, 'PromptMaster-0.9.2.exe');
  assert.equal(parsed.checksumAsset.name, 'SHA256SUMS.txt');
  assert.match(parsed.notes, /Added in-app updates and docs/);

  const setupParsed = parseReleasePayload({
    tag_name: 'v0.10.0',
    html_url: 'https://github.com/wyz0903/PromptMaster/releases/tag/v0.10.0',
    assets: [
      {
        name: 'PromptMaster-0.10.0.exe',
        size: 102400,
        browser_download_url: 'https://github.com/wyz0903/PromptMaster/releases/download/v0.10.0/PromptMaster-0.10.0.exe'
      },
      {
        name: 'PromptMaster-0.10.0-win-x64-setup.exe',
        size: 102400,
        browser_download_url: 'https://github.com/wyz0903/PromptMaster/releases/download/v0.10.0/PromptMaster-0.10.0-win-x64-setup.exe'
      }
    ]
  }, '0.9.1');
  assert.equal(setupParsed.asset.name, 'PromptMaster-0.10.0-win-x64-setup.exe');

  const fallback = parseReleasePayload({
    tag_name: 'v0.9.1',
    html_url: 'http://evil.example/phish',
    assets: []
  }, '0.9.1');
  assert.equal(fallback.ok, true);
  assert.equal(fallback.hasUpdate, false);
  assert.equal(fallback.releaseUrl, 'https://github.com/wyz0903/PromptMaster/releases');
});

test('checkForUpdates sends User-Agent and handles success, offline and timeout cleanly', async () => {
  let seenHeaders;
  const okResult = await checkForUpdates({
    currentVersion: '0.9.1',
    fetchImpl: async (_url, opts) => {
      seenHeaders = opts.headers;
      return new Response(JSON.stringify({
        tag_name: 'v0.9.2',
        html_url: 'https://github.com/wyz0903/PromptMaster/releases/tag/v0.9.2',
        body: 'Bug fixes',
        assets: []
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.equal(seenHeaders['User-Agent'], 'PromptMaster/0.9.1');
  assert.equal(okResult.ok, true);
  assert.equal(okResult.hasUpdate, true);
  assert.equal(okResult.latestVersion, '0.9.2');

  const offline = await checkForUpdates({
    currentVersion: '0.9.1',
    fetchImpl: async () => { throw new TypeError('fetch failed'); }
  });
  assert.equal(offline.ok, false);
  assert.match(offline.error, /网络/);

  const notFound = await checkForUpdates({
    currentVersion: '0.9.1',
    fetchImpl: async () => new Response('', { status: 404 })
  });
  assert.equal(notFound.ok, false);
  assert.equal(notFound.code, 'no-release');
});

test('downloadUpdate writes exe and enforces SHA256SUMS verification', async (t) => {
  const { createHash } = require('node:crypto');
  const dir = path.dirname(await temp(t));
  const payload = Buffer.from('MZ-mock-portable-binary-content');
  const expectedSha = createHash('sha256').update(payload).digest('hex');
  const asset = {
    name: 'PromptMaster-0.9.2.exe',
    size: payload.length,
    url: 'https://github.com/wyz0903/PromptMaster/releases/download/v0.9.2/PromptMaster-0.9.2.exe'
  };
  const checksumAsset = {
    name: 'SHA256SUMS.txt',
    url: 'https://github.com/wyz0903/PromptMaster/releases/download/v0.9.2/SHA256SUMS.txt'
  };

  const progressEvents = [];
  const ok = await downloadUpdate({
    asset,
    checksumAsset,
    currentVersion: '0.9.1',
    downloadDir: dir,
    onProgress: (p) => progressEvents.push(p),
    fetchImpl: async (url) => {
      if (url === checksumAsset.url) return new Response(`${expectedSha}  PromptMaster-0.9.2.exe\n`, { status: 200 });
      return new Response(payload, { status: 200, headers: { 'content-length': String(payload.length) } });
    }
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.verified, true);
  assert.equal(ok.sha256, expectedSha);
  assert.ok(progressEvents.length > 0);
  assert.deepEqual(await fs.readFile(ok.filePath), payload);

  const fetchImpl = async url => url === asset.url ? new Response(payload) : new Response('missing filename');
  const download = overrides => downloadUpdate({ asset, downloadDir: dir, currentVersion: '0.9.1', fetchImpl, ...overrides });
  assert.equal((await download({})).ok, false);
  assert.equal((await download({ checksumAsset })).ok, false);
  assert.equal((await download({ asset: { ...asset, sha256: expectedSha, size: payload.length - 1 } })).ok, false);
  assert.equal((await download({ asset: { ...asset, sha256: expectedSha, name: '../test.exe' } })).ok, false);
  assert.equal((await download({ asset: { ...asset, sha256: expectedSha } })).verified, true);
  assert.deepEqual(await fs.readFile(ok.filePath), payload);
  assert.equal((await fs.readdir(dir)).some(name => name.includes('.part.')), false);

  const badDir = path.join(dir, 'bad');
  const bad = await downloadUpdate({
    asset,
    checksumAsset,
    currentVersion: '0.9.1',
    downloadDir: badDir,
    fetchImpl: async (url) => {
      if (url === checksumAsset.url) return new Response(`${'0'.repeat(64)}  PromptMaster-0.9.2.exe\n`, { status: 200 });
      return new Response(payload, { status: 200 });
    }
  });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /SHA-256/);
  assert.deepEqual(await fs.readdir(badDir), []);
});

test('distant edits retain unchanged lines and complete Unicode code points', () => {
  const source = Array.from({length: 240}, (_, n) => '行 ' + n + ' 🚀 code\n').join('');
  const result = source.replace('行 2 ', '行 二 ').replace('行 234 ', '行 二三四 ');
  const pieces = diff(source, result);
  assert.ok(pieces.filter(x => x.kind === 'span').some(x => x.text.includes('行 180 🚀')));
  for (const [a, b] of [[source, result], ['A😀Z', 'A😁Z'], ['😀', '🌀'], ['前一行\nx', '后一行\nx']]) {
    const parts = diff(a, b);
    for (const p of parts) assert.equal(p.text.isWellFormed(), true);
    assert.equal(parts.filter(x => x.kind !== 'ins').map(x => x.text).join(''), a);
    assert.equal(parts.filter(x => x.kind !== 'del').map(x => x.text).join(''), b);
  }
});

test('cancelling during settings load prevents sending a request', async t => {
  const sender = new (require('node:events').EventEmitter)();
  const handlers = {}, events = [];
  sender.isDestroyed = () => false;
  sender.send = (channel, data) => events.push([channel, data.token]);
  require('../src/main/requests')((channel, cb) => { handlers[channel] = cb; });
  const { promise, resolve } = Promise.withResolvers();
  t.mock.method(require('../src/main/settings'), 'load', () => promise);
  const optimize = t.mock.method(require('../src/main/api'), 'optimizeDraft', async () => 'unexpected');
  await handlers['opt:start']({ sender }, { token: 'a', draft: 'cancel' });
  handlers['opt:abort']();
  resolve(settings);
  await new Promise(setImmediate);
  assert.equal(optimize.mock.callCount(), 0);
  assert.deepEqual(events, [['opt:aborted', 'a']]);
  assert.equal(sender.listenerCount('destroyed'), 0);
});

test('stream batching delivers the first chunk immediately and the complete tail on interruption', async t => {
  const sender = new (require('node:events').EventEmitter)();
  const handlers = {}, events = [];
  sender.isDestroyed = () => false;
  sender.send = (channel, data) => events.push([channel, data.text]);
  require('../src/main/requests')((channel, cb) => { handlers[channel] = cb; });
  t.mock.method(require('../src/main/settings'), 'load', async () => settings);
  t.mock.method(require('../src/main/api'), 'optimizeDraft', async ({ onDelta }) => {
    onDelta('开始');
    assert.equal(events.length, 1);
    for (let i = 0; i < 100; i++) onDelta('尾');
    throw new Error('截断');
  });
  await handlers['opt:start']({ sender }, { token: 'a', draft: 'batch' });
  await new Promise(setImmediate);
  assert.deepEqual(events, [['opt:delta', '开始'], ['opt:delta', '尾'.repeat(100)], ['opt:error', undefined]]);
  assert.equal(sender.listenerCount('destroyed'), 0);
});
