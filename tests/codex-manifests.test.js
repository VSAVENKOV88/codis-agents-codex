#!/usr/bin/env node
'use strict';
// p-codex-D1b, P4 (owner 2026-11-05, answer 2: no second Codex manifest, a test forbids it): Codex CLI 0.166.0 installs
// this repository from `.claude-plugin/marketplace.json` and `.claude-plugin/plugin.json`, the one place of the name and
// the version. Measured: `.codex-plugin/plugin.json` overrides the version, `.agents/plugins/marketplace.json` and
// `.agents/plugins/api_marketplace.json` override the marketplace name; a root `plugin.json` is not read by 0.166.0 but
// is the portable manifest of the Codex docs. None of them may exist, tracked or not. `.cursor-plugin/*` overrides
// nothing in Codex and is not forbidden here.
// D-1: README "Install" tells how to install under Codex and names the trust check; "What is inside" lists the script.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { ok, done } = require('./lib');

if (process.argv[2] === '--commit') {
  const { commitChecks } = require('../scripts/plugin-commit-checks');
  if (process.argv.length !== 4) throw Error('usage: codex-manifests.test.js --commit <full SHA>');
  const [{ failures }] = commitChecks(process.cwd(), process.argv[3], ['tests/codex-manifests.test.js']);
  if (!failures.length) ok('commit codex-manifests checks', true);
  for (const failure of failures) ok(failure, false);
  done();
}

const ROOT = path.join(__dirname, '..');
const files = execFileSync('git', ['-C', ROOT, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' })
  .split('\0').filter(Boolean);
const { manifests } = require('../scripts/plugin-checks');
manifests({
  files,
  read: (f) => fs.readFileSync(path.join(ROOT, f), 'utf8'),
  exists: (f) => fs.existsSync(path.join(ROOT, f)),
  entries: (dir) => fs.readdirSync(path.join(ROOT, dir)).map((name) => ({
    name, isFile: dir === 'scripts' && fs.statSync(path.join(ROOT, dir, name)).isFile(),
  })),
}, ok);
done();
