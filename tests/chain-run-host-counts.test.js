#!/usr/bin/env node
'use strict';
// Host stops and coordinator restarts through the conductor CLI, using isolated Git, review and role-home fixtures.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { isDeepStrictEqual: same } = require('util');
const { ok, done } = require('./lib');
const { install, version } = require('./fixtures/codex-home');
const CO = require('../scripts/chain-coordinator');
const CJ = require('../scripts/chain-journal');
const { CATALOG_FILE } = require('../scripts/role-exec');

const cli = require.resolve('../scripts/chain-run');
const review = require.resolve('../scripts/codex-review');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'host-counts-')));
const at = (...parts) => path.join(root, ...parts);
const repo = at('repo'), trees = at('trees'), shared = at('shared');
const coord = at('coordinator'), tmp = at('tmp'), fake = at('fake'), bin = at('bin');
const cfg = at('config.json'), tasksFile = at('tasks.json');
const processes = new Set();
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const put = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim();
const fakeBin = path.join(__dirname, 'fixtures/chain-run/bin');
const env = { ...process.env, CODEX_HOME: coord, TMPDIR: tmp, FAKE_CLI_DIR: fake,
  PATH: [bin, fakeBin, process.env.PATH].join(path.delimiter) };
delete env.CODEX_THREAD_ID;
delete env.CODEX_SESSION_ID;
const run = (script, ...args) => spawnSync(process.execPath, [script, ...args, '--config', cfg], { env, encoding: 'utf8', timeout: 10000 });
const command = (script, ...args) => {
  const p = run(script, ...args);
  if (p.status !== 0) throw Error(`${args[0]} exited ${p.status}: ${p.stderr} ${p.stdout}`);
  return JSON.parse(p.stdout);
};
const task = (key, extra) => {
  git('worktree', 'add', '-q', '-b', key, path.join(trees, key));
  fs.mkdirSync(path.join(shared, key));
  fs.writeFileSync(path.join(shared, key, 'BRIEF.md'), 'Check the host stop.\n');
  return { key, title: key, branch: key, wt: key, kind: 'tail', noAnalysis: 'Fixture', accept: 'Check the host stop', ...extra };
};
const home = (name, { v = version, revision, ...hooks } = {}) => {
  const dir = at(name);
  install(dir, v, revision);
  put(path.join(dir, 'fake-hooks.json'), { trust: 'trusted', ...hooks });
  return dir;
};
function start(host, tasks, ...flags) {
  put(tasksFile, tasks);
  const receipt = command(cli, 'codex-start', '--host', host, '--tasks', tasksFile, ...flags);
  processes.add(receipt.pid);
  return receipt;
}
function result(receipt) {
  const p = run(cli, 'status', receipt.runDir, '--wait', '8');
  const state = JSON.parse(p.stdout);
  if (state.state !== 'finished') throw Error(`conductor did not finish: ${p.stdout} ${p.stderr}`);
  return json(path.join(receipt.runDir, 'results.json'));
}
const traceFile = path.join(fake, 'trace.jsonl');
const traces = () => fs.existsSync(traceFile) ? fs.readFileSync(traceFile, 'utf8').trim().split('\n').map(JSON.parse) : [];
function checkStop(receipt, row, expected) {
  const registration = json(path.join(receipt.runDir, 'tasks', `${row.task}.json`));
  const journal = CJ.readJournal(receipt.runDir, row.task).state;
  ok(`${row.task}: results, ended registration and journal agree on counts ${JSON.stringify(expected)}`,
    row.status === 'stopped' && registration.state === 'ended' && same(registration.result, row) &&
    journal.steps === 0 && journal.ended?.status === 'stopped' && same(row.counts, expected) && same(journal.ended.counts, expected),
    JSON.stringify({ resultCounts: row.counts, registrationCounts: registration.result?.counts,
      registrationMatches: same(registration.result, row), end: journal.ended, steps: journal.steps }));
}
function checkUnregistered(receipt, row) {
  const registration = path.join(receipt.runDir, 'tasks', `${row.task}.json`);
  const journal = CJ.readJournal(receipt.runDir, row.task);
  ok(`${row.task}: refusal has no counts, registration or journal end`,
    row.status === 'stopped' && !Object.hasOwn(row, 'counts') && !fs.existsSync(registration) &&
    !journal.error && !journal.state?.ended, JSON.stringify({ row, registered: fs.existsSync(registration), journal }));
}

try {
  for (const dir of [repo, trees, shared, coord, tmp, fake, bin]) fs.mkdirSync(dir);
  // The host-stop assertions do not depend on OS process identities. A role sandbox can deny ps.
  if (process.env.CODIS_TEST_REAL_PS !== '1' && spawnSync('ps', ['-o', 'lstart=', '-p', String(process.pid)]).status !== 0) {
    fs.writeFileSync(path.join(bin, 'ps'), '#!/bin/sh\n[ "$1 $2 $3" = "-o lstart= -p" ] && kill -0 "$4" 2>/dev/null || exit 1\necho "Mon Dec  8 12:00:00 2025"\n', { mode: 0o755 });
    console.log('  fixture ps supplies process identities');
  }
  git('init', '-q');
  git('commit', '--allow-empty', '-qm', 'Fixture');
  install(coord);
  put(cfg, { repoDir: repo, worktreeRoot: trees, sharedDir: shared, guardCommand: 'true {wt}', testerWritable: ['fixture'],
    commitAuthor: { name: 'Test', email: 'test@example.com' } });
  const init = spawnSync(process.execPath, [review, 'init', cfg], { env, encoding: 'utf8' });
  if (init.status !== 0) throw Error(init.stderr);

  const fresh = task('fresh');
  const counts = { testerReds: 1, trainReds: 0, rejections: 1, analyst: 'train-red', mechanism: true };
  const seeded = task('seeded', { prior: counts, ownerRefusalLimit: 2 });
  const refused = task('refused', { branch: 'wrong-branch', prior: { testerReds: 9 } });
  const wrongRevision = home('wrong-revision', { revision: '0'.repeat(40) });
  for (const value of ['2', 0, 3, true, null, {}, [2]]) {
    put(tasksFile, [{ ...seeded, ownerRefusalLimit: value }]);
    const invalid = run(cli, 'codex-start', '--host', 'codex', '--tasks', tasksFile, '--codex-home', wrongRevision);
    ok(`codex-start rejects limit ${JSON.stringify(value)} before launch`,
      invalid.status === 64 && invalid.stderr.includes('ownerRefusalLimit') && !invalid.stdout.trim(), invalid.stderr);
  }
  const batch = start('codex', [fresh, seeded, refused], '--codex-home', wrongRevision);
  const stopped = result(batch);
  const [empty, carried, denied] = stopped.results;
  ok('revision mismatch stops both held tasks before any role and exits 3', stopped.exitCode === 3 &&
    same(stopped.admission.tasks, { fresh: 'held', seeded: 'held', refused: 'refused' }) &&
    [empty, carried].every(row => row.infrastructureStage === 'host' && /revision/i.test(row.why)), JSON.stringify(stopped));
  checkStop(batch, empty, {});
  checkStop(batch, carried, counts);
  ok('pre-registration refusal identifies the wrong branch', /branch differs/.test(denied.why), JSON.stringify(denied));
  checkUnregistered(batch, denied);

  command(cli, 'publish-briefs', path.join(batch.runDir, 'start-reply.json'));
  const request = json(path.join(batch.runDir, 'request.json'));
  for (const [t, prior] of [[fresh, {}], [seeded, counts]]) {
    const action = CO.actions(batch.runDir, request, { ...stopped, state: 'finished' }).find(row => row.task === t.key);
    const next = 'Retry after checking the role home';
    CO.record(action, { token: action.token, diagnosis: 'Revision mismatch', evidence: 'Host check', next, route: 'coordinator' });
    const handoff = ['handoff', batch.runId, t.key, '--effect', 'restart'];
    const grant = command(cli, ...handoff);
    const restart = { ...t, start: next, restartOf: batch.runId, restartToken: grant.token };
    delete restart.prior;
    const unconfirmed = result(start('codex', [{ ...restart, prior }], '--codex-home', wrongRevision));
    ok(`${t.key}: grant alone cannot restart`, unconfirmed.admission.tasks[t.key] === 'refused' &&
      /ENOENT.*handoff\.restart\.confirmed-/.test(unconfirmed.results[0].why), JSON.stringify(unconfirmed.results[0]));
    restart.restartToken = command(cli, ...handoff, '--confirm', grant.token).token;
    for (const [name, patch, why] of [['missing', {}, /exact prior|differs from the counts/],
      ['changed', { prior: { ...prior, testerReds: 3 } }, /differs from the counts/],
      ['different shape', { prior: { ...prior, ignored: 0 } }, /exact prior/]]) {
      const badReceipt = start('codex', [{ ...restart, ...patch }], '--codex-home', wrongRevision);
      const bad = result(badReceipt);
      ok(`${t.key}: ${name} prior refused`, bad.admission.tasks[t.key] === 'refused' && why.test(bad.results[0].why), JSON.stringify(bad.results[0]));
      checkUnregistered(badReceipt, bad.results[0]);
    }
    const successorReceipt = start('codex', [{ ...restart, prior }], '--codex-home', wrongRevision);
    const successor = result(successorReceipt);
    ok(`${t.key}: confirmed restart with exact prior is held`, successor.admission.tasks[t.key] === 'held' && successor.results[0].infrastructureStage === 'host',
      JSON.stringify(successor.results[0]));
    checkStop(successorReceipt, successor.results[0], prior);
  }

  for (const [key, roleHome, extra, why] of [
    ['old-home', home('old', { v: '0.0.1' }), [], /0\.0\.1/],
    ['untrusted', home('untrusted-home', { trust: 'untrusted' }), [], /trust/i],
    ['catalog', home('catalog-home'), ['--codex-model', 'gpt-9'], /not in the codex catalog/],
  ]) {
    const receipt = start('codex', [task(key, { prior: { rejections: 0 } })], '--codex-home', roleHome, ...extra);
    const stop = result(receipt);
    ok(`${key}: ordinary host check stops the run`, stop.exitCode === 3 && stop.results[0].infrastructureStage === 'host' && why.test(stop.results[0].why), JSON.stringify(stop.results[0]));
    checkStop(receipt, stop.results[0], { rejections: 0 });
  }

  const roleCatalog = start('codex', [task('role-catalog', { prior: counts })], '--codex-home', home('role-catalog-home'),
    '--codex-role-models', JSON.stringify({ tester: { model: 'gpt-9' } }));
  const roleStop = result(roleCatalog);
  ok('role override outside the catalog stops the run before roles', roleStop.exitCode === 3 &&
    roleStop.results[0].infrastructureStage === 'host' && /unsupported Codex selection for tester: gpt-9 \/ low/.test(roleStop.results[0].why),
    JSON.stringify(roleStop.results[0]));
  checkStop(roleCatalog, roleStop.results[0], counts);

  const noJsonHome = home('no-json-home');
  // The host checker cannot write its catalog when the destination is a directory.
  fs.mkdirSync(path.join(noJsonHome, CATALOG_FILE));
  const noJson = start('codex', [task('no-json-fresh'), task('no-json-seeded', { prior: counts })], '--codex-home', noJsonHome);
  const noJsonStop = result(noJson);
  ok('host check without JSON stops both held tasks and reports the catalog write error',
    noJsonStop.exitCode === 3 && same(noJsonStop.admission.tasks, { 'no-json-fresh': 'held', 'no-json-seeded': 'held' }) &&
    noJsonStop.results.every(row => row.infrastructureStage === 'host' && /EISDIR/.test(row.why) && row.why.includes(CATALOG_FILE)),
    JSON.stringify(noJsonStop));
  checkStop(noJson, noJsonStop.results[0], {});
  checkStop(noJson, noJsonStop.results[1], counts);

  const during = home('during-check', { delayMs: 1800 });
  const signalled = start('codex', [task('signal', { prior: counts })], '--codex-home', during);
  const deadline = Date.now() + 5000;
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  while (!traces().some(e => e.ev === 'hooks' && e.home === during) && Date.now() < deadline) Atomics.wait(sleep, 0, 0, 20);
  command(cli, 'stop', signalled.runDir);
  const signalResult = result(signalled);
  ok('SIGTERM during host check keeps signal shape and exit 143', signalResult.exitCode === 143 &&
    signalResult.results[0].signal === 'SIGTERM' && !Object.hasOwn(signalResult.results[0], 'infrastructureStage'), JSON.stringify(signalResult));
  checkStop(signalled, signalResult.results[0], counts);

  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const claude = start('claude', [task('claude', { prior: counts })]);
  const claudeResult = result(claude);
  ok('Claude stop keeps its existing result shape', claudeResult.exitCode === 3 && claudeResult.results[0].infrastructureStage === 'host', JSON.stringify(claudeResult));
  checkStop(claude, claudeResult.results[0], undefined);
  ok('no role ran across the host-stop fixtures', !traces().some(e => e.ev === 'start'));
} catch (e) {
  ok('host-counts fixture completed', false, e.stack);
} finally {
  for (const pid of processes) { try { process.kill(-pid, 'SIGKILL'); } catch { /* conductor exited */ } }
  fs.rmSync(root, { recursive: true, force: true });
  done();
}
