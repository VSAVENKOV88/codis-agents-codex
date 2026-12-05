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
const check = (h, coord, extra = {}) => {
  const traceDir = path.join(W, 'trace' + n++); fs.mkdirSync(traceDir);
  const env = { ...process.env, ...extra, FAKE_CLI_DIR: traceDir }; delete env.CODEX_HOME;
  if (coord) env.CODEX_HOME = coord;
  const p = spawnSync(process.execPath, [path.join(ROOT, 'scripts/role-exec.js'), 'check', '--host', 'codex', '--bin', bin, '--home', h, '--cwd', W], { env, encoding: 'utf8' });
  let j; try { j = JSON.parse(p.stdout); } catch { j = { ok: false, problems: [p.stdout + p.stderr] }; }
  let trace = []; try { trace = fs.readFileSync(path.join(traceDir, 'trace.jsonl'), 'utf8').trim().split('\n').map(JSON.parse); } catch {}
  return { ...j, trace, text: j.problems.join('\n'), rc: p.status };
};
(async () => {
  // A packaged Claude conductor has neither git nor Codex metadata; its record supplies the expected SHA.
  const plugins = path.join(fs.realpathSync(W), 'claude/plugins');
  const conductor = path.join(plugins, 'cache/codis-agents/codis-agents', version);
  fs.mkdirSync(path.join(conductor, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(conductor, '.claude-plugin'));
  for (const file of ['codex-home.js', 'trusted-git.js']) fs.copyFileSync(path.join(ROOT, 'scripts', file), path.join(conductor, 'scripts', file));
  fs.writeFileSync(path.join(conductor, '.claude-plugin/plugin.json'), JSON.stringify({ version }));
  const sha = 'b'.repeat(40), otherSha = 'c'.repeat(40);
  const record = path.join(plugins, 'installed_plugins.json');
  const writeRecord = entries => fs.writeFileSync(record, JSON.stringify({ version: 2, plugins: entries }));
  writeRecord({
    'unrelated@market': [{ installPath: conductor + '-other', gitCommitSha: otherSha }],
    'codis-agents@codis-agents': [{ installPath: conductor, gitCommitSha: sha }]
  });
  const packaged = require(path.join(conductor, 'scripts/codex-home.js'));
  ok('R1 Claude record selects conductor SHA by installPath', packaged.expected().revision === sha);
  const packagedHome = home(); install(packagedHome, version, sha);
  ok('R1 Claude conductor accepts equal version and SHA', packaged.problem(packagedHome) === null);
  install(packagedHome, version, otherSha);
  const mismatch = packaged.problem(packagedHome);
  ok('R1 Claude conductor refuses equal version with different SHA', typeof mismatch === 'string'
    && mismatch.includes(`revision ${otherSha}, expected ${sha}`), mismatch);
  writeRecord({ 'codis-agents@codis-agents': [{ installPath: conductor + '-other', gitCommitSha: otherSha }] });
  ok('R1 unrelated Claude installPath supplies no conductor SHA', packaged.expected().revision === null);
  // Recovery commands must preserve the exact home when pasted into a shell.
  const { recovery } = require('../scripts/codex-home');
  const commandBin = path.join(W, 'command-bin'); fs.mkdirSync(commandBin);
  for (const name of ['codex', 'node']) fs.writeFileSync(path.join(commandBin, name),
    `#!${process.execPath}\nconsole.log(JSON.stringify({ home: process.env.CODEX_HOME, args: process.argv.slice(2) }));\n`, { mode: 0o755 });
  const unusualHome = path.join(W, "home with 'quotes' $HOME `false` ; \u044e\u043d\u0438\u043a\u043e\u0434");
  for (const missing of [false, true]) {
    const command = recovery(unusualHome, { missing }).split('; then ')[0];
    const p = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', env: { ...process.env, PATH: commandBin } });
    let got; try { got = JSON.parse(p.stdout); } catch {}
    ok(`recovery ${missing ? 'add' : 'upgrade'} preserves unusual home in shell`, p.status === 0 && got && got.home === unusualHome
      && JSON.stringify(got.args) === JSON.stringify(missing ? ['plugin', 'add', 'codis-agents@codis-agents'] : ['plugin', 'marketplace', 'upgrade', 'codis-agents']), p.stderr || p.stdout);
  }
  const manual = recovery(unusualHome, { trustOnly: true }).split('; then ')[1].replace('--cwd <project>.', '--cwd .');
  const manualRun = spawnSync('/bin/sh', ['-c', manual], { encoding: 'utf8', env: { ...process.env, PATH: commandBin } });
  let manualArgs; try { manualArgs = JSON.parse(manualRun.stdout).args; } catch {}
  ok('recovery manual hook check preserves unusual home argument', manualRun.status === 0 && manualArgs
    && JSON.stringify(manualArgs) === JSON.stringify([path.join(ROOT, 'scripts/codex-hooks-check.js'), '--codex-home', unusualHome, '--cwd', '.']), manualRun.stderr || manualRun.stdout);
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
  ok('C11 reports both version and trust', !r.ok && /0.0.1/.test(r.text) && /not trusted/.test(r.text) && r.text.indexOf('marketplace upgrade') < r.text.indexOf('/hooks'), r.text);
  h = home(); const coord = home('0.0.1'); r = check(h, coord);
  ok('C14 coordinator mismatch refuses with rules and new session', !r.ok && /coordinator/.test(r.text) && /rules/.test(r.text) && /new session/.test(r.text), r.text);
  const matchingCoord = home(); r = check(h, matchingCoord);
  ok('C13 coordinator matching, read only without app-server', r.ok && r.trace.filter(e => e.ev === 'hooks').length === 1 && r.trace.every(e => e.home !== matchingCoord), r.text);
  ok('C17 same home passes', check(h, h).ok);
  const personal = path.join(W, 'user/.codex'); fs.mkdirSync(personal, { recursive: true });
  ok('C16 personal coordinator home is excluded', check(h, personal, { HOME: path.dirname(personal) }).ok);
  const broken = home(); fs.rmSync(path.join(broken, 'plugins/cache'), { recursive: true }); fs.writeFileSync(path.join(broken, 'plugins/cache'), 'broken');
  ok('C21 unreadable cache shape refuses', !check(broken).ok);

  r = check(home(version, { trust: 'trusted', renameVersion: '99.0.0' }));
  ok('G6 host compares cache after hook probe', !r.ok && /99.0.0/.test(r.text), r.text);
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
  fs.writeFileSync(path.join(h, 'fake-hooks.json'), JSON.stringify({ trust: 'trusted', renameVersion: '99.0.0' }));
  r = await gate({ cwd: W, label: 'prog:x' });
  ok('G6 gate compares cache after hook probe', r && r.outcome === 'home-version', JSON.stringify(r));
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  ok('C25 obsolete update claim removed', !readme.includes('until then the old copy keeps running'));
  const skill = fs.readFileSync(path.join(ROOT, 'skills/coordinator/SKILL.md'), 'utf8');
  ok('C26 release instructions explain synchronization and whole-copy trust', /Publish main.*only between waves/.test(skill) && /app-server and exec/.test(skill) && /including `.git` or a reinstall/.test(skill));
  done();
})().catch(e => { console.error(e); process.exitCode = 1; });
