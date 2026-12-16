'use strict';
require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'claim-')));
const cli = require.resolve('../scripts/chain-run');
const id = '20261216T123000Z-000001', dir = path.join(root, 'runs', id);
const file = name => path.join(root, name);
const put = (name, data) => fs.writeFileSync(name, JSON.stringify(data));
const env = { ...process.env, CODEX_THREAD_ID: 'chat', CODEX_HOME: root,
  NODE_OPTIONS: '--require=' + JSON.stringify(file('clock.js')), PATH: root + ':' + process.env.PATH };
const cfg = file('config.json'), clock = n => put(file('now'), n);
const run = (args, rc = 0, extra = {}) => {
  const p = spawnSync(process.execPath, [cli, ...args, '--config', cfg],
    { encoding: 'utf8', env: { ...env, ...extra }, timeout: 5000 });
  assert.equal(p.status, rc, p.stderr);
  if (!rc) return JSON.parse(p.stdout);
};
const inbox = (...args) => run(['status', '--inbox', '--cascade', 'wave', ...args]);
const wake = () => {
  const p = spawnSync(process.execPath, [cli, 'wake', dir, '3'], { env, encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
};
const calls = () => fs.readFileSync(file('calls'), 'utf8').trim().split('\n').filter(Boolean).length;
function until(predicate) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  throw Error('timer barrier missing');
}
try {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file('clock.js'), `
    const fs = require('fs'), root = __dirname + '/';
    Date.now = () => Number(fs.readFileSync(root + 'now'));
    if (process.argv[2] === 'expire') {
      const tag = process.env.TAG;
      process.on('exit', () => fs.writeFileSync(root + 'done-' + tag, ''));
      global.setTimeout = (fn, delay) => {
        fs.writeFileSync(root + 'ready-' + tag, String(delay));
        for (let i = 0; i < 1000; i++) {
          if (fs.existsSync(root + 'go-' + tag)) return fn();
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
        process.exit(71);
      };
    }
  `);
  clock(1000);
  fs.writeFileSync(file('calls'), '');
  fs.writeFileSync(file('codex'), '#!/bin/sh\necho queue >> "$CODEX_HOME/calls"\n', { mode: 0o755 });
  put(cfg, { repoDir: root, worktreeRoot: root, sharedDir: root, guardCommand: 'true {wt}' });
  const target = { thread: 'chat', codexHome: root, generation: 'g1', bin: file('codex') };
  put(path.join(dir, 'wake-target.json'), target);
  put(path.join(dir, 'request.json'), { host: 'codex', runId: id, coordinatorVersion: 1,
    args: { config: { sharedDir: root }, tasks: [{ key: 'a' }] }, cascade: { id: 'wave', target } });
  put(path.join(dir, 'results.json'), { runId: id, exitCode: 3, results: [{ task: 'a', status: 'done' }] });
  fs.mkdirSync(file('a'));
  fs.mkdirSync(path.join(dir, 'tasks'));
  put(path.join(dir, 'tasks/a.json'), { state: 'ended', result: { task: 'a', status: 'done' } });
  fs.writeFileSync(file('a/BRIEF.md'), `run: ${id} ${dir} pid 42\n`);
  const restart = ['handoff', id, 'a', '--effect', 'restart'];
  const grant = run(restart);
  assert.equal(grant.state, 'granted');
  const { rows: [row], events: [event] } = inbox();
  assert.equal(row.task, null);
  run(['status', id, '--ack', event.digest]);
  wake();
  assert.equal(calls(), 1);
  const args = ['status', id, '--claim', row.token, '--generation', 'g1'];
  const claim = tag => {
    const result = run(args, 0, { TAG: tag });
    until(() => fs.existsSync(file('ready-' + tag)));
    assert.equal(Number(fs.readFileSync(file('ready-' + tag))), 115000);
    return result.claim;
  };
  const fire = tag => {
    put(file('go-' + tag), {});
    until(() => fs.existsSync(file('done-' + tag)));
  };
  run(args, 4, { CODEX_THREAD_ID: 'other' });
  run([...args.slice(0, -1), 'old'], 4);
  assert.equal(claim('first').expiresAt, 116000);
  clock(115999);
  assert.equal(inbox().rows[0].token, row.token);
  wake();
  assert.equal(calls(), 1);
  assert.equal(claim('renew').expiresAt, 230999);
  clock(116000);
  fire('first');
  assert.equal(calls(), 1);
  clock(230998);
  wake();
  assert.equal(calls(), 1);
  clock(230999);
  fire('renew');
  assert.equal(calls(), 2);
  wake();
  assert.equal(calls(), 2);
  run(restart, 4);
  const confirm = [...restart, '--confirm', grant.token];
  assert.equal(run(confirm).state, 'confirmed');
  claim('lost');
  clock(400000);
  inbox('--reconcile');
  until(() => calls() === 3);
  fire('lost');
  assert.equal(calls(), 3);
  claim('reported');
  put(file('report'), { token: row.token, diagnosis: 'exit', evidence: 'log', next: 'owner', route: 'owner' });
  run(['handoff', '--report', file('report'), '--run', id]);
  clock(600000);
  fire('reported');
  assert.equal(calls(), 3);
  assert.equal(inbox().routed[0].token, row.token);
  run(args, 4);
  run(restart, 4);
  run(confirm, 4);
  // A new stop is independent of the report. An old generation cannot hold it back.
  put(path.join(dir, 'results.json'), { runId: id, exitCode: 3, results: [{ task: 'a', status: 'stopped' }] });
  const changed = inbox();
  args[3] = changed.rows[0].token;
  claim('move');
  run(['status', id, '--ack', changed.events[0].digest]);
  wake();
  assert.equal(calls(), 3);
  put(path.join(dir, 'wake-target.json'), { ...target, generation: 'g2' });
  run(args, 4);
  run(['status', id, '--ack', inbox().events[0].digest]);
  wake();
  assert.equal(calls(), 4);
  clock(800000);
  fire('move');
  assert.equal(calls(), 4);
  run(restart, 4);
  console.log('cascade claim ok');
} finally {
  for (const tag of ['first', 'renew', 'lost', 'reported', 'move']) {
    put(file('go-' + tag), {});
    if (fs.existsSync(file('ready-' + tag))) until(() => fs.existsSync(file('done-' + tag)));
  }
  fs.rmSync(root, { recursive: true, force: true });
}
