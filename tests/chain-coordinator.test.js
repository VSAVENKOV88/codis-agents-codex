'use strict';
require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const C = require('../scripts/chain-coordinator');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coord stops-')));
const runId = '20261207T165240Z-f1fc27';
const dir = path.join(root, 'runs', runId);
const cfg = path.join(root, 'project config.json');
const put = (file, data) => fs.writeFileSync(file, JSON.stringify(data));
const run = (...args) => spawnSync(process.execPath, [path.resolve(__dirname, '../scripts/chain-run.js'),
  ...args, '--config', cfg], { encoding: 'utf8' });
function read(...args) {
  const p = run(...args);
  assert.equal(p.status, 0, p.stderr);
  return JSON.parse(p.stdout);
}
try {
  fs.mkdirSync(path.join(dir, 'tasks'), { recursive: true });
  put(cfg, { repoDir: root, worktreeRoot: root, sharedDir: root, guardCommand: 'true {wt}' });
  const req = { runId, coordinatorVersion: 1, host: 'codex', args: { config: { sharedDir: root },
    tasks: [{ key: 'a' }, { key: 'b' }] } };
  const save = r => put(path.join(dir, 'request.json'), r);
  save({ ...req, launcher: { pid: 2147483646, lstart: 'gone' } });
  assert.equal(read('status', '--inbox').rows.length, 2);
  save(req);
  const a = { task: 'a', status: 'stopped', why: 'review limit', decisionRequired: true,
    decision: { head: 'a'.repeat(40) } };
  const b = { task: 'b', status: 'done' };
  const finish = (results, exitCode) => put(path.join(dir, 'results.json'), { runId, results, exitCode });
  const running = { state: 'running' };
  const refusal = { task: 'a', status: 'stopped', why: 'the programmer returned no result',
    adapter: [{ label: 'prog:a#1', outcome: 'crashed', cause: 'unknown',
      error: 'turn.failed: This content was flagged for possible cybersecurity risk. Private details' }] };
  const incident = { state: 'finished', results: [refusal, b], exitCode: 3 };
  const [notice] = C.actions(dir, req, incident);
  assert.equal(notice.cause, 'cybersecurity-risk');
  assert.equal(notice.stage, 'analysis');
  assert.equal(notice.autoRetry, false);
  assert(!JSON.stringify(notice).includes('Private details'));
  assert.equal(C.actions(dir, { ...req, host: 'claude' }, incident).length, 0);
  assert.deepEqual(C.actions(dir, req, running), []);
  put(path.join(dir, 'refused.json'), { a });
  const early = C.actions(dir, req, running);
  assert.equal(early.length, 1);
  assert.equal(early[0].task, 'a');
  fs.unlinkSync(path.join(dir, 'refused.json'));
  put(path.join(dir, 'tasks/a.json'), { state: 'ended', result: a });
  assert.deepEqual(C.actions(dir, req, running), early);
  assert.equal(C.actions(dir, req, { state: 'dead' }).length, 2);
  finish([a, b], 3);
  assert.deepEqual(read('status', runId).coordinator, early);
  assert.deepEqual(read('status', '--inbox').rows, early);
  assert.equal(early[0].approvalRequired, true);
  const report = path.join(root, 'report.json');
  const write = input => put(report, input);
  const args = ['handoff', '--report', report, '--run', runId];
  write({ token: early[0].token });
  assert.notEqual(run(...args).status, 0);
  const input = { token: early[0].token, diagnosis: 'race', evidence: 'trace', next: 'review', route: 'owner' };
  write(input);
  finish([{ ...a, decision: { head: 'b'.repeat(40) } }, b], 3);
  assert.notEqual(run(...args).status, 0);
  finish([a, b], 3);
  assert.equal(read(...args).route, 'owner');
  assert.notEqual(run(...args).status, 0);
  assert.equal(read('status', '--inbox').rows.length, 0);
  assert.equal(read('status', runId).results[0].decisionRequired, true);
  assert.notEqual(run('status', '--inbox', '--report', report, '--run', runId).status, 0);
  assert.notEqual(run('status', '--inbox', '--run', '20261207T165240Z-000000').status, 0);
  assert.equal(read('status', runId).coordinator[0].stage, 'owner');
  for (const why of ['host', 'network', 'train', 'environment', 'question', 'SIGTERM', 'unknown']) {
    finish([{ task: 'a', why, status: 'stopped' }, b], 3);
    assert.equal(read('status', '--inbox').rows[0].reason, why);
  }
  finish([{ ...a, hostMutations: ['C23a', 'C28b'] }, b], 3);
  assert.deepEqual(read('status', '--inbox').rows[0].hostMutations, ['C23a', 'C28b']);
  finish([{ ...a, hostMutations: ['../unsafe'] }, b], 3);
  assert.equal(read('status', runId).coordinator[0].hostMutations, undefined);
  finish([null, b], 4);
  assert.equal(read('status', '--inbox').rows[0].reason, 'missing task result');
  finish([{ task: 'a', status: 'done' }, b], 143);
  assert.equal(read('status', '--inbox').rows[0].task, null);
  finish([{ task: 'a', status: 'done' }, b], 0);
  assert.deepEqual(read('status', '--inbox').rows, []);
  finish([a, { task: 'b', status: 'stopped', why: 'train' }], 3);
  save({ ...req, coordinatorVersion: undefined });
  assert.deepEqual(read('status', '--inbox').rows, []);
  assert.equal(read('status', '--inbox', '--run', runId).rows[0].task, 'b');
  save({ ...req, host: 'claude' });
  assert.deepEqual(read('status', '--inbox').rows, []);
  assert.equal(read('status', runId).coordinator, undefined);
  console.log('PASS coordinator stops, replay, mixed results, recovery and host isolation');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
