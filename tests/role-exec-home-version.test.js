#!/usr/bin/env node
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ok, done } = require('./lib');
const { install, version, revision } = require('./fixtures/codex-home');
const ROOT = path.resolve(__dirname, '..');
const W = fs.mkdtempSync(path.join(os.tmpdir(), 'home-version-'));
process.on('exit', () => fs.rmSync(W, { recursive: true, force: true }));
const bin = path.join(W, 'codex');
fs.writeFileSync(bin, `#!/bin/sh\nexec '${process.execPath}' '${path.join(__dirname, 'fixtures/chain-run/codex-fake.js')}' "$@"\n`, { mode: 0o755 });
let n = 0;
const home = (v = version, sc = { trust: 'trusted' }) => {
  const h = path.join(W, 'h' + n++); fs.mkdirSync(h);
  if (v) install(h, v);
  fs.writeFileSync(path.join(h, 'fake-hooks.json'), JSON.stringify(sc));
  return h;
};
const check = (h, coord) => {
  const env = { ...process.env }; delete env.CODEX_HOME;
  if (coord) env.CODEX_HOME = coord;
  const p = spawnSync(process.execPath, [path.join(ROOT, 'scripts/role-exec.js'), 'check', '--host', 'codex', '--bin', bin, '--home', h, '--cwd', W], { env, encoding: 'utf8' });
  let j; try { j = JSON.parse(p.stdout); } catch { j = { ok: false, problems: [p.stdout + p.stderr] }; }
  return { ...j, text: j.problems.join('\n'), rc: p.status };
};
(async () => {
  let h = home(), r = check(h);
  ok('C1 C24 current home is accepted by CLI with --cwd', r.ok && r.rc === 0, r.text);
  h = home('0.0.1'); r = check(h);
  ok('C2 old home refuses with upgrade before /hooks', !r.ok && r.text.includes('0.0.1') && r.text.includes(version) && /marketplace upgrade/.test(r.text) && r.text.indexOf('marketplace upgrade') < r.text.indexOf('/hooks'), r.text);
  fs.rmSync(path.join(h, 'plugins'), { recursive: true }); install(h);
  ok('C12 same home after update is accepted', check(h).ok);
  r = check(home('99.0.0'));
  ok('C3 newer home gives safe Claude and coordinator recovery', !r.ok && /fetch.*origin/.test(r.text) && /merge --ff-only origin\/main/.test(r.text) && /reload-plugins/.test(r.text) && /rules/.test(r.text) && !/claude plugin marketplace update/.test(r.text), r.text);
  r = check(home(null)); ok('C4 missing installation gives add command', !r.ok && /plugin add codis-agents@/.test(r.text), r.text);
  h = home(); install(h, '0.0.1'); r = check(h);
  ok('C5 two versions refuse instead of picking newest', !r.ok && /multiple/.test(r.text), r.text);
  h = home(); install(h, version, revision, 'other'); ok('C5 two marketplaces refuse', !check(h).ok);
  h = home(); fs.mkdirSync(path.join(install(h), '.claude-plugin')); fs.writeFileSync(path.join(install(h), '.claude-plugin/plugin.json'), '{"version":"0.0.1"}');
  ok('C6 directory name is authoritative', check(h).ok);
  h = home(); install(h, version, 'a'.repeat(40)); r = check(h);
  ok('G5 same version with different revision refuses', !r.ok && /revision/.test(r.text), r.text);
  for (const [id, sc] of [['C7', { trust: 'untrusted' }], ['C8', { trust: 'modified' }], ['C9', { enabled: false }], ['C10', { mode: 'exit' }]]) {
    r = check(home(version, sc));
    ok(id + ' hook failure refuses with manual check', !r.ok && /codex-hooks-check.js/.test(r.text), r.text);
  }
  r = check(home('0.0.1', { trust: 'untrusted' }));
  ok('C11 reports both version and trust', !r.ok && /0.0.1/.test(r.text) && /not trusted/.test(r.text), r.text);
  h = home(); const coord = home('0.0.1'); r = check(h, coord);
  ok('C14 coordinator mismatch refuses with rules and new session', !r.ok && /coordinator/.test(r.text) && /rules/.test(r.text) && /new session/.test(r.text), r.text);
  ok('C13 coordinator matching and C17 same home pass', check(h, home()).ok && check(h, h).ok);
  const { hookGate, CAUSE_KNOWN } = require('../scripts/chain-run');
  const gate = hookGate({ home: h, bin });
  ok('C22 trusted gate passes', await gate({ cwd: W, label: 'pre:x' }) === null);
  fs.rmSync(path.join(h, 'plugins'), { recursive: true }); install(h, '99.0.0');
  r = await gate({ cwd: W, label: 'prog:x' });
  ok('C19 drift stops next role with known home-version', r && r.outcome === 'home-version' && /changed from/.test(r.error) && CAUSE_KNOWN.has(r.outcome), JSON.stringify(r));
  fs.rmSync(path.join(h, 'plugins'), { recursive: true });
  r = await gate({ cwd: W, label: 'prog:x' }); ok('C21 disappearance fails closed', r && r.outcome === 'home-version', JSON.stringify(r));
  install(h); fs.writeFileSync(path.join(h, 'fake-hooks.json'), JSON.stringify({ trust: 'modified' }));
  r = await gate({ cwd: W, label: 'prog:x' });
  ok('C20 trust failure explains whole installation and gives recovery', r && r.outcome === 'hook-untrusted' && /any file/.test(r.error) && /CODEX_HOME=/.test(r.error) && /\/hooks/.test(r.error), JSON.stringify(r));
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  ok('C25 obsolete update claim removed', !readme.includes('until then the old copy keeps running'));
  done();
})().catch(e => { console.error(e); process.exitCode = 1; });
