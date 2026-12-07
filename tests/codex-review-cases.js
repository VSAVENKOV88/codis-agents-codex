'use strict';
// Run only against the isolated profile of chain-run.test.js.
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const policy = require('../scripts/codex-review');
const [, , file, wt, head, other] = process.argv;
const { config } = require('../scripts/config').load(file);
const dir = policy.profile(true);
const ledger = path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.json')));
const task = { key: 'old', branch: 'old' };
const old = path.join(config.sharedDir, 'runs', 'old-run', 'tasks');
fs.mkdirSync(old, { recursive: true });
fs.writeFileSync(path.join(old, 'old.json'), JSON.stringify({ result: { counts: { analyst: 'rejection', rejections: 1 } } }));
const gate = policy.open(dir, config, 'one');
const next = policy.open(dir, config, 'two');
assert.throws(() => gate.begin(task, { wt }, head), /legacy run old-run/);
assert.throws(() => next.begin({ ...task, analystFirst: true }, { wt }, head), /owner decision/);

const t = { key: 'new', branch: 'new' };
const ctx = { wt: other };
const { spawnSync } = require('child_process');
const foreign = fs.mkdtempSync(path.join(config.worktreeRoot, 'foreign-'));
assert.equal(spawnSync('git', ['init', '-q', foreign]).status, 0);
assert.throws(() => gate.begin(t, { wt: foreign }, head), /does not belong/);
gate.begin(t, ctx, head);
assert.throws(() => next.begin(t, ctx, head), /unsettled/);
assert.throws(() => next.begin({ ...t, key: 'alias' }, { wt }, head), /another task/);
assert.equal(gate.reject(t.key), false);
gate.finish(t.key, { status: 'stopped' }, head);
const reset = { ...t, priorReason: 'reset' };
next.begin(reset, ctx, head);
assert.equal(reset.prior.rejections, 1);
assert.equal(next.reject(t.key), false);
next.finish(t.key, { status: 'stopped' }, head);
assert.throws(() => gate.begin(t, ctx, head), /fresh analyst/);
gate.begin({ ...t, analystFirst: true }, ctx, head);
const ownerState = JSON.parse(fs.readFileSync(ledger));
ownerState.tasks.find(x => x.key === 'new').owner = { pid: process.pid };
fs.writeFileSync(ledger, JSON.stringify(ownerState));
const saved = fs.readFileSync(ledger);
fs.writeFileSync(ledger, '{');
assert.throws(() => gate.reject(t.key), SyntaxError);
fs.writeFileSync(ledger, saved);
assert.throws(() => gate.finish(t.key, { status: 'done' }, head), /not recorded/);
assert.throws(() => next.begin(t, ctx, head), /unsettled/);

const recover = () => spawnSync(process.execPath, [require.resolve('../scripts/codex-review'), 'recover',
  file, 'new', 'one', head, 'inspect lost write'], { encoding: 'utf8' });
assert.match(recover().stderr, /not confirmed dead/);
const snapshot = JSON.parse(saved);
snapshot.tasks.find(x => x.key === 'new').owner = { pid: 2147483646 };
fs.writeFileSync(ledger, JSON.stringify(snapshot));
const recovered = recover();
assert.equal(recovered.status, 0, recovered.stderr);
assert.throws(() => next.begin({ ...t, analystFirst: true }, ctx, head), /owner decision/);

// The first protected restart of an older successful run also needs its current predecessor.
const before = path.join(config.sharedDir, 'runs', 'prior-success');
const folder = path.join(config.sharedDir, 'legacy');
fs.mkdirSync(path.join(before, 'tasks'), { recursive: true });
fs.mkdirSync(folder);
const write = (name, data) => fs.writeFileSync(path.join(before, name), JSON.stringify(data));
const legacy = { key: 'legacy', branch: require('../scripts/trusted-git').out(
  ['-C', config.repoDir, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim() };
const row = { task: legacy.key, status: 'done', counts: { rejections: 0 } };
write('request.json', { runId: 'prior-success', args: { config, tasks: [legacy] } });
write('results.json', { runId: 'prior-success', results: [row] });
write('tasks/legacy.json', { state: 'ended', result: row });
fs.writeFileSync(path.join(folder, 'BRIEF.md'), 'run: prior-success ' + before + '\n');
const managed = policy.open(dir, config, 'new-success', { pid: process.pid });
const priorCtx = { wt: config.repoDir, dir: folder };
assert.throws(() => managed.begin(legacy, priorCtx, head), /expected restart of prior-success/);
const auth = { runId: 'prior-success', task: legacy.key, effect: 'restart', token: 'b'.repeat(32) };
write('handoff.restart-legacy.json', auth);
const proof = 'c'.repeat(32);
write('handoff.restart.confirmed-legacy.json', { ...auth, digest: require('crypto').createHash('sha256').update(proof).digest('hex') });
assert.throws(() => managed.begin({ ...legacy, restartOf: auth.runId, restartToken: auth.token }, priorCtx, head), /mismatch/);
managed.begin({ ...legacy, restartOf: auth.runId, restartToken: proof }, priorCtx, head);
managed.finish(legacy.key, { status: 'done' }, head);

const infra = { key: 'infra', branch: legacy.branch };
const context = { wt: config.repoDir };
const attempt = id => policy.open(dir, config, id);
for (const [id, stage] of [['a', 'host'], ['b', 'full'], ['c', 'full']]) {
  attempt(id).begin(infra, context, head);
  attempt(id).finish(infra.key, { status: 'stopped', infrastructureStage: stage }, head);
}
const diagnosis = { run: 'c', head, cause: 'missing log', fix: 'correct path' };
const diagnosed = { ...infra, infrastructureReview: diagnosis };
assert.throws(() => attempt('d').begin(infra, context, head), /diagnosis/);
for (const patch of [{ run: 'b' }, { head: 'bad' }, { cause: ' ' }, { fix: '' }])
  assert.throws(() => attempt('d').begin({ ...infra, infrastructureReview: { ...diagnosis, ...patch } }, context, head), /diagnosis/);
attempt('d').begin(diagnosed, context, head);
attempt('d').finish(infra.key, { status: 'stopped', infrastructureStage: 'full' }, head);
assert.throws(() => attempt('e').begin(diagnosed, context, head), /diagnosis/);
const state = JSON.parse(fs.readFileSync(ledger)).tasks.find(r => r.key === 'infra');
assert.equal(state.count, 0);
assert.equal(state.infrastructure.count, 3);
assert.equal(state.diagnoses.length, 1);

// Write and consume a checkpoint in the isolated ledger with a confirmed handoff.
const cp = require('../scripts/codex-continuation');
const work = require('child_process').execFileSync;
const git = (cwd, ...args) => work('git', args, { cwd, encoding: 'utf8' }).trim();
const ticketTree = path.join(config.worktreeRoot, 'resume-checkout');
git(config.repoDir, 'worktree', 'add', '-q', '-b', 'resume-checkout', ticketTree, head);
const sha = git(ticketTree, 'rev-parse', 'HEAD');
const branch = git(ticketTree, 'branch', '--show-current');
const taskDir = path.join(config.sharedDir, 'resume-real');
fs.mkdirSync(taskDir);
const report = (name, value) => fs.writeFileSync(path.join(taskDir, name + '.md'), value);
report('BRIEF', 'acceptance\n');
report('prog', 'ready');
report('test', 'missing host evidence');
const inputs = { key: 'resume-real', branch, codexFacts: { name: 'task', untracked: [] }, noAnalysis: 'tail' };
const target = { wt: ticketTree, dir: taskDir };
const counts = { testerReds: 1, trainReds: 0, rejections: 1, mechanism: true };
const stopped = { task: inputs.key, status: 'stopped', confirmedHead: sha, infrastructureStage: 'tester', counts };
const run = 'resume-before';
const origin = path.join(config.sharedDir, 'runs', run);
fs.mkdirSync(path.join(origin, 'tasks'), { recursive: true });
const save = (f, v) => fs.writeFileSync(path.join(origin, f + '.json'), JSON.stringify(v));
const owner = { pid: process.pid };
const startGate = policy.open(dir, config, run, owner);
startGate.begin(inputs, target, sha);
startGate.reject(inputs.key);
report('BRIEF', 'acceptance\nrun: ' + run + ' ' + origin + ' pid 123 host codex 2026-12-07\n');
save('request', { runId: run, args: { config, tasks: [inputs] } });
save('results', { runId: run, results: [stopped] });
save('tasks/' + inputs.key, { state: 'ended', result: stopped });
startGate.finish(inputs.key, stopped, sha);
const rr = JSON.parse(fs.readFileSync(ledger)).tasks.find(r => r.key === inputs.key);
assert.equal(rr.continuation?.at, 'tester', JSON.stringify(rr));
const claim = { ...auth, runId: run, task: inputs.key };
save('handoff.restart-' + inputs.key, claim);
save('handoff.restart.confirmed-' + inputs.key, { ...claim, digest: require('crypto').createHash('sha256').update(proof).digest('hex') });
const again = { ...inputs, restartOf: run, restartToken: proof, prior: {}, start: 'logs ready' };
const getProof = t => cp.inputs(t, target, config, git);
const valid = getProof(again);
const matrixTask = { ...inputs, analystFirst: true };
delete matrixTask.noAnalysis;
const initial = getProof(matrixTask);
assert.equal(cp.capture(stopped, sha, initial, initial, 1), null);
report('analyst', 'case matrix');
const reused = { ...inputs, analysis: path.join(taskDir, 'analyst.md') };
delete reused.noAnalysis;
assert.equal(cp.capture(stopped, sha, initial, getProof(reused), 1).at, 'tester');
fs.unlinkSync(path.join(taskDir, 'analyst.md'));
const choose = (r = rr, t = again, h = sha) => cp.choose(r, t, h, getProof(t));
assert.equal(choose().resumeAt, 'tester');
for (const patch of [{ state: 'blocked' }, { count: 2 }, { run: 'old' }, { state: 'approved' }])
  assert.equal(choose({ ...rr, ...patch }), null);
for (const patch of [{ accept: 'changed' }, { security: true }, { analystFirst: true }, { mode: 'light' }, { resumeAt: 'train' }])
  assert.equal(choose(rr, { ...again, ...patch }), null);
assert.equal(choose(rr, again, 'f'.repeat(40)), null);
report('test', 'changed');
assert.equal(choose(), null);
report('test', 'missing host evidence');
report('BRIEF', 'changed');
assert.equal(choose(), null);
report('BRIEF', 'acceptance\nrun: ' + run + ' ' + origin + ' pid 123 host codex 2026-12-07\n');
for (const patch of [{ signal: 'SIGTERM' }, { confirmedHead: 'wrong' }, { infrastructureStage: 'programmer' },
  { status: 'done' }, { leftovers: ['artifact'] }, { infrastructureStage: 'train' }])
  assert.equal(cp.capture({ ...stopped, ...patch }, sha, valid, valid, 1), null);
for (const stage of ['review', 'train']) {
  const after = { ...valid, reports: { ...valid.reports, review: 'done' } };
  const point = cp.capture({ ...stopped, infrastructureStage: stage, train: { verdict: 'environment' } }, sha, valid, after, 1);
  assert.equal(cp.choose({ ...rr, continuation: point, infrastructure: { stage } }, again, sha, after).resumeAt, stage);
}
const successor = policy.open(dir, config, 'resume-after', owner);
assert.throws(() => successor.begin({ ...again, restartToken: '0'.repeat(32) }, target, sha), /mismatch/);
successor.begin(again, target, sha);
assert.equal(again.resumeAt, 'tester');
assert.deepEqual(again.prior, counts);
assert.equal(again.head, sha);
assert.equal(successor.verify(inputs.key), true);
fs.writeFileSync(path.join(ticketTree, 'unexpected.txt'), 'change');
assert.equal(successor.verify(inputs.key), false);
assert.equal(JSON.parse(fs.readFileSync(ledger)).tasks.find(r => r.key === inputs.key).continuation, undefined);
successor.finish(inputs.key, { status: 'done' }, sha);
