#!/usr/bin/env node
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const { ok, done } = require('./lib');
// Override is used only to mutation-test a private copy, never the worktree product.
const root = process.env.WAKE_TEST_PRODUCT || path.resolve(__dirname, '..');
const wake = require(path.join(root, 'scripts/chain-wake'));
const w = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wake-tester-')));
const put = (f, x) => fs.writeFileSync(f, JSON.stringify(x));
const run = (d) => new Promise((resolve) => {
  const c = spawn(process.execPath, [path.join(root, 'scripts/chain-run.js'), 'wake', d, '3'], { stdio: 'ignore' });
  c.on('error', () => resolve(-1)); c.on('close', resolve);
});
(async () => {
  try {
    const home = path.join(w, 'fake home'); fs.mkdirSync(home);
    const bin = path.join(w, 'codex');
    fs.writeFileSync(bin, `#!${process.execPath}\nrequire('fs').appendFileSync(require('path').join(process.env.CODEX_HOME,'calls'),'queue\\n'); process.exit(9);\n`, { mode: 0o755 });
    const d = path.join(w, 'parallel'); fs.mkdirSync(d);
    put(path.join(d, 'wake-target.json'), { thread: 'fake', codexHome: home, bin });
    const result = JSON.stringify({ exitCode: 3, results: [{ verdict: 'red', head: 'unchanged' }] });
    fs.writeFileSync(path.join(d, 'results.json'), result);
    const exits = await Promise.all(Array.from({ length: 12 }, () => run(d)));
    ok('T1 concurrent senders exit without changing delivery failure into run failure', exits.every((x) => x === 0));
    const calls = fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n');
    ok('T2 simultaneous senders claim exactly one delivery', calls.length === 1, String(calls.length));
    ok('T3 failed delivery preserves exact results bytes and verdict', fs.readFileSync(path.join(d, 'results.json'), 'utf8') === result && wake.view(d).state === 'failed' && wake.view(d).rc === 9);
    const missing = path.join(w, 'missing'); fs.mkdirSync(missing);
    put(path.join(missing, 'wake-target.json'), { thread: 'fake', codexHome: home, bin: path.join(w, 'removed-cli') });
    fs.writeFileSync(path.join(missing, 'results.json'), result);
    const rc = await run(missing), record = wake.view(missing);
    ok('T4 removed CLI is recorded as failed without altering results or sender exit', rc === 0 && record.state === 'failed' && record.rc === null && /ENOENT/.test(record.error) && fs.readFileSync(path.join(missing, 'results.json'), 'utf8') === result);
    await run(missing);
    ok('T5 failed spawn remains exclusively claimed', JSON.stringify(wake.view(missing)) === JSON.stringify(record));
  } catch (e) { ok('tester guard completes', false, e.stack); }
  finally { fs.rmSync(w, { recursive: true, force: true }); done(); }
})();
