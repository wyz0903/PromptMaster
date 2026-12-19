'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const asar = require('@electron/asar');
const root = path.resolve(__dirname, '..');
const release = path.join(root, 'release');
const unpacked = path.join(release, 'win-unpacked');
const archive = path.join(unpacked, 'resources', 'app.asar');
const { version, productName } = require('../package.json');
const name = productName + '-' + version + '-win-x64-setup.exe';
const installer = path.join(release, name);
const packaged = JSON.parse(asar.extractFile(archive, 'package.json'));
assert.equal(packaged.version, version);
assert.equal(packaged.main, 'src/main/main.js');
assert.equal(require('../package-lock.json').version, version);
for (const file of ['LICENSE.electron.txt', 'LICENSES.chromium.html', productName + '.exe']) {
  assert.ok(fs.statSync(path.join(unpacked, file)).size, file);
}
for (const entry of asar.listPackage(archive)) {
  const file = entry.slice(1);
  assert.match(file, /^(?:assets|src)(?:[\\/]|$)|^(?:package\.json|LICENSE)$/);
  if (file === 'package.json' || asar.statFile(archive, file).files) continue;
  assert.ok(asar.extractFile(archive, file).equals(fs.readFileSync(path.join(root, file))), file);
}
for (const file of ['src/renderer/preview.js', 'assets/icon.png', 'assets/icon.svg']) {
  assert.throws(() => asar.extractFile(archive, file));
}
for (const relative of fs.readdirSync(path.join(root, 'src'), { recursive: true })) {
  const file = path.join('src', relative);
  if (file === path.join('src', 'renderer', 'preview.js')) continue;
  if (fs.statSync(path.join(root, file)).isFile()) assert.ok(asar.statFile(archive, file).size, file);
}
for (const file of ['LICENSE', 'assets/icon.ico']) assert.ok(asar.statFile(archive, file).size, file);
const bytes = fs.readFileSync(installer);
assert.equal(bytes.subarray(0,2).toString(), 'MZ');
assert.ok(bytes.length > 1024 * 1024);
const sha = createHash('sha256').update(bytes).digest('hex');
fs.writeFileSync(installer + '.sha256', sha + '  ' + name + '\n');
console.log('Release checks passed.', name, bytes.length, 'bytes', sha);
