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
const CO = require('../scripts/chain-coordinator');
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
const stopped = { task: inputs.key, status: 'stopped', stopHead: sha, confirmedHead: sha, infrastructureStage: 'tester', counts,
  leftovers: ['tester: process 11', 'end: process 12'] };
const run = 'resume-before';
const origin = path.join(config.sharedDir, 'runs', run);
fs.mkdirSync(path.join(origin, 'tasks'), { recursive: true });
const save = (f, v) => fs.writeFileSync(path.join(origin, f + '.json'), JSON.stringify(v));
const owner = { pid: process.pid };
const requestBefore = { host: 'codex', profile: dir, coordinatorVersion: 1, runId: run, args: { config, tasks: [inputs] } };
const resultBefore = { runId: run, exitCode: 3, admission: { version: 1, tasks: { [inputs.key]: 'held' } }, results: [stopped] };
const startGate = policy.open(dir, config, run, owner);
startGate.begin(inputs, target, sha);
startGate.reject(inputs.key);
report('BRIEF', 'acceptance\nrun: ' + run + ' ' + origin + ' pid 123 host codex 2026-12-07\n');
save('request', requestBefore);
save('results', resultBefore);
save('tasks/' + inputs.key, { state: 'ended', result: stopped });
startGate.finish(inputs.key, stopped, sha);
const rr = JSON.parse(fs.readFileSync(ledger)).tasks.find(r => r.key === inputs.key);
assert.equal(rr.continuation?.at, 'tester', JSON.stringify(rr));
const claim = { ...auth, runId: run, task: inputs.key };
save('handoff.restart-' + inputs.key, claim);
save('handoff.restart.confirmed-' + inputs.key, { ...claim, digest: require('crypto').createHash('sha256').update(proof).digest('hex') });
const again = { ...inputs, restartOf: run, restartToken: proof, prior: counts, start: 'logs ready' };
const getProof = t => cp.inputs(t, target, config, git);
const valid = getProof(again);
assert.deepEqual(cp.capture({ ...stopped, leftovers: [] }, sha, valid, valid, 1), rr.continuation,
  'Empty cleanup and completed removals yield the same checkpoint');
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
for (const patch of [{ signal: 'SIGTERM' }, { confirmedHead: 'wrong' }, { confirmedHead: undefined },
  { infrastructureStage: 'programmer' }, { status: 'done' }, { infrastructureStage: 'train' }])
  assert.equal(cp.capture({ ...stopped, ...patch }, sha, valid, valid, 1), null);
for (const stage of ['review', 'train']) {
  const after = { ...valid, reports: { ...valid.reports, review: 'done' } };
  const point = cp.capture({ ...stopped, infrastructureStage: stage, train: { verdict: 'environment' } }, sha, valid, after, 1);
  assert.equal(cp.choose({ ...rr, continuation: point, infrastructure: { stage } }, again, sha, after).resumeAt, stage);
}
const successor = policy.open(dir, config, 'resume-after', owner);
assert.throws(() => successor.begin({ ...again }, target, sha), /diagnosis/);
const checkpointAction = CO.actions(origin, requestBefore, { ...resultBefore, state: 'finished' })[0];
assert.equal(checkpointAction.approvalRequired, false);
CO.record(checkpointAction, { token: checkpointAction.token, diagnosis: 'tester infrastructure',
  evidence: 'reports on the stopped run', next: again.start, route: 'coordinator' });
assert.throws(() => successor.begin({ ...again, prior: { ...counts, testerReds: 0 } }, target, sha), /exact prior/,
  'The coordinator cannot choose a checkpoint with mismatched prior');
assert.throws(() => successor.begin({ ...again }, target, 'f'.repeat(40)), /diagnosis/);
save('tasks/' + inputs.key, { state: 'ended', result: { ...stopped, leftovers: [] } });
assert.throws(() => successor.begin({ ...again }, target, sha), /diagnosis/,
  'The coordinator cannot choose a checkpoint with a mismatched registered result');
save('tasks/' + inputs.key, { state: 'ended', result: stopped });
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

// A 0.4.73 tester stop after successful removals has no checkpoint to resume from.
{
  const key = 'legacy-tester-cleanup';
  const source = 'legacy-tester-before';
  const wt = path.join(config.worktreeRoot, key);
  git(config.repoDir, 'worktree', 'add', '-q', '-b', key, wt, sha);
  const folder = path.join(config.sharedDir, key);
  fs.mkdirSync(folder);
  const context = { wt, dir: folder };
  const task = { key, branch: key, codexFacts: {}, noAnalysis: 'tail' };
  const gate = policy.open(dir, config, source, owner);
  const runDir = path.join(config.sharedDir, 'runs', source);
  fs.writeFileSync(path.join(folder, 'BRIEF.md'), 'acceptance\nrun: ' + source + ' ' + runDir + ' pid 123 host codex 2026-12-07\n');
  gate.begin(task, context, sha);

  const counts = { testerReds: 0, trainReds: 0, rejections: 0 };
  const row = { task: key, status: 'stopped', stopHead: sha, infrastructureStage: 'tester', counts,
    leftovers: ['tester: process 11', 'tester: process 12'] };
  const request = { ...requestBefore, runId: source, pluginVersion: '0.4.73', args: { config, tasks: [task] } };
  const result = { runId: source, exitCode: 3, admission: { version: 1, tasks: { [key]: 'held' } }, results: [row] };
  fs.mkdirSync(path.join(runDir, 'tasks'), { recursive: true });
  const save = (name, data) => fs.writeFileSync(path.join(runDir, name + '.json'), JSON.stringify(data));
  save('request', request);
  save('results', result);
  save('tasks/' + key, { state: 'ended', result: row });
  gate.finish(key, row, sha);
  const previous = JSON.parse(fs.readFileSync(ledger)).tasks.find(entry => entry.key === key);
  assert.equal(previous.count, 0);
  assert.equal(previous.continuation, undefined);

  const handoff = { ...auth, runId: source, task: key };
  save('handoff.restart-' + key, handoff);
  save('handoff.restart.confirmed-' + key, { ...handoff,
    digest: require('crypto').createHash('sha256').update(proof).digest('hex') });
  const start = 'Continue with the committed implementation after diagnosing the tester stop';
  const next = { ...task, restartOf: source, restartToken: proof, prior: { ...counts }, start };
  const restart = policy.open(dir, config, 'legacy-tester-after', owner);
  assert.throws(() => restart.begin({ ...next }, context, sha), /coordinator diagnosis required/);

  const [action] = CO.actions(runDir, request, { ...result, state: 'finished' });
  assert.equal(action.approvalRequired, false);
  CO.record(action, { token: action.token, diagnosis: 'tester infrastructure',
    evidence: 'two resources were removed and final cleanup succeeded', next: start, route: 'coordinator' });
  assert.doesNotThrow(() => restart.begin(next, context, sha),
    'L1: admit an ordinary restart of the historical tester stop after successful removals');
  assert.deepEqual(next.prior, counts);
  assert.equal(next.start, start);
  assert.equal(next.resumeAt, undefined);
  assert.equal(context.continued, undefined);
  restart.finish(key, { status: 'done' }, sha);
}

// A stopped tester after an owner-approved fresh analysis. The local workflow count is not the ledger count.
fs.unlinkSync(path.join(ticketTree, 'unexpected.txt'));
report('analyst', 'case matrix');
const full = { ...matrixTask, wt: ticketTree, restartOf: 'before-limit', prior: { ...counts, rejections: 2 } };
const retry = { ...reused, wt: ticketTree, restartOf: run, restartToken: proof, prior: { rejections: 0 } };
const halt = { ...stopped, counts: full.prior, stopHead: sha, analysis: { mode: 'run' } };
const request = { host: 'codex', profile: dir, pluginVersion: '0.4.62', runId: run, args: { config, tasks: [full] } };
save('request', request);
save('results', { runId: run, exitCode: 3, admission: { version: 1, tasks: { [inputs.key]: 'held' } }, results: [halt] });
save('tasks/' + inputs.key, { state: 'ended', result: halt });
const data = JSON.parse(fs.readFileSync(ledger));
const entry = data.tasks.find(x => x.key === inputs.key);
delete entry.testerPolicy; // Pre-upgrade ledger.
Object.assign(entry, { state: 'blocked', count: 4, head: sha, run, infrastructure: { stage: 'tester', count: 1 },
  decisions: [{ run: 'before-limit', head: sha }], successors: [{ source: 'before-limit', run }] });
fs.writeFileSync(ledger, JSON.stringify(data));
const adminTest = (cmd, digest = 'missing') => spawnSync(process.execPath, [require.resolve('../scripts/codex-review'),
  cmd, file, inputs.key, run, sha, 'checked tester evidence', digest], { encoding: 'utf8' });
const inbox = () => CO.actions(origin, request, { state: 'finished', exitCode: 3, results: [halt] })[0];
assert.equal(inbox().approvalRequired, true);
assert.equal(inbox().ledger.count, 4);
assert.equal(CO.actions(origin, { ...request, profile: '/wrong' }, { state: 'finished', results: [halt] })[0].approvalRequired, null);
const activeGate = policy.open(dir, config, 'tester-resumed', owner);
assert.throws(() => activeGate.begin({ ...retry }, target, sha), /owner decision/);
const inspect = adminTest('inspect-tester');
assert.equal(inspect.status, 0, inspect.stderr);
const point = JSON.parse(inspect.stdout);
assert.equal(point.ledgerCount, 4);
assert.equal(point.counts.rejections, 2);
assert.equal(cp.choose({ ...entry, state: 'approved', continuation: point }, retry, sha, getProof(retry)), null);
assert.equal(cp.capture(halt, sha, getProof(retry), getProof(retry), 4, false), null);
assert.equal(cp.capture({ ...halt, infrastructureStage: 'review' }, sha, getProof(retry), getProof(retry), 4, true), null);
assert.equal(cp.capture({ ...halt, decisionRequired: true }, sha, getProof(retry), getProof(retry), 4, true), null);
assert.notEqual(adminTest('approve-tester').status, 0);
report('test', 'edited after inspection');
assert.notEqual(adminTest('approve-tester', point.digest).status, 0);
report('test', 'missing host evidence');
const approved = adminTest('approve-tester', point.digest);
assert.equal(approved.status, 0, approved.stderr);
assert.equal(inbox().approvalRequired, false);
assert.notEqual(adminTest('approve-tester', point.digest).status, 0);
assert.throws(() => activeGate.begin({ ...full }, target, sha), /restart|checkpoint/);
assert.throws(() => activeGate.begin({ ...retry, resumeAt: 'review' }, target, sha), /checkpoint/);
assert.throws(() => activeGate.begin({ ...retry, restartToken: '0'.repeat(32) }, target, sha), /mismatch/);
report('prog', 'changed');
assert.throws(() => activeGate.begin({ ...retry }, target, sha), /checkpoint/);
report('prog', 'ready');
activeGate.begin(retry, target, sha);
assert.equal(retry.resumeAt, 'tester');
assert.equal(retry.prior.rejections, 2);
assert.equal(activeGate.verify(inputs.key), true);
assert.equal(activeGate.reject(inputs.key), true);
activeGate.finish(inputs.key, { ...halt, decisionRequired: true }, sha);
assert.equal(inbox().ledger.count, 5);
assert.equal(inbox().approvalRequired, true);
assert.equal(inbox().ledger.checkpoint, null);
assert.throws(() => activeGate.begin(retry, target, sha), /owner decision/);

// New ledger: use the stored proof and preserve the original review ceiling on an infrastructure stop.
const nativeRow = { ...entry, state: 'approved', run: 'full-source', decisions: [{ run: 'full-source', head: sha }],
  testerPolicy: 1, successors: [] };
delete nativeRow.infrastructure;
const nativeState = JSON.parse(fs.readFileSync(ledger));
nativeState.tasks = nativeState.tasks.map(r => r.key === inputs.key ? nativeRow : r);
fs.writeFileSync(ledger, JSON.stringify(nativeState));
const freshTask = { ...full };
delete freshTask.restartOf;
const nativeGate = policy.open(dir, config, run, owner);
nativeGate.begin(freshTask, { ...target }, sha);
nativeGate.finish(inputs.key, halt, sha);
assert.equal(inbox().ledger.checkpoint, 'tester');
assert.equal(inbox().approvalRequired, true);
save('request', { ...request, pluginVersion: 'next', args: { config, tasks: [freshTask] } });
const inspectNative = adminTest('inspect-tester');
assert.equal(inspectNative.status, 0, inspectNative.stderr);
report('test', 'replacement report');
assert.notEqual(adminTest('inspect-tester').status, 0);
report('test', 'missing host evidence');
assert.equal(adminTest('approve-tester', JSON.parse(inspectNative.stdout).digest).status, 0);
const nativeResume = policy.open(dir, config, 'native-retry', owner);
const nativeTask = { ...reused, wt: ticketTree, restartOf: run, restartToken: proof };
nativeResume.begin(nativeTask, { wt: ticketTree, dir: taskDir }, sha);
assert.equal(nativeTask.resumeAt, 'tester');
assert.equal(nativeResume.verify(inputs.key), true);
assert.equal(nativeTask.prior.rejections, 2);
assert.equal(inbox().ledger.count, 4);
assert.equal(inbox().ledger.checkpoint, null);
nativeResume.finish(inputs.key, { status: 'done' }, sha);

// A checked return is specific to a blocked task and its original report.
const AC = require('../scripts/analysis-check');
const digestOf = s => require('crypto').createHash('sha256').update(s).digest('hex');
const stoppedReview = { ...halt, decisionRequired: true };
delete stoppedReview.infrastructureStage;
save('results', { runId: run, exitCode: 3, admission: { version: 1, tasks: { [inputs.key]: 'held' } }, results: [stoppedReview] });
save('tasks/' + inputs.key, { state: 'ended', result: stoppedReview });
const blockedState = JSON.parse(fs.readFileSync(ledger));
const blockedRow = blockedState.tasks.find(x => x.key === inputs.key);
Object.assign(blockedRow, { state: 'blocked', run, head: sha, count: 5 });
const resetLedger = () => fs.writeFileSync(ledger, JSON.stringify(blockedState));
resetLedger();
const baseBrief = fs.readFileSync(path.join(taskDir, 'BRIEF.md'), 'utf8');
const doc = path.join(taskDir, 'analysis-' + run + '.md');
const priorBody = 'Codex-return: ' + [inputs.key, run, sha, digestOf(baseBrief)].join(' ') + '\nearlier analysis';
const earlierSha = digestOf(priorBody);
const earlierReport = '# Analysis check\nAnalysis-sha256: ' + earlierSha + '\nTasks: ' + inputs.key +
  '\nVerdict: changes-needed\nSignificant gaps: 1\n\n## Gaps\n| G2 | case | yes | fix | 2 |\n\n## Closure\n';
const historyFile = doc.slice(0, -3) + '.check.md';
fs.writeFileSync(doc, priorBody);
const priorPrep = AC.main(['prepare','--shared',config.sharedDir,'--analysis',doc,'--worktree',ticketTree,'--task',inputs.key,'--model','test']);
assert.equal(priorPrep.code, 0, priorPrep.message);
const priorPrefix = path.join(priorPrep.out.dir, 'runs', '1.');
fs.writeFileSync(priorPrefix + 'running', JSON.stringify({ pid: process.pid }));
fs.writeFileSync(priorPrefix + 'exit', '0');
fs.writeFileSync(priorPrefix + 'json', JSON.stringify({ analysisSha256: earlierSha, tasks: [inputs.key],
  verdict: 'changes-needed', significantGaps: 1, report: earlierReport }));
assert.equal(AC.main(['collect','--shared',config.sharedDir,'--analysis',doc,'--run','1','--append']).code, 0);
const body = priorBody + '\ncoordinator amendment';
fs.writeFileSync(doc, body);
const checkedTask = () => ({ ...reused, codexFacts: {}, wt: ticketTree, analysis: doc, prior: stoppedReview.counts, restartOf: run, restartToken: proof });
const checkGate = policy.open(dir, config, 'checked-successor', owner);
const allow = () => adminTest('inspect-analysis');
assert.notEqual(allow().status, 0);
const checkRoot = path.join(priorPrep.out.dir, 'runs');
const checkFile = priorPrefix + 'json';
const ans = JSON.parse(fs.readFileSync(checkFile));
const originalReport = fs.readFileSync(historyFile, 'utf8');
const historyText = originalReport + '\n## Closure (run 1)\n- G2: fixed BRIEF.md case 2, layer 2\n';
for (const bad of [historyText.replace(earlierSha, digestOf(body)), historyText.replace('gaps: 1', 'gaps: 2'),
    historyText + earlierReport, historyText.replace('G2:', 'G1:'), historyText.replace('fixed', 'owner'),
    historyText + '- G2: fixed duplicate\n', historyText.replace('- G2:', '```\n- G2:')]) {
  fs.writeFileSync(historyFile, bad);
  assert.notEqual(allow().status, 0);
}
fs.writeFileSync(historyFile, historyText);
{
  const old = JSON.parse(fs.readFileSync(path.join(origin, 'request.json')));
  const modern = { ...old, coordinatorVersion: 1 };
  const { confirmedHead, ...legacyStop } = stoppedReview;
  const done = { runId: run, exitCode: 3, admission: { version: 1, tasks: { [inputs.key]: 'held' } }, results: [legacyStop] };
  save('request', modern);
  save('results', done);
  save('tasks/' + inputs.key, { state: 'ended', result: legacyStop });
  const action = () => CO.actions(origin, modern, { ...done, state: 'finished' })[0];
  const next = () => ({ ...checkedTask(), start: 'Close G2 and verify the regression' });
  assert.equal(action().approvalRequired, false);
  assert.throws(() => checkGate.begin(next(), target, sha), /diagnosis/);
  for (const route of ['closed', 'owner', 'coordinator']) {
    CO.record(action(), { token: action().token, diagnosis: 'review', evidence: 'G2', next: next().start, route });
    if (route !== 'coordinator') {
      assert.throws(() => checkGate.begin(next(), target, sha), /diagnosis/);
      fs.unlinkSync(action().report);
    }
  }
  for (const bad of [{ prior: {} }, { start: ' ' }, { priorReason: 'reset' }, { resumeAt: 'tester' }])
    assert.throws(() => checkGate.begin({ ...next(), ...bad }, target, sha), /exact prior/);
  assert.throws(() => checkGate.begin(next(), target, 'f'.repeat(40)), /diagnosis/);
  assert.throws(() => checkGate.begin({ ...next(), restartToken: '0'.repeat(32) }, target, sha), /mismatch/);
  save('tasks/' + inputs.key, { state: 'ended', result: { ...legacyStop, leftovers: [] } });
  assert.throws(() => checkGate.begin(next(), target, sha), /diagnosis/);
  save('tasks/' + inputs.key, { state: 'ended', result: legacyStop });
  const successor = next();
  checkGate.begin(successor, target, sha);
  assert.equal(successor.resumeAt, undefined);
  assert.deepEqual(successor.prior, legacyStop.counts);
  assert.equal(successor.codexFacts.checkedAnalysis, true);
  assert.equal(checkGate.verify(inputs.key), true);
  assert.equal(action().ledger.count, 5);
  assert.throws(() => checkGate.begin(next(), target, sha), /unsettled/);
  // The next chain stops before programming. Keep the authenticated report across a brief correction.
  const second = 'checked-successor';
  const folder = path.join(config.sharedDir, 'runs', second);
  fs.mkdirSync(path.join(folder, 'tasks'), { recursive: true });
  const put = (name, value) => fs.writeFileSync(path.join(folder, name + '.json'), JSON.stringify(value));
  const pre = { ...stoppedReview, why: 'host check failed', infrastructureStage: 'host', decisionRequired: false, counts: { ...stoppedReview.counts } };
  assert.equal(pre.counts.trainReds, 0);
  delete pre.counts.trainReds; // Host stops before 0.4.80 omitted explicit zero counters.
  checkGate.finish(inputs.key, pre, sha);
  const req2 = { ...modern, runId: second, args: { config, tasks: [next()] } };
  const done2 = { runId: second, exitCode: 3, admission: { version: 1, tasks: { [inputs.key]: 'held' } }, results: [pre] };
  put('request', req2);
  put('results', done2);
  put('tasks/' + inputs.key, { state: 'ended', result: pre });
  put('handoff.restart-' + inputs.key, { ...claim, runId: second });
  put('handoff.restart.confirmed-' + inputs.key, { ...claim, runId: second, digest: digestOf(proof) });
  report('BRIEF', 'corrected preflight instructions\nrun: ' + second + ' ' + folder + ' pid 123 host codex 2026-12-07\n');
  const stop = CO.actions(folder, req2, { ...done2, state: 'finished' })[0];
  CO.record(stop, { token: stop.token, diagnosis: 'preflight', evidence: 'brief', next: 'verify', route: 'coordinator' });
  const third = policy.open(dir, config, 'after-preflight', owner);
  const resume = () => ({ ...next(), restartOf: second, prior: pre.counts });
  fs.writeFileSync(doc, body + ' changed');
  assert.throws(() => third.begin(resume(), target, sha));
  fs.writeFileSync(doc, body);
  third.begin(resume(), target, sha);
  assert.equal(third.verify(inputs.key), true);
  fs.writeFileSync(path.join(taskDir, 'BRIEF.md'), baseBrief);
  assert.equal(third.verify(inputs.key), false);
  fs.rmSync(folder, { recursive: true });
  fs.unlinkSync(action().report);
  save('request', old);
  save('results', { ...done, results: [stoppedReview] });
  save('tasks/' + inputs.key, { state: 'ended', result: stoppedReview });
  resetLedger();
}
{
  const saveLegacy = row => {
    save('results', { runId: run, exitCode: 3, admission: { version: 1, tasks: { [inputs.key]: 'held' } }, results: [row] });
    save('tasks/' + inputs.key, { state: 'ended', result: row });
  };
  const handoff = { ...stoppedReview, analysisHandoff: true };
  saveLegacy(handoff);
  const initialRow = { ...blockedRow };
  for (const count of [0, 1, 2, 5]) {
    Object.assign(blockedRow, initialRow, { count, state: 'active' });
    resetLedger();
    const sourceGate = policy.open(dir, config, run, owner);
    sourceGate.finish(inputs.key, handoff, sha);
    const after = JSON.parse(fs.readFileSync(ledger)).tasks.find(x => x.key === inputs.key);
    assert.equal(after.analysisHandoff, true);
    assert.equal(after.count, count);
    assert.equal(after.state, count < 3 ? 'idle' : 'blocked');
    if (count >= 3) {
      assert.notEqual(adminTest('approve').status, 0);
      const check = allow();
      assert.equal(check.status, 0, check.stderr);
      assert.equal(adminTest('approve-analysis', JSON.parse(check.stdout).digest).status, 0);
    }
    const without = checkedTask();
    delete without.analysis;
    for (const patch of [{ analystFirst: true }, { noAnalysis: 'skip' }, { analysis: doc + '.old' }, { resumeAt: 'tester' }])
      assert.throws(() => checkGate.begin({ ...without, ...patch }, { ...target }, sha));
    fs.writeFileSync(historyFile, originalReport);
    assert.throws(() => checkGate.begin(checkedTask(), { ...target }, sha));
    fs.writeFileSync(historyFile, historyText);
    const checkedReturn = checkedTask();
    checkGate.begin(checkedReturn, { ...target }, sha);
    assert.equal(checkedReturn.codexFacts.checkedAnalysis, true);
    fs.writeFileSync(historyFile, originalReport);
    assert.equal(checkGate.verify(inputs.key), false);
    fs.writeFileSync(historyFile, historyText);
    fs.writeFileSync(checkFile, '{}');
    assert.equal(checkGate.verify(inputs.key), false);
    fs.writeFileSync(checkFile, JSON.stringify(ans));
    assert.equal(checkGate.verify(inputs.key), true);
    assert.throws(() => checkGate.begin(checkedTask(), { ...target }, sha));
    checkGate.finish(inputs.key, { status: 'done' }, sha);
  }
  Object.assign(blockedRow, initialRow);
  resetLedger();
  const why = "programmer 1: status mechanism again after the analyst's pass made in an earlier run (prior.mechanism) - the coordinator decides on the mechanism: protocol";
  const old = { ...stoppedReview, why, fail: why, mechanism: 'protocol' };
  delete old.decisionRequired;
  saveLegacy(old);
  const legacy = allow();
  assert.equal(legacy.status, 0, legacy.stderr);
  for (const patch of [{ mechanism: '' }, { fail: 'other' }, { counts: { ...old.counts, mechanism: false } },
      { decisionRequired: false }, { infrastructureStage: 'tester' }, { why: 'other', fail: 'other' }]) {
    saveLegacy({ ...old, ...patch });
    assert.notEqual(allow().status, 0);
  }
  saveLegacy(stoppedReview);
  assert.notEqual(adminTest('approve-analysis', JSON.parse(legacy.stdout).digest).status, 0);
}
const inspected = allow();
assert.equal(inspected.status, 0, inspected.stderr);
const acceptedHash = JSON.parse(inspected.stdout).digest;
assert.notEqual(adminTest('approve-analysis', 'bad').status, 0);
assert.equal(adminTest('approve').status, 0);
assert.throws(() => checkGate.begin(checkedTask(), { ...target }, sha), /fresh analyst/);
resetLedger();
assert.equal(adminTest('approve-analysis', acceptedHash).status, 0);
assert.notEqual(adminTest('approve-analysis', acceptedHash).status, 0);
for (const patch of [{ analysis: doc + '.old' }, { prior: {} }, { analystFirst: true }, { mode: 'light' },
    { resumeAt: 'tester' }, { restartOf: 'other' }, { restartToken: '0'.repeat(32) }, { security: true }])
  assert.throws(() => checkGate.begin({ ...checkedTask(), ...patch }, { ...target }, sha));
for (const [f, content] of [[doc, body + '!'], [checkFile, JSON.stringify({ ...ans, verdict: 'ready', significantGaps: 0 })], [historyFile, historyText + 'changed'],
    [path.join(taskDir, 'BRIEF.md'), baseBrief + 'changed'], [path.join(checkRoot, '1.exit'), '1']]) {
  const saved = fs.readFileSync(f);
  fs.writeFileSync(f, content);
  assert.throws(() => checkGate.begin(checkedTask(), { ...target }, sha));
  fs.writeFileSync(f, saved);
}
const admitted = checkedTask();
checkGate.begin(admitted, { ...target }, sha);
assert.equal(admitted.codexFacts.checkedAnalysis, true);
assert.equal(admitted.resumeAt, undefined);
assert.equal(checkGate.verify(inputs.key), true);
fs.appendFileSync(doc, 'changed');
assert.equal(checkGate.verify(inputs.key), false);
fs.writeFileSync(doc, body);
assert.throws(() => checkGate.begin(checkedTask(), { ...target }, sha), /unsettled/);
assert.equal(inbox().ledger.count, 5);
checkGate.finish(inputs.key, { status: 'done' }, sha);

// A coordinator answered a programmer on a strictly newer commit. The old stop is immutable.
{
  const id = 'answer-coordinator', origin2 = path.join(config.sharedDir, 'runs', id);
  fs.mkdirSync(path.join(origin2, 'tasks'), { recursive: true });
  const put = (name, data) => fs.writeFileSync(path.join(origin2, name + '.json'), JSON.stringify(data));
  const stop = { ...stoppedReview, why: 'programmer: an answer is needed', questions: ['coordinator: verify host checks'] };
  delete stop.decisionRequired;
  const saveStop = row => {
    put('results', {runId: id, exitCode: 3, admission: {version: 1, tasks: {[inputs.key]: 'held'}}, results: [row]});
    put('tasks/' + inputs.key, {state: 'ended', result: row});
  };
  saveStop(stop);
  put('request', {...request, runId: id});
  put('handoff.restart-' + inputs.key, {...claim, runId: id});
  put('handoff.restart.confirmed-' + inputs.key, {...claim, runId: id, digest: digestOf(proof)});
  blockedRow.run = id;
  resetLedger();
  const brief = 'stage two\nrun: ' + id + ' ' + origin2 + ' pid 123 host codex 2026-12-08\n';
  report('BRIEF', brief);
  git(ticketTree, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'answer');
  const next = git(ticketTree, 'rev-parse', 'HEAD');
  const evidence = ['Codex-advance:', inputs.key, id, sha, next].join(' ') + '\nVerified isolated host checks.';
  const doc2 = path.join(taskDir, 'analysis-' + id + '.md');
  const text = ['Codex-return:', inputs.key, id, next, digestOf(brief)].join(' ') + '\nupdated matrix';
  fs.writeFileSync(doc2, text);
  const args = ['--shared', config.sharedDir, '--analysis', doc2];
  const prepare = effort => AC.main(['prepare', ...args, '--worktree', ticketTree, '--task', inputs.key,
    '--model', 'gpt-6.2-astra', '--effort', effort]);
  assert.equal(prepare('low;unsafe').code, 64);
  const ready = prepare('low');
  assert.equal(ready.code, 0, ready.message);
  const base = path.join(ready.out.dir, 'runs', '1.');
  assert.ok(JSON.parse(fs.readFileSync(base + 'prepared')).argv.includes('model_reasoning_effort="low"'));
  fs.writeFileSync(base + 'running', JSON.stringify({ pid: process.pid }));
  fs.writeFileSync(base + 'exit', '0');
  fs.writeFileSync(base + 'json', JSON.stringify({analysisSha256: digestOf(text), tasks: [inputs.key],
    verdict: 'ready', significantGaps: 0, report: '# Analysis check\nTasks: ' + inputs.key + '\nVerdict: ready\nSignificant gaps: 0\n\n## Closure\n'}));
  assert.equal(AC.main(['collect', ...args, '--run', '1', '--append']).code, 0);
  const action = (cmd, digest = 'bad', targetHead = next) => spawnSync(process.execPath, [require.resolve('../scripts/codex-review'),
    cmd, file, inputs.key, id, targetHead, 'reviewed answer', digest], {encoding:'utf8'});
  assert.notEqual(action('inspect-advance').status, 0);
  report('advance-' + id, evidence);
  assert.notEqual(action('inspect-analysis').status, 0);
  assert.notEqual(action('inspect-advance', 'bad', sha).status, 0);
  saveStop({...stop, why:'review limit: coordinator decision required'});
  assert.notEqual(action('inspect-advance').status, 0);
  saveStop(stop);
  const result = action('inspect-advance');
  assert.equal(result.status, 0, result.stderr);
  const point = JSON.parse(result.stdout);
  assert.deepEqual(point.advance.commits, [next]);
  assert.equal(point.advance.sourceHead, sha);
  assert.notEqual(action('approve-advance').status, 0);
  report('advance-' + id, evidence + 'changed');
  assert.notEqual(action('approve-advance', point.digest).status, 0);
  report('advance-' + id, evidence);
  assert.equal(action('approve-advance', point.digest).status, 0);
  assert.notEqual(action('approve-advance', point.digest).status, 0);
  const gate = policy.open(dir, config, 'after-answer', owner);
  const nextTask = () => ({...checkedTask(), analysis:doc2, restartOf:id});
  assert.throws(() => gate.begin(nextTask(), {...target}, sha), /decision HEAD changed/);
  report('advance-' + id, evidence + 'changed');
  assert.throws(() => gate.begin(nextTask(), {...target}, next), /checked analysis changed/);
  report('advance-' + id, evidence);
  const row = nextTask();
  gate.begin(row, {...target}, next);
  assert.equal(row.codexFacts.checkedAnalysis, true);
  assert.equal(gate.verify(inputs.key), true);
  assert.equal(JSON.parse(fs.readFileSync(ledger)).tasks.find(x => x.key === inputs.key).count, 5);
  gate.finish(inputs.key, {status:'done'}, next);
}
