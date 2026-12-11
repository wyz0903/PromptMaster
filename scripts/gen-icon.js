'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const OUT_DIR = path.join(__dirname, '..', 'assets');
const PNG_PATH = path.join(OUT_DIR, 'icon.png');
const ICO_PATH = path.join(OUT_DIR, 'icon.ico');
const SIZES = [16, 20, 24, 32, 48, 64, 128, 256];

function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);

  const dirSize = 6 + entries.length * 16;
  let offset = dirSize;
  const dirs = [];
  const payloads = [];

  for (const { size, png } of entries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirs.push(entry);
    payloads.push(png);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirs, ...payloads]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-icon-'));

try {
  const entries = SIZES.map((size) => {
    const target = size === 256 ? PNG_PATH : path.join(tempDir, `icon-${size}.png`);
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(__dirname, 'draw-icon.ps1'),
        '-Output',
        target,
        '-Size',
        String(size)
      ],
      { stdio: 'inherit' }
    );
    return { size, png: fs.readFileSync(target) };
  });

  fs.writeFileSync(ICO_PATH, encodeIco(entries));
  console.log(`icons written to ${OUT_DIR} (${SIZES.join(', ')}px)`);
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
