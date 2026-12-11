'use strict';

const dev = require('./dev.json');
const writing = require('./writing.json');
const research = require('./research.json');

const LIBRARY = [dev, writing, research];

function getLibrary() {
  return LIBRARY;
}

module.exports = { getLibrary };
