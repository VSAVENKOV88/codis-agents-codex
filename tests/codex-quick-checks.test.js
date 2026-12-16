#!/usr/bin/env node
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync, spawnSync } = require('child_process');
const { promisify } = require('util');
const runFile = promisify(execFile);
const { ok, skip, has, done } = require('./lib');
if (process.platform !== 'darwin' || !has('git')) {
  skip('Codex quick-check handoffs', 'the real commit channel needs macOS and Git');
  done();
}
const CR = require('../scripts/chain-run');
const QC = require('../scripts/codex-quick-checks');
const ROOT = path.join(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-checks-'));
// The commit journal must lie outside the roles' temporary roots. Keep it out of checkout-based hygiene scans too.
const stateRoot = path.join(ROOT, 'node_modules');
const createdStateRoot = fs.mkdirSync(stateRoot, { recursive: true });
if (!fs.lstatSync(stateRoot).isDirectory()) throw new Error('test state root must be a directory');
const state = fs.mkdtempSync(path.join(stateRoot, '.quick-checks-state-'));
process.on('exit', () => {
  for (const dir of [temp, state]) fs.rmSync(dir, { recursive: true, force: true });
  if (createdStateRoot) {
    try { fs.rmdirSync(stateRoot); } catch (e) { if (e.code !== 'ENOTEMPTY') throw e; }
  }
});

const home = path.join(temp, 'home');
require('./fixtures/codex-home').install(home);
fs.writeFileSync(path.join(home, 'codis-agents-models.json'), JSON.stringify({ models: [{ slug: 'gpt-6.3-astra', supported_reasoning_levels: ['low'] }] }));
fs.writeFileSync(path.join(home, 'fake-hooks.json'), JSON.stringify({ trust: 'trusted' }));
process.env.FAKE_CLI_DIR = temp;
const bin = path.join(__dirname, 'fixtures', 'chain-run', 'bin', 'codex');
const repo = path.join(temp, 'repo');
fs.mkdirSync(repo);
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const gitConfig = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const git = (dir, ...args) => execFileSync('git', [
  '-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args,
], { encoding: 'utf8', env: { ...gitEnv, ...gitConfig } }).trim();
const put = (dir, file, content) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
};
const commit = (dir, message) => {
  git(dir, 'add', '--all');
  git(dir, 'commit', '-qm', message);
  return git(dir, 'rev-parse', 'HEAD');
};
git(repo, 'init', '-q', '-b', 'arc');
git(repo, 'config', 'extensions.worktreeConfig', 'true');
git(repo, 'config', 'core.hooksPath', path.dirname(bin));
for (const f of ['README.md', '.claude-plugin/plugin.json', '.claude-plugin/marketplace.json']) {
  put(repo, f, fs.readFileSync(path.join(ROOT, f)));
}
for (let i = 0; i < 21; i++) put(repo, `src/${i}.js`, '');
put(repo, 'README.md', fs.readFileSync(path.join(repo, 'README.md'), 'utf8').replace(/\d+ scripts/, '0 scripts').replace(/\d+ test files/, '2 test files'));
for (const f of ['hygiene', 'codex-manifests']) put(repo, `tests/${f}.test.js`, 'throw new Error("target code must never run");\n');
put(repo, '.gitignore', '/build/\n');
put(repo, 'src/.gitignore', '/output.log\n');
const base = commit(repo, 'base');
const configFile = path.join(temp, 'external.json');
fs.writeFileSync(configFile, JSON.stringify({
  commitAuthor: { name: 'Test', email: 'test@example.com' },
  repoDir: repo, sharedDir: state, worktreeRoot: temp, guardCommand: 'true {wt}',
  guardSubsetCommand: 'true {wt} {onlyArgs}', guardRerun: { tallyPattern: '^TOTAL: (.*)$', command: 'true {wt} {name}', newRedPattern: '^FAIL (.*)$' }, innerSelect: false, testerWritable: ['tests/'], codisPluginQuickChecks: true,
}));
const loaded = CR.loadConfig(configFile);
ok('external project config accepts the quick checks profile', !loaded.error, loaded.error);
if (loaded.error) done();

let serial = 0;
function fixture({ hostCase, defect, host = 'codex', resume, fix, enabled = true, transport, changed, repeat, same, foreign, dirty, alwaysRed, train, reject, link, manifestLink, light, internal, prepare, afterQuick, analysisQuestions = [] } = {}) {
  const branch = `task-${++serial}`;
  const wt = path.join(temp, branch);
  git(repo, 'worktree', 'add', '-qb', branch, wt, base);
  if (foreign) {
    git(repo, 'worktree', 'remove', wt);
    fs.cpSync(repo, wt, { recursive: true });
    git(wt, 'checkout', '-q', branch);
  }
  const file = defect === 'manifest' ? 'README.md' : 'tests/nested/new.test.js';
  const original = defect === 'manifest' ? fs.readFileSync(path.join(wt, file)) : Buffer.from('// English\n');
  let head = base;
  if (defect) {
    put(wt, file, defect === 'manifest' ? String(original).replace('2 test files', '1 test files') : String.fromCharCode(0x430));
    head = commit(wt, 'red');
  }
  if (link) {
    const target = path.join(temp, `outside-${branch}`);
    fs.writeFileSync(target, String.fromCharCode(0x430));
    fs.symlinkSync(target, path.join(wt, 'src', 'link'));
    head = commit(wt, 'link');
  }
  if (manifestLink) {
    const linkPath = manifestLink.forbidden ? path.join(wt, manifestLink.name) : path.join(wt, '.claude-plugin', manifestLink.name);
    if (!manifestLink.forbidden) fs.unlinkSync(linkPath);
    fs.symlinkSync(manifestLink.target, linkPath);
    head = commit(wt, 'manifest link');
    if (manifestLink.target.startsWith('../vendor/')) {
      git(wt, 'update-index', '--add', '--cacheinfo', `160000,${base},vendor/sub`);
      git(wt, 'commit', '-qm', 'record manifest target gitlink');
      head = git(wt, 'rev-parse', 'HEAD');
      git(repo, 'worktree', 'add', '-q', '--detach', path.join(wt, 'vendor/sub'), base);
    }
    if (manifestLink.live) put(wt, '.claude-plugin/missing.json', '{}');
  }
  if (changed === 'head' || changed === 'green-head') {
    git(wt, 'commit', '--allow-empty', '-qm', 'green');
    head = git(wt, 'rev-parse', 'HEAD');
  }
  if (prepare) head = prepare(wt) || head;
  const first = head;
  const trace = [], checks = [], prompts = [];
  let programmers = 0, testers = 0, reviews = 0, rides = 0;
  const internalHeads = [], testerHeads = [];
  const journal = [];
  const taskDir = path.join(state, branch);
  fs.mkdirSync(taskDir);
  fs.writeFileSync(path.join(taskDir, 'quick.log'), JSON.stringify({ task: branch, head, checks: [
    { name: 'tests/hygiene.test.js', failures: [] }, { name: 'tests/codex-manifests.test.js', failures: [] },
  ] }));
  if (changed === 'before') git(wt, 'reset', '--hard', base);
  if (dirty === 'tracked') put(wt, 'src/0.js', '// dirty');
  if (dirty === 'index') { put(wt, 'src/0.js', '// staged'); git(wt, 'add', 'src/0.js'); put(wt, 'src/0.js', ''); }
  if (dirty === 'untracked') put(wt, 'tests/nested/uncommitted.test.js', String.fromCharCode(0x430));
  async function answer(plan) {
    const role = plan.label.split(':')[0];
    trace.push(role);
    if (role === 'pre') return { ok: true, problems: [], blockingQuestions: [] };
    if (role === 'prog') {
      prompts.push(plan.stdin);
      programmers++;
      const commits = [];
      const routeFix = (train || reject || internal) && programmers > 1;
      const change = routeFix ? 'src/0.js' : file;
      if ((fix && (resume || programmers > 1)) || (repeat && programmers > 1) || (alwaysRed && programmers > 1) || routeFix) {
        const content = alwaysRed ? String.fromCharCode(0x430) + programmers : routeFix ? `// Fix ${programmers}\n` : original;
        put(wt, change, content);
        const { stdout } = await runFile(process.execPath, [path.join(ROOT, 'scripts', 'commit-req.js'), '-m', 'fix', '--', change], {
          cwd: wt, env: { ...process.env, CODIS_COMMIT_BOX: plan.commit.box, CODIS_COMMIT_ANSWERS: plan.commit.answers },
        }).catch((e) => { throw new Error(e.stdout || e.stderr || e.message); });
        const result = JSON.parse(stdout);
        if (!result.sha) throw new Error(JSON.stringify(result));
        head = result.sha;
        commits.push(head);
      }
      if (same && programmers > 1) head = first;
      return { status: 'ready', changedFiles: commits.length ? [change] : [], commits, head, mutations: '', fullRun: '', questions: [], summary: '' };
    }
    if (role === 'test') {
      testers++;
      if (hostCase) {
        prompts.push(plan.stdin);
        if ((['commit','request','batchCommit','batchLate'].includes(hostCase) && testers === 1) || hostCase === 'loop') {
          put(wt, 'tests/extra.test.js', '// ' + testers);
          const { stdout } = await runFile(process.execPath, [path.join(ROOT, 'scripts', 'commit-req.js'), '-m', 'tester update', '--', 'tests/extra.test.js'], {
            cwd: wt, env: { ...process.env, CODIS_COMMIT_BOX: plan.commit.box, CODIS_COMMIT_ANSWERS: plan.commit.answers },
          });
          head = JSON.parse(stdout).sha;
        }
      }
      testerHeads.push(head);
      if (hostCase?.startsWith('sandbox') && (testers === 1 || hostCase === 'sandboxAgain'))
        return { verdict: 'environment', head, summary: 'see test.md', environment: 'HOST_SANDBOX\nRole sandbox refused the covered check' };
      if (hostCase?.startsWith('batch') && (testers === (hostCase === 'batchLate' ? 2 : 1) || hostCase === 'batchAgain'))
        return { verdict: 'environment', head, summary: 'see test.md', environment: 'HOST_MUTATIONS: ' +
          (hostCase === 'batchUnknown' ? 'A.1,unknown' : 'A.1,B-2,A.1') };
      if (hostCase === 'request' || hostCase === 'unsafe') return { verdict: 'environment', head, summary: 'see test.md',
        environment: testers > 1 ? 'still missing' : 'HOST_MUTATIONS: ' + (hostCase === 'unsafe' ? '../bad, a;id' : 'A.1, B-2, A.1') };
      return { verdict: ((repeat && testers === 1) || (train && testers === 2)) ? 'red' : 'green', head, summary: 'tester result' };
    }
    if (role === 'review') {
      reviews++;
      return { verdict: reviews <= (reject === 'twice' ? 2 : Number(!!reject)) ? 'rejected' : 'done', docsOnly: false, summary: '' };
    }
    if (role === 'analyst') return { ready: analysisQuestions.length === 0, cells: 1, subsystems: 1, split: [],
      questions: analysisQuestions, mechanismOrCells: 'cells', summary: '' };
    return null;
  }
  return {
    host, hostCase, enabled, internal, branch, wt, journal,
    task: { key: branch, title: branch, wt, branch, base: 'arc', kind: 'tail', accept: 'acceptance', noAnalysis: 'test',
        ...(light ? { mode: 'light' } : {}),
        ...(resume ? { resumeAt: 'tester', head: first } : {}) },
    launch: async (plan) => {
      const output = await answer(plan);
      return { output: host === 'codex' ? JSON.stringify(output) : output };
    },
    exec: async (step) => {
      if (step.kind === 'hostcheck') {
        trace.push('host');
        return { value: await CR.execStep(step) };
      }
      if (step.kind === 'quick') {
        trace.push('quick');
        if (transport === 'error') return { error: 'launch refused' };
        const outcome = await CR.execStep(transport === 'exit' || transport === 'signal' ? {
          ...step, argv: [process.execPath, '-e', `
            console.log(process.argv[1]);
            ${transport === 'exit' ? 'process.exitCode = 23' : 'process.kill(process.pid, "SIGTERM")'};
          `, fs.readFileSync(path.join(taskDir, 'quick.log'), 'utf8')],
        } : step);
        checks.push(outcome);
        if (afterQuick) afterQuick(wt);
        if (changed === 'after') git(wt, 'checkout', '-q', '--detach', head);
        if (changed === 'head') git(wt, 'reset', '--hard', base);
        if (changed === 'untracked-test') put(wt, 'tests/nested/uncommitted.test.js', String.fromCharCode(0x430));
        if (changed === 'self-ignoring-rules') {
          put(wt, 'src/.gitignore', '*\n');
          put(wt, 'src/new.js', '// Hidden source\n');
        }
        if (changed === 'ignored-rules') put(wt, 'build/nested/.gitignore', '*\n');
        if (changed === 'worktree-ignore') put(wt, '.gitignore', '/tests/new.test.js\n');
        if (changed === 'index-ignore') {
          put(wt, 'src/.gitignore', '/hidden.js\n');
          git(wt, 'add', 'src/.gitignore');
          put(wt, 'src/.gitignore', '/output.log\n');
        }
        if (changed === 'ignored-output') put(wt, 'build/output.log', 'build output');
        if (transport === 'incomplete') return { value: { head } };
        if (transport === 'other') return { value: { ...outcome, task: 'other' } };
        if (transport === 'other-head') return { value: { ...outcome, head: 'a'.repeat(40) } };
        return { value: outcome };
      }
      if (step.kind === 'env') return { value: { ok: true, problems: [], notes: [] } };
      if (step.kind === 'post') return { value: { ok: true, diff: { ok: true, offending: [] }, left: { ok: true, found: [], removed: [], remaining: [] } } };
      if (step.kind === 'left') return { value: { ok: true, found: [], removed: [], remaining: [] } };
      if (step.kind === 'diff') return { value: { ok: true, offending: [] } };
      if (step.kind === 'run' && step.phase === 'Train') {
        trace.push('train');
        rides++;
        return { value: { done: true, rc: train && rides === 1 ? 11 : 0, seconds: 0, log: 'train.log' } };
      }
      if (step.kind === 'run' && internal) {
        trace.push(internal);
        internalHeads.push(head);
        return { value: { done: true, rc: internalHeads.length === 1 ? 11 : 0, seconds: 0, log: 'internal.log' } };
      }
      if (step.kind === 'copy' && internal === 'full') return { value: { ok: true } };
      if (step.kind === 'sha') return { value: { head } };
      throw new Error(`unexpected step ${step.kind}`);
    },
    collect: (result) => ({ trace, checks, prompts, first, head, result, journal, internalHeads, testerHeads }),
  };
}

async function runFixtures(fixtures, verifyContinuation) {
  const [{ host, enabled, internal, branch }] = fixtures;
  const byKey = new Map(fixtures.map((f) => [f.branch, f]));
  const steps = CR.makeSteps({ runId: branch,
    table: Object.fromEntries(fixtures.map((f) => [f.branch, { wt: f.wt }])),
    journals: Object.fromEntries(fixtures.map((f) => [f.branch, { append: (line) => f.journal.push(line) }])),
  });
  const forLabel = (label) => byKey.get(label.split(':')[1].split('#')[0]);
  const hostChecks = {};
  for (const f of fixtures.filter(x => x.hostCase)) {
    const name = f.branch;
    const profile = 'host-checks/' + name + '.js';
    put(state, profile, `${f.hostCase.startsWith('batch') ? '// codis-host-cases: A.1,B-2' : ''}
      const [task, head,,, batch] = process.argv.slice(1);
      const ids = JSON.parse(batch || '[]');
      if (batch && ids.join() !== 'A.1,B-2') throw Error('unexpected cases');
      const cases = ids.map(id => ({id, mutant:'red', restored:'green'}));
      if (${f.hostCase === 'batchPartial'}) cases.pop();
      console.log(JSON.stringify({task, cases, head: ${f.hostCase === 'stale' ? "'stale'" : 'head'},
        verdict: '${['red','environment'].includes(f.hostCase) ? f.hostCase : 'green'}', log: 'proof ' + head}));
      process.exitCode = ${f.hostCase === 'exit' ? 7 : 0};`);
    Object.assign(hostChecks, require('../scripts/codex-chain-options').profiles(state, { [name]: name }, [f.task]));
    if (f.hostCase === 'changed') put(state, profile, 'throw Error("changed");');
  }
  const x = await CR.runScript({
    profile: state,
    host, steps, verifyContinuation, pluginRoot: ROOT, adapter: host === 'codex' ? { codexHome: home, bin, ...(Object.keys(hostChecks).length ? { hostChecks } : {}) } : {},
    callsDir: path.join(state, branch),
    args: { config: Object.assign({}, loaded.config, {
      codisPluginQuickChecks: enabled ? true : undefined,
      innerSelect: internal === 'select',
      ...(internal === 'full' ? { guardSubsetCommand: undefined } : {}),
    }), tasks: fixtures.map((f) => f.task) },
    launch: (plan) => forLabel(plan.label).launch(plan),
    exec: (step) => forLabel(step.label).exec(step),
  });
  return fixtures.map((f) => f.collect(x.results.find((r) => r.task === f.branch)));
}

async function scenario(opts) {
  const [result] = await runFixtures([fixture(opts)]);
  return result;
}

const countsMatch = (result, { testerReds = 0, rejections = 0, trainReds = 0 } = {}) =>
  result.counts?.testerReds === testerReds && result.counts?.rejections === rejections && result.counts?.trainReds === trainReds;
const diagnostic = ({ trace, checks, first, head, result }) => JSON.stringify({ trace, checks, first, head, result });
(async () => {
  const cases = [];
  const options = require('../scripts/codex-chain-options');
  const refuses = f => { try { f(); return false; } catch { return true; } };
  for (const id of ['../escape', '/tmp/evil', 'a.b', '', 1]) {
    ok('refuse untrusted host profile name ' + id, refuses(() => options.profiles(state, { t: id }, [{key:'t'}])));
  }
  put(state, 'host-checks/valid.js', 'throw Error("not called")');
  fs.symlinkSync('valid.js', path.join(state, 'host-checks/link.js'));
  ok('reject links, light tasks and missing enrollment',
    refuses(() => options.profiles(state, {t:'link'}, [{key:'t'}])) &&
    refuses(() => options.profiles(state, {t:'valid'}, [{key:'t', mode:'light'}])) &&
    refuses(() => options.profiles(null, {t:'valid'}, [{key:'t'}])));

  for (const hostCase of ['sandbox','sandboxAgain']) cases.push(async () => {
    const x = await scenario({ hostCase, enabled: false });
    const pass = hostCase === 'sandbox';
    ok('one host sandbox recovery on the same SHA: ' + hostCase,
      x.trace.join(' ') === 'pre prog host test host test' + (pass ? ' review train' : '') &&
      x.testerHeads.length === 2 && x.testerHeads[0] === x.testerHeads[1] &&
      x.prompts.at(-1).includes('Evidence-only') &&
      (pass ? x.result.status === 'done' : x.result.infrastructureStage === 'tester'), diagnostic(x));
  });
  for (const hostCase of ['batch','batchCommit','batchLate','batchUnknown','batchAgain','batchPartial']) cases.push(async () => {
    const x = await scenario({ hostCase, enabled: false });
    const pass = ['batch','batchCommit','batchLate'].includes(hostCase);
    const hosts = hostCase === 'batchLate' ? 3 : hostCase === 'batchUnknown' ? 1 : 2;
    ok('bounded tester requests: ' + hostCase, x.trace.filter(r => r === 'host').length === hosts &&
      x.trace.filter(r => r === 'prog').length === 1 && x.prompts[1].includes('Available host cases: A.1, B-2') &&
      (pass ? x.result.status === 'done' && x.prompts.at(-1).includes('checks for ' + x.head)
        : x.result.infrastructureStage === 'tester' && !x.trace.includes('review') && x.result.hostMutations?.includes('A.1')), diagnostic(x));
  });
  for (const hostCase of ['request','unsafe']) cases.push(async () => {
    const x = await scenario({ hostCase, enabled: false });
    ok('untrusted mutation ids reach the coordinator as data only: ' + hostCase,
      x.result.infrastructureStage === 'tester' && (hostCase === 'request'
        ? x.result.hostMutations?.join() === 'A.1,B-2' && x.prompts.at(-1).includes('A.1, B-2')
        : !x.result.hostMutations), diagnostic(x));
  });
  for (const hostCase of ['commit','stale','exit','changed','loop','red','green','environment']) cases.push(async () => {
    const x = await scenario({ hostCase, enabled: ['green','commit'].includes(hostCase) });
    const roles = x.trace.join(' ');
    if (hostCase === 'green') {
      ok('host and quick checks compose on unchanged HEAD', roles === 'pre prog quick host test review train' && x.result.status === 'done', diagnostic(x));
    } else if (hostCase === 'commit') {
      ok('host handoff refreshes a tester commit without replaying programmer', x.result.status === 'done'
        && roles === 'pre prog quick host test host test review train' && x.head !== x.first
        && x.prompts.at(-2).includes('checks for ' + x.first) && x.prompts.at(-1).includes('checks for ' + x.head)
        && x.prompts.at(-1).includes('Evidence-only'), diagnostic(x));
    } else if (hostCase === 'red') {
      ok('tester green cannot erase host red', x.result.status === 'stopped' && !roles.includes('review') && x.result.counts?.testerReds > 0, diagnostic(x));
    } else {
      ok('host failure stops before review: ' + hostCase, x.result.infrastructureStage === 'tester'
        && !roles.includes('review') && x.testerHeads.length === (hostCase === 'loop' ? 2 : 0), diagnostic(x));
    }
  });
  for (const valid of [true, false]) cases.push(async () => {
    const f = fixture({ resume: true });
    f.task.codexFacts = { continued: true, name: f.branch, untracked: [] };
    const verified = [];
    const [x] = await runFixtures([f], key => { verified.push(key); return valid; });
    ok('checkpoint and quick checks share the same handoff: ' + valid, verified.join() === f.branch
      && (valid ? x.trace.join(' ') === 'pre quick test review train' && x.result.status === 'done'
        : x.trace.join(' ') === 'pre' && x.result.why.includes('evidence changed')), diagnostic(x));
  });
  for (const [defect, check] of [['hygiene', 'hygiene'], ['manifest', 'codex-manifests']]) cases.push(async () => {
    const x = await scenario({ defect, fix: true });
    ok(`${defect}: the red SHA goes back to the programmer before the tester, which gets the fixed SHA`,
      x.trace.join(' ') === 'pre prog quick prog quick test review train' && x.first !== x.head
      && x.prompts[1].includes(x.first) && x.prompts[1].includes(`tests/${check}.test.js`)
      && x.checks[0].head === x.first && x.checks[1].head === x.head
      && x.checks[0].checks.filter((entry) => entry.failures.length).map((entry) => entry.name).join('') === `tests/${check}.test.js`
      && x.checks[1].checks.every((entry) => !entry.failures.length) && countsMatch(x.result)
      && x.journal.filter((line) => line.type === 'result' && line.value?.checks).map((line) => line.value.head).join(' ') === `${x.first} ${x.head}`, diagnostic(x));
    console.log(`  ${defect}: ${x.trace.join(' -> ')} ${JSON.stringify(x.checks)}`);
  });
  for (const opts of [{ resume: true, defect: 'hygiene', same: true }, { resume: true, defect: 'hygiene', changed: 'before' },
    { changed: 'after' }, { changed: 'head' }, { changed: 'untracked-test' }, { transport: 'error' }, { transport: 'exit' }, { transport: 'signal' }, { transport: 'incomplete' }, { transport: 'other' },
    { transport: 'other-head' }, { foreign: true }, { dirty: 'tracked' }, { dirty: 'index' },
    { dirty: 'untracked' }]) cases.push(async () => {
    const x = await scenario(opts);
    ok(`refuse tester on ${JSON.stringify(opts)}`, x.trace.includes('quick') && !x.trace.includes('test')
      && (opts.same ? /unchanged HEAD/.test(x.result.why) : x.result.infrastructureStage === 'quick-checks')
      && (!(opts.changed === 'untracked-test' || opts.dirty === 'untracked') || (x.checks[0]?.checks.every((entry) => !entry.failures.length)
        && x.result.why.includes('tests/nested/uncommitted.test.js')))
      && (opts.transport !== 'exit' || x.result.why.includes('23'))
      && (opts.transport !== 'signal' || x.result.why.includes('SIGTERM'))
      && countsMatch(x.result), diagnostic(x));
  });
  for (const [opts, order] of [
    [{ resume: true }, 'pre quick test review train'],
    [{ resume: true, defect: 'hygiene', fix: true }, 'pre quick prog quick test review train'],
    [{ repeat: true }, 'pre prog quick test prog quick test review train'],
    [{ changed: 'ignored-output' }, 'pre prog quick test review train'],
    [{ link: true }, 'pre prog quick prog'],
    [{ reject: true }, 'pre prog quick test review prog quick test review train'],
    [{ light: true, defect: 'hygiene' }, 'pre prog review train'],
    [{ train: true }, 'pre prog quick test review train prog quick test prog quick test review train'],
    [{ defect: 'hygiene', alwaysRed: true }, 'pre prog quick prog quick prog quick'],
  ]) cases.push(async () => {
    const x = await scenario(opts);
    ok(`handoff order on ${JSON.stringify(opts)}`, x.trace.join(' ') === order &&
      countsMatch(x.result, { testerReds: opts.repeat || opts.train ? 1 : 0, rejections: opts.reject ? 1 : 0,
        trainReds: opts.train ? 1 : 0 }), diagnostic(x));
  });
  for (const opts of [{ enabled: false, foreign: true, link: true }, { host: 'claude', link: true }]) cases.push(async () => {
    const x = await scenario({ ...opts, defect: 'hygiene' });
    ok(`unchanged route on ${JSON.stringify(opts)}`, x.trace.includes('test') && !x.trace.includes('quick'), diagnostic(x));
  });
  for (const analysisQuestions of [[], ['Which acceptance case should the fix cover?']]) cases.push(async () => {
    const x = await scenario({ reject: 'twice', analysisQuestions });
    const needsDecision = analysisQuestions.length > 0;
    const beforeAnalysis = 'pre prog quick test review prog quick test review analyst';
    const order = needsDecision ? beforeAnalysis : beforeAnalysis + ' prog quick test review train';
    const expectedChecks = needsDecision ? 2 : 3;
    const heads = x.checks.map((check) => check.head);
    const resultMatches = needsDecision
      ? x.result.status === 'stopped' && x.result.analysisHandoff && x.result.decisionRequired
        && x.result.ready === false && x.result.questions?.length === 1 && x.result.questions[0] === analysisQuestions[0]
      : x.result.status === 'done' && x.result.train?.verdict === 'green';
    ok(`each revision gets its own quick checks when corrective analysis ${needsDecision ? 'needs a decision' : 'is ready'}`,
      x.trace.join(' ') === order && resultMatches && x.result.counts?.analyst === 'rejection'
      && heads.length === expectedChecks && new Set(heads).size === expectedChecks
      && heads[0] === x.first && heads.at(-1) === x.head
      && heads.every((head, i) => head === x.testerHeads[i]), diagnostic(x));
  });
  for (const internal of ['select', 'full']) cases.push(async () => {
    const x = await scenario({ internal });
    ok(`the ${internal} fix is checked on its final SHA before the tester`,
      x.trace.slice(0, 7).join(' ') === `pre prog ${internal} prog ${internal} quick test`
      && x.internalHeads.join(' ') === `${x.first} ${x.head}` && x.first !== x.head
      && x.checks[0]?.head === x.head && x.testerHeads[0] === x.head, diagnostic(x));
  });
  cases.push(async () => {
    const red = fixture({ defect: 'hygiene', same: true });
    const green = fixture({ changed: 'green-head' });
    let started = 0, release;
    const together = new Promise((resolve) => { release = resolve; });
    for (const f of [red, green]) {
      const exec = f.exec;
      f.exec = async (step) => {
        if (step.kind === 'quick' && started < 2) {
          if (++started === 2) release();
          await together;
        }
        return exec(step);
      };
    }
    const [r, g] = await runFixtures([red, green]);
    const logged = (x) => x.journal.filter((line) => line.type === 'result' && line.value?.checks).map((line) => line.value);
    ok('concurrent tasks in one conductor keep their quick results and admissions separate',
      !r.trace.includes('test') && g.trace.includes('test') && r.head !== g.head
      && logged(r).length === 1 && logged(g).length === 1
      && logged(r)[0].task === red.branch && logged(r)[0].head === r.first
      && logged(g)[0].task === green.branch && logged(g)[0].head === g.head,
      JSON.stringify([diagnostic(r), diagnostic(g)]));
  });
  cases.unshift(() => {
    const { wt, branch } = fixture();
    put(wt, '.gitattributes', 'src/0.js text eol=crlf\nsrc/1.js -text\nsrc/2.js text eol=crlf filter=sentinel\n');
    for (const name of ['0', '1', '2']) put(wt, `src/${name}.js`, '// English\n');
    commit(wt, 'prepare line endings');
    git(wt, 'update-index', '--add', '--cacheinfo', `160000,${base},vendor/sub`);
    git(wt, 'commit', '-qm', 'record gitlink');
    const head = git(wt, 'rev-parse', 'HEAD');
    const sub = path.join(wt, 'vendor/sub');
    git(repo, 'worktree', 'add', '-q', '--detach', sub, base);
    fs.unlinkSync(path.join(wt, 'src/0.js'));
    git(wt, 'checkout-index', '-u', '--', 'src/0.js');
    const status = git(wt, 'status', '--porcelain=v1', '--ignore-submodules=none');
    ok('Git considers the converted checkout and gitlink clean', status === '' && fs.readFileSync(path.join(wt, 'src/0.js'), 'utf8') === '// English\r\n', status);
    const marker = path.join(temp, 'filter-ran');
    git(wt, 'config', '--worktree', 'filter.sentinel.clean', `touch "${marker}"; cat`);
    const check = () => {
      try {
        QC.preflight(wt, repo, branch);
        QC.verifyHandoff(wt, repo, branch, head);
        return '';
      } catch (e) { return e.message; }
    };
    let problem = check();
    ok('clean CRLF checkout and initialized gitlink pass both boundaries', !problem, problem);
    put(wt, 'src/0.js', '// Edit\r\n');
    problem = check();
    ok('edited text with CRLF is refused', problem.includes('src/0.js'), problem);
    put(wt, 'src/0.js', '// English\r\n');
    put(wt, 'src/1.js', '// English\r\n');
    problem = check();
    ok('CRLF in a binary path is refused', problem.includes('src/1.js'), problem);
    put(wt, 'src/1.js', '// English\n');
    put(wt, 'src/2.js', '// English\r\n');
    problem = check();
    ok('configured clean filter is never executed', problem.includes('src/2.js') && !fs.existsSync(marker), problem);
    put(wt, 'src/2.js', '// English\n');
    put(sub, 'tests/nested/untracked.test.js', '// English\n');
    const refusesUntrackedSubmodule = (verify) => {
      try {
        verify();
        return false;
      } catch (e) {
        return /vendor\/sub: untracked files in submodule/.test(e.message);
      }
    };
    ok('untracked source in an initialized gitlink blocks preflight',
      refusesUntrackedSubmodule(() => QC.preflight(wt, repo, branch)));
    ok('untracked source in an initialized gitlink blocks tester launch',
      refusesUntrackedSubmodule(() => QC.verifyHandoff(wt, repo, branch, head)));
    fs.unlinkSync(path.join(sub, 'tests/nested/untracked.test.js'));
    put(sub, 'build/output.log', 'generated\n');
    problem = check();
    ok('ignored output in an initialized gitlink passes both boundaries', !problem, problem);
    put(sub, 'src/1.js', '// dirty submodule\n');
    problem = check();
    ok('gitlink with modified tracked content is refused', problem.includes('vendor/sub'), problem);
    put(sub, 'src/1.js', '');
    git(sub, 'commit', '--allow-empty', '-qm', 'different gitlink HEAD');
    problem = check();
    ok('gitlink at a different commit is refused', problem.includes('vendor/sub'), problem);
    git(sub, 'update-index', '--add', '--cacheinfo', `160000,${base},nested/sub`);
    git(sub, 'commit', '-qm', 'record nested gitlink');
    const nestedHead = git(sub, 'rev-parse', 'HEAD');
    git(wt, 'update-index', '--cacheinfo', `160000,${nestedHead},vendor/sub`);
    git(wt, 'commit', '-qm', 'update gitlink');
    const updatedHead = git(wt, 'rev-parse', 'HEAD');
    const nested = path.join(sub, 'nested/sub');
    git(repo, 'worktree', 'add', '-q', '--detach', nested, base);
    put(nested, 'build/.gitignore', '*\n');
    const nestedProblem = (verify) => {
      try { verify(); return ''; } catch (e) { return e.message; }
    };
    ok('new ignored rules in a nested gitlink block both boundaries',
      [() => QC.preflight(wt, repo, branch), () => QC.verifyHandoff(wt, repo, branch, updatedHead)]
        .map(nestedProblem).every((x) => x.includes('vendor/sub: nested/sub:') && x.includes('.gitignore')));
    fs.unlinkSync(path.join(nested, 'build/.gitignore'));
    put(nested, '.gitignore', '*\n');
    put(nested, 'hidden.js', '// Hidden source\n');
    ok('modified tracked rules in a nested gitlink block tester launch',
      nestedProblem(() => QC.verifyHandoff(wt, repo, branch, updatedHead)).includes('nested/sub: tracked path differs: .gitignore'));
    git(nested, 'add', '.gitignore');
    ok('staged rules in a nested gitlink block preflight',
      nestedProblem(() => QC.preflight(wt, repo, branch)).includes('nested/sub: the index differs'));
    git(repo, 'worktree', 'remove', '--force', nested);
    git(wt, 'reset', '--soft', head);
    git(wt, 'read-tree', head);
    git(repo, 'worktree', 'remove', '--force', sub);
    fs.mkdirSync(sub, { recursive: true });
    problem = check();
    ok('uninitialized gitlink passes both boundaries', !problem, problem);
  });
  cases.unshift(() => {
    const { wt, branch } = fixture();
    put(wt, 'src/0.js', '// English\n');
    const childHead = commit(wt, 'LF text');
    git(wt, 'update-index', '--add', '--cacheinfo', `160000,${childHead},vendor/sub`);
    git(wt, 'commit', '-qm', 'record LF submodule');
    const head = git(wt, 'rev-parse', 'HEAD');
    const sub = path.join(wt, 'vendor/sub');
    git(repo, 'worktree', 'add', '-q', '--detach', sub, childHead);
    const previousHome = process.env.HOME;
    const previousXdg = process.env.XDG_CONFIG_HOME;
    const globalHome = path.join(temp, 'crlf-home');
    put(globalHome, '.gitconfig', '[core]\n  autocrlf = true\n');
    process.env.HOME = globalHome;
    process.env.XDG_CONFIG_HOME = path.join(globalHome, '.config');
    gitConfig.GIT_CONFIG_GLOBAL = path.join(globalHome, '.gitconfig');
    const boundaries = [() => QC.preflight(wt, repo, branch), () => QC.verifyHandoff(wt, repo, branch, head)];
    const problems = () => boundaries.map((verify) => {
      try { verify(); return ''; } catch (e) { return e.message; }
    });
    try {
      for (const dir of [wt, sub]) {
        fs.unlinkSync(path.join(dir, 'src/0.js'));
        git(dir, 'checkout-index', '-u', '--', 'src/0.js');
      }
      ok('globally converted checkout and gitlink are clean according to Git',
        git(wt, 'status', '--porcelain', '--ignore-submodules=none') === ''
        && [wt, sub].every((dir) => fs.readFileSync(path.join(dir, 'src/0.js'), 'utf8') === '// English\r\n'));
      let result = problems();
      ok('global autocrlf allows matching CRLF at both boundaries', result.every((x) => !x), JSON.stringify(result));
      put(sub, 'src/0.js', '// Edited\r\n');
      result = problems();
      ok('global autocrlf refuses edited submodule content', result.every((x) => x.includes('vendor/sub: tracked path differs: src/0.js')), JSON.stringify(result));
      put(sub, 'src/0.js', '// English\r\n');
      git(wt, 'config', '--worktree', 'core.autocrlf', 'false');
      result = problems();
      ok('effective worktree autocrlf=false refuses CRLF', result.every((x) => x === 'tracked path differs: src/0.js'), JSON.stringify(result));
    } finally {
      gitConfig.GIT_CONFIG_GLOBAL = '/dev/null';
      if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
      if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previousXdg;
    }
  });
  for (const [name, target, live] of [
    ['plugin.json', 'missing.json', true],
    ['marketplace.json', 'marketplace.json'],
    ['plugin.json', '../../repo/.claude-plugin/plugin.json'],
    ['marketplace.json', '../src/../.claude-plugin/plugin.json'],
    ['marketplace.json', '../vendor/sub/.claude-plugin/marketplace.json'],
  ]) cases.push(async () => {
    const x = await scenario({ manifestLink: { name, target, live }, resume: true });
    const failures = x.checks[0]?.checks.flatMap((entry) => entry.failures);
    ok(`commit refuses manifest link: ${name} -> ${target}`,
      failures?.some((failure) => failure.includes(name) && failure.includes('120000'))
      && !x.trace.includes('test'), diagnostic(x));
  });
  cases.unshift(async () => {
    const x = await scenario({ manifestLink: { name: 'plugin.json', target: 'missing.json', forbidden: true }, resume: true });
    const failures = x.checks[0]?.checks.flatMap((entry) => entry.failures);
    ok('commit refuses a forbidden dangling link by path and mode',
      failures?.some((failure) => failure.includes('plugin.json') && failure.includes('120000'))
      && !x.trace.includes('test'), diagnostic(x));
  });
  cases.unshift(() => {
    const { wt, branch } = fixture();
    put(wt, '.gitignore', '/scripts/.DS_Store\n');
    put(wt, 'scripts/tool.js', '// English\n');
    fs.chmodSync(path.join(wt, 'scripts/tool.js'), 0o755);
    put(wt, 'README.md', fs.readFileSync(path.join(wt, 'README.md'), 'utf8').replace('0 scripts', '1 scripts'));
    const head = commit(wt, 'count one script');
    put(wt, 'scripts/.DS_Store', 'ignored');
    const run = (file, args) => spawnSync(process.execPath, [file, ...args],
      { cwd: wt, encoding: 'utf8' });
    const quick = (sha = head) => run(path.join(ROOT, 'scripts/codex-quick-checks.js'), [branch, wt, repo, branch, sha]);
    const guard = (name, sha = head) => run(path.join(ROOT, 'tests', `${name}.test.js`), ['--commit', sha]);
    const check = () => {
      const result = quick();
      return result.status === 0 && JSON.parse(result.stdout).checks.every((entry) => !entry.failures.length);
    };
    ok('commit guards and the quick service count the same scripts with an ignored artifact',
      check() && guard('codex-manifests').status === 0 && guard('hygiene').status === 0,
      guard('codex-manifests').stdout);
    put(wt, '.gitignore', '/scripts/.DS_Store\n/scripts/tool.js\n');
    const rootRules = commit(wt, 'ignore a tracked executable from the root');
    put(wt, 'scripts/.gitignore', 'tool.js\n');
    put(wt, 'README.md', fs.readFileSync(path.join(wt, 'README.md'), 'utf8').replace('1 scripts', '2 scripts'));
    const nestedRules = commit(wt, 'ignore a tracked executable from its directory');
    for (const sha of [rootRules, nestedRules]) {
      git(wt, 'reset', '--hard', sha);
      const result = quick(sha);
      const manifest = guard('codex-manifests', sha);
      ok(`tracked executable counts with committed ignore rules at ${sha}`,
        result.status === 0 && JSON.parse(result.stdout).checks.every((entry) => !entry.failures.length)
        && manifest.status === 0
        && guard('hygiene', sha).status === 0, result.stdout + manifest.stdout);
    }
    git(wt, 'reset', '--hard', head);
    put(wt, 'scripts/.gitignore', 'new.js\n');
    git(wt, 'add', 'scripts/.gitignore');
    fs.unlinkSync(path.join(wt, 'scripts/.gitignore'));
    put(wt, '.gitignore', '/scripts/.DS_Store\n/tests/new.test.js\n');
    put(wt, 'tests/new.test.js', String.fromCharCode(0x430));
    ok('commit guards ignore staged and unstaged rules and live file contents',
      check() && guard('codex-manifests').status === 0 && guard('hygiene').status === 0);
    git(wt, 'reset', '--hard', head);
    const bad = commit(wt, 'record hygiene and count failures');
    ok('explicit commit guards see both original regression types',
      /no Cyrillic.*tests\/new.test.js/.test(guard('hygiene', bad).stdout)
      && /FAIL .*1 scripts and 3 test files/.test(guard('codex-manifests', bad).stdout));
    fs.symlinkSync('missing', path.join(wt, 'scripts/link'));
    git(wt, 'update-index', '--add', '--cacheinfo', `160000,${head},vendor/sub`);
    git(wt, 'add', 'scripts/link');
    git(wt, 'commit', '-qm', 'record unsupported modes');
    const modes = guard('hygiene', git(wt, 'rev-parse', 'HEAD'));
    ok('explicit commit guard reports link and gitlink modes', modes.status === 1
      && /120000.*scripts\/link|scripts\/link.*120000/.test(modes.stdout)
      && /160000.*vendor\/sub|vendor\/sub.*160000/.test(modes.stdout), modes.stdout);
  });
  cases.unshift(() => {
    const { wt, branch } = fixture();
    put(wt, 'build/nested/.gitignore', '*\n');
    const paths = QC.preflight(wt, repo, branch);
    ok('preflight lists ignored uncommitted rules', paths.includes('?? "build/nested/.gitignore"'), JSON.stringify(paths));
  });
  for (const changed of ['self-ignoring-rules', 'ignored-rules']) cases.push(async () => {
    const x = await scenario({ changed, resume: true });
    ok(`new ignore rules block resumed tester handoff: ${changed}`,
      x.checks[0]?.checks.every((entry) => !entry.failures.length) && !x.trace.includes('test')
      && JSON.stringify(x.result).includes('.gitignore'), diagnostic(x));
  });
  for (const [changed, reason] of [
    ['worktree-ignore', 'tracked path differs: .gitignore'],
    ['index-ignore', 'the index differs'],
  ]) cases.push(async () => {
    const x = await scenario({ changed, resume: true });
    ok(`tracked ignore changes stop a resumed tester: ${changed}`,
      x.checks[0]?.checks.every((entry) => !entry.failures.length) && !x.trace.includes('test')
      && x.result.why.includes(reason), diagnostic(x));
  });
  const runCommitGuard = (f, name, sha) => spawnSync(process.execPath,
    [path.join(ROOT, 'tests', `${name}.test.js`), '--commit', sha], { cwd: f.wt, encoding: 'utf8' });
  const runQuick = (f, sha) => {
    const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'codex-quick-checks.js'),
      f.branch, f.wt, repo, f.branch, sha], { encoding: 'utf8' });
    return { status: run.status, ...JSON.parse(run.stdout || '{}'), stderr: run.stderr };
  };
  const green = (quick, sha) => quick?.head === sha && quick.checks?.length === 2
    && quick.checks.every(({ failures }) => !failures.length);
  const evidence = (cell, sha, observed) => console.log(`  evidence ${cell} ${sha} ${JSON.stringify(observed)}`);

  for (const [cell, edit, reason] of [
    ['B2.1', (wt) => fs.unlinkSync(path.join(wt, '.claude-plugin/plugin.json')),
      'P4 the one manifest pair is .claude-plugin/'],
    ['B2.2', (wt) => put(wt, 'plugin.json', '{}\n'), 'P4 no plugin.json in the repository: plugin.json'],
  ]) cases.push(async () => {
    const f = fixture({ resume: true, prepare(wt) {
      edit(wt);
      return commit(wt, cell);
    } });
    const control = fixture();
    const clean = runQuick(control, base);
    const [x] = await runFixtures([f]);
    const manifest = runCommitGuard(f, 'codex-manifests', x.first);
    const hygiene = runCommitGuard(f, 'hygiene', x.first);
    const failures = manifest.stdout.split('\n').filter((line) => line.trimStart().startsWith('FAIL '));
    const expected = [
      { name: 'tests/hygiene.test.js', failures: [] },
      { name: 'tests/codex-manifests.test.js', failures: [reason] },
    ];
    evidence(cell, x.first, { control: clean, manifestExit: manifest.status, failures, hygieneExit: hygiene.status,
      ...JSON.parse(diagnostic(x)) });
    ok(`${cell} reports only the manifest defect and returns it to the programmer`,
      clean.status === 0 && green(clean, base) && hygiene.status === 0 && manifest.status === 1
      && failures.length === 1 && failures[0].includes(reason)
      && x.checks[0]?.task === f.branch && x.checks[0].head === x.first && JSON.stringify(x.checks[0].checks) === JSON.stringify(expected)
      && x.trace.join(' ') === 'pre quick prog' && x.prompts[0].includes(reason)
      && x.result.why.includes(reason), diagnostic(x));
  });

  for (const [offset, rules, stage] of [
    [1, '.gitignore', true], [2, '.gitignore', false],
    [3, 'src/.gitignore', true], [4, 'src/.gitignore', false],
  ]) for (const preflight of [true, false]) cases.push(async () => {
    const cell = `B5.${offset + (preflight ? 0 : 4)}`;
    const changeRules = (wt) => {
      const original = fs.readFileSync(path.join(wt, rules));
      const file = path.join(path.dirname(rules), 'hidden.js');
      const visible = () => git(wt, 'ls-files', '--others', '--exclude-standard', '--', file);
      if (!stage) {
        put(wt, file, '// newly created file');
        if (visible() !== file) throw Error(cell + ' expected a visible new path');
      }
      put(wt, rules, '/hidden.js\n');
      if (!stage && (visible() !== '' || git(wt, 'check-ignore', '--', file) !== file))
        throw Error(cell + ' modified rule did not hide the new file');
      if (stage) {
        git(wt, 'add', rules);
        put(wt, rules, original);
      }
    };
    const f = fixture({ resume: true, afterQuick: preflight ? undefined : changeRules });
    const reason = stage ? 'the index differs from the checked commit' : `tracked path differs: ${rules}`;
    let observed, refused;
    if (preflight) {
      changeRules(f.wt);
      const dir = path.join(state, f.branch);
      put(dir, 'BRIEF.md', 'Test fixture\n');
      try {
        CR.codexPreflight(loaded.config, f.task, { wt: f.wt, dir });
        observed = { admitted: true };
      } catch (e) {
        observed = { reason: e.message };
      }
      refused = observed.reason === reason;
    } else {
      const [x] = await runFixtures([f]);
      observed = JSON.parse(diagnostic(x));
      refused = x.trace.join(' ') === 'pre quick' && green(x.checks[0], base)
        && x.result.infrastructureStage === 'quick-checks' && x.result.why.includes(reason);
    }
    const quick = runQuick(f, base);
    evidence(cell, base, { rules, stage, observed, quick });
    ok(`${cell} refuses ${stage ? 'index' : 'checkout'} changes to ${rules} at ${preflight ? 'preflight' : 'handoff'}`,
      refused && quick.status === 0 && green(quick, base), JSON.stringify(observed));
  });

  cases.push(async () => {
    const file = 'src/blob.js';
    const f = fixture({ resume: true, prepare(wt) {
      put(wt, file, '// Unique loose blob for this fixture\n');
      return commit(wt, 'record unique blob');
    } });
    const sha = f.task.head;
    const oid = git(f.wt, 'rev-parse', `${sha}:${file}`);
    const object = path.join(repo, '.git', 'objects', oid.slice(0, 2), oid.slice(2));
    const control = runQuick(f, sha);
    const saved = fs.readFileSync(object);
    fs.unlinkSync(object);
    try {
      const reason = `cannot read blob ${oid}`;
      const head = git(f.wt, 'rev-parse', 'HEAD^{commit}');
      const entry = git(f.wt, 'ls-tree', '-r', sha, '--', file);
      const status = git(f.wt, 'status', '--porcelain');
      const guards = ['hygiene', 'codex-manifests'].map((name) => {
        const { status, stdout, stderr } = runCommitGuard(f, name, sha);
        return { name, status, stdout, stderr };
      });
      evidence('B8.1', sha, { head, entry, status, control, guards });
      ok('B8.1 both commit guards report the missing blob after tree lookup',
        control.status === 0 && green(control, sha) && head === sha
        && entry === `100644 blob ${oid}	${file}` && status === ''
        && guards.every((g) => g.status === 1 && g.stdout === '' && g.stderr.includes(reason)),
        JSON.stringify(guards));
      const [x] = await runFixtures([f]);
      evidence('B8.2', sha, JSON.parse(diagnostic(x)));
      ok('B8.2 the real quick child reports the missing blob without a product round',
        x.trace.join(' ') === 'pre quick' && x.checks.length === 1 && x.checks[0]?.error?.includes(reason)
        && x.result.infrastructureStage === 'quick-checks' && x.result.why.includes(sha)
        && x.result.why.includes(reason) && countsMatch(x.result), diagnostic(x));
    } finally {
      fs.writeFileSync(object, saved);
    }
  });
  // Separate task branches, journals, and calls allow the fixture to exercise overlapping handoffs.
  for (let i = 0; i < cases.length; i += 4) await Promise.all(cases.slice(i, i + 4).map((run) => run()));
  done();
})().catch((e) => { console.error(e); process.exitCode = 1; });
