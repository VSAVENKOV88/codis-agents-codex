#!/usr/bin/env node
'use strict';
// Repository hygiene for a public plugin: every file is in English (no Cyrillic at all), and no personal or project
// data - no home-directory paths, no e-mail addresses, no names of the project the process was first built for.
// Extra forbidden words (for example your own user name) can be passed in CODIS_FORBIDDEN_WORDS, comma-separated.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { ok, done } = require('./lib');

if (process.argv[2] === '--commit') {
  const { commitChecks } = require('../scripts/plugin-commit-checks');
  if (process.argv.length !== 4) throw Error('usage: hygiene.test.js --commit <full SHA>');
  const [{ failures }] = commitChecks(process.cwd(), process.argv[3], ['tests/hygiene.test.js']);
  if (!failures.length) ok('commit hygiene checks', true);
  for (const failure of failures) ok(failure, false);
  done();
}

const ROOT = path.join(__dirname, '..');
const files = execFileSync('git', ['-C', ROOT, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' })
  .split('\0').filter(Boolean).filter((f) => fs.existsSync(path.join(ROOT, f)));
const { hygiene } = require('../scripts/plugin-checks');
hygiene({ files, read: (f) => fs.readFileSync(path.join(ROOT, f), 'utf8') }, ok);
done();
