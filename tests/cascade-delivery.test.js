'use strict';
require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const cli = require.resolve('../scripts/chain-run');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-')));
const cfg = path.join(root, 'config.json'), log = path.join(root, 'calls');
const bin = path.join(root, 'codex'), hook = path.join(root, 'hook.js');
const env = { ...process.env, PATH: root + ':' + process.env.PATH, CODEX_THREAD_ID: 'chat', CODEX_HOME: root };
const put = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const id = n => '20261216T123000Z-00000' + n;
const dir = n => path.join(root, 'runs', id(n));
const children = new Set();
function run(args, rc = 0, extra = {}) {
  const p = spawnSync(process.execPath, [cli, ...args, '--config', cfg], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 5000 });
  assert.equal(p.status, rc, p.stderr);
  if (!rc) return JSON.parse(p.stdout);
}
const box = () => run(['status', '--inbox', '--cascade', 'wave']);
const status = n => run(['status', id(n)]).wake;
const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length;
function start(n, mode = '', task = []) {
  const child = spawn(process.execPath, ['-r', hook, cli, 'wake', dir(n), '3', ...task],
    { env: { ...env, MODE: mode }, stdio: ['ignore', 'ignore', 'inherit'] });
  children.add(child);
  child.done = once(child, 'exit').then(([code]) => { children.delete(child); return code; });
  return child;
}
async function wait(file) {
  for (let i = 0; i < 500; i++) {
    if (fs.existsSync(path.join(root, file))) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Error('missing barrier ' + file);
}
function publish(n, extra, status = 'done') {
  put(path.join(dir(n), 'results.json'), { runId: id(n), exitCode: status === 'done' ? 0 : 3,
    results: [{ task: 'a', status }], extra });
}
async function check() {
  put(cfg, { repoDir: root, worktreeRoot: root, sharedDir: root, guardCommand: 'true {wt}' });
  fs.writeFileSync(log, '');
  fs.writeFileSync(bin, `#!/bin/sh
echo "$@" >> "$CODEX_HOME/calls"
if [ "$MODE" = signal ]; then kill -TERM "$$"; fi
if [ "$MODE" = fail ]; then exit 7; fi
if [ "$MODE" = hold ]; then
  touch "$CODEX_HOME/held"
  while [ ! -f "$CODEX_HOME/release" ]; do sleep 0.02; done
fi
if [ "$MODE" = after ]; then kill -9 "$PPID"; fi
`, { mode: 0o755 });
  fs.writeFileSync(hook, `
const journal = require(${JSON.stringify(require.resolve('../scripts/chain-journal'))});
const writer = require(${JSON.stringify(require.resolve('../scripts/chain-coordinator'))});
const lock = writer.withCascadeWriter;
writer.withCascadeWriter = (...args) => {
  if (process.env.MODE === 'ack-first') {
    const fs = require('fs'), root = process.env.CODEX_HOME;
    fs.writeFileSync(root + '/sampled', '');
    for (let i = 0; i < 500 && !fs.existsSync(root + '/acked'); i++)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  return lock(...args);
};
const write = journal.writeAtomic;
journal.writeAtomic = (file, data) => {
  const attempt = data.attempts?.at(-1);
  if (attempt?.state === 'sending') {
    for (const {runId} of attempt.members) {
      const lock = process.env.CODEX_HOME + '/runs/' + runId + '/cascade-writer.lock';
      const p = require('child_process').spawnSync('python3', ['-I','-S','-c',
        'import sys,fcntl; fcntl.flock(open(sys.argv[1],"a"), fcntl.LOCK_EX|fcntl.LOCK_NB)', lock]);
      if (!String(p.stderr).includes('BlockingIOError')) throw Error('registration outside writer lock');
    }
    write(file, data);
    if (process.env.MODE === 'before') process.kill(process.pid,'SIGKILL');
  } else write(file, data);
};`);
  for (let n = 1; n <= 6; n++) {
    fs.mkdirSync(dir(n), { recursive: true });
    const target = { thread: 'chat', codexHome: root, bin, generation: 'g' + n };
    put(path.join(dir(n), 'wake-target.json'), target);
    put(path.join(dir(n), 'request.json'), { runId: id(n), host: 'codex', coordinatorVersion: 1,
      args: { config: { sharedDir: root, configPath: cfg }, tasks: [{ key: 'a' }] }, cascade: { id: 'wave', target } });
    publish(n, 0, n === 1 ? 'stopped' : 'done');
  }
  const ack = n => run(['status', id(n), '--ack', box().events.find(e => e.runId === id(n)).digest]);
  const first = start(1, 'ack-first');
  await wait('sampled');
  ack(6);
  put(path.join(root, 'acked'), {});
  assert.equal(await first.done, 0);
  assert.ok(!box().attempts.at(-1).members.some(m => m.runId === id(6)), 'ACK before registration');
  publish(2, 'before-hold');
  const a = start(1, 'hold', ['a']);
  await wait('held');
  const b = start(2);
  const attempt = status(1).attempts.at(-1);
  assert.equal(attempt.members.length, 6);
  assert.ok(!attempt.members.some(m => m.runId === id(6)));
  const old = box().events.find(e => e.runId === id(4));
  const moved = run(['status', id(4), '--wake']);
  assert.notEqual(moved.wake.generation, old.generation);
  run(['status', id(4), '--ack', old.digest], 4);
  ack(1);
  const row = box().rows[0], report = path.join(root, 'report');
  put(report, { token: row.token, diagnosis: 'review', evidence: 'log', next: 'inspect', route: 'owner' });
  run(['handoff', '--report', report, '--run', id(1)]);
  publish(6, 1);
  put(path.join(root, 'release'), {});
  assert.deepEqual(await Promise.all([a.done, b.done]), [0, 0]);
  assert.equal(calls(), 3);
  assert.equal(box().routed.length, 1);
  assert.equal(box().attempts.at(-1).members.length, 5);
  await start(3).done;
  assert.equal(calls(), 3);
  for (const mode of ['before', 'after']) {
    publish(3, mode);
    const count = calls();
    assert.equal(await start(3, mode).done, null);
    for (const view of [status(3), box()]) {
      assert.equal(view.attempts.at(-1).state, 'unknown');
      assert.equal(view.attempts.at(-1).members.length, 5);
    }
    await start(3).done;
    assert.equal(calls(), count + Number(mode === 'after'));
    assert.equal(box().events.length, 5);
  }
  publish(4, 'retry');
  await start(4, 'fail').done;
  assert.equal(box().attempts.at(-1).state, 'failed');
  await start(4).done;
  assert.equal(box().attempts.at(-1).state, 'queued');
  assert.equal(box().events.length, 5);
  publish(5, 'ipc');
  const count = calls();
  const ipc = spawn(process.execPath, [require.resolve('../scripts/chain-wake'), 'observe', dir(5)],
    { env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  ipc.disconnect();
  await once(ipc, 'exit');
  assert.equal(calls(), count + 1);
  const train = require('../scripts/train-wake');
  const key = at => train.orphanKey({ task: 'a', head: 'head', r: { train: 'main', enqueuedAt: at } });
  const notify = async (label, at, expected) => {
    const log = path.join(root, label);
    train.deliver(root, { log, id: label, recipient: { thread: 'chat', codexHome: root, bin } }, cfg, null, [key(at)]);
    for (let i = 0; i < 500; i++) {
      const outcome = JSON.parse(fs.readFileSync(log + '.notification.json'));
      if (outcome.state !== 'sending') return assert.equal(outcome.state, expected);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw Error('missing train outcome');
  };
  await notify('first', 1, 'queued');
  await notify('same', 1, 'deduplicated');
  await notify('different', 2, 'queued');
  assert.equal(calls(), count + 3);

  // The latest brief points two hops beyond the originally reported stop.
  const brief = path.join(root, 'a', 'BRIEF.md');
  fs.mkdirSync(path.dirname(brief));
  for (const n of [1, 2, 3]) {
    const request = path.join(dir(n), 'request.json');
    const req = JSON.parse(fs.readFileSync(request));
    if (n > 1) req.args.tasks[0].restartOf = id(n - 1);
    put(request, req);
    fs.mkdirSync(path.join(dir(n), 'tasks'));
    put(path.join(dir(n), 'tasks/a.json'), { state: 'ended' });
  }
  fs.writeFileSync(brief, 'run: ' + id(3) + ' ' + dir(3) + ' pid 42\n');
  const saved = fs.readFileSync(row.report);
  await start(1).done;
  assert.equal(calls(), count + 3);
  assert.deepEqual(status(1).successors, [{ token: row.token, task: 'a', runs: [id(2), id(3)] }]);
  assert.deepEqual(fs.readFileSync(row.report), saved);
  const req = JSON.parse(fs.readFileSync(path.join(dir(3), 'request.json')));
  req.args.tasks[0].restartOf = id(1);
  put(path.join(dir(3), 'request.json'), req);
  assert.deepEqual(status(1).successors, []);
  req.args.tasks[0] = { key: 'a', restartOf: id(2), dir: path.join(root, 'foreign') };
  put(path.join(dir(3), 'request.json'), req);
  assert.deepEqual(status(1).successors, []);
  // A single sender must resample even without a competing wake.
  for (const name of ['held', 'release']) fs.unlinkSync(path.join(root, name));
  publish(4, 'alone');
  const alone = start(4, 'hold');
  await wait('held');
  publish(5, 'during');
  put(path.join(root, 'release'), {});
  assert.equal(await alone.done, 0);
  assert.equal(calls(), count + 5, 'lost publication during queue');
  publish(5, 'after-release');
  await start(5).done;
  assert.equal(calls(), count + 6);
  ack(5);
  await start(5).done;
  assert.equal(calls(), count + 6, 'partial ACK must not replay old members');

  // A pre-upgrade attempt cannot close an admission stop or a lost conductor.
  put(path.join(dir(5), 'wake.json'), { rc: 0 });
  fs.unlinkSync(path.join(dir(5), 'results.json'));
  const refused = path.join(dir(5), 'refused.json');
  put(refused, { a: { task: 'a', status: 'stopped', why: 'admission' } });
  const admission = box().rows.find(r => r.runId === id(5));
  assert.equal(admission.reason, 'admission');
  put(report, { token: admission.token, diagnosis: 'refused', evidence: 'log', next: 'none', route: 'closed' });
  run(['handoff', '--report', report, '--run', id(5)]);
  await start(5, '', ['a']).done;
  assert.equal(calls(), count + 6, 'reported refusal was sent');
  fs.unlinkSync(refused);
  const lost = box().rows.find(r => r.runId === id(5));
  assert.equal(lost.reason, 'conductor lost');
  const observer = spawn(process.execPath, [require.resolve('../scripts/chain-wake'), 'observe', dir(5)],
    { env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  observer.disconnect();
  await once(observer, 'exit');
  assert.equal(calls(), count + 7);
  assert.ok(box().attempts.at(-1).members.some(m => m.token === lost.token));
  // The queue dies after recording the call, while its sender completes normally.
  publish(4, 'signal');
  const digest = box().events.find(e => e.runId === id(4)).digest;
  const beforeSignal = calls();
  assert.equal(await start(4, 'signal').done, 0);
  for (const view of [status(4), box()]) {
    const last = view.attempts.at(-1);
    assert.equal(last.state, 'unknown');
    assert.equal(last.signal, 'SIGTERM');
    assert.ok(last.members.some(m => m.digest === digest));
  }
  assert.equal(await start(4).done, 0);
  assert.equal(calls(), beforeSignal + 1);
  assert.ok(box().events.some(e => e.digest === digest));

  // Uncertainty covers the old publication only.
  publish(4, 'after-signal');
  const replacement = box().events.find(e => e.runId === id(4)).digest;
  assert.notEqual(replacement, digest);
  assert.equal(await start(4).done, 0);
  assert.equal(calls(), beforeSignal + 2);
  const next = box().attempts.at(-1);
  assert.equal(next.state, 'queued');
  assert.ok(next.members.some(m => m.digest === replacement));
  assert.ok(!next.members.some(m => m.digest === digest));

  // The launcher died before attach. Only the address survives from the old installation.
  fs.mkdirSync(dir(7));
  const target = { thread: 'chat', codexHome: root, generation: 'g7', bin: path.join(root, 'obsolete') };
  put(path.join(dir(7), 'request.json'), { runId: id(7), host: 'codex', coordinatorVersion: 1,
    args: { config: { sharedDir: root, configPath: cfg }, tasks: [{ key: 'a' }] },
    cascade: { id: 'startup', target } });
  const startup = ['status', '--inbox', '--cascade', 'startup'];
  const token = run(startup).rows[0].token;
  const beforeRecovery = calls();
  const exitHook = path.join(root, 'exit.js');
  fs.writeFileSync(exitHook, `
    if (process.argv[2] === 'wake')
      process.on('exit', () => require('fs').writeFileSync(__dirname + '/recovered', ''));
  `);
  run([...startup, '--reconcile'], 0, { NODE_OPTIONS: '--require=' + JSON.stringify(exitHook) });
  await wait('recovered');
  const recovered = run(startup);
  assert.equal(recovered.rows[0].token, token);
  assert.equal(recovered.attempts.length, 1);
  assert.equal(recovered.attempts[0].state, 'queued');
  assert.equal(recovered.attempts[0].members[0].token, token);
  assert.equal(calls(), beforeRecovery + 1);
  assert.match(fs.readFileSync(log, 'utf8').trim().split('\n').at(-1), /^queue --thread chat --message /);

  assert.equal(await start(7).done, 0);
  put(report, { token, diagnosis: 'lost launcher', evidence: 'request', next: 'none', route: 'closed' });
  run(['handoff', '--report', report, '--run', id(7)]);
  assert.equal(await start(7).done, 0);
  const closed = run(startup);
  assert.equal(closed.rows.length, 0);
  assert.deepEqual(closed.attempts, recovered.attempts);
  assert.equal(calls(), beforeRecovery + 1);

  put(path.join(dir(5), 'results.json'), { runId: id(4), results: [{ task: 'a', status: 'done' }], exitCode: 0 });
  const invalid = spawnSync(process.execPath, [cli, 'status', '--inbox', '--cascade', 'wave', '--config', cfg],
    { env, encoding: 'utf8' });
  assert.equal(invalid.status, 4);
  const batch = JSON.parse(invalid.stdout);
  assert.ok(batch.errors.some(e => e.runId === id(5)));
  assert.ok(!batch.events.some(e => e.runId === id(5)));
  assert.ok(batch.events.some(e => e.runId === id(4)));
  console.log('cascade delivery ok');
}
check().finally(async () => {
  put(path.join(root, 'acked'), {});
  put(path.join(root, 'release'), {});
  await Promise.all([...children].map(c => c.done));
  fs.rmSync(root, { recursive: true, force: true });
});
