'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const script = name => path.join(root, 'scripts', name + '.js');
if (require.main === module) require('./lib');
const policy = require(script('codex-review'));
const coordinator = require(script('chain-coordinator'));

const successor = '20261208T010000Z-000002';
const retry = '20261208T010000Z-000003';
const hash = text => createHash('sha256').update(text).digest('hex');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-C', cwd, ...args], { encoding: 'utf8' }).trim();

function fixture(homeRoot, { count = 1, cyber = true, route = 'owner', testerReturn = false, preconditions = false,
  checkpoint = false, archived = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(homeRoot, 'fixture-'));
  const repo = path.join(tmp, 'repo');
  const sharedDir = path.join(tmp, 'shared');
  const runs = path.join(sharedDir, 'runs');
  const worktreeRoot = path.join(tmp, 'worktrees');
  const dir = path.join(sharedDir, 'stop');
  for (const folder of [repo, runs, worktreeRoot, dir]) fs.mkdirSync(folder, { recursive: true });
  git(repo, 'init', '-q');
  fs.writeFileSync(path.join(repo, 'tracked.txt'), 'base\n');
  git(repo, 'add', 'tracked.txt');
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Base');
  const head = git(repo, 'rev-parse', 'HEAD');
  const branch = 'test-stop';
  const wt = path.join(worktreeRoot, branch);
  git(repo, 'worktree', 'add', '-qb', branch, wt, head);

  const file = path.join(tmp, 'codis-agents.json');
  write(file, { repoDir: repo, sharedDir, worktreeRoot, guardCommand: 'true {wt}',
    testerWritable: ['-run\\.js$'], conductorFullRun: false, commitAuthor: { name: 'Test', email: 'test@example.com' } });
  const { config, errors } = require(script('config')).load(file);
  assert.deepEqual(errors, []);
  process.env.CODEX_HOME = path.join(tmp, 'profile');
  const admin = (...args) => spawnSync(process.execPath, [script('codex-review'), ...args], { encoding: 'utf8', timeout: 10000 });
  const init = admin('init', file);
  assert.equal(init.status, 0, init.stderr);
  const profile = policy.profile(true);
  const ledger = path.join(profile, fs.readdirSync(profile).find(name => name.endsWith('.json')));
  const state = () => read(ledger).tasks.find(row => row.key === task.key);
  const source = '20261208T010000Z-000001';
  const task = { key: 'stop', branch, wt, dir, title: 'Temporary test task', accept: 'Verify status', kind: 'tail', noAnalysis: 'Test fixture' };
  const ctx = { wt, dir };
  const owner = { pid: process.pid };
  const proof = 'f'.repeat(32);
  const brief = path.join(dir, 'BRIEF.md');
  fs.writeFileSync(brief, '# Test task\n');
  const counts = testerReturn ? { rejections: 0, testerReds: 2, trainReds: 0, analyst: 'tester-red' } : { rejections: count, testerReds: 0, trainReds: 0 };
  const stopped = { task: task.key, status: 'stopped', why: 'Programmer returned no result', stopHead: head, counts,
    adapter: [{ outcome: 'crashed', label: 'prog:stop#1', error: cyber ? 'turn.failed: This content was flagged for possible cybersecurity risk.' : 'turn.failed: unexpected status 503' }] };
  if (preconditions) {
    stopped.why = 'preconditions';
    delete stopped.adapter;
  }
  const gate = run => policy.open(profile, config, run, owner);
  const first = gate(source);
  if (checkpoint) {
    assert.equal(count, 0);
    for (const role of ['prog', 'test']) fs.writeFileSync(path.join(dir, role + '.md'), '# Fixture checkpoint\n');
    Object.assign(stopped, { confirmedHead: head, infrastructureStage: 'tester' });
  }
  first.begin(checkpoint ? { ...task, codexFacts: {} } : task, ctx, head);
  for (let i = 0; i < count; i++) assert.equal(first.reject(task.key), i >= 2);
  first.finish(task.key, stopped, head);

  function publish(run, result, route = 'owner', endedAt = '2026-12-08T01:00:00.000Z') {
    const origin = path.join(runs, run);
    fs.mkdirSync(path.join(origin, 'tasks'), { recursive: true });
    const files = {
      request: path.join(origin, 'request.json'), results: path.join(origin, 'results.json'),
      registration: path.join(origin, 'tasks', task.key + '.json'),
      claim: path.join(origin, 'handoff.restart-' + task.key + '.json'),
      confirming: path.join(origin, 'handoff.restart.confirming-' + task.key + '.json'),
      confirmation: path.join(origin, 'handoff.restart.confirmed-' + task.key + '.json'),
      marker: path.join(origin, 'handoff.restart.validated-' + task.key + '.json'),
    };
    const req = { host: 'codex', profile, coordinatorVersion: 1, runId: run, args: { config, tasks: [task] } };
    const done = { runId: run, exitCode: 3, admission: { version: 1, tasks: { [task.key]: 'held' } }, results: [result] };
    const claim = { runId: run, task: task.key, effect: 'restart', token: 'c'.repeat(32) };
    const versioned = preconditions && route === 'coordinator' && !archived;
    if (versioned) claim.version = 1;
    const confirmation = { ...claim, digest: hash(proof) };
    write(files.request, req);
    write(path.join(origin, 'run.json'), { runId: run });
    write(files.results, done);
    write(files.registration, { state: 'ended', endedAt, result });
    write(files.claim, claim);
    write(files.confirming, claim);
    write(files.confirmation, confirmation);
    if (versioned) {
      const identity = [profile, fs.realpathSync(repo), fs.realpathSync(sharedDir), task.key, run, head, branch];
      write(files.marker, { version: 1, binding: hash(JSON.stringify([identity, claim, claim, confirmation])) });
    }
    fs.writeFileSync(brief, '# Test task\nrun: ' + run + ' ' + origin + ' pid 123 host codex 2026-12-08\n');
    const [action] = coordinator.actions(origin, req, { ...done, state: 'finished' });
    coordinator.record(action, { token: action.token, diagnosis: 'Service refused this run',
      evidence: 'The service classified the content', next: 'Review the task and retry manually', route });
    return { ...files, report: action.report, token: action.token, cause: action.cause };
  }
  const evidence = publish(source, stopped, route);
  const inspect = (...args) => admin('inspect-stop', file, ...(args.length ? args : [task.key, source, head]));
  const approve = (digest, key = task.key, run = source, sha = head, reason = 'Reviewed this stop') =>
    admin('approve-stop', file, key, run, sha, reason, digest);
  const candidate = patch => ({ ...task, codexFacts: {}, restartOf: source, restartToken: proof,
    prior: structuredClone(counts), start: 'Review the task and retry manually', ...patch });
  const begin = (patch, run = successor, sha = head) => {
    const next = candidate(patch);
    gate(run).begin(next, { ...ctx }, sha);
    return next;
  };
  return { state, source, task, ctx, head, evidence, candidate, begin, inspect, approve, gate,
    stopped, counts, publish, proof, config, file, tmp, brief, profile, ledger, admin };
}

function accepted(command, label) {
  assert.ifError(command.error);
  assert.equal(command.status, 0, label + ': ' + command.stderr);
}

function refused(command, label) {
  assert.ifError(command.error);
  assert.equal(command.status, 1, label + ': ' + command.stdout + command.stderr);
  assert.match(command.stderr, /^review policy:/);
}

function inspect(f) {
  const cmd = f.inspect();
  accepted(cmd, 'inspect-stop');
  const point = JSON.parse(cmd.stdout);
  assert.match(point.digest, /^[a-f0-9]{64}$/);
  assert.equal(point.cause, 'cybersecurity-risk');
  assert.deepEqual(point.counts, f.counts);
  assert.deepEqual(point.report, read(f.evidence.report));
  return point.digest;
}

function approve(f, digest = inspect(f)) {
  accepted(f.approve(digest), 'approve-stop');
  assert.equal(f.state().state, 'idle');
  assert.equal(f.state().count, f.counts.rejections);
  assert.deepEqual(f.state().stopDecisions.map(({ run, head, reason, cause, digest, successor }) =>
    ({ run, head, reason, cause, digest, successor })), [
    { run: f.source, head: f.head, reason: 'Reviewed this stop', cause: 'cybersecurity-risk', digest, successor: undefined },
  ]);
  assert.equal(f.state().successors, undefined);
  return digest;
}

function replaceFile(file, change, check) {
  const before = fs.readFileSync(file);
  change(before);
  try { check(); }
  finally { fs.writeFileSync(file, before); }
}

function alterJson(file, change, check) {
  replaceFile(file, before => write(file, change(JSON.parse(before))), check);
}

function noChange(f, check) {
  const before = f.state();
  check();
  assert.deepEqual(f.state(), before);
}

function testOneRestart(tmp) {
  const f = fixture(tmp);
  assert.equal(f.evidence.cause, 'cybersecurity-risk');
  assert.equal(f.state().state, 'idle');
  assert.equal(f.state().count, 1);
  noChange(f, () => assert.throws(() => f.begin(), /coordinator diagnosis required|owner decision|required.*stop/));
  const digest = approve(f);
  noChange(f, () => refused(f.approve(digest), 'second decision for the same stop'));

  const next = f.begin();
  assert.deepEqual(next.prior, f.counts);
  assert.equal(f.state().count, 1);
  assert.equal(f.state().state, 'active');
  assert.equal(f.state().run, successor);
  assert.deepEqual(f.state().successors, [{ source: f.source, run: successor }]);
  assert.equal(f.state().stopDecisions[0].successor, successor);
  assert.equal(f.state().stopDecisions[0].cause, 'cybersecurity-risk');
  assert.equal(f.state().stopDecisions[0].digest, digest);
  noChange(f, () => assert.throws(() => f.begin({}, retry)));

  // A second service refusal has its own report and needs a new owner decision and confirmation.
  f.gate(successor).finish(f.task.key, f.stopped, f.head);
  f.publish(successor, f.stopped);
  assert.equal(read(f.evidence.results).results[0].adapter[0].error, f.stopped.adapter[0].error);
  noChange(f, () => {
    assert.throws(() => f.begin({}, retry));
    assert.throws(() => f.begin({ restartOf: successor }, retry));
    refused(f.approve(digest), 'old approval after a second service refusal');
    refused(f.approve(digest, f.task.key, successor), 'old digest on the new refusal');
  });
  assert.equal(f.state().stopDecisions.length, 1);
  assert.equal(f.state().count, 1);
  console.log('A1, A3, A4: one explicit restart, unchanged refusal evidence, and no reuse');
}

function testEvidence(tmp) {
  const f = fixture(tmp);
  const digest = inspect(f);
  const badHead = 'e'.repeat(40);
  noChange(f, () => {
    for (const [label, key, run, head] of [
      ['task', 'other', f.source, f.head], ['source run', f.task.key, retry, f.head], ['HEAD', f.task.key, f.source, badHead],
    ]) {
      refused(f.inspect(key, run, head), 'inspect with wrong ' + label);
      refused(f.approve(digest, key, run, head), 'approve with wrong ' + label);
    }
    refused(f.approve(digest, f.task.key, f.source, f.head, ' '), 'blank reason');
    refused(f.approve('0'.repeat(64)), 'wrong digest');
  });
  for (const field of ['diagnosis', 'evidence', 'next']) {
    alterJson(f.evidence.report, report => ({ ...report, [field]: report[field] + ' changed' }), () => {
      assert.equal(read(f.evidence.report).token, f.evidence.token);
      noChange(f, () => refused(f.approve(digest), 'changed ' + field + ' with the same report token'));
    });
  }
  alterJson(f.evidence.request, ({ coordinatorVersion, ...request }) => request, () => noChange(f, () => {
    refused(f.inspect(), 'missing protocol version before approval');
    refused(f.approve(digest), 'missing protocol version at approval');
    assert.throws(() => f.begin());
    const results = fs.readFileSync(f.evidence.results);
    fs.unlinkSync(f.evidence.results);
    try { assert.throws(() => f.begin(), 'legacy fallback with only the ended registration'); }
    finally { fs.writeFileSync(f.evidence.results, results); }
  }));
  noChange(f, () => assert.throws(() => f.begin()));
  approve(f, digest);
  noChange(f, () => {
    for (const patch of [
      { prior: { ...f.counts, rejections: 0 } }, { prior: {} }, { priorReason: 'reset' },
      { restartToken: '0'.repeat(32) }, { restartToken: undefined }, { restartOf: undefined },
      { restartOf: retry }, { codexFacts: undefined }, { start: ' ' }, { key: 'other' },
    ]) assert.throws(() => f.begin(patch), JSON.stringify(patch));
    assert.throws(() => f.begin({}, successor, badHead));
  });
  for (const [file, change] of [
    [f.evidence.report, report => ({ ...report, evidence: 'changed but still nonempty' })],
    [f.evidence.report, report => ({ ...report, route: 'coordinator' })],
    [f.evidence.report, report => ({ ...report, task: 'other' })],
    [f.evidence.report, report => ({ ...report, token: '0'.repeat(64) })],
    [f.evidence.request, ({ coordinatorVersion, ...request }) => request],
    [f.evidence.request, request => ({ ...request, profile: path.join(f.tmp, 'different-profile') })],
    [f.evidence.confirmation, confirmation => ({ ...confirmation, digest: hash('other') })],
  ]) alterJson(file, change, () => noChange(f, () => assert.throws(() => f.begin())));
  f.begin();
  assert.equal(f.state().run, successor);
  console.log('A2, A5: report text binds the digest and failed attempts preserve approval');
}

function testOwnerRefusalLimit(tmp) {
  const f = fixture(tmp, { count: 5 });
  accepted(f.approve(inspect(f)), 'owner decision');
  f.begin({ analystFirst: true, noAnalysis: undefined, ownerRefusalLimit: 2 });
  const actor = f.gate(successor);
  assert.deepEqual(f.state().refusalWindows[0].events, []);
  assert.equal(actor.productRefusal(f.task.key, 'tester'), false);
  assert.equal(actor.reject(f.task.key), 'owner');
  const result = { ...f.stopped, why: 'two product refusals: owner decision required',
    counts: { ...f.counts, testerReds: 1, rejections: 6 }, adapter: [], ownerRefusalLimit: true };
  actor.finish(f.task.key, result, f.head);
  const event = f.publish(successor, result);
  const before = f.state();
  assert.deepEqual(before.refusalWindows[0].events.map(e => e.stage), ['tester', 'review']);
  noChange(f, () => assert.throws(() => f.begin({ restartOf: successor }, retry), /owner answer/));
  accepted(spawnSync(process.execPath, [script('codex-review'), 'answer-owner', f.file, f.task.key, successor,
    f.head, 'Continue after inspecting both findings', event.token], { encoding: 'utf8' }), 'limit answer');
  assert.deepEqual(f.state().refusalWindows, before.refusalWindows);
  assert.equal(f.state().count, 6);
}

function testOtherStops(tmp) {
  for (const [options, label] of [
    [{ cyber: false }, 'ordinary owner stop'],
    [{ route: 'coordinator' }, 'coordinator route'],
    [{ count: 3, cyber: false }, 'ordinary blocked stop'],
  ]) {
    const f = fixture(tmp, options);
    noChange(f, () => {
      refused(f.inspect(), label);
      refused(f.approve('0'.repeat(64)), label);
    });
  }

  for (const count of [3, 5]) {
    const f = fixture(tmp, { count });
    const full = { analystFirst: true, noAnalysis: undefined };
    noChange(f, () => assert.throws(() => f.begin(full)));
    const digest = inspect(f);
    accepted(f.approve(digest), 'approve blocked service stop');
    assert.equal(f.state().state, 'blocked');
    noChange(f, () => assert.throws(() => f.begin(), /fresh analyst required/));
    f.begin(full);
    assert.deepEqual(f.state().count, count);
    assert.equal(f.state().stopDecisions[0].successor, successor);
    noChange(f, () => assert.throws(() => f.begin(full, retry)));
  }

  const withTwo = fixture(tmp, { count: 2 });
  approve(withTwo);
  noChange(withTwo, () => assert.throws(() => withTwo.begin(), /fresh analyst required/));
  const active = fixture(tmp);
  const digest = approve(active);
  active.begin();
  noChange(active, () => {
    refused(active.inspect(active.task.key, successor, active.head), 'active run');
    refused(active.approve(digest, active.task.key, successor), 'active run');
  });
  console.log('A4: ordinary, blocked, and active stops and the fresh-analysis threshold');
}

function testCurrentSource(tmp) {
  const f = fixture(tmp);
  const digest = inspect(f);
  const tracked = path.join(f.ctx.wt, 'tracked.txt');
  const untracked = path.join(f.ctx.wt, 'untracked.txt');
  const changes = [
    ['modified tracked file', check => replaceFile(tracked, () => fs.writeFileSync(tracked, 'changed\n'), check)],
    ['untracked file', check => {
      fs.writeFileSync(untracked, 'new\n');
      try { check(); } finally { fs.unlinkSync(untracked); }
    }],
    ['different branch at the same SHA', check => {
      git(f.ctx.wt, 'switch', '-qc', 'same-head');
      assert.equal(git(f.ctx.wt, 'rev-parse', 'HEAD'), f.head);
      try { check(); } finally {
        git(f.ctx.wt, 'switch', '-q', f.task.branch);
        git(f.ctx.wt, 'branch', '-D', 'same-head');
      }
    }],
    ['changed ended registration', check => alterJson(f.evidence.registration,
      row => ({ ...row, result: { ...row.result, why: 'Different recorded stop' } }), check)],
    ['stale BRIEF pointer', check => replaceFile(f.brief,
      before => fs.writeFileSync(f.brief, before.toString().replace(f.source, retry)), check)],
    ...['explicit restartOf', 'later endedAt'].map(link => [
      'accepted successor with ' + link + ' while BRIEF still points to the source', check => {
        const current = fs.readFileSync(f.brief);
        const endedAt = link === 'later endedAt' ? '2026-12-08T01:01:00.000Z' : undefined;
        const later = f.publish(retry, f.stopped, 'owner', endedAt);
        if (link === 'explicit restartOf')
          write(later.registration, { ...read(later.registration), reconcile: { restartOf: f.source } });
        fs.writeFileSync(f.brief, current);
        try { check(); } finally { fs.rmSync(path.dirname(later.request), { recursive: true }); }
      },
    ]),
  ];
  for (const [label, change] of changes) change(() => noChange(f, () => {
    refused(f.inspect(), 'inspect: ' + label);
    refused(f.approve(digest), 'approve: ' + label);
  }));
  assert.equal(inspect(f), digest);
  approve(f, digest);
  for (const [label, change] of changes) change(() => noChange(f, () => assert.throws(() => f.begin(), label)));
  f.begin();
  assert.equal(f.state().run, successor);
  console.log('A7: clean Git, current registration, and current BRIEF at all three stages');
}

function runRegistration(f, run, fault) {
  const dir = path.join(f.config.sharedDir, 'runs', run);
  fs.mkdirSync(dir);
  const task = f.candidate();
  delete task.codexFacts;
  write(path.join(dir, 'request.json'), { runId: run, host: 'codex', profile: f.profile,
    coordinatorVersion: 1, admissionVersion: 1, adapter: {}, args: { config: f.config, owner: 'Fixture owner', tasks: [task] } });
  const preload = path.join(root, 'tests', 'fixtures', 'chain-run', 'owner-stop-registration.js');
  const result = spawnSync(process.execPath, ['--require', preload, script('chain-run'), 'run', dir], {
    encoding: 'utf8', timeout: 10000,
    env: { ...process.env, CODEX_HOME: path.dirname(f.profile),
      CODIS_OWNER_STOP_REGISTRATION_TEST: JSON.stringify({ key: f.task.key, ledger: f.ledger, fault }) },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 3, result.stderr + result.stdout);
  const eventsFile = path.join(dir, 'injected-events.txt');
  return {
    result: read(path.join(dir, 'results.json')),
    registration: path.join(dir, 'tasks', f.task.key + '.json'),
    events: fs.existsSync(eventsFile) ? fs.readFileSync(eventsFile, 'utf8').trim().split('\n') : [],
    dir,
  };
}

function testRegistration(tmp) {
  for (const [fault, status, visible, restores] of [
    ['absent', 'refused', false, true], ['visible', 'unknown', true, false],
    ['unknown', 'unknown', false, false], ['restore', 'unknown', false, true],
  ]) {
    const f = fixture(tmp);
    const digest = approve(f);
    const foreign = { key: 'other', branch: 'other' };
    const otherWt = path.join(f.config.worktreeRoot, foreign.branch);
    git(f.config.repoDir, 'worktree', 'add', '-qb', foreign.branch, otherWt, f.head);
    f.gate('foreign').begin(foreign, { wt: otherWt }, f.head);
    f.gate('foreign').finish(foreign.key, { status: 'done' }, f.head);
    const unrelated = () => read(f.ledger).tasks.find(row => row.key === foreign.key);
    const previous = f.state();
    const untouched = unrelated();

    const attempt = runRegistration(f, successor, fault);
    assert.deepEqual(attempt.events, ['registration write failure', ...(restores ? ['ledger restore under task lock'] : [])], fault);
    assert.equal(attempt.result.admission.tasks[f.task.key], status, JSON.stringify(attempt.result));
    assert.match(attempt.result.results[0].why, /Injected (before|after) registration rename/);
    assert.equal(fs.existsSync(attempt.registration), visible, fault);
    assert.deepEqual(unrelated(), untouched, fault);
    assert.equal(read(f.evidence.confirmation).digest, hash(f.proof));
    assert.equal(fs.existsSync(path.join(f.config.sharedDir, 'runs', '.locks', f.task.key + '.lock')), false);

    if (status === 'refused') {
      const row = f.state();
      const [{ failedRegistrations, ...decision }] = row.stopDecisions;
      assert.deepEqual(failedRegistrations, [successor]);
      assert.deepEqual({ ...row, stopDecisions: [decision] }, previous);
      assert.equal(inspect(f), digest);
      // A restored decision stays unavailable if no durable refusal can be proven.
      const result = path.join(attempt.dir, 'results.json');
      alterJson(result, done => ({ ...done, admission: { ...done.admission, tasks: { stop: 'unknown' } } }), () => {
        noChange(f, () => assert.throws(() => f.begin({}, retry)));
      });
      const again = runRegistration(f, retry);
      assert.equal(again.result.admission.tasks[f.task.key], 'held', JSON.stringify(again.result));
      assert.deepEqual(again.events, ['host check']);
      assert.equal(read(again.registration).state, 'ended');
      assert.deepEqual(f.state().successors, [{ source: f.source, run: retry }]);
      assert.equal(f.state().stopDecisions[0].successor, retry);
    } else {
      assert.equal(f.state().run, successor);
      assert.equal(f.state().state, 'active');
      assert.equal(f.state().stopDecisions[0].successor, successor);
      const again = runRegistration(f, retry);
      assert.equal(again.result.admission.tasks[f.task.key], 'refused', JSON.stringify(again.result));
      assert.equal(fs.existsSync(again.registration), false);
      assert.deepEqual(again.events, []);
    }
    assert.deepEqual(unrelated(), untouched, fault);
  }
  console.log('A6: real registration restores only a provable refusal under the task lock');
}

function reissueFixture(tmp, options) {
  const f = fixture(tmp, { cyber: false, route: 'coordinator', preconditions: true, ...options });
  const preload = path.join(root, 'tests', 'fixtures', 'chain-run', 'restart-reissue.js');
  const adminArgs = [script('codex-review'), 'reissue-restart', f.file, f.task.key, f.source,
    f.head, f.task.branch, 'Concurrent reader'];
  const cli = (scriptName, fault, ...args) => spawnSync(process.execPath, ['--require', preload, script(scriptName), ...args], {
    encoding: 'utf8', timeout: 10000,
    env: { ...process.env, CODIS_REISSUE_FIXTURE: JSON.stringify({ key: f.task.key, ledger: f.ledger, fault, adminArgs }) },
  });
  const operation = (name = 'reissue-restart', fault, input = {}) => {
    const args = [input.file ?? f.file, input.key ?? f.task.key, input.run ?? f.source, input.head ?? f.head,
      input.branch ?? f.task.branch];
    if (name !== 'inspect-restart-confirm') args.push('Coordinator checked the owner decision', ...(input.extra ?? []));
    return cli('codex-review', fault, name, ...args);
  };
  const reissue = () => {
    const result = operation();
    accepted(result, 'reissue confirmed coordinator stop');
    assert.deepEqual(JSON.parse(result.stdout), { state: 'reissued', runId: f.source, task: f.task.key });
  };
  const receiptFiles = () => fs.readdirSync(f.profile).filter(name => name.startsWith('restart-'));
  const receiptPath = () => path.join(f.profile, receiptFiles()[0]);
  const tasksFile = path.join(f.tmp, 'tasks.json');
  const launch = (fault, fields = {}, more = []) => {
    const candidate = f.candidate({ restartToken: undefined, restartReceipt: true, ...fields });
    delete candidate.codexFacts;
    write(tasksFile, [candidate, ...more]);
    const start = cli('chain-run', fault, 'codex-start', '--host', 'codex',
      '--codex-home', path.join(f.tmp, 'run-home'), '--config', f.file, '--tasks', tasksFile);
    assert.ifError(start.error);
    return start;
  };
  return { ...f, cli, operation, reissue, receiptFiles, receiptPath, tasksFile, launch };
}

function confirmFixture(tmp, { legacyClaim = false } = {}) {
  const f = reissueFixture(tmp);
  const { claim, confirming, confirmation, marker } = f.evidence;
  const handoff = (fault, ...extra) => f.cli('chain-run', fault, 'handoff', f.source, f.task.key,
    '--config', f.file, '--effect', 'restart', ...extra);
  const legacy = read(claim);
  delete legacy.version;
  for (const file of [claim, confirming, confirmation, marker]) fs.unlinkSync(file);
  if (legacyClaim) write(claim, legacy);
  else accepted(handoff(null), 'new claim');
  const confirm = fault => handoff(fault, '--confirm', read(claim).token);
  return { ...f, marker, confirm };
}

function assertNoReissue(f, fault, extra) {
  const ledger = fs.readFileSync(f.ledger);
  const result = f.operation(undefined, fault, { extra });
  refused(result, 'inadmissible confirmation');
  assert.deepEqual(fs.readFileSync(f.ledger), ledger);
  assert.deepEqual(f.receiptFiles(), []);
  return result;
}

function transitionBinding(f, field, value) {
  const identity = [f.profile, fs.realpathSync(f.config.repoDir), fs.realpathSync(f.config.sharedDir),
    f.task.key, f.source, f.head, f.task.branch];
  if (field !== undefined) identity[field] = value;
  const records = ['claim', 'confirming', 'confirmation'].map(name => read(f.evidence[name]));
  return hash(JSON.stringify([identity, ...records]));
}

function testConfirmDurability(tmp, cell) {
  for (const legacyClaim of [false, true]) {
    const f = confirmFixture(tmp, { legacyClaim });
    assert.equal(read(f.evidence.claim).version, legacyClaim ? undefined : 1);
    if (cell === 'early-crash') {
      const attempt = f.confirm('confirmed-killed');
      assert.equal(attempt.signal, 'SIGKILL');
      assert.match(attempt.stderr, /injected confirmed-killed/);
      assert.equal(attempt.stdout, '');
      fs.rmdirSync(f.ledger + '.lock');
      assert.equal(fs.existsSync(f.marker), false);
      assertNoReissue(f);
      assertNoReissue(f, null, ['--observed-confirmed', transitionBinding(f)]);
      continue;
    }
    if (cell === 'confirmed-file' || cell === 'confirmed-dir') {
      const attempt = f.confirm(cell);
      assert.equal(attempt.status, 4);
      assert.match(attempt.stderr, new RegExp('injected ' + cell));
      assert.deepEqual(JSON.parse(attempt.stdout), { state: 'unavailable', why: 'EIO' });
      assert.equal(read(f.evidence.confirming).version, 1);
      assert.deepEqual(read(f.evidence.confirmation).task, f.task.key);
      assertNoReissue(f);
      assertNoReissue(f, null, ['--observed-confirmed', transitionBinding(f)]);
      assert.equal(fs.existsSync(f.marker), false);
      continue;
    }

    assertNoReissue(f);
    const publicationFault = { publication: 'marker-paused', crash: 'marker-killed', 'publication-file': 'marker-file' };
    const attempt = f.confirm(publicationFault[cell] ?? null);
    if (publicationFault[cell]) {
      if (cell !== 'publication-file') assert.match(attempt.stderr, /injected marker-(paused|killed)/);
      assert.ok(fs.existsSync(f.marker));
      if (cell === 'crash') {
        assert.equal(attempt.signal, 'SIGKILL');
        assert.equal(attempt.stdout, '');
        assertNoReissue(f);
        // The child has exited. Clear only the isolated fixture's retained admission lock.
        fs.rmdirSync(f.ledger + '.lock');
      } else {
        assert.equal(attempt.status, 4);
        assert.deepEqual(JSON.parse(attempt.stdout), {
          state: 'unavailable', why: 'restart confirmation publication is uncertain',
        });
      }
      for (const fault of ['marker-file', 'marker-dir'])
        assert.match(assertNoReissue(f, fault).stderr, new RegExp('injected ' + fault));
    } else {
      accepted(attempt, 'successful confirm with a discarded reply');
      assert.equal(JSON.parse(attempt.stdout).state, 'confirmed');
      replaceFile(f.marker, () => fs.unlinkSync(f.marker), () => {
        assertNoReissue(f);
        assertNoReissue(f, null, ['--observed-confirmed', transitionBinding(f)]);
      });
      for (const file of [f.evidence.claim, f.evidence.confirming, f.evidence.confirmation, f.marker]) {
        replaceFile(file, () => fs.writeFileSync(file, '{'), () => assertNoReissue(f));
      }
      for (const [file, field, value] of [
        [f.evidence.confirmation, 'runId', 'foreign-run'],
        [f.evidence.confirmation, 'task', 'foreign-task'],
        [f.evidence.confirmation, 'digest', '0'.repeat(64)],
      ]) alterJson(file, record => ({ ...record, [field]: value }), () => assertNoReissue(f));
      for (const [field, value] of ['foreign-profile', 'foreign-repo', 'foreign-shared', 'foreign-task',
        'foreign-run', '0'.repeat(40), 'foreign-branch'].entries()) {
        alterJson(f.marker, marker => ({ ...marker, binding: transitionBinding(f, field, value) }),
          () => assertNoReissue(f));
      }
    }
    f.reissue();
    const bytes = fs.readFileSync(f.receiptPath());
    f.reissue();
    assert.deepEqual(fs.readFileSync(f.receiptPath()), bytes);
    assert.deepEqual(f.state().restartReissues.map(row => row.run), [f.source]);
  }
  console.log('G1 confirm durability:', cell);
}

function testArchivedConfirm(tmp) {
  const archive = () => reissueFixture(tmp, { archived: true });
  const legacy = archive();
  assertNoReissue(legacy);
  const original = legacy.launch(null, { restartReceipt: undefined, restartToken: legacy.proof });
  accepted(original, 'ordinary archived proof');
  assert.equal(JSON.parse(original.stdout).tasks[legacy.task.key], 'held');

  const mixed = archive();
  alterJson(mixed.evidence.claim, record => ({ ...record, version: 1 }), () => {
    assertNoReissue(mixed);
    assertNoReissue(mixed, null, ['--observed-confirmed', transitionBinding(mixed)]);
    const started = mixed.launch(null, { restartReceipt: undefined, restartToken: mixed.proof });
    accepted(started, 'old confirm of new claim still admits ordinary proof');
    assert.equal(JSON.parse(started.stdout).tasks[mixed.task.key], 'held');
  });

  for (const revoke of [false, true]) {
    const f = archive();
    const inspect = f.operation('inspect-restart-confirm');
    accepted(inspect, 'inspect archived confirmation');
    const { binding } = JSON.parse(inspect.stdout);
    assert.match(binding, /^[a-f0-9]{64}$/);
    assertNoReissue(f);
    assertNoReissue(f, null, ['--observed-confirmed', '0'.repeat(64)]);
    alterJson(f.evidence.confirmation, record => ({ ...record, digest: '0'.repeat(64) }),
      () => assertNoReissue(f, null, ['--observed-confirmed', binding]));
    const attested = f.operation(undefined, null, { extra: ['--observed-confirmed', binding] });
    accepted(attested, 'reissue with the decision for the exact archived confirmation');
    assert.equal(JSON.parse(attested.stdout).state, 'reissued');
    const receipt = fs.readFileSync(f.receiptPath());
    refused(f.operation(undefined, null, { extra: ['--observed-confirmed', '0'.repeat(64)] }),
      'conflicting decision on an already attested confirmation');
    f.reissue();
    assert.deepEqual(fs.readFileSync(f.receiptPath()), receipt);
    assert.throws(() => f.begin(), /restart confirmation mismatch/);
    if (revoke) {
      const result = f.operation('revoke-restart');
      accepted(result, 'revoke attested archive');
      assert.equal(JSON.parse(result.stdout).state, 'revoked');
    } else {
      const result = f.launch();
      accepted(result, 'consume attested archive receipt');
      const reply = JSON.parse(result.stdout);
      assert.equal(reply.tasks[f.task.key], 'held');
      const published = f.cli('chain-run', null, 'publish-briefs',
        path.join(reply.runDir, 'start-reply.json'), '--config', f.file);
      accepted(published, 'publish the archive successor');
      noChange(f, () => {
        const repeated = f.operation(undefined, null, { extra: ['--observed-confirmed', binding] });
        accepted(repeated, 'repeat the owner decision after registration');
        assert.deepEqual(JSON.parse(repeated.stdout), { state: 'registered', runId: reply.runId, task: f.task.key });
        assert.deepEqual(f.receiptFiles(), []);
      });
    }
    assert.deepEqual(f.receiptFiles(), []);
  }
  console.log('G1 archived confirm: ordinary proof, explicit attestation, start and revoke');
}

function testReissuedConfirmationBinding(tmp) {
  const f = confirmFixture(tmp);
  accepted(f.confirm(null), 'confirm before losing the response');
  f.reissue();
  const receipt = fs.readFileSync(f.receiptPath());
  const { confirmation, marker } = f.evidence;
  alterJson(confirmation, record => ({ ...record, digest: '0'.repeat(64) }), () => {
    alterJson(marker, record => ({ ...record, binding: transitionBinding(f) }), () => {
      noChange(f, () => {
        const attempted = f.launch();
        accepted(attempted, 'start reports task admission result');
        const reply = JSON.parse(attempted.stdout);
        assert.match(reply.tasks[f.task.key], /restart confirmation mismatch/,
          'start must bind the receipt to the confirmation used for reissue');
        assert.equal(fs.existsSync(path.join(reply.runDir, 'tasks', f.task.key + '.json')), false);
        assert.deepEqual(fs.readFileSync(f.receiptPath()), receipt);
      });
    });
  });
  const started = f.launch();
  accepted(started, 'retry with the original confirmation and marker');
  const reply = JSON.parse(started.stdout);
  assert.equal(reply.tasks[f.task.key], 'held');
  const registration = read(path.join(reply.runDir, 'tasks', f.task.key + '.json'));
  assert.deepEqual(registration.result.counts, f.counts);
  assert.equal(registration.reconcile.restartOf, f.source);
  assert.deepEqual(f.receiptFiles(), []);
  console.log('G1.6: start rejects a replacement confirmation and marker, then admits the original binding');
}

function testReissue(tmp) {
  const f = reissueFixture(tmp);
  const { operation, reissue, receiptFiles, receiptPath, launch } = f;
  const initial = f.state();
  for (const file of [f.evidence.confirmation, f.evidence.confirming]) {
    replaceFile(file, () => fs.unlinkSync(file), () => {
      noChange(f, () => refused(operation(), 'incomplete confirmation'));
      assert.deepEqual(receiptFiles(), []);
    });
  }
  for (const input of [{ branch: 'wrong-branch' }, { head: '0'.repeat(40) }, { key: 'other' }, { run: 'other' }])
    noChange(f, () => refused(operation(undefined, undefined, input), 'different identity'));
  alterJson(f.evidence.request, request => ({ ...request, profile: path.join(f.tmp, 'other-profile') }), () => {
    noChange(f, () => refused(operation(), 'different profile'));
  });
  const foreignShared = path.join(f.tmp, 'foreign-shared');
  const foreignConfig = path.join(f.tmp, 'foreign-config.json');
  fs.mkdirSync(foreignShared);
  write(foreignConfig, { ...read(f.file), sharedDir: foreignShared });
  noChange(f, () => refused(operation(undefined, undefined, { file: foreignConfig }), 'different project'));
  const confirmation = fs.readFileSync(f.evidence.confirmation);
  reissue();
  const [name] = receiptFiles();
  const receiptFile = receiptPath();
  const bytes = fs.readFileSync(receiptFile);
  const { token } = read(receiptFile);
  assert.match(token, /^[a-f0-9]{32}$/);
  assert.equal(fs.statSync(receiptFile).mode & 0o777, 0o600);
  reissue();
  assert.deepEqual(receiptFiles(), [name]);
  assert.deepEqual(fs.readFileSync(receiptFile), bytes);
  assert.deepEqual(fs.readFileSync(f.evidence.confirmation), confirmation);
  const { restartReissues, ...row } = f.state();
  assert.deepEqual(row, initial);
  assert.equal(restartReissues.length, 1);
  assert.throws(() => f.begin(), /restart confirmation mismatch/);

  const ambiguous = launch(null, { restartToken: f.proof });
  assert.notEqual(ambiguous.status, 0);
  assert.match(ambiguous.stderr, /restartToken/);
  const lost = launch('disconnect');
  assert.notEqual(lost.status, 0);
  const wrong = launch('binding');
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /invalid restart receipt IPC binding/);
  assert.deepEqual(fs.readFileSync(receiptFile), bytes);
  const absent = launch('absent');
  accepted(absent, 'start with failure before registration rename');
  const failed = JSON.parse(absent.stdout);
  assert.match(failed.tasks[f.task.key], /Injected before registration rename/);
  assert.equal(read(path.join(failed.runDir, 'results.json')).admission.tasks[f.task.key], 'refused');
  assert.deepEqual(fs.readFileSync(receiptFile), bytes);
  assert.deepEqual(f.state().successors, initial.successors);
  const copy = path.join(f.tmp, 'copied-request');
  fs.mkdirSync(copy);
  fs.copyFileSync(path.join(failed.runDir, 'request.json'), path.join(copy, 'request.json'));
  const direct = f.cli('chain-run', null, 'run', copy);
  assert.notEqual(direct.status, 0);
  assert.match(direct.stderr, /connected codex-start launcher/);
  assert.deepEqual(fs.readdirSync(copy), ['request.json']);

  const neighbor = { ...f.task, key: 'normal', branch: 'normal', dir: path.join(f.config.sharedDir, 'normal'),
    wt: path.join(f.config.worktreeRoot, 'normal') };
  git(f.config.repoDir, 'worktree', 'add', '-qb', neighbor.branch, neighbor.wt, f.head);
  fs.mkdirSync(neighbor.dir);
  fs.writeFileSync(path.join(neighbor.dir, 'BRIEF.md'), '# Normal task\n');
  const started = launch(null, {}, [neighbor]);
  accepted(started, 'retry recorded receipt after proven refusal');
  const reply = JSON.parse(started.stdout);
  assert.equal(reply.tasks[f.task.key], 'held');
  assert.equal(reply.tasks[neighbor.key], 'held');
  assert.deepEqual(receiptFiles(), [], 'receipt must be erased by registration itself');
  const registration = read(path.join(reply.runDir, 'tasks', f.task.key + '.json'));
  assert.deepEqual(registration.result.counts, f.counts);
  assert.equal(registration.reconcile.restartOf, f.source);
  for (const file of ['request.json', 'run.json', 'log.txt', 'start-reply.json', 'results.json']) {
    assert.ok(!fs.readFileSync(path.join(reply.runDir, file), 'utf8').includes(token), file);
  }
  for (const output of [started.stdout, started.stderr, fs.readFileSync(f.tasksFile, 'utf8')]) assert.ok(!output.includes(token));
  fs.appendFileSync(f.brief, 'run: ' + reply.runId + ' ' + reply.runDir + ' pid ' + reply.pid + ' host codex 2026-12-08\n');
  const repeat = operation();
  accepted(repeat, 'reissue with a registered successor');
  assert.deepEqual(JSON.parse(repeat.stdout), { state: 'registered', runId: reply.runId, task: f.task.key });
  assert.deepEqual(receiptFiles(), []);

  // Model a preconditions stop after B registered so C can use the regular restart route.
  const second = f.publish(reply.runId, f.stopped, 'coordinator', registration.endedAt);
  write(second.registration, { ...registration, result: f.stopped });
  const secondRequest = read(second.request);
  secondRequest.args.tasks[0].restartOf = f.source;
  write(second.request, secondRequest);
  const third = launch(null, { restartOf: reply.runId, restartReceipt: undefined, restartToken: f.proof });
  accepted(third, 'start a successor of the second stop');
  const latest = JSON.parse(third.stdout);
  assert.equal(latest.tasks[f.task.key], 'held', third.stdout + third.stderr);
  assert.equal(read(path.join(latest.runDir, 'tasks', f.task.key + '.json')).reconcile.restartOf, reply.runId);
  assert.equal(f.state().run, latest.runId);
  fs.appendFileSync(f.brief, 'run: ' + latest.runId + ' ' + latest.runDir + ' pid ' + latest.pid + ' host codex 2026-12-08\n');
  noChange(f, () => {
    const retryFirst = operation();
    accepted(retryFirst, 'repeat the first stop after another successor registered');
    assert.deepEqual(JSON.parse(retryFirst.stdout), { state: 'registered', runId: reply.runId, task: f.task.key });
    const revokeFirst = operation('revoke-restart');
    accepted(revokeFirst, 'reconcile revoke after a successor registered');
    assert.deepEqual(JSON.parse(revokeFirst.stdout), JSON.parse(retryFirst.stdout));
    assert.deepEqual(receiptFiles(), []);
  });
  console.log('Reissue: completed confirm, retry after lost delivery and absent registration, cleanup at registration');
}

function testReissueFailures(tmp) {
  for (const fault of ['visible', 'unknown']) {
    const f = reissueFixture(tmp);
    f.reissue();
    const bytes = fs.readFileSync(f.receiptPath());
    const attempt = f.launch(fault);
    accepted(attempt, 'unresolved registration');
    const reply = JSON.parse(attempt.stdout);
    assert.match(reply.tasks[f.task.key], /busy.*unknown/);
    assert.equal(read(path.join(reply.runDir, 'results.json')).admission.tasks[f.task.key], 'unknown');
    const repeat = f.operation();
    accepted(repeat, 'reconcile uncertain registration');
    assert.equal(JSON.parse(repeat.stdout).state, 'busy');
    noChange(f, () => {
      const revokeBusy = f.operation('revoke-restart');
      accepted(revokeBusy, 'revoke with unresolved registration');
      assert.deepEqual(JSON.parse(revokeBusy.stdout), JSON.parse(repeat.stdout));
    });
    assert.deepEqual(fs.readFileSync(f.receiptPath()), bytes);
    assert.match(f.launch().stderr, /busy/);
    assert.deepEqual(f.state().successors, [{ source: f.source, run: reply.runId }]);
  }
  const reserved = reissueFixture(tmp);
  reserved.begin();
  const busy = reserved.operation();
  accepted(busy, 'older proof reserved first');
  assert.equal(JSON.parse(busy.stdout).state, 'busy');
  assert.deepEqual(reserved.receiptFiles(), []);

  const locked = reissueFixture(tmp);
  assert.equal(locked.operation(undefined, 'locked').signal, 'SIGKILL');
  const saved = fs.readFileSync(locked.receiptPath());
  const refusal = locked.operation();
  refused(refusal, 'retained admission lock');
  assert.match(refusal.stderr, /cannot acquire .*\.lock/);
  assert.deepEqual(fs.readFileSync(locked.receiptPath()), saved);
  assert.equal(locked.state().restartReissues, undefined);
  console.log('Reissue: existing reservation, uncertainty, and retained lock preserve admission');
}

function testReissueRecovery(tmp) {
  const f = reissueFixture(tmp);
  const initial = f.state();
  assert.match(f.operation(undefined, 'receipt').stderr, /Injected receipt write failure/);
  assert.deepEqual(f.receiptFiles(), []);
  assert.deepEqual(f.state(), initial);
  assert.match(f.operation(undefined, 'activate').stderr, /Injected activation write failure/);
  assert.deepEqual(f.state(), initial);
  const file = f.receiptPath();
  const bytes = fs.readFileSync(file);
  f.reissue();
  assert.deepEqual(fs.readFileSync(file), bytes);

  git(f.ctx.wt, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'Moved HEAD');
  const changedHead = f.launch();
  assert.notEqual(changedHead.status, 0);
  assert.match(changedHead.stderr, /stop worktree/);
  noChange(f, () => refused(f.operation('revoke-restart'), 'revoke with changed HEAD'));
  git(f.ctx.wt, 'switch', '--detach', f.head);
  git(f.ctx.wt, 'branch', '-f', f.task.branch, f.head);
  git(f.ctx.wt, 'switch', f.task.branch);

  const outside = path.join(f.tmp, 'outside');
  fs.renameSync(file, outside);
  fs.symlinkSync(outside, file);
  assert.notEqual(f.launch().status, 0);
  assert.notEqual(f.operation().status, 0);
  assert.deepEqual(fs.readFileSync(outside), bytes);
  fs.unlinkSync(file);
  fs.renameSync(outside, file);

  const tracked = path.join(f.ctx.wt, 'tracked.txt');
  replaceFile(tracked, before => fs.writeFileSync(tracked, Buffer.concat([before, Buffer.from('edited\n')])), () => {
    assert.equal(git(f.ctx.wt, 'rev-parse', 'HEAD'), f.head);
    noChange(f, () => refused(f.operation(), 'reissue with uncommitted changes'));
    const dirtyStart = f.launch();
    assert.equal(dirtyStart.status, 64, dirtyStart.stderr);
    assert.match(dirtyStart.stderr, /stop worktree/);
    const revoke = f.operation('revoke-restart');
    accepted(revoke, 'revoke the replacement with uncommitted changes');
    assert.equal(JSON.parse(revoke.stdout).state, 'revoked');
    assert.deepEqual(f.receiptFiles(), []);
  });
  assert.deepEqual(f.receiptFiles(), []);
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  const revokedStart = f.launch();
  assert.equal(revokedStart.status, 64, revokedStart.stderr);
  assert.match(revokedStart.stderr, /no active restart receipt/);
  const repeat = f.operation();
  accepted(repeat, 'reconcile a revoked replacement');
  assert.equal(JSON.parse(repeat.stdout).state, 'revoked');
  assert.deepEqual(f.receiptFiles(), []);
  assert.throws(() => f.begin(), /restart confirmation mismatch/);
  console.log('Reissue: failed receipt write, activation replay, unsafe path, and durable revocation');
}

function revoke(f, fault) {
  const result = f.operation('revoke-restart', fault);
  accepted(result, 'revoke the registered generation');
  assert.deepEqual(JSON.parse(result.stdout), { state: 'revoked', runId: f.source, task: f.task.key });
  assert.deepEqual(f.receiptFiles(), []);
  return f.state().restartReissues.find(entry => entry.run === f.source)?.revoked;
}

function assertRevokedStart(f) {
  const runs = path.join(f.config.sharedDir, 'runs');
  const before = fs.readdirSync(runs);
  const result = f.launch();
  assert.equal(result.status, 64, result.stderr);
  assert.match(result.stderr, /no active restart receipt/);
  assert.deepEqual(fs.readdirSync(runs), before);
}

function testRevokeReservation(tmp) {
  const f = reissueFixture(tmp);
  f.reissue();
  const file = f.receiptPath();
  const candidate = f.candidate({ restartToken: undefined, restartReceipt: true });
  const proof = policy.loadRestartReceipt(f.profile, f.config, candidate, f.ctx);
  const successorDir = path.join(f.config.sharedDir, 'runs', successor);
  const rollback = f.gate(successor).begin(candidate, { ...f.ctx }, f.head, proof);
  try {
    const reserved = f.state();
    assert.equal(reserved.state, 'active');
    assert.equal(reserved.run, successor);
    assert.deepEqual(reserved.successors, [{ source: f.source, run: successor }]);
    assert.equal(fs.existsSync(successorDir), false, 'no registration attempt before revoke');
    const ledger = fs.readFileSync(f.ledger);
    const receipt = fs.readFileSync(file);
    const result = f.operation('revoke-restart');
    accepted(result, 'revoke with an active reservation before registration');
    assert.deepEqual(JSON.parse(result.stdout), {
      state: 'busy', why: 'successor registration is unresolved', runId: f.source, task: f.task.key,
    });
    assert.ok(fs.readFileSync(f.ledger).equals(ledger), 'the ledger and reservation must stay unchanged');
    assert.ok(fs.existsSync(file) && fs.readFileSync(file).equals(receipt), 'the active receipt must stay unchanged');
    assert.equal(fs.existsSync(successorDir), false, 'revoke must leave the run unregistered');
  } finally {
    rollback();
  }
  assert.ok(revoke(f), 'revoke succeeds after the reservation is released');
  console.log('T7c.1: revoke returns busy before registration and preserves the reservation and receipt');
}

function testRevokeMarker(tmp) {
  const f = confirmFixture(tmp);
  accepted(f.confirm(null), 'confirm the handoff');
  f.reissue();
  const file = f.receiptPath();
  const bytes = fs.readFileSync(file);
  noChange(f, () => {
    const result = f.operation(undefined, 'marker-file');
    refused(result, 'reissue still depends on the marker');
    assert.match(result.stderr, /injected marker-file/);
    assert.deepEqual(fs.readFileSync(file), bytes);
  });
  const revoked = revoke(f, 'marker-file');
  assert.ok(revoked);
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  assertRevokedStart(f);
  assert.deepEqual(revoke(f), revoked);
  console.log('T7a: marker EIO blocks reissue and permits durable revocation');
}

function testRevokeArchive(tmp) {
  const f = reissueFixture(tmp, { archived: true });
  noChange(f, () => refused(f.operation('revoke-restart'), 'no registered generation'));
  assert.deepEqual(f.receiptFiles(), []);
  const inspect = f.operation('inspect-restart-confirm');
  accepted(inspect, 'inspect archived confirmation');
  const { binding } = JSON.parse(inspect.stdout);
  accepted(f.operation(undefined, null, { extra: ['--observed-confirmed', binding] }), 'activate archive');
  // The legacy ledger stored the digest and stop coordinates without the confirmation binding.
  const ledger = read(f.ledger);
  delete ledger.tasks[0].restartReissues[0].confirmationBinding;
  write(f.ledger, ledger);
  const file = f.receiptPath();
  const bytes = fs.readFileSync(file);
  noChange(f, () => refused(f.operation(), 'archive without renewed evidence cannot be reissued'));
  alterJson(f.evidence.confirmation, record => ({ ...record, runId: retry }), () =>
    refused(f.operation('inspect-restart-confirm'), 'inspection still checks the confirmation'));
  const revoked = revoke(f);
  assert.ok(revoked);
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  assertRevokedStart(f);
  assert.deepEqual(revoke(f), revoked);
  console.log('T7b: legacy ledger entry is revocable without confirmationBinding');
}

function testRevokeIdentity(tmp) {
  const f = reissueFixture(tmp);
  f.reissue();
  const file = f.receiptPath();
  const receipt = fs.readFileSync(file);
  const unchanged = (label, input) => {
    const before = fs.readFileSync(f.ledger);
    const result = f.operation('revoke-restart', null, input);
    assert.ifError(result.error);
    assert.equal(result.status, 1, label + ': ' + result.stdout + result.stderr);
    assert.equal(result.stdout, '', label);
    assert.deepEqual(fs.readFileSync(f.ledger), before, label);
    assert.deepEqual(fs.readFileSync(file), receipt, label);
  };
  const otherRepo = path.join(f.tmp, 'other-repo');
  fs.mkdirSync(otherRepo);
  git(otherRepo, 'init', '-q');
  const config = path.join(f.tmp, 'other.json');
  write(config, { ...read(f.file), repoDir: otherRepo });
  unchanged('foreign project', { file: config });
  unchanged('foreign task', { key: 'other' });
  unchanged('foreign run', { run: retry });
  unchanged('foreign HEAD', { head: '0'.repeat(40) });
  unchanged('foreign branch', { branch: 'other' });
  alterJson(f.evidence.request, record => ({ ...record, profile: f.tmp }), () =>
    unchanged('foreign stop profile'));
  for (const [field, value] of [['head', '0'.repeat(40)], ['branch', 'other']]) {
    alterJson(f.ledger, ledger => {
      ledger.tasks[0].restartReissues[0][field] = value;
      return ledger;
    }, () => unchanged('foreign saved ' + field));
  }
  const before = read(f.ledger);
  const generations = before.tasks.find(task => task.key === f.task.key).restartReissues;
  const [current] = generations;
  generations.unshift({
    run: '20261208T000000Z-000001',
    head: f.head,
    branch: f.task.branch,
    digest: hash('previous generation'),
    reason: 'previous reissue',
    at: '2026-12-08T00:00:00.000Z',
  });
  write(f.ledger, before);
  const revoked = revoke(f);
  assert.ok(revoked);
  current.revoked = revoked;
  assert.deepEqual(read(f.ledger), before, 'revoke only changes the requested generation');
  console.log('T7c/T7e: revoke checks identity and changes only the requested generation');
}

function testRevokeDurability(tmp) {
  const f = reissueFixture(tmp);
  f.reissue();
  const file = f.receiptPath();
  const bytes = fs.readFileSync(file);
  const ledger = fs.readFileSync(f.ledger);
  const failed = f.operation('revoke-restart', 'revoke-write');
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /Injected revocation write failure/);
  assert.equal(failed.stdout, '');
  assert.deepEqual(fs.readFileSync(f.ledger), ledger);
  assert.ok(fs.existsSync(file), 'receipt must survive a failed revocation write');
  assert.ok(fs.readFileSync(file).equals(bytes), 'failed revocation write must preserve receipt bytes');
  const interrupted = f.operation('revoke-restart', 'revoke-cleanup');
  assert.equal(interrupted.status, 1, interrupted.stderr);
  assert.match(interrupted.stderr, /Injected revocation cleanup failure/);
  assert.equal(interrupted.stdout, '');
  const { revoked } = f.state().restartReissues[0];
  assert.ok(revoked, 'revocation must be recorded before cleanup');
  assert.ok(fs.readFileSync(file).equals(bytes), 'interrupted cleanup must preserve receipt bytes');
  assertRevokedStart(f);
  assert.deepEqual(revoke(f), revoked);
  console.log('T7d: revocation precedes cleanup and retry finishes it');
}

const revocationTests = { reservation: testRevokeReservation, marker: testRevokeMarker, archive: testRevokeArchive,
  identity: testRevokeIdentity, durability: testRevokeDurability };

function testReissueAnalysisRequirement(tmp) {
  const f = reissueFixture(tmp, { count: 2 });
  f.reissue();
  const wrong = f.launch();
  accepted(wrong, 'missing analysis refused by admission');
  assert.match(JSON.parse(wrong.stdout).tasks[f.task.key], /fresh analyst required/);
  assert.equal(f.receiptFiles().length, 1);
  const valid = f.launch(null, { analystFirst: true, noAnalysis: undefined });
  accepted(valid, 'restart with analysis required');
  assert.equal(JSON.parse(valid.stdout).tasks[f.task.key], 'held');
  assert.deepEqual(f.receiptFiles(), []);
  console.log('Reissue: receipt preserves the fresh-analysis threshold');
}

function testReissueCliBoundaries(tmp) {
  const missing = reissueFixture(tmp);
  missing.reissue();
  const tokenFile = missing.receiptPath();
  const before = missing.state();
  const bytes = fs.readFileSync(tokenFile);
  const assertBeforeReservation = () => {
    assert.deepEqual(missing.state(), before);
    assert.deepEqual(fs.readdirSync(path.join(missing.config.sharedDir, 'runs')), [missing.source]);
  };
  fs.unlinkSync(tokenFile);
  const noProof = missing.launch();
  assert.equal(noProof.status, 64);
  assert.match(noProof.stderr, /restart receipt is missing or changed/);
  assertBeforeReservation();
  fs.writeFileSync(tokenFile, bytes, { mode: 0o600 });

  assert.equal(fs.statSync(missing.profile).mode & 0o777, 0o700);
  fs.chmodSync(missing.profile, 0o755);
  try {
    assert.match(missing.launch().stderr, /requires a private coordinator profile directory/);
    assertBeforeReservation();
  } finally {
    fs.chmodSync(missing.profile, 0o700);
  }
  const old = missing.launch(null, { restartReceipt: undefined, restartToken: missing.proof });
  accepted(old, 'start using superseded proof');
  const refusedStart = JSON.parse(old.stdout);
  assert.match(refusedStart.tasks[missing.task.key], /restart confirmation mismatch/);
  assert.ok(!fs.existsSync(path.join(refusedStart.runDir, 'tasks', missing.task.key + '.json')));
  assert.deepEqual(missing.state(), before);
  assert.deepEqual(fs.readFileSync(tokenFile), bytes);
  console.log('T3/T8: missing or superseded proof and nonprivate profile refuse before registration');

  for (const fault of ['binding-key', 'binding-source']) {
    const wrong = missing.launch(fault);
    assert.equal(wrong.status, 70);
    assert.match(wrong.stderr, /invalid restart receipt IPC binding/);
    assert.deepEqual(missing.state(), before);
    assert.deepEqual(fs.readFileSync(tokenFile), bytes);
  }
  console.log('T4: IPC bound to a different task or source refuses before reservation');

  const { inputs } = require(script('codex-continuation'));
  const plain = { ...missing.task, codexFacts: {} };
  const checkpoint = candidate => inputs(candidate, missing.ctx, missing.config, git);
  assert.ok(checkpoint(plain));
  assert.deepEqual(checkpoint(missing.candidate({ restartToken: undefined, restartReceipt: true })), checkpoint(plain));
  console.log('T5: receipt selection does not enter continuation identity');

  const legacy = reissueFixture(tmp);
  const request = read(legacy.evidence.request);
  const proof = legacy.candidate();
  delete proof.codexFacts;
  const dir = path.join(legacy.config.sharedDir, 'runs', successor);
  fs.mkdirSync(dir);
  write(path.join(dir, 'request.json'), { ...request, runId: successor, adapter: {},
    args: { ...request.args, owner: 'Fixture owner', tasks: [proof] } });
  const archived = legacy.cli('chain-run', null, 'run', dir);
  assert.equal(archived.status, 3, archived.stderr);
  assert.equal(read(path.join(dir, 'results.json')).admission.tasks[legacy.task.key], 'held');
  assert.deepEqual(legacy.receiptFiles(), []);
  console.log('T1: archived request registers without a receipt IPC packet');
}

function testOwnerAnswer(tmp) {
  const f = fixture(tmp, { cyber: false, testerReturn: true });
  const answer = (run, token) => f.admin('answer-owner', f.file, f.task.key, run, f.head, 'Use the approved host profile', token);
  refused(answer(retry, f.evidence.token), 'stale stop');
  refused(answer(f.source, 'obsolete'), 'wrong token');
  accepted(answer(f.source, f.evidence.token), 'owner answer');
  refused(answer(f.source, f.evidence.token), 'duplicate answer');
  assert.equal(read(f.evidence.report).route, 'owner');
  assert.deepEqual(f.begin().prior, f.counts);
  assert.equal(f.state().count, 1);
  noChange(f, () => assert.throws(() => f.begin({}, retry)));
}

module.exports = { fixture, git, hash, read, script, write };

if (require.main === module) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codis-owner-stop-')));
  try {
    if (process.argv[2] === '--confirm-durability') {
      const cell = process.argv[3];
      if (cell === 'archive') testArchivedConfirm(tmp);
      else if (cell === 'start-binding') testReissuedConfirmationBinding(tmp);
      else testConfirmDurability(tmp, cell);
    } else if (process.argv[2] === '--revoke') {
      revocationTests[process.argv[3]](tmp);
    } else if (process.argv.includes('--reissue-boundaries')) {
      testReissueCliBoundaries(tmp);
    } else if (process.argv.includes('--reissue-recovery')) {
      testReissueRecovery(tmp);
    } else {
      if (!process.argv.includes('--reissue')) {
        testOwnerAnswer(tmp);
        testOneRestart(tmp);
        testEvidence(tmp);
        testOtherStops(tmp);
        testOwnerRefusalLimit(tmp);
        testCurrentSource(tmp);
        testRegistration(tmp);
      }
      testReissue(tmp);
      testReissueFailures(tmp);
      testReissueRecovery(tmp);
      for (const run of Object.values(revocationTests)) run(tmp);
      testReissueAnalysisRequirement(tmp);
      testReissueCliBoundaries(tmp);
      for (const cell of ['confirmed-file', 'confirmed-dir', 'early-crash', 'publication-file', 'publication', 'crash', 'success'])
        testConfirmDurability(tmp, cell);
      testArchivedConfirm(tmp);
      testReissuedConfirmationBinding(tmp);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
