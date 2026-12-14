require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { inputs } = require('../scripts/codex-continuation');
const { predecessors, snapshotUseCases } = require('../scripts/chain-brief');

const cli = path.resolve(__dirname, '../scripts/chain-run.js');
for (const reverse of [false, true]) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codis-brief-addressing-')));
  const runs = path.join(root, 'runs');
  const config = path.join(root, 'codis-agents.json');
  const reply = path.join(root, 'reply.json');
  const liveness = path.join(root, 'liveness.js');
  const alpha = path.join(root, 'alpha', 'BRIEF.md');
  const beta = path.join(root, 'explicit', 'BRIEF.md');
  const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
  const read = file => fs.readFileSync(file, 'utf8');
  const command = (...args) => spawnSync(process.execPath, ['-r', liveness, cli, ...args, '--config', config], { encoding: 'utf8' });
  const result = (p, code = 0) => {
    assert.equal(p.status, code, p.stderr || p.stdout);
    return JSON.parse(p.stdout);
  };
  const publish = (receipt, code) => {
    json(reply, receipt);
    return result(command('publish-briefs', reply), code);
  };
  function register(runId, tasks, refused = [], expectedPredecessors = {}) {
    const runDir = path.join(runs, runId);
    const rows = tasks.map(({ key: task }) => ({ task, status: 'stopped',
      ...(refused.includes(task) ? { why: 'another conductor runs it: pid 42, run original' } : {}),
    }));
    fs.mkdirSync(path.join(runDir, 'tasks'), { recursive: true });
    json(path.join(runDir, 'request.json'), { runId, host: 'codex', args: { config: { sharedDir: root }, tasks } });
    json(path.join(runDir, 'results.json'), { runId, results: rows, admission: { version: 1,
      tasks: Object.fromEntries(rows.map(r => [r.task, refused.includes(r.task) ? 'refused' : 'held'])) } });
    for (const row of rows.filter(row => !refused.includes(row.task))) {
      json(path.join(runDir, 'tasks', row.task + '.json'), { state: 'ended', result: row });
    }
    const briefs = {};
    for (const { key } of tasks.filter(({ key }) => !refused.includes(key))) {
      briefs[key] = predecessors(runs, runId, key);
      if (expectedPredecessors[key]) {
        assert.deepEqual([...briefs[key].predecessors].sort(), [...expectedPredecessors[key]].sort());
      }
    }
    return {
      runId, runDir, pid: 42, tasks: Object.fromEntries(tasks.map(({ key }) => [key, refused.includes(key) ? 'held by another run' : 'held'])),
      briefs,
    };
  }
  try {
    json(config, { repoDir: root, sharedDir: root, worktreeRoot: root });
    fs.writeFileSync(liveness, `
      const cp = require('node:child_process');
      const original = cp.spawnSync;
      cp.spawnSync = (cmd, ...args) => cmd === '/bin/ps' || cmd === 'ps'
        ? { status: 0, stdout: ${JSON.stringify(`${process.pid} ${process.pid} Fri Dec  4 12:00:00 2026 fixture\n`)} }
        : original(cmd, ...args);
    `);
    for (const file of [alpha, beta]) {
      fs.mkdirSync(path.dirname(file));
      fs.writeFileSync(file, 'Owner text');
    }
    const tasks = [{ key: 'alpha' }, { key: 'beta', dir: path.dirname(beta) }];
    if (reverse) tasks.reverse();
    const fixtureDir = path.join(root, 'snapshot-case');
    fs.mkdirSync(fixtureDir);
    const fixtureBrief = path.join(fixtureDir, 'BRIEF.md');
    fs.writeFileSync(fixtureBrief, 'Original requirements');
    const captured = register('snapshot-fixture', [{ key: 'snapshot-case' }]);
    const steps = path.join(captured.runDir, 'steps', 'snapshot-case');
    fs.mkdirSync(steps, { recursive: true });
    const ctx = { dir: fixtureDir, wt: root };
    const card = { key: 'snapshot-case', useCases: fixtureBrief, analystFirst: true };
    const snapshot = snapshotUseCases(card, ctx.dir, steps);
    card.codexFacts = { useCasesSnapshot: snapshot };
    const proof = () => inputs(card, ctx, {}, () => '');
    const admittedInputs = proof();
    assert.ok(admittedInputs);
    assert.equal(snapshotUseCases({ useCases: beta }, ctx.dir, steps), null);

    assert.deepEqual(publish(captured).published, ['snapshot-case']);
    assert.equal(read(snapshot), 'Original requirements');
    assert.deepEqual(proof(), admittedInputs);
    fs.appendFileSync(fixtureBrief, 'Changed requirement');
    assert.equal(proof(), null);
    const original = register('original', tasks);
    const untouched = [read(alpha), read(beta)];
    const refusal = { ...original, tasks: { alpha: 'refused', beta: 'held by another run' }, briefs: {} };
    const allRefused = publish(refusal);
    assert.deepEqual(allRefused.published, []);
    assert.deepEqual(allRefused.refused.map(row => row.key), ['alpha', 'beta']);
    fs.writeFileSync(reply, '{incomplete');
    assert.equal(command('publish-briefs', reply).status, 4);
    json(reply, { ...original, tasks: { alpha: 'held', beta: null } });
    assert.equal(command('publish-briefs', reply).status, 4, 'validate the entire start reply before publishing');
    assert.deepEqual([read(alpha), read(beta)], untouched);

    const lockFailure = path.join(root, 'lock-fails.js');
    fs.writeFileSync(lockFailure, `
      const cp = require('node:child_process');
      const spawn = cp.spawnSync;
      cp.spawnSync = (cmd, ...args) => cmd === 'perl'
        ? { status: 1, stderr: 'injected flock failure' }
        : spawn(cmd, ...args);
    `);
    json(reply, original);
    const blocked = spawnSync(process.execPath, ['-r', lockFailure, cli, 'publish-briefs', reply, '--config', config],
      { encoding: 'utf8' });
    assert.equal(blocked.status, 4, 'publication requires a successful flock');
    assert.match(blocked.stdout + blocked.stderr, /injected flock failure/);
    assert.deepEqual([read(alpha), read(beta)], untouched);
    assert.deepEqual(predecessors(runs, original.runId, 'alpha'), original.briefs.alpha);
    publish(original);
    assert.match(read(alpha), /\nrun: original /);
    assert.match(read(beta), /\nrun: original /, 'explicit brief must receive the line');
    const missingFile = path.join(original.runDir, 'tasks', 'beta.json');
    const savedBeta = read(missingFile);
    fs.unlinkSync(missingFile);
    assert.equal(command('find-task', 'beta').status, 4);
    assert.equal(result(command('find-task', 'alpha')).runId, original.runId);
    assert.equal(command('handoff', original.runId).status, 4);
    assert.throws(() => predecessors(runs, 'later', 'beta'), /missing registration/);
    const requestFile = path.join(original.runDir, 'request.json');
    const oldBytes = read(requestFile);
    for (const broken of ['{', JSON.stringify({ args: { tasks: [{ key: 'alpha' }] } })]) {
      fs.writeFileSync(requestFile, broken);
      assert.throws(() => predecessors(runs, 'later', 'beta'), /invalid request/);
      assert.ok(result(command('find-task', 'beta'), 4).diagnostics.some(d => d.runId === original.runId));
    }
    fs.writeFileSync(requestFile, oldBytes);
    fs.writeFileSync(missingFile, savedBeta);
    const candidates = command('status', 'beta');
    assert.equal(candidates.status, 64);
    assert.match(candidates.stderr, /runs of task beta, newest first: original/);
    for (const [key, brief] of [['alpha', alpha], ['beta', beta]]) {
      const found = result(command('find-task', key));
      assert.equal(found.runId, original.runId);
      assert.equal(found.brief, brief);
    }
    const attach = spawnSync(process.execPath, [cli, 'status', original.runId, '--wake', '--config', config],
      { encoding: 'utf8', env: { ...process.env, CODEX_THREAD_ID: 'test-thread', CODEX_HOME: root } });
    assert.equal(result(attach).state, 'finished');
    const before = read(alpha);
    const lockDir = path.join(runs, '.locks');
    fs.mkdirSync(lockDir);
    const lock = path.join(lockDir, 'alpha.lock');
    const originalResults = path.join(original.runDir, 'results.json');
    const done = read(originalResults);
    fs.unlinkSync(originalResults);
    json(path.join(original.runDir, 'tasks', 'alpha.json'), { state: 'running' });
    const running = { runId: original.runId, pid: process.pid, lstart: 'Fri Dec  4 12:00:00 2026' };
    json(path.join(original.runDir, 'run.json'), running);
    json(lock, running);
    const active = result(command('find-task', 'alpha'));
    assert.equal(active.runId, original.runId);
    assert.equal(active.status.state, 'running');
    const mixed = register('mixed', tasks, ['alpha'], { beta: ['original'] });
    assert.deepEqual(predecessors(runs, mixed.runId, 'beta'), mixed.briefs.beta);
    assert.deepEqual(predecessors(runs, 'future', 'alpha').predecessors, ['original']);
    publish(mixed);
    assert.equal(read(alpha), before, 'refusal must preserve the original brief');
    assert.equal(result(command('find-task', 'alpha')).runId, original.runId);
    fs.unlinkSync(lock);
    fs.writeFileSync(originalResults, done);
    json(path.join(original.runDir, 'tasks', 'alpha.json'), { state: 'ended', result: { task: 'alpha' } });
    assert.deepEqual(result(command('handoff', original.runId)).results.map(r => r.task), ['alpha']);
    assert.deepEqual(result(command('handoff', mixed.runId)).results.map(r => r.task), ['beta']);

    const old = register(reverse ? 'aa-older' : 'zz-older', [{ key: 'beta', dir: path.dirname(beta) }], [], { beta: ['original', 'mixed'] });
    const next = register(reverse ? 'zz-newer' : 'aa-newer', [{ key: 'beta', dir: path.dirname(beta) }], [], { beta: ['original', 'mixed', old.runId] });
    publish(old, 4);
    assert.match(read(beta), /run: mixed /, 'registered successor blocks a late writer before it publishes');
    for (const briefs of [{}, ...Object.entries({ key: 'alpha', runs: root, runId: old.runId })
      .map(([field, value]) => ({ beta: { ...next.briefs.beta, [field]: value } }))]) {
      publish({ ...next, briefs }, 4);
    }
    const beforeWrite = read(beta);
    const failed = path.join(root, 'write-fails.js');
    fs.writeFileSync(failed, `
      const fs = require('node:fs');
      const rename = fs.renameSync;
      fs.renameSync = (src, dest) => {
        if (dest === ${JSON.stringify(beta)}) throw new Error('injected write failure');
        return rename(src, dest);
      };
    `);
    json(reply, next);
    const injected = spawnSync(process.execPath, ['-r', failed, cli, 'publish-briefs', reply, '--config', config], { encoding: 'utf8' });
    assert.match(result(injected, 4).diagnostics[0].reason, /injected write failure/);
    assert.equal(read(beta), beforeWrite);
    assert.deepEqual(fs.readdirSync(path.dirname(beta)), ['BRIEF.md']);
    const barrier = path.join(root, 'publication-barrier.js');
    const entered = path.join(root, 'entered');
    const probed = path.join(root, 'probed');
    fs.writeFileSync(barrier, `
      const fs = require('node:fs');
      const cp = require('node:child_process');
      const [role, runs, entered, probed] = JSON.parse(process.env.PUBLICATION_BARRIER);
      const spawn = cp.spawnSync;
      const readdir = fs.readdirSync;
      fs.readdirSync = (dir, ...args) => {
        if (role === 'first' && dir === runs && !fs.existsSync(entered)) {
          fs.writeFileSync(entered, '');
          const deadline = Date.now() + 3000;
          while (!fs.existsSync(probed)) {
            if (Date.now() > deadline) throw new Error('second writer did not reach flock');
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
          }
        }
        return readdir(dir, ...args);
      };
      cp.spawnSync = (cmd, args, opts) => {
        if (role === 'second' && cmd === 'perl') {
          const probe = spawn(cmd, ['-e', 'use Fcntl qw(LOCK_EX LOCK_NB); open(my $h, "<&=3") or die $!; exit(flock($h, LOCK_EX | LOCK_NB) ? 0 : $!{EWOULDBLOCK} ? 1 : 2);'], opts);
          fs.writeFileSync(probed, String(probe.status));
        }
        return spawn(cmd, args, opts);
      };
    `);
    const oldReply = path.join(root, 'old-reply.json');
    json(oldReply, old);
    for (const firstIsOld of [true, false]) {
      fs.writeFileSync(beta, beforeWrite);
      const concurrent = spawnSync(process.execPath, ['-e', `
        const { spawn } = require('node:child_process');
        const fs = require('node:fs');
        const [barrier, cli, config, runs, entered, probed, first, second] = JSON.parse(process.argv[1]);
        function run(role, receipt) {
          return new Promise((resolve, reject) => {
            const child = spawn(process.execPath, ['-r', barrier, cli, 'publish-briefs', receipt, '--config', config],
              { env: { ...process.env, PUBLICATION_BARRIER: JSON.stringify([role, runs, entered, probed]) } });
            let stdout = '', stderr = '';
            child.stdout.on('data', data => { stdout += data; });
            child.stderr.on('data', data => { stderr += data; });
            child.on('error', reject);
            child.on('close', status => resolve({ status, stdout, stderr }));
          });
        }
        (async () => {
          const firstWriter = run('first', first);
          const deadline = Date.now() + 3000;
          while (!fs.existsSync(entered)) {
            if (Date.now() > deadline) throw new Error('first writer did not enter the critical section');
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          console.log(JSON.stringify(await Promise.all([firstWriter, run('second', second)])));
        })().catch(err => { console.error(err); process.exitCode = 1; });
      `, JSON.stringify([barrier, cli, config, runs, entered, probed,
        ...(firstIsOld ? [oldReply, reply] : [reply, oldReply])])], { encoding: 'utf8', timeout: 8000 });
      const writers = result(concurrent);
      assert.equal(read(probed), '1', 'second writer must encounter the first writer’s held flock');
      const [older, newer] = firstIsOld ? writers : [...writers].reverse();
      assert.match(result(older, 4).diagnostics[0].reason, /publication conflicts/);
      assert.deepEqual(result(newer).published, ['beta']);
      const published = read(beta);
      assert.ok(published.startsWith(beforeWrite), 'publication must preserve the previous brief bytes');
      assert.deepEqual(published.slice(beforeWrite.length).trimEnd().split('\n').map(line => line.split(' ').slice(0, 3)),
        [['run:', next.runId, next.runDir]]);
      assert.equal(result(command('find-task', 'beta')).runId, next.runId);
      assert.deepEqual(result(command('handoff', old.runId)).results, []);
      assert.deepEqual(result(command('handoff', next.runId)).results.map(r => r.task), ['beta']);
      fs.unlinkSync(entered);
      fs.unlinkSync(probed);
    }
    assert.deepEqual(publish(next).unchanged, ['beta']);
    const current = read(beta);
    const forged = { ...old, briefs: { beta: { ...old.briefs.beta,
      predecessors: [...old.briefs.beta.predecessors, next.runId] } } };
    assert.match(publish(forged, 4).diagnostics[0].reason, /snapshot/);
    assert.equal(read(beta), current, 'a damaged snapshot must preserve the successor');

    publish(old, 4);
    assert.equal(read(beta), current, 'late publication must preserve the registered successor');
    assert.equal(result(command('find-task', 'beta')).runId, next.runId);
    assert.deepEqual(result(command('handoff', old.runId)).results, []);
    assert.deepEqual(result(command('handoff', next.runId)).results.map(r => r.task), ['beta']);

    const rejectedDir = path.join(root, 'rejected');
    fs.mkdirSync(rejectedDir);
    const rejected = register('rejected', [{ key: 'beta', dir: rejectedDir }], ['beta']);
    fs.writeFileSync(path.join(rejectedDir, 'BRIEF.md'), `run: rejected ${rejected.runDir} pid 42 host codex 2026-12-06\n`);
    assert.equal(result(command('find-task', 'beta')).runId, next.runId);
    for (const target of [rejected.runId, rejected.runDir]) {
      assert.deepEqual(result(command('handoff', target)), {
        state: 'finished', runId: rejected.runId, results: [],
      });
      assert.equal(result(command('handoff', target, 'beta'), 4).state, 'unavailable');
      assert.equal(fs.existsSync(path.join(rejected.runDir, 'handoff-beta.json')), false);
    }
    const mixedBetaDir = path.join(root, 'mixed-beta');
    fs.mkdirSync(mixedBetaDir);
    fs.mkdirSync(path.join(root, 'mixed-accepted'));
    const mixedTasks = [{ key: 'beta', dir: mixedBetaDir }, { key: 'mixed-accepted' }];
    if (reverse) mixedTasks.reverse();
    const mixedRefusal = register('mixed-refusal', mixedTasks, ['beta']);
    fs.writeFileSync(path.join(mixedBetaDir, 'BRIEF.md'),
      `run: mixed-refusal ${mixedRefusal.runDir} pid 42 host codex 2026-12-06\n`);
    assert.deepEqual(publish(mixedRefusal).published, ['mixed-accepted']);
    for (const target of [mixedRefusal.runId, mixedRefusal.runDir]) {
      assert.deepEqual(result(command('handoff', target)).results.map(row => row.task), ['mixed-accepted'],
        'a false pointer for a lock refusal must not hide an accepted neighbor');
      assert.equal(result(command('handoff', target, 'beta'), 4).state, 'unavailable');
      assert.equal(fs.existsSync(path.join(mixedRefusal.runDir, 'handoff-beta.json')), false);
    }
    assert.equal(result(command('find-task', 'beta')).runId, next.runId);
    assert.equal(read(beta), current);
    const alternate = register('alternate', [{ key: 'beta', dir: rejectedDir }]);
    fs.writeFileSync(path.join(rejectedDir, 'BRIEF.md'), `run: alternate ${alternate.runDir} pid 42 host codex 2026-12-06\n`);
    const conflict = result(command('find-task', 'beta'), 4);
    assert.equal(conflict.state, 'ambiguous');
    assert.match(JSON.stringify(conflict), /alternate/);
    assert.ok(conflict.candidates.some(row => row.runId === next.runId));
    for (const { runId, runDir } of [next, alternate]) {
      for (const target of [runId, runDir]) {
        for (const args of [[], ['beta']]) {
          const denied = result(command('handoff', target, ...args), 4);
          assert.equal(denied.state, 'ambiguous');
          assert.deepEqual(denied.candidates, conflict.candidates);
          assert.equal(denied.results, undefined);
          assert.equal(fs.existsSync(path.join(runDir, 'handoff-beta.json')), false);
        }
      }
    }
    const alternateRequest = path.join(alternate.runDir, 'request.json');
    const savedAlternate = read(alternateRequest);
    for (const damaged of [null, '{torn']) {
      if (damaged === null) fs.unlinkSync(alternateRequest);
      else fs.writeFileSync(alternateRequest, damaged);
      const lookup = result(command('find-task', 'beta'), 4);
      assert.equal(lookup.state, 'unavailable');
      assert.ok(lookup.diagnostics.some(row => row.runId === alternate.runId));
      assert.ok(lookup.candidates.some(row => row.runId === next.runId));
      fs.writeFileSync(alternateRequest, savedAlternate);
    }
    const priorContent = read(path.join(rejectedDir, 'BRIEF.md'));
    const conflictStart = register('conflict', [{ key: 'beta', dir: path.dirname(beta) }], [],
      { beta: ['original', 'mixed', old.runId, next.runId, alternate.runId] });
    publish(conflictStart, 4);
    assert.equal(read(beta), current);
    assert.equal(read(path.join(rejectedDir, 'BRIEF.md')), priorContent);

    const alternateBrief = path.join(rejectedDir, 'BRIEF.md');
    const lateClaim = path.join(next.runDir, 'handoff-beta.json');
    const publishDuringClaim = path.join(root, 'publish-during-claim.js');
    fs.writeFileSync(alternateBrief, 'Owner text\n');
    assert.equal(result(command('find-task', 'beta')).runId, next.runId);
    fs.writeFileSync(publishDuringClaim, `
      const fs = require('node:fs');
      const fsync = fs.fsyncSync;
      fs.fsyncSync = fd => {
        fsync(fd);
        if (fs.existsSync(${JSON.stringify(lateClaim)})) {
          fs.writeFileSync(${JSON.stringify(alternateBrief)}, ${JSON.stringify(priorContent)});
        }
      };
    `);
    const lateConflict = result(spawnSync(process.execPath, ['-r', liveness, '-r', publishDuringClaim, cli,
      'handoff', reverse ? next.runDir : next.runId, 'beta', '--config', config], { encoding: 'utf8' }), 4);
    assert.equal(lateConflict.state, 'ambiguous');
    assert.deepEqual(lateConflict.candidates, conflict.candidates);
    assert.equal(JSON.parse(read(lateClaim)).runId, next.runId);
    assert.equal(read(beta), current);
    assert.equal(read(alternateBrief), priorContent);
    fs.unlinkSync(lateClaim);

    fs.unlinkSync(path.join(alternate.runDir, 'tasks', 'beta.json'));
    const req = path.join(next.runDir, 'request.json');
    const registration = path.join(next.runDir, 'tasks', 'beta.json');
    const oldRequest = JSON.parse(read(req));
    const oldRegistration = JSON.parse(read(registration));
    for (const breakEvidence of [
      () => json(req, { ...oldRequest, runId: 'impostor' }),
      () => json(registration, { state: 'ended', result: { task: 'alpha' } }),
      () => fs.writeFileSync(registration, '{torn'),
      () => fs.writeFileSync(beta, `run: ${next.runId} ${old.runDir} pid 42\n`),
      () => fs.unlinkSync(registration),
    ]) {
      breakEvidence();
      assert.equal(result(command('find-task', 'beta'), 4).state, 'unavailable');
      json(req, oldRequest);
      json(registration, oldRegistration);
      fs.writeFileSync(beta, current);
    }
    const caseKeys = reverse ? ['Gamma', 'gamma'] : ['gamma', 'Gamma'];
    const caseRuns = caseKeys.map((key, index) => {
      const runId = `case-history-${index}`;
      const dir = path.join(root, `case-brief-${index}`);
      const file = path.join(dir, 'BRIEF.md');
      fs.mkdirSync(dir);
      // Seed finished history independently of the snapshot builder under test.
      const receipt = register(runId, [{ key, dir }], [key]);
      json(path.join(receipt.runDir, 'results.json'), { runId, results: [{ task: key, status: 'stopped' }],
        admission: { version: 1, tasks: { [key]: 'held' } } });
      json(path.join(receipt.runDir, 'tasks', key + '.json'), { state: 'ended', result: { task: key, status: 'stopped' } });
      fs.writeFileSync(file, `run: ${runId} ${receipt.runDir} pid 42\n`);
      return { key, runId, dir, file, runDir: receipt.runDir };
    });
    const aliasesCase = fs.existsSync(path.join(caseRuns[0].runDir, 'tasks', caseKeys[1] + '.json'));
    for (const [index, target] of caseRuns.entries()) {
      const other = caseRuns[1 - index];
      const otherRequest = path.join(other.runDir, 'request.json');
      const saved = read(otherRequest);
      const verifyLookup = () => {
        const response = command('find-task', target.key);
        assert.equal(response.status, 0, `exact key on case-${aliasesCase ? 'insensitive' : 'sensitive'} volume: ${response.stdout}`);
        const found = result(response);
        assert.equal(found.state, 'found');
        assert.equal(found.runId, target.runId);
        assert.equal(found.brief, target.file);
        const { max, waited, ...status } = result(command('status', target.runId));
        assert.deepEqual(found.status, status);
      };
      verifyLookup();
      fs.unlinkSync(otherRequest);
      verifyLookup();
      fs.writeFileSync(otherRequest, '{torn');
      verifyLookup();
      fs.writeFileSync(otherRequest, saved);

      const targetRequest = path.join(target.runDir, 'request.json');
      const targetBytes = fs.readFileSync(targetRequest);
      fs.unlinkSync(targetRequest);
      assert.throws(() => predecessors(runs, 'future-case-run', target.key),
        { message: `invalid request for ${target.runId}/${target.key}` });
      fs.writeFileSync(targetRequest, targetBytes);
    }
    for (const [index, target] of caseRuns.entries()) {
      const other = caseRuns[1 - index];
      const unchanged = read(other.file);
      const successor = register(`case-next-${index}`, [{ key: target.key, dir: target.dir }], [],
        { [target.key]: [target.runId] });
      publish(successor);
      assert.match(read(target.file).trimEnd().split('\n').at(-1), new RegExp(`^run: ${successor.runId} `));
      assert.equal(read(other.file), unchanged);
    }

    for (const status of ['done', 'stopped']) {
      const dir = path.join(root, `handoff-brief-${status}`);
      const key = `claim-${status}`;
      const id = `claim-run-${status}`;
      const { runDir } = register(id, [{ key, dir }]);
      const brief = path.join(dir, 'BRIEF.md');
      const request = path.join(runDir, 'request.json');
      const results = path.join(runDir, 'results.json');
      const claim = path.join(runDir, `handoff-${key}.json`);
      const saved = JSON.parse(read(request));
      const row = { task: key, status };
      json(path.join(runDir, 'tasks', key + '.json'), { state: 'ended', result: row });
      fs.mkdirSync(dir);
      const setId = runId => {
        json(request, { ...saved, runId });
        json(results, { runId, results: [row] });
        fs.writeFileSync(brief, `run: ${runId} ${runDir} pid 42\n`);
      };
      setId('foreign-id');
      for (const arg of [id, runDir]) {
        assert.deepEqual(result(command('handoff', arg), 4), { state: 'unavailable' });
        if (status === 'stopped') {
          assert.deepEqual(result(command('handoff', arg, key), 4), { state: 'unavailable' });
          assert.equal(fs.existsSync(claim), false);
          fs.writeFileSync(claim, 'existing claim\n');
          assert.deepEqual(result(command('handoff', arg, key), 4), { state: 'unavailable' });
          assert.equal(read(claim), 'existing claim\n');
          fs.unlinkSync(claim);
        }
      }
      setId(id);
      // Resolving a directory alias is allowed for path input. An ID input must name the canonical run.
      const alias = `alias-${id}`;
      fs.symlinkSync(runDir, path.join(runs, alias));
      assert.deepEqual(result(command('handoff', alias), 4), { state: 'unavailable' });
      for (const arg of [id, runDir, path.join(runs, alias)]) {
        assert.deepEqual(result(command('handoff', arg)), { state: 'finished', runId: id, results: [row] });
      }
      if (status === 'stopped') {
        const [first, repeat] = reverse ? [runDir, id] : [id, runDir];
        assert.deepEqual(result(command('handoff', first, key)), { state: 'granted', runId: id, task: key });
        assert.deepEqual(JSON.parse(read(claim)), { runId: id, task: key });
        assert.equal(result(command('handoff', repeat, key), 4).state, 'held');
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
console.log('PASS Codex CLI brief addressing, partial refusal, lookup and delayed publication');
