'use strict';
require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const cascade = require('../scripts/chain-cascade');
const cli = require.resolve('../scripts/chain-run');
// State must be outside the temporary roots writable by roles.
const root = fs.realpathSync(fs.mkdtempSync(path.join(__dirname, '.cascade-')));
const runs = path.join(root, 'runs'), cfg = path.join(root, 'config.json');
const tasks = path.join(root, 'tasks.json'), seam = path.join(root, 'boundary.js');
const put = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const env = { ...process.env, CODEX_THREAD_ID: 'chat', CODEX_HOME: root, PATH: root + ':' + process.env.PATH };
const read = file => JSON.parse(fs.readFileSync(file));
const snapshot = dir => fs.existsSync(path.join(dir, 'results.json'))
  ? { ...read(path.join(dir, 'results.json')), state: 'finished' } : { state: 'running' };
try {
  put(cfg, { repoDir: root, worktreeRoot: root, sharedDir: root, guardCommand: 'true {wt}' });
  fs.writeFileSync(path.join(root, 'codex'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  // Stop the real launcher at each publication boundary. No conductor or queue is launched.
  fs.writeFileSync(seam, `
    const cp = require('node:child_process'), fs = require('node:fs'), path = require('node:path');
    const sync = cp.spawnSync, rename = fs.renameSync;
    cp.spawnSync = (cmd, ...args) => cmd === 'ps' ? {status:0, stdout:'fixture'} : sync(cmd,...args);
    function stop(dir) { process.stdout.write(dir); process.exit(71); }
    fs.renameSync = (src, dst) => {
      if (path.basename(dst) === 'request.json' && process.env.AT === 'before') stop(path.dirname(dst));
      rename(src, dst);
      if (process.env.AT === 'race' && path.basename(dst) === 'request.json') {
        const dir = path.dirname(dst);
        const switched = sync(process.execPath, [process.argv[1], 'status', path.basename(dir), '--wake',
          '--config', process.argv[process.argv.indexOf('--config') + 1]],
          { env: { ...process.env, CODEX_THREAD_ID: 'new-chat' } });
        if (![3, 4].includes(switched.status)) throw Error(String(switched.stderr));
        fs.copyFileSync(path.join(dir, 'wake-target.json'), path.join(dir, 'assigned.json'));
      }
      if (path.basename(dst) === process.env.AT) stop(path.dirname(dst));
    };
    const link = fs.linkSync;
    fs.linkSync = (src, dst) => {
      link(src, dst);
      if (path.basename(dst) === process.env.AT) stop(path.dirname(dst));
    };
    cp.spawn = (cmd, args) => {
      if (process.env.AT === 'race') {
        const child = new (require('node:events').EventEmitter)();
        child.unref = () => {};
        process.nextTick(() => child.emit('message', { type: 'ready', tasks: [] }));
        return child;
      }
      if (process.env.AT !== 'spawn') process.exit(72);
      stop(args[2]);
    };
  `);
  for (let i = 0; i < 100; i++) {
    const runId = '20250101T000000Z-' + String(i).padStart(6, '0');
    const dir = path.join(runs, runId);
    fs.mkdirSync(dir, { recursive: true });
    put(path.join(dir, 'request.json'), { runId, host: 'codex', args: { tasks: [{ key: 'ticket' }] } });
    put(path.join(dir, 'results.json'), { runId, exitCode: 0, results: [{ task: 'ticket', status: 'done' }] });
  }
  const sample = cascade.observer(runs, 'group', snapshot, env);
  assert.deepEqual(sample().events, []);
  const launch = (at, parent, restartOf) => {
    put(tasks, [{ key: 'ticket', wt: 'tree', restartOf }]);
    const p = spawnSync(process.execPath, ['-r', seam, cli, 'start', '--host', 'codex', '--wake',
      '--cascade', 'group', '--config', cfg, '--tasks', tasks, '--codex-home', path.join(root, 'roles'),
      ...(parent ? ['--parent', parent] : [])], { env: { ...env, AT: at }, encoding: 'utf8' });
    assert.equal(p.status, at === 'race' ? 0 : 71, p.stderr);
    return p.stdout;
  };
  launch('before');
  assert.equal(sample().members.length, 0);
  let parent, previous;
  for (const at of ['request.json', 'wake-target.json', 'spawn', 'spawn']) {
    const dir = launch(at, parent, previous);
    const runId = path.basename(dir);
    const member = sample().members.find(x => x.runId === runId);
    assert.equal(member.parent, parent);
    assert.equal(fs.existsSync(path.join(dir, 'wake-target.json')), at !== 'request.json');
    assert.equal(member.tasks[0].restartOf, previous);
    const stop = { task: 'ticket', status: 'stopped', why: 'admission' };
    put(path.join(dir, 'refused.json'), { ticket: stop });
    const row = sample().rows.find(x => x.runId === runId);
    assert.equal(row.reason, 'admission');
    require('../scripts/chain-coordinator').record(row, { token: row.token, route: 'closed',
      diagnosis: 'refused', evidence: 'log', next: 'none' }, env, snapshot);
    put(path.join(dir, 'results.json'), { runId, exitCode: 3, results: [stop],
      admission: { version: 1, tasks: { ticket: 'refused' } } });
    const final = sample().events.find(x => x.runId === runId);
    assert.equal(final.stops[0].stage, 'closed');
    if (parent) previous = runId;
    parent ||= runId;
  }
  assert.equal(sample().events.length, 4);
  const old = fs.openSync, list = fs.readdirSync;
  let reads = 0, lists = 0;
  try {
    fs.openSync = (...args) => { reads++; return old(...args); };
    fs.readdirSync = (...args) => { lists++; return list(...args); };
    assert.equal(sample().events.length, 4);
    console.log({ reads, lists });
    assert.equal(lists, 4); // admission checks only the four active task directories
    assert.ok(reads < 50);
  } finally { fs.openSync = old; fs.readdirSync = list; }

  // A long-lived subscription can accumulate a history of acknowledged successes.
  const wake = require('../scripts/chain-wake');
  const target = read(path.join(runs, parent, 'request.json')).cascade.target;
  const history = new Set();
  for (let i = 0; i < 100; i++) {
    const runId = '20250201T000000Z-' + String(i).padStart(6, '0');
    const dir = path.join(runs, runId);
    fs.mkdirSync(dir);
    const req = { runId, host: 'codex', coordinatorVersion: 1, cascade: { id: 'group', target },
      args: { config: { sharedDir: root }, tasks: [{ key: 'ticket' }] } };
    req.admissionVersion = 1;
    req.args.tasks.push({ key: 'second' });
    const result = { runId, exitCode: 0, results: req.args.tasks.map(({ key }) => ({ task: key, status: 'done' })),
      admission: { version: 1, tasks: { ticket: 'held', second: 'held' } } };
    fs.mkdirSync(path.join(dir, 'tasks'));
    for (const row of result.results)
      put(path.join(dir, 'tasks', row.task + '.json'), { state: 'ended', result: row });
    put(path.join(dir, 'request.json'), req);
    put(path.join(dir, 'results.json'), result);
    const digest = wake.ackDigest(dir, req, result, target);
    assert.ok(digest);
    put(path.join(dir, 'cascade-ack-' + digest + '.json'), { digest });
    history.add(dir);
  }
  const resume = cascade.observer(runs, 'group', snapshot, env);
  const initial = resume();
  assert.equal(initial.errors.length, 0);
  assert.equal(initial.events.length, 4);
  const [dir] = history, runId = path.basename(dir);
  const resultFile = path.join(dir, 'results.json');
  const registration = path.join(dir, 'tasks', 'second.json');
  const receipt = path.join(dir, fs.readdirSync(dir).find(name => name.startsWith('cascade-ack-')));
  const ack = read(receipt), held = read(registration), result = read(resultFile);
  function measure(changed) {
    const stat = fs.lstatSync, opened = new Set();
    let metadata = 0;
    reads = lists = 0;
    try {
      fs.lstatSync = (...args) => { metadata++; return stat(...args); };
      fs.openSync = (file, ...args) => {
        reads++;
        const member = path.join(runs, path.relative(runs, file).split(path.sep)[0]);
        if (history.has(member)) opened.add(member);
        return old(file, ...args);
      };
      fs.readdirSync = (file, ...args) => {
        lists++;
        assert.notEqual(file, runs);
        return list(file, ...args);
      };
      const tick = resume();
      console.log({ metadata, reads, lists, reopened: opened.size });
      assert.deepEqual([...opened], changed ? [dir] : []);
      assert.equal(lists, changed ? 6 : 4);
      return tick;
    } finally { fs.lstatSync = stat; fs.openSync = old; fs.readdirSync = list; }
  }
  assert.deepEqual(measure(false), initial);
  // A membership correction must invalidate the member even when its receipt stays valid.
  const requestFile = path.join(dir, 'request.json'), original = read(requestFile);
  put(requestFile + '.tmp', { ...original, cascade: { ...original.cascade, parent } });
  fs.renameSync(requestFile + '.tmp', requestFile);
  const corrected = measure(true);
  assert.equal(corrected.members.find(m => m.runId === runId).parent, parent);
  assert.deepEqual(measure(false), corrected);
  put(requestFile, original);
  assert.deepEqual(measure(true), initial);
  const fresh = () => cascade.observer(runs, 'group', snapshot, env)();
  for (const invalid of [null, { state: 'broken' }]) {
    if (invalid) put(registration, invalid);
    else fs.unlinkSync(registration);
    const tick = resume();
    assert.deepEqual(tick.errors, [{ runId, error: 'unverified publication' }]);
    assert.deepEqual(tick, fresh());
    put(registration, held);
    assert.deepEqual(resume(), initial);
    assert.deepEqual(measure(false), initial);
  }
  fs.unlinkSync(receipt);
  assert.equal(measure(true).events.find(e => e.runId === runId).digest, ack.digest);
  put(receipt, ack);
  assert.deepEqual(measure(true), initial);
  assert.deepEqual(measure(false), initial);

  function replace(revision) {
    put(resultFile + '.tmp', { ...result, revision });
    fs.renameSync(resultFile + '.tmp', resultFile);
  }
  replace(1);
  const changed = measure(true).events.find(e => e.runId === runId);
  assert.notEqual(changed.digest, ack.digest);
  put(path.join(dir, 'cascade-ack-' + changed.digest + '.json'), { digest: changed.digest });
  const received = wake.received;
  try {
    wake.received = (folder, digest) => {
      const confirmed = received(folder, digest);
      if (folder === dir && confirmed) replace(2);
      return confirmed;
    };
    assert.deepEqual(resume(), initial);
  } finally { wake.received = received; }
  const raced = resume();
  assert.notEqual(raced.events.find(e => e.runId === runId).digest, changed.digest);
  assert.deepEqual(raced, fresh());

  const other = { ...env, CODEX_THREAD_ID: 'new-chat', AT: 'wake-target.json' };
  const waiting = cascade.observer(runs, 'group', snapshot, other);
  assert.deepEqual(waiting().members, []);
  const switchChat = spawnSync(process.execPath, ['-r', seam, cli, 'status', runId, '--wake', '--config', cfg],
    { env: other, encoding: 'utf8' });
  assert.equal(switchChat.status, 71, switchChat.stderr);
  assert.equal(waiting().events[0].runId, runId);
  assert.ok(!resume().members.some(m => m.runId === runId));

  // Also move a still-cached success. The old observer has no open result to force a read.
  const cachedId = path.basename([...history][1]);
  const move = spawnSync(process.execPath, ['-r', seam, cli, 'status', cachedId, '--wake', '--config', cfg],
    { env: other, encoding: 'utf8' });
  assert.equal(move.status, 71, move.stderr);
  assert.ok(!resume().members.some(m => m.runId === cachedId), 'cached member leaked after reassignment');
  const moved = waiting().events.find(e => e.runId === cachedId);
  assert.ok(moved && moved.generation !== target.generation);
  console.log({ cachedId, thread: other.CODEX_THREAD_ID, moved });

  const started = JSON.parse(launch('race'));
  const assigned = read(path.join(started.runDir, 'assigned.json'));
  assert.equal(assigned.thread, 'new-chat');
  assert.deepEqual(started.wake, assigned);
  assert.deepEqual(read(path.join(started.runDir, 'wake-target.json')), assigned);
} finally { fs.rmSync(root, { recursive: true, force: true }); }
