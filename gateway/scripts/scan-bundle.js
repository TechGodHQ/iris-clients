'use strict';

// Fails if the exported web bundle references the token environment variable
// or contains any value passed in SCAN_TOKENS. Used by the image build and CI.

const fs = require('node:fs');
const path = require('node:path');

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const target = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(target) : [target];
  });
}

function main() {
  const target = process.argv[2] || 'dist';
  const needles = ['IRIS_API_TOKEN'];
  for (const token of (process.env.SCAN_TOKENS || '').split(',')) {
    if (token.trim()) needles.push(token.trim());
  }

  if (!fs.existsSync(target)) {
    console.error(`bundle scan: ${target} does not exist`);
    process.exit(1);
  }

  const files = walk(target);
  const hits = [];
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    for (const needle of needles) {
      if (content.includes(needle)) hits.push(`${file} contains ${needle}`);
    }
  }

  if (hits.length > 0) {
    for (const hit of hits) console.error(`bundle scan: ${hit}`);
    process.exit(1);
  }

  console.log(`bundle scan clean: ${files.length} files, no token references`);
}

main();
