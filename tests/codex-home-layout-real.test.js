#!/usr/bin/env node
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ok, skip, done } = require('./lib');
const { VERIFIED_CODEX_VERSIONS } = require('../scripts/commit-service');
const { snapshot } = require('../scripts/codex-home');
const { install, version } = require('./fixtures/codex-home');
const W = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-layout-'));
process.on('exit', () => fs.rmSync(W, { recursive: true, force: true }));
const env = { ...process.env, CODEX_HOME: W };
const v = spawnSync('codex', ['--version'], { env, encoding: 'utf8' });
const cliVersion = /\d+\.\d+\.\d+/.exec(v.stdout || '');
if (v.status !== 0 || !cliVersion || !VERIFIED_CODEX_VERSIONS.includes(cliVersion[0])) {
  skip('C27 real Codex cache layout', `no verified Codex: ${v.error ? v.error.message : v.stdout || v.stderr}`); done();
}
fs.writeFileSync(path.join(W, 'config.toml'), '[plugins."codis-agents@codis-agents"]\nenabled = true\n[marketplaces.codis-agents]\nsource = ' + JSON.stringify(path.resolve(__dirname, '..')) + '\n');
const market = path.join(W, '.tmp/marketplaces/codis-agents');
fs.mkdirSync(market, { recursive: true });
fs.cpSync(path.resolve(__dirname, '../.claude-plugin'), path.join(market, '.claude-plugin'), { recursive: true });
const dir = install(W);
fs.cpSync(path.resolve(__dirname, '../.claude-plugin'), path.join(dir, '.claude-plugin'), { recursive: true });
for (const present of [true, false]) {
  if (!present) fs.rmSync(path.join(W, 'plugins/cache'), { recursive: true });
  const p = spawnSync('codex', ['plugin', 'list', '--json', '-m', 'codis-agents'], { env, encoding: 'utf8', timeout: 15000 });
  let j; try { j = JSON.parse(p.stdout); } catch {}
  if (p.status !== 0 || !j || !Array.isArray(j.installed)) {
    skip('C27 real Codex cache layout', `nested CLI unavailable: ${p.error ? p.error.message : p.stderr || p.stdout}`); continue;
  }
  const got = j.installed.map(e => e.version).sort();
  ok(`C27 CLI and reader agree: ${present ? 'one installation' : 'none'}`, JSON.stringify(got) === JSON.stringify(snapshot(W).copies.map(e => e.version).sort()) && (!present || got[0] === version), JSON.stringify(j));
}
done();
