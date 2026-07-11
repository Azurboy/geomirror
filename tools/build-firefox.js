#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const output = path.resolve(process.argv[2] || path.join(root, 'dist', 'firefox'));
const manifest = path.join(root, 'manifest.firefox.json');
const entries = [
  'background.js',
  'content-bridge.js',
  'content-inject.js',
  'popup.html',
  'popup.css',
  'popup.js',
  'icons',
  'lib',
  'rules',
];

if (output === root || !output.startsWith(root + path.sep)) {
  throw new Error('Firefox build output must be a child directory of the repository.');
}

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });
for (const entry of entries) {
  fs.cpSync(path.join(root, entry), path.join(output, entry), { recursive: true });
}
fs.copyFileSync(manifest, path.join(output, 'manifest.json'));
console.log(`Firefox build written to ${path.relative(root, output)}`);
