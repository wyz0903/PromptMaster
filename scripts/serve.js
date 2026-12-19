'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 4173);
const HOST = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const server = http.createServer((request, response) => {
  try {
    const url = new URL(request.url || '/', `http://${HOST}:${PORT}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';

    if (pathname === '/preview-items.js') {
      response.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
      response.end('window.PMPreviewVersion = ' + JSON.stringify(require('../package.json').version) + ';window.PMPreviewItems = ' + JSON.stringify(require('../src/library').getLibrary()));
      return;
    }
    const isAsset = pathname.startsWith('/assets/');
    const base = isAsset ? path.join(ROOT, 'assets') : path.join(ROOT, 'src', 'renderer');
    const relative = isAsset ? pathname.slice('/assets/'.length) : pathname.replace(/^\/+/, '');
    const file = path.resolve(base, relative);
    const baseResolved = path.resolve(base);

    if (file !== baseResolved && !file.startsWith(baseResolved + path.sep)) {
      response.writeHead(403);
      response.end('Forbidden');
      return;
    }

    fs.readFile(file, (error, data) => {
      if (error) {
        response.writeHead(404);
        response.end('Not found');
        return;
      }
      response.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      if (pathname === '/index.html') {
        data = data.toString().replace('<script src="app.js">', '<script src="preview-items.js"></script><script src="preview.js"></script><script src="app.js">');
      }
      response.end(data);
    });
  } catch (error) {
    response.writeHead(500);
    response.end('Server error');
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Preview server: http://${HOST}:${PORT}`);
});
