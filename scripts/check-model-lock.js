#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const configPath = path.join(root, 'opencode.json');
const lockPath = path.join(root, 'models.lock.json');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    console.error(`Cannot read ${path.relative(root, file)}: ${error.message}`);
    process.exit(1);
  }
}

const config = readJson(configPath);
const lock = readJson(lockPath);

const expected = `${lock.runtime.provider}/${lock.runtime.model}`;
const configured = typeof config.model === 'string'
  ? config.model
  : config.model && `${config.model.providerID}/${config.model.model}`;

if (configured !== expected) {
  console.error('Model lock mismatch.');
  console.error(`  expected: ${expected}`);
  console.error(`  opencode.json: ${configured || '(missing model)'}`);
  console.error('Update opencode.json and models.lock.json together, then rerun this check.');
  process.exit(1);
}

if (lock.upstream.license !== 'MIT') {
  console.error(`Unexpected upstream license: ${lock.upstream.license || '(missing)'}`);
  process.exit(1);
}

if (!/^[0-9a-f]{40}$/.test(lock.upstream.revision)) {
  console.error(`Invalid upstream revision: ${lock.upstream.revision || '(missing)'}`);
  process.exit(1);
}

console.log(`Model lock OK: ${configured}`);
console.log(`  upstream: ${lock.upstream.repository}@${lock.upstream.revision.slice(0, 12)}`);
console.log(`  license: ${lock.upstream.license}`);
