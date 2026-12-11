'use strict';

const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  const drop = ['LICENSES.chromium.html'];
  for (const name of drop) {
    fs.rmSync(path.join(context.appOutDir, name), { force: true });
  }
};
