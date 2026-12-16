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
      if (path.basename(dst) === process.env.AT) stop(path.dirname(dst));
    };
    const link = fs.linkSync;
    fs.linkSync = (src, dst) => {
      link(src, dst);
      if (path.basename(dst) === process.env.AT) stop(path.dirname(dst));
    };
    cp.spawn = (cmd, args) => {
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
    assert.equal(p.status, 71, p.stderr);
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
      diagnosis: 'refused', evidence: 'log', next: 'none' });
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
    const result = { runId, exitCode: 0, results: [{ task: 'ticket', status: 'done' }] };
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
  const reread = new Set();
  reads = lists = 0;
  try {
    fs.openSync = (file, ...args) => {
      reads++;
      if (path.basename(file) === 'results.json' && history.has(path.dirname(file)))
        reread.add(path.dirname(file));
      return old(file, ...args);
    };
    fs.readdirSync = (...args) => { lists++; return list(...args); };
    assert.deepEqual(resume().events, initial.events);
  } finally { fs.openSync = old; fs.readdirSync = list; }
  console.log({ reads, lists, reread: reread.size, history: history.size });
  assert.ok(reread.size < history.size, 'idle tick reopened every acknowledged result');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
