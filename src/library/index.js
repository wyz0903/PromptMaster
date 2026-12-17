'use strict';

const dev = require('./dev.json');
const writing = require('./writing.json');
const research = require('./research.json');

const LIBRARY = [dev, writing, research];

for (const domain of LIBRARY) {
  for (const group of domain.groups) {
    for (const item of group.items) item.id = [domain.id, group.id, item.label].join('/');
  }
}

function getLibrary() {
  return LIBRARY;
}

module.exports = { getLibrary };
