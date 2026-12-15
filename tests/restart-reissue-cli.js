'use strict';

// Standalone tester scenarios. Each case uses a private, disposable project and profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');
const { fixture, git, hash, read, script, write } = require('./owner-stop-review.test');

const preload = require.resolve('./fixtures/chain-run/restart-reissue');
const runAsync = promisify(execFile);
const legacy = { restartReceipt: undefined };
const adminOk = (run, state) => {
  const result = run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.state, state);
  return reply;
};
const startReply = result => {
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};
const registration = (f, reply) => path.join(reply.runDir, 'tasks', f.task.key + '.json');
const admitted = (f, result) => {
  const reply = startReply(result);
  assert.equal(reply.tasks[f.task.key], 'held');
  assert.ok(fs.existsSync(registration(f, reply)));
  return reply;
};
const refused = (result, code, message) => {
  assert.ifError(result.error);
  assert.equal(result.status, code, result.stderr);
  assert.match(result.stderr, message);
};
const compareBytes = (file, bytes) =>
  assert.ok(fs.readFileSync(file).equals(bytes), 'private receipt bytes changed');

function project(tmp, mode, options) {
  const f = fixture(tmp, { cyber: false, route: 'coordinator', preconditions: true, ...options });
  const profileHome = process.env.CODEX_HOME;
  const roleTmp = path.join(f.tmp, 'role-tmp');
  fs.mkdirSync(roleTmp, { mode: 0o700 });
  const home = path.join(f.tmp, 'run-home');
  const command = (name, args, setup = {}) => [process.execPath, ['--require', preload, script(name), ...args], {
    encoding: 'utf8', timeout: 18000,
    env: { ...process.env, CODEX_HOME: profileHome, TMPDIR: roleTmp,
      CODIS_REISSUE_FIXTURE: JSON.stringify({ key: f.task.key, ledger: f.ledger, native: mode === 'native', ...setup }) },
  }];
  const cli = (...args) => spawnSync(...command(...args));
  const adminArgs = (cmd = 'reissue-restart') => [script('codex-review'), cmd, f.file, f.task.key, f.source,
    f.head, f.task.branch, 'Isolated CLI acceptance fixture'];
  const admin = (cmd, setup) => cli('codex-review', adminArgs(cmd).slice(1), setup);
  const receiptFiles = () => fs.readdirSync(f.profile).filter(name => /^restart-.*\.json$/.test(name));
  const receipt = () => {
    const names = receiptFiles();
    assert.equal(names.length, 1);
    return path.join(f.profile, names[0]);
  };
  const makeStart = (fields = {}, more = []) => {
    const tasks = path.join(f.tmp, 'tasks-' + randomUUID() + '.json');
    const original = Object.hasOwn(fields, 'restartReceipt') && fields.restartReceipt === undefined;
    const candidate = f.candidate({ restartToken: original ? f.proof : undefined, restartReceipt: true, ...fields });
    delete candidate.codexFacts;
    fs.writeFileSync(tasks, JSON.stringify([candidate, ...more]), { mode: 0o600 });
    return ['codex-start', '--host', 'codex', '--codex-home', home, '--config', f.file, '--tasks', tasks];
  };
  const launch = (fields, setup, more) => cli('chain-run', makeStart(fields, more), setup);
  const launchAsync = args => runAsync(...command('chain-run', args));
  const reissue = setup => adminOk(() => admin(undefined, setup), 'reissued');
  return { ...f, cli, admin, adminArgs, receipt, receiptFiles, makeStart, launch, launchAsync, reissue };
}

function scan(file, secret) {
  const stat = fs.lstatSync(file);
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(file)) scan(path.join(file, name), secret);
  } else if (stat.isFile()) {
    assert.ok(!fs.readFileSync(file).includes(secret), 'replacement secret in ' + file);
  }
}

// Capture the receipt before starting. The returned check holds its value only in memory.
function capturePublicAudit(receiptFile) {
  const secret = read(receiptFile).token;
  assert.ok(typeof secret === 'string' && /^[a-f0-9]{32}$/.test(secret), 'expected a fixture receipt');
  return ({ runDir, argsFile, stdout, stderr, roleReports = [], continuationRequest }) => {
    assert.ok(Array.isArray(read(path.join(runDir, 'request.json')).argv), 'missing persisted launcher argv');
    for (const stream of [stdout, stderr]) {
      assert.equal(typeof stream, 'string', 'capture both CLI streams');
      assert.ok(!stream.includes(secret), 'replacement secret in CLI output');
    }
    for (const file of [argsFile, runDir, ...roleReports, ...(continuationRequest ? [continuationRequest] : [])]) {
      assert.ok(!fs.lstatSync(file).isSymbolicLink(), 'expected an original artifact: ' + file);
      scan(file, secret);
    }
    return { roleReports: roleReports.length, continuationRequest: Boolean(continuationRequest) };
  };
}

function residual(f, phase) {
  if (phase === 'active') f.reissue();
  else {
    const result = f.admin(undefined, { fault: phase });
    if (phase === 'before-rename') {
      assert.ifError(result.error);
      assert.equal(result.signal, 'SIGKILL');
      // spawnSync reaped this disposable project's only writer.
      fs.rmdirSync(f.ledger + '.lock');
    } else refused(result, 1, /Injected activation/);
    assert.equal(f.state().restartReissues, undefined);
  }
  const names = fs.readdirSync(f.profile).filter(name => name.startsWith('restart-'));
  assert.equal(names.length, 1);
  const file = path.join(f.profile, names[0]);
  assert.equal(file.endsWith('.tmp'), phase === 'before-rename');
  const base = file.replace(/\.tmp$/, '');
  const pair = [base, base + '.tmp'];
  const bytes = fs.readFileSync(file);
  const { identity, token } = read(file);
  const foreign = [3, 4, 0].map(index => {
    const other = [...identity];
    other[index] += '-other';
    const dir = other[0];
    if (index === 0) fs.mkdirSync(dir);
    const target = path.join(dir, 'restart-' + hash(JSON.stringify(other)) + '.json');
    write(target, { identity: other, token: randomUUID() });
    return [target, fs.readFileSync(target)];
  });
  const check = present => {
    if (present) compareBytes(file, bytes);
    else assert.deepEqual(pair.filter(name => fs.existsSync(name)), []);
    for (const [target, snapshot] of foreign) compareBytes(target, snapshot);
    scan(path.join(f.config.sharedDir, 'runs'), token);
  };
  return { pair, check };
}

const phases = ['before-rename', 'activate'];
const cases = {
  'II-2'(make) {
    for (const fault of ['visible', 'unknown', undefined]) {
      const f = make();
      const b = admitted(f, f.launch(legacy));
      const rec = read(registration(f, b));
      const stop = f.publish(b.runId, f.stopped, 'coordinator', rec.endedAt);
      write(stop.registration, { ...rec, result: f.stopped });
      const req = read(stop.request);
      req.args.tasks[0].restartOf = f.source;
      write(stop.request, req);
      const args = f.adminArgs().slice(1);
      args[3] = b.runId;
      const repeatB = () => f.cli('codex-review', args);
      adminOk(repeatB, 'reissued');
      const file = f.receipt(), bytes = fs.readFileSync(file);
      const secret = read(file).token;
      const fields = { restartOf: b.runId };
      const c = startReply(f.launch(fields, { fault }));
      assert.equal(read(path.join(c.runDir, 'results.json')).admission.tasks[f.task.key], fault ? 'unknown' : 'held');
      assert.deepEqual(f.state().successors, [
        { source: f.source, run: b.runId },
        { source: b.runId, run: c.runId },
      ]);
      const before = fs.readFileSync(f.ledger);
      assert.equal(adminOk(() => f.admin(), 'registered').runId, b.runId);
      if (fault) {
        adminOk(repeatB, 'busy');
        refused(f.launch(fields), 64, /busy/);
        compareBytes(file, bytes);
      } else assert.equal(adminOk(repeatB, 'registered').runId, c.runId);
      compareBytes(f.ledger, before);
      scan(path.join(f.config.sharedDir, 'runs'), secret);
    }
  },
  'II-3'(make) {
    const f = make();
    const { pair, check } = residual(f, 'activate');
    const saved = fs.readFileSync(pair[0]);
    const b = admitted(f, f.launch(legacy));
    fs.writeFileSync(pair[0], saved, { mode: 0o600 });
    const request = path.join(b.runDir, 'request.json');
    const task = registration(f, b);
    const variants = [
      [request, r => r.args.tasks[0].restartOf = 'other'],
      [task, r => r.reconcile.restartOf = 'other'],
      [f.ledger, r => r.tasks[0].successors.push({ source: 'other', run: b.runId })],
      [f.ledger, r => r.tasks[0].successors.push({ source: f.source, run: 'other' })],
      [request, r => r.profile += '-other'],
      [path.join(b.runDir, 'results.json'), r => r.admission.tasks[f.task.key] = 'unknown'],
    ];
    for (const [file, edit] of variants) {
      const original = read(file), changed = structuredClone(original);
      edit(changed);
      write(file, changed);
      const before = fs.readFileSync(f.ledger);
      adminOk(() => f.admin(), 'busy');
      compareBytes(f.ledger, before);
      check(true);
      write(file, original);
    }
    const req = read(request), rec = read(task);
    delete req.args.tasks[0].restartOf;
    delete rec.reconcile.restartOf;
    write(request, req);
    write(task, rec);
    assert.equal(adminOk(() => f.admin(), 'registered').runId, b.runId);
    check(false);
    const ledger = read(f.ledger);
    delete ledger.tasks[0].successors;
    write(f.ledger, ledger);
    rec.endedAt = rec.since = '2027-01-01T00:00:00.000Z';
    write(task, rec);
    assert.equal(adminOk(() => f.admin(), 'registered').runId, b.runId);
    f.publish('other', f.stopped, 'coordinator', '2027-02-01T00:00:00.000Z');
    adminOk(() => f.admin(), 'busy');
  },
  'II-5a'(make) {
    for (const phase of ['active', ...phases]) {
      const f = make();
      const { pair, check } = residual(f, phase);
      const result = f.launch(phase === 'active' ? {} : legacy, { fault: 'cleanup', pair });
      assert.ifError(result.error);
      const id = f.state().successors[0].run;
      assert.equal(fs.readFileSync(path.join(f.config.sharedDir, 'runs', id, 'fixture-cleanup'), 'utf8'), id);
      check(true);
      for (let i = 0; i < 2; i++) {
        assert.equal(adminOk(() => f.admin(), 'registered').runId, id);
        check(false);
      }
    }
  },
  'II-6a'(make) {
    for (const phase of phases) {
      const f = make();
      const { pair, check } = residual(f, phase);
      const b = admitted(f, f.launch(legacy, { pair }));
      assert.equal(fs.readFileSync(path.join(b.runDir, 'fixture-ready'), 'utf8'), b.runId);
      check(false);
    }
  },
  'II-7a'(make) {
    for (const phase of phases) for (const fault of ['absent', 'visible', 'unknown']) {
      const f = make();
      const { pair, check } = residual(f, phase);
      const before = f.state();
      const b = startReply(f.launch(legacy, { fault, pair }));
      assert.equal(read(path.join(b.runDir, 'results.json')).admission.tasks[f.task.key],
        fault === 'absent' ? 'refused' : 'unknown');
      check(true);
      if (fault === 'absent') {
        assert.deepEqual(f.state(), before);
        admitted(f, f.launch(legacy, { pair }));
        check(false);
      } else {
        const reserved = f.state();
        assert.equal(reserved.run, b.runId);
        adminOk(() => f.admin(), 'busy');
        assert.match(startReply(f.launch(legacy)).tasks[f.task.key], /unsettled run|undetermined:/);
        assert.deepEqual(f.state(), reserved);
        check(true);
      }
    }
  },
  'G3.1'(make) {
    for (const retry of [false, true]) {
      const f = make();
      const before = f.state();
      refused(f.admin(undefined, { fault: 'receipt' }), 1, /Injected receipt write failure/);
      assert.deepEqual(f.state(), before);
      assert.deepEqual(f.receiptFiles(), []);
      if (retry) {
        f.reissue();
        admitted(f, f.launch());
      } else {
        admitted(f, f.launch(legacy));
      }
    }
  },
  'G3.2/G4'(make) {
    const f = make();
    const before = f.state();
    const killed = f.admin(undefined, { fault: 'locked' });
    assert.ifError(killed.error);
    assert.equal(killed.signal, 'SIGKILL');
    const lock = f.ledger + '.lock';
    const file = f.receipt();
    const bytes = fs.readFileSync(file);
    refused(f.admin(), 1, /cannot acquire .*\.lock/);
    compareBytes(file, bytes);
    assert.deepEqual(f.state(), before);
    // The fixture owns this lock and spawnSync has already reaped its killed writer.
    fs.rmdirSync(lock);
    f.reissue();
    compareBytes(file, bytes);
    admitted(f, f.launch());
    assert.deepEqual(f.receiptFiles(), []);
  },
  async 'T1/T2/T5'(make) {
    const f = make();
    const normal = { ...f.task, key: 'normal', branch: 'normal', dir: path.join(f.config.sharedDir, 'nested', 'normal'),
      wt: path.join(f.config.worktreeRoot, 'normal') };
    git(f.config.repoDir, 'worktree', 'add', '-qb', normal.branch, normal.wt, f.head);
    fs.mkdirSync(normal.dir, { recursive: true });
    fs.writeFileSync(path.join(normal.dir, 'BRIEF.md'), '# Normal fixture task\n');
    f.reissue();
    const token = read(f.receipt()).token;
    const audit = capturePublicAudit(f.receipt());
    const args = f.makeStart({}, [normal]);
    const other = { ...f.task, key: 'separate', branch: 'separate',
      dir: path.join(f.config.sharedDir, 'separate'), wt: path.join(f.config.worktreeRoot, 'separate') };
    git(f.config.repoDir, 'worktree', 'add', '-qb', other.branch, other.wt, f.head);
    fs.mkdirSync(other.dir);
    fs.writeFileSync(path.join(other.dir, 'BRIEF.md'), '# Parallel task\n');
    const parallelArgs = f.makeStart();
    write(parallelArgs.at(-1), [other]);
    const [main, concurrent] = await Promise.allSettled([f.launchAsync(args), f.launchAsync(parallelArgs)]);
    assert.equal(main.status, 'fulfilled', main.reason?.stderr);
    assert.equal(concurrent.status, 'fulfilled', concurrent.reason?.stderr);
    const result = { ...main.value, status: 0 };
    const reply = admitted(f, result);
    assert.equal(reply.tasks.normal, 'held');
    assert.equal(JSON.parse(concurrent.value.stdout).tasks.separate, 'held');
    assert.deepEqual(f.receiptFiles(), []);
    assert.deepEqual(audit({ ...result, runDir: reply.runDir, argsFile: args.at(-1) }),
      { roleReports: 0, continuationRequest: false });
    scan(f.config.sharedDir, token);
    scan(parallelArgs.at(-1), token);
    assert.ok(!concurrent.value.stdout.includes(token) && !concurrent.value.stderr.includes(token));

    const archive = make();
    const original = read(archive.evidence.request);
    const task = archive.candidate();
    delete task.codexFacts;
    const runId = '20261208T010000Z-000002';
    const dir = path.join(archive.config.sharedDir, 'runs', runId);
    fs.mkdirSync(dir);
    write(path.join(dir, 'request.json'), { ...original, runId, adapter: {},
      args: { ...original.args, owner: 'Fixture coordinator', tasks: [task] } });
    const direct = archive.cli('chain-run', ['run', dir]);
    assert.ifError(direct.error);
    assert.equal(direct.status, 3, direct.stderr);
    assert.equal(read(path.join(dir, 'results.json')).admission.tasks[archive.task.key], 'held');
  },
  'T5.checkpoint'(make) {
    const f = make({ count: 0, checkpoint: true });
    assert.equal(f.state().continuation.at, 'tester');
    f.reissue();
    const token = read(f.receipt()).token;
    const reply = admitted(f, f.launch());
    assert.deepEqual(read(registration(f, reply)).reconcile.continued, { from: f.source, at: 'tester', head: f.head });
    scan(f.config.sharedDir, token);
  },
  'T3/T4'(make) {
    const f = make();
    f.reissue();
    const before = f.state();
    const file = f.receipt();
    const bytes = fs.readFileSync(file);
    fs.unlinkSync(file);
    refused(f.launch(), 64, /restart receipt is missing or changed/);
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    refused(f.launch({ restartToken: f.proof }), 64, /cannot be combined/);
    const old = startReply(f.launch(legacy));
    assert.match(old.tasks[f.task.key], /restart confirmation mismatch/);
    assert.ok(!fs.existsSync(registration(f, old)));
    for (const fault of ['disconnect', 'binding', 'binding-key', 'binding-source']) {
      const result = f.launch({}, { fault });
      refused(result, 70, fault === 'disconnect' ? /receipt.*IPC/i : /invalid restart receipt IPC binding/);
      assert.deepEqual(f.state(), before);
      compareBytes(file, bytes);
    }
    const candidate = startReply(f.launch({}, { fault: 'absent' }));
    const copy = path.join(f.tmp, 'copied-request');
    fs.mkdirSync(copy);
    fs.copyFileSync(path.join(candidate.runDir, 'request.json'), path.join(copy, 'request.json'));
    refused(f.cli('chain-run', ['run', copy]), 4, /connected codex-start launcher/);
    assert.deepEqual(fs.readdirSync(copy), ['request.json']);
    assert.deepEqual(f.state(), before);
    compareBytes(file, bytes);
    admitted(f, f.launch());
  },
  'T6'(make) {
    const f = make({ count: 2 });
    f.reissue();
    const file = f.receipt();
    const bytes = fs.readFileSync(file);
    const before = f.state();
    git(f.ctx.wt, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'Moved HEAD');
    refused(f.launch(), 64, /stop worktree/);
    git(f.ctx.wt, 'reset', '--hard', f.head);
    const noAnalysis = startReply(f.launch());
    assert.match(noAnalysis.tasks[f.task.key], /fresh analyst required/);
    assert.ok(!fs.existsSync(registration(f, noAnalysis)));
    assert.deepEqual(f.state(), before);
    compareBytes(file, bytes);
    const analysis = checkedAnalysis(f);
    admitted(f, f.launch({ analysis, noAnalysis: undefined }));
    assert.equal(f.state().checkedSource.run, f.source);
  },
  'G2.1'(make) {
    const f = make();
    const reply = admitted(f, f.launch(legacy, { fault: 'reserved-first', adminArgs: f.adminArgs() }));
    assert.equal(read(path.join(reply.runDir, 'fixture-reserved-first.json')).state, 'busy');
    assert.deepEqual(f.receiptFiles(), []);
    assert.equal(f.state().restartReissues, undefined);
  },
  'G2.2'(make) {
    const f = make();
    f.reissue({ fault: 'rotation-first', originalStart: ['--require', preload, script('chain-run'), ...f.makeStart(legacy)] });
    const next = admitted(f, f.launch());
    assert.deepEqual(f.state().successors, [{ source: f.source, run: next.runId }]);
    assert.deepEqual(f.receiptFiles(), []);
  },
  'G2.3'(make) {
    const f = make();
    f.reissue();
    const file = f.receipt();
    const bytes = fs.readFileSync(file);
    const absent = startReply(f.launch({}, { fault: 'absent' }));
    assert.match(absent.tasks[f.task.key], /Injected before registration rename/);
    assert.equal(read(path.join(absent.runDir, 'results.json')).admission.tasks[f.task.key], 'refused');
    compareBytes(file, bytes);
    admitted(f, f.launch());
    for (const fault of ['visible', 'unknown', 'registration-killed']) {
      const f = make();
      f.reissue();
      const file = f.receipt();
      const bytes = fs.readFileSync(file);
      const result = f.launch({}, { fault });
      if (fault === 'registration-killed') {
        refused(result, 70, /died before it was ready \(SIGKILL\)/);
        const lock = read(path.join(f.config.sharedDir, 'runs', '.locks', f.task.key + '.lock'));
        assert.equal(f.state().successors[0].run, lock.runId);
      } else {
        const reply = startReply(result);
        assert.equal(read(path.join(reply.runDir, 'results.json')).admission.tasks[f.task.key], 'unknown');
      }
      const before = f.state();
      adminOk(() => f.admin(), 'busy');
      refused(f.launch(), 64, /busy/);
      assert.deepEqual(f.state(), before);
      compareBytes(file, bytes);
      assert.equal(f.state().successors.length, 1);
    }
  },
  'T7/T8'(make) {
    const f = make();
    f.reissue();
    const file = f.receipt();
    const bytes = fs.readFileSync(file);
    assert.equal(fs.statSync(f.profile).mode & 0o777, 0o700);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const before = f.state();
    const outside = path.join(f.tmp, 'outside');
    fs.renameSync(file, outside);
    fs.symlinkSync(outside, file);
    try {
      refused(f.launch(), 64, /ELOOP/);
      refused(f.admin(), 1, /ELOOP/);
      compareBytes(outside, bytes);
      assert.deepEqual(f.state(), before);
    } finally {
      fs.rmSync(file, { force: true });
      fs.renameSync(outside, file);
    }
    fs.chmodSync(f.profile, 0o755);
    try { refused(f.launch(), 64, /requires a private coordinator profile directory/); }
    finally { fs.chmodSync(f.profile, 0o700); }
    adminOk(() => f.admin('revoke-restart'), 'revoked');
    assert.deepEqual(f.receiptFiles(), []);
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    refused(f.launch(), 64, /no active restart receipt/);
    adminOk(() => f.admin(), 'revoked');
    assert.deepEqual(f.receiptFiles(), []);
  },
};

function checkedAnalysis(f) {
  const analysis = path.join(f.ctx.dir, 'analysis-' + f.source + '.md');
  const body = 'Codex-return: ' + [f.task.key, f.source, f.head, hash(fs.readFileSync(f.brief))].join(' ') +
    '\n\n## Matrix\n\nVerify admission for the isolated task.\n';
  fs.writeFileSync(analysis, body);
  const common = ['--shared', f.config.sharedDir, '--analysis', analysis];
  const prepared = f.cli('analysis-check', ['prepare', ...common, '--worktree', f.ctx.wt, '--task', f.task.key, '--model', 'test']);
  assert.ifError(prepared.error);
  assert.equal(prepared.status, 0, prepared.stderr);
  const prefix = path.join(JSON.parse(prepared.stdout).dir, 'runs', '1.');
  const report = '# Analysis check\nTasks: ' + f.task.key + '\nVerdict: ready\nSignificant gaps: 0\n\n## Closure\n';
  write(prefix + 'running', { pid: process.pid });
  fs.writeFileSync(prefix + 'exit', '0');
  write(prefix + 'json', { analysisSha256: hash(body), tasks: [f.task.key], verdict: 'ready', significantGaps: 0, report });
  const collected = f.cli('analysis-check', ['collect', ...common, '--run', '1', '--append']);
  assert.ifError(collected.error);
  assert.equal(collected.status, 0, collected.stderr);
  return analysis;
}

async function main([mode, parent, ...selected]) {
  require('./lib');
  if (!['native', 'fixture'].includes(mode) || (mode === 'native' && (!parent || parent === '-')) ||
      selected.some(name => !Object.hasOwn(cases, name))) {
    console.error('Usage: node tests/restart-reissue-cli.js native <scratch-parent> [case ...]');
    console.error('       node tests/restart-reissue-cli.js fixture <scratch-parent|-> [case ...]');
    console.error('Cases: ' + Object.keys(cases).join(', '));
    process.exitCode = 64;
    return;
  }
  const base = fs.realpathSync(parent && parent !== '-' ? parent : os.tmpdir());
  const tmp = fs.mkdtempSync(path.join(base, 'codis-reissue-cli-'));
  try {
    console.log(JSON.stringify({ mode, head: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: path.join(__dirname, '..'), encoding: 'utf8',
    }).trim(), roles: 'stopped at host check', analysis: 'synthetic review result' }));
    const make = options => project(tmp, mode, options);
    for (const name of selected.length ? selected : Object.keys(cases)) {
      await cases[name](make);
      console.log(name + ' pass');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error);
  process.exitCode = 1;
});

module.exports = { capturePublicAudit };
