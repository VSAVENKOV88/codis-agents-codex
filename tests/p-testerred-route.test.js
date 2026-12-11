#!/usr/bin/env node
'use strict';
// Task p-testerred-route (run wf_68338028-44b of cvm-wheel-c, 2026-11-01): the task was relaunched with `start` after a
// red tester round of an earlier run; its first red tester round in the new run was the second red of the task, yet the
// workflow sent it back to the programmer - the counters of a task (st.reds, st.trainReds, st.analyst, st.mechanism)
// lived only inside one run. The fix (mechanism M-A of the analysis): the task field `prior` carries the counts of
// earlier runs, checked before any agent, and seeds those counters.
//   V1-V7  the field prior: absent or {} - as before; a wrong value or key - stopped on preconditions before any agent;
//          testerReds above 0 in the light mode (no tester there) - refused;
//   T1-T12 red tester rounds with a seed (rule role:testerred): the second red of the task counts the earlier runs;
//          a seeded analyst stops the task on a red, and is not called twice (second rejection);
//   N1-N4  the train with a seed: the second red train counts the earlier runs; a seeded analyst stops or is not repeated;
//   M1-M2  the pass "Mechanism" with a seed: a status mechanism after a pass of an earlier run goes to the coordinator;
//   L1     the light mode counts a seeded red train;
//   C1-C10 review 1: every result carries `counts` in the shape of prior (with the seed), and a result passed as the next
//          run's prior gives the route of one run (red, rejection, red train, pass, environment not counted);
//          review rejections of an earlier run (prior.rejections) count toward the second rejection;
//   D1-D6  the rule, the skills, README and the version name the field, the result's counts and the limit per task.
// usage: node tests/p-testerred-route.test.js
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { createHash } = require('crypto');
const policy = require('../scripts/codex-review');
const lib = require('./lib');
const { done } = lib;
const ok = (n, c, d) => lib.ok(n, c, d === undefined ? d : String(d).slice(0, 700));

const ROOT = path.join(__dirname, '..');
const read = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { return ''; } };
const flat = (f) => read(f).replace(/\s+/g, ' ');
const SRC = read('workflows/role-chain.js').replace(/^export const meta/m, 'const meta');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const CFG = { sharedDir: '/s', worktreeRoot: '/r', scriptsDir: '/p/scripts', reportLanguage: 'Russian', ownerStackReadOnly: 'own', slots: { lockDir: '/slots' },
  protectedBranches: ['main'], testerWritable: ['-run\\.js$'], roleNotes: {}, threatModel: 'ACCESS.md' };
const ONE = Object.assign({}, CFG, { guardSubsetCommand: 'npm run guards -- {onlyArgs}' });
const ONLY = Object.assign({}, ONE, { innerSelect: false });
const T = { key: 'x', title: 'X', dir: '/d', wt: '/w', branch: 'b', gdir: 'w', accept: 'acc', kind: 'tail', noAnalysis: 'one-line fix' };
const TB = Object.assign({}, T, { base: 'arc' });
const withP = (prior, t = T, extra) => Object.assign({}, t, { prior }, extra || {});
const PRE = { ok: true, problems: [], blockingQuestions: [] };
const PROG = { status: 'ready', changedFiles: ['src/a.js'], commits: ['c'], head: 'P', mutations: 'm', fullRun: 'r', questions: [], summary: 's' };
const P2 = Object.assign({}, PROG, { head: 'P2' }), P3 = Object.assign({}, PROG, { head: 'P3' }), P4 = Object.assign({}, PROG, { head: 'P4' });
const MECH = { status: 'mechanism', changedFiles: [], commits: [], head: 'B', mutations: '', fullRun: '', questions: [], summary: 'needs a probe' };
const AN = { ready: true, cells: 10, subsystems: 1, split: [], questions: [], summary: 'a' };
const GREEN = { verdict: 'green', summary: '' }, RED = (s) => ({ verdict: 'red', summary: s || 'cell red' });
const D = { verdict: 'done', docsOnly: false, summary: '' }, REJ = { verdict: 'rejected', docsOnly: false, summary: 'rej' };
const ride = (rc) => ({ done: true, rc, seconds: 5, log: '/d/wait-train.log', tail: '' });

async function run(script, task = T, cfg = CFG, codexReview, controls = {}) {
  const trace = [], full = [], prompts = [], logs = [];
  const q = {}; for (const [k, v] of Object.entries(script)) q[k] = v.slice();
  const agent = async (prompt, opts) => {
    const role = opts.label.split(':')[0];
    prompts.push({ role, label: opts.label, prompt, opts });
    full.push(['diff', 'left', 'post', 'run'].includes(role) ? opts.label : role);
    if (role === 'diff') return q.diff?.length ? q.diff.shift() : { ok: true, offending: [] };
    if (role === 'left') return { ok: true, found: [], removed: [], remaining: [] };
    if (role === 'post') return q.post?.length ? q.post.shift() : { ok: true, diff: { ok: true, offending: [] }, left: { ok: true, found: [], removed: [], remaining: [] } };
    if (role === 'run') {
      if (/:train-/.test(opts.label)) {
        if (!q.train || !q.train.length) throw new Error('extra train step after ' + full.join('>'));
        return q.train.shift();
      }
      return { done: true, rc: 0, seconds: 1, log: '/d/wait.log', tail: 'all green' };
    }
    trace.push(role);
    if (!q[role] || !q[role].length) throw new Error('extra call ' + role + ' after ' + trace.join('>'));
    const reply = q[role].shift();
    const v = typeof reply === 'function' ? await reply() : reply;
    return role === 'test' && v && !v.head ? Object.assign({ head: 'T' }, v) : v;
  };
  const pipeline = async (items, fn) => Promise.all(items.map((it) => fn(it)));
  let res;
  try {
    res = await new AsyncFunction('agent', 'pipeline', 'parallel', 'log', 'phase', 'args', 'checkpoint', 'codexReview',
      'codexProductRefusal', 'codexCoordinator', 'exec', 'codexQuickChecks', SRC)(
      agent, pipeline, null, (m) => logs.push(m), () => {}, { owner: 'o', config: cfg, tasks: [task] }, controls.checkpoint,
      codexReview, controls.productRefusal, controls.codex, controls.exec, controls.quick);
  } catch (e) { res = [{ status: 'crashed', why: e.message }]; }
  return { r: res[0] || {}, trace: trace.join('>'), full: full.join('>'), prompts, logs };
}
const pOf = (x, role, i = 0) => ((x.prompts.filter((p) => p.role === role)[i]) || {}).prompt || '';
const J = (x) => `${x.trace} ${JSON.stringify(x.r)}`;
const refused = (x, re) => x.r.status === 'stopped' && x.r.why === 'preconditions' && x.trace === '' && re.test(JSON.stringify(x.r.problems || []));

async function reviewRoutes(facts) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-review-route-')));
  const savedHome = process.env.CODEX_HOME;
  const repo = path.join(tmp, 'repo');
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  const docs = { ...REJ, docsOnly: true };
  const pair = 'pre>prog>test>review>prog>test>review';
  const corrected = pair + '>analyst>prog>test>review';
  const standard = () => ({ pre: [PRE], prog: [PROG, P2, P3], test: [GREEN, GREEN, GREEN], review: [REJ, REJ, D], analyst: [AN] });
  try {
    fs.mkdirSync(repo);
    git('init', '-q');
    const tree = execFileSync('git', ['-C', repo, 'mktree'], { input: '', encoding: 'utf8' }).trim();
    const head = git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit-tree', tree, '-m', 'fixture');
    const branch = git('symbolic-ref', '--short', 'HEAD');
    git('update-ref', 'HEAD', head);
    const common = git('rev-parse', '--path-format=absolute', '--git-common-dir');
    const digest = createHash('sha256').update(common).digest('hex');
    const sha = value => createHash('sha256').update(value).digest('hex');
    async function scenario(id, patch = {}, options = {}) {
      const base = path.join(tmp, id);
      const sharedDir = path.join(base, 'shared');
      process.env.CODEX_HOME = base;
      const profile = path.join(base, 'codis-review');
      fs.mkdirSync(profile, { recursive: true });
      fs.mkdirSync(path.join(sharedDir, 'runs'), { recursive: true });
      const ledger = path.join(profile, digest + '.json');
      const { scriptsDir, ...settings } = CFG;
      const configPath = path.join(base, 'config.json');
      const rawConfig = { ...settings, repoDir: repo, sharedDir, worktreeRoot: tmp, guardCommand: 'true {wt}' };
      fs.writeFileSync(configPath, JSON.stringify(rawConfig));
      const config = { ...rawConfig, scriptsDir, configPath };
      fs.writeFileSync(ledger, JSON.stringify({ version: 1, repo, shared: sharedDir, tasks: [] }));
      const task = { ...facts, key: id, dir: path.join(sharedDir, id), wt: repo, branch,
        ...(options.noWindow ? {} : { ownerRefusalLimit: 2 }), ...options.task };
      fs.mkdirSync(task.dir);
      const ctx = { wt: repo, dir: task.dir };
      let gate = policy.open(profile, config, 'current');
      const row = () => JSON.parse(fs.readFileSync(ledger)).tasks[0];
      if (options.initialAnalysis) {
        delete task.noAnalysis;
        task.analysis = path.join(task.dir, 'analyst.md');
        fs.writeFileSync(task.analysis, 'Initial diagnosis\n');
      }
      if (options.setup) {
        const earlier = policy.open(profile, config, 'earlier');
        earlier.begin(task, ctx, head);
        earlier.reject(id);
        if (options.setup === 'decided') { earlier.reject(id); earlier.reject(id); }
        if (options.setup !== 'interrupted') earlier.finish(id, { status: 'stopped' }, head);
        if (options.setup === 'decided') {
          const state = JSON.parse(fs.readFileSync(ledger));
          state.tasks[0].state = 'approved';
          state.tasks[0].decisions = [{ run: 'earlier', head, reason: 'fixture approval' }];
          fs.writeFileSync(ledger, JSON.stringify(state));
          Object.assign(task, { analystFirst: true });
          delete task.noAnalysis;
        }
        if (options.setup === 'interrupted') {
          let why;
          try { gate.begin(task, ctx, head); } catch (e) { why = e.message; }
          return { why, row: row() };
        }
      }
      gate.begin(task, ctx, head);
      if (options.requestPair) {
        const admission = gate.reject(id, head, true);
        gate.finish(id, { status: 'stopped' }, head);
        return { admission, row: row() };
      }
      const observations = [];
      let checkpoint;
      const observeRejection = (...args) => {
        const verdict = gate.reject(...args);
        observations.push(row());
        return verdict;
      };
      const script = { ...standard(), ...patch };
      const workflowConfig = options.train ? { ...config, ...ONLY, sharedDir }
        : options.selection ? { ...config, guardSubsetCommand: ONE.guardSubsetCommand } : config;
      const stepResult = options.stepResult ?? 1;
      const quick = options.quick ? { names: ['hygiene'], verify() {} } : undefined;
      const checks = [];
      const result = await run(script, task, workflowConfig, observeRejection, {
        productRefusal: gate.productRefusal, codex: true, checkpoint: (_key, get) => { checkpoint = get; },
        quick,
        exec: options.full || options.selection || quick ? step => {
          if (step.kind === 'run') {
            const name = step.label.split(':').at(-1);
            const log = step.wait.id + '.log';
            checks.push({ name, head: checkpoint?.().head, log, guards: step.wait.id + '.guards.txt' });
            return { ...ride(name === (options.redStep || 'full-tester-A1') ? stepResult : 0), log };
          }
          if (step.kind === 'quick') {
            const name = step.label.split('#').at(-1);
            checks.push({ name, head: step.head });
            const matches = name === (options.redStep || 'A1-0');
            if (matches && stepResult === 78) return { error: 'quick service unavailable' };
            const failures = matches && stepResult !== 0 ? ['guard regression'] : [];
            return { task: id, head: step.head, checks: [{ name: 'hygiene', failures }] };
          }
          if (step.kind === 'copy') {
            const [guards, head] = step.argv.slice(3);
            checks.find(check => check.guards === guards).head = head;
            return { ok: true };
          }
          if (['diff', 'env'].includes(step.kind)) return { ok: true, offending: [], problems: [] };
          const left = { ok: true, found: [], removed: [], remaining: [] };
          if (step.kind === 'post') return { ok: true, diff: { ok: true, offending: [] }, left };
          if (step.kind === 'left') return left;
          throw new Error('unexpected service ' + step.label);
        } : undefined
      });
      gate.finish(id, result.r, head);
      const next = policy.open(profile, config, 'next');
      let restartWhy;
      const finished = row();
      if (result.r.status === 'stopped') {
        try { next.begin({ ...task }, ctx, head); } catch (e) { restartWhy = e.message; }
      }
      // Exercise the same stopped-task evidence consumed by coordinator return.
      let checked;
      if (options.handoff && result.r.analysisHandoff && finished.analysisHandoff) {
        const runDir = path.join(sharedDir, 'runs', 'current');
        const brief = `run: current ${runDir}\n`;
        const candidate = path.join(task.dir, 'analysis-current.md');
        fs.mkdirSync(path.join(runDir, 'tasks'), { recursive: true });
        fs.writeFileSync(path.join(task.dir, 'BRIEF.md'), brief);
        const analysis = `Codex-return: ${id} current ${head} ${sha(brief)}\nFixtures\n`;
        fs.writeFileSync(candidate, analysis);
        const stopped = { ...result.r, stopHead: head, decision: { key: id, runId: 'current', head } };
        const req = { runId: 'current', host: 'codex', profile, coordinatorVersion: 1, args: { config, tasks: [task] } };
        const doneState = { runId: 'current', state: 'finished', results: [stopped], exitCode: 3, admission: { version: 1, tasks: { [id]: 'held' } } };
        for (const [file, value] of [['request', req], ['results', doneState], ['tasks/' + id, { state: 'ended', result: stopped }]])
          fs.writeFileSync(path.join(runDir, file + '.json'), JSON.stringify(value));
        const coordinator = require('../scripts/chain-coordinator');
        const action = coordinator.actions(runDir, req, doneState)[0];
        coordinator.record(action, { token: action.token, diagnosis: 'Corrective analysis needs review',
          evidence: 'Analyst response', next: 'Check the analysis', route: options.noWindow ? 'coordinator' : 'owner' });
        if (!options.noWindow) {
          execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'codex-review.js'), 'answer-owner',
            config.configPath, id, 'current', head, 'Fixture owner answer', action.token]);
        }
        const check = require('../scripts/analysis-check');
        const args = ['--shared', sharedDir, '--analysis', candidate];
        const prepared = check.main(['prepare', ...args, '--worktree', repo, '--task', id, '--model', 'test']);
        if (prepared.code !== 0) throw new Error(prepared.message);
        const step = path.join(prepared.out.dir, 'runs', '1.');
        fs.writeFileSync(step + 'running', JSON.stringify({ pid: process.pid }));
        fs.writeFileSync(step + 'exit', '0');
        fs.writeFileSync(step + 'json', JSON.stringify({ analysisSha256: sha(analysis), tasks: [id], verdict: 'ready',
          significantGaps: 0, report: `# Analysis check\nTasks: ${id}\nVerdict: ready\nSignificant gaps: 0\n\n## Closure\n` }));
        const collected = check.main(['collect', ...args, '--run', '1', '--append']);
        if (collected.code !== 0) throw new Error(collected.message);
        const successor = { ...task, noAnalysis: undefined, analysis: candidate, restartOf: 'current',
          restartToken: 'c'.repeat(32), prior: stopped.counts, start: 'Check the analysis', codexFacts: { ...task.codexFacts } };
        const claim = { runId: 'current', task: id, effect: 'restart', token: 'e'.repeat(32) };
        fs.writeFileSync(path.join(runDir, 'handoff.restart-' + id + '.json'), JSON.stringify(claim));
        fs.writeFileSync(path.join(runDir, 'handoff.restart.confirmed-' + id + '.json'),
          JSON.stringify({ ...claim, digest: sha(successor.restartToken) }));
        const authorized = policy.open(profile, config, 'next', { pid: process.pid });
        try {
          authorized.begin(successor, { ...ctx }, head);
          const resumed = row();
          checked = authorized.verify(id) && resumed.count === 2 && !resumed.analysisHandoff &&
            (options.noWindow || resumed.ownerAnswers?.[0]?.run === 'current' &&
              JSON.stringify(resumed.refusalWindows.slice(0, -1)) === JSON.stringify(finished.refusalWindows) &&
              resumed.refusalWindows.at(-1).run === 'next' && resumed.refusalWindows.at(-1).events.length === 0);
          authorized.finish(id, { status: 'done' }, head);
        } catch (e) { checked = e.message; }
      }
      return { ...result, row: finished, observations, restartWhy, checked, checks, checkpoint: checkpoint?.() };
    }
    const events = x => x.row.refusalWindows?.at(-1)?.events.map(({ run, stage }) => `${run}:${stage}`).join(',');
    const two = 'current:review,current:review';
    const report = x => J(x) + ' ' + JSON.stringify({ checks: x.checks, checked: x.checked, restartWhy: x.restartWhy, row: x.row });
    const acceptedFix = 'pre>prog>test>review>prog>test>review';
    const evidence = { ...REJ, testsOnly: true, summary: 'Cover the missing test transition' };
    for (const [id, refusal] of [['a1', evidence], ['a2', REJ]]) {
      const fix = await scenario(id, { review: [refusal, D] });
      ok(id + ' checked fix retains the review refusal and gives both roles the findings',
        fix.trace === acceptedFix && fix.r.status === 'done' && fix.row.state === 'done' &&
        fix.row.count === 1 && events(fix) === 'current:review' &&
        pOf(fix, 'prog', 1).includes('/review.md') && pOf(fix, 'prog', 1).includes(refusal.summary) &&
        pOf(fix, 'test', 1).includes('git diff T..P2') && pOf(fix, 'test', 1).includes('independent missing guards and mutations'),
        report(fix));
    }
    let x = await scenario('a5', { review: [evidence], prog: [PROG, { ...P2, status: 'blocked', questions: ['scope'] }] });
    ok('A5 programmer blocker keeps the recorded review refusal and stops before the next tester',
      x.trace === 'pre>prog>test>review>prog' && x.r.why === 'programmer: an answer is needed' &&
      x.row.state === 'idle' && x.row.count === 1 && events(x) === 'current:review', report(x));

    const left = { ok: true, found: [], removed: [], remaining: [] };
    const clean = { ok: true, diff: { ok: true, offending: [] }, left };
    const dirty = { ok: false, diff: { ok: false, offending: ['workflows/role-chain.js'] }, left };
    x = await scenario('a1-path', { review: [evidence], post: [clean, dirty, dirty] });
    ok('A1 product path rejected by the tester post-check stops before review',
      x.trace === 'pre>prog>test>review>prog>test' && x.r.status === 'stopped' &&
      x.r.why.includes('workflows/role-chain.js') && x.row.count === 1 && events(x) === 'current:review', report(x));

    x = await scenario('b1', { train: [ride(0)] }, { train: true, task: { base: 'arc' } });
    ok('B1/C9 Codex pair with owner window corrects on the same run and rides', x.r.status === 'done' && x.trace === corrected &&
      x.full.includes(':train-') && x.row.state === 'done' && events(x) === two && x.row.count === 2 &&
      x.observations.map(row => row.count).join() === '1,2' && !x.row.ownerAnswers && !x.row.decisions, report(x));
    const finalHead = 'tested-correction';
    const arc = 'codex/review-route-train';
    x = await scenario('b2', {
      test: [GREEN, GREEN, { ...GREEN, head: finalHead }],
      train: [{ ...ride(0), tail: JSON.stringify({ task: 'b2', head: finalHead }) }]
    }, { noWindow: true, train: true, task: { base: arc } });
    const train = x.prompts.filter(p => p.label.includes(':train-'));
    const trainCommand = train[0]?.prompt.split('\n')[1]?.replaceAll("'\\''", "'");
    ok('B2 Codex pair without owner window sends the checked correction to the dedicated train', x.r.status === 'done' &&
      x.trace === corrected && train.length === 1 &&
      x.prompts.indexOf(train[0]) > x.prompts.findLastIndex(p => p.role === 'review') &&
      trainCommand?.includes(`--task 'b2' --branch '${branch}' --head '${finalHead}' --base '${arc}'`) &&
      x.r.train?.verdict === 'green' && x.row.count === 2 && !x.row.refusalWindows && x.r.counts.analyst === 'rejection',
      JSON.stringify({ calls: x.full, verdict: x.r.train?.verdict, count: x.row.count, trainCommand }));
    for (const [id, response] of [
      ['b3', { ...AN, questions: ['owner'] }],
      ['b4', { ...AN, split: [{ key: 'sub' }] }],
      ['b5', { ...AN, ready: false }]
    ]) {
      for (const noWindow of [false, true]) {
        x = await scenario(id + (noWindow ? '-open' : ''), { analyst: [response] }, { noWindow, handoff: true });
        ok(id + ' unfinished corrective analysis retains the coordinator handoff, window=' + !noWindow,
          x.r.status === 'stopped' && x.trace === pair + '>analyst' && x.r.analysisHandoff && x.r.decisionRequired &&
          x.r.analyst === response.summary && x.r.ready === response.ready && JSON.stringify(x.r.questions) === JSON.stringify(response.questions) &&
          JSON.stringify(x.r.split) === JSON.stringify(response.split) && x.row.analysisHandoff && x.checked === true &&
          x.restartWhy && !x.row.ownerAnswers, report(x));
      }
    }
    for (const noWindow of [false, true]) {
      x = await scenario('b5-missing-' + noWindow, { analyst: [null] }, { noWindow });
      ok('B5 missing corrective analysis stops without a report, window=' + !noWindow, x.trace === pair + '>analyst' &&
        /analyst returned no result/.test(x.r.why) && !x.r.analysisHandoff && !x.row.analysisHandoff &&
        x.row.count === 2 && !!x.restartWhy, report(x));
    }
    for (const noWindow of [false, true]) {
      x = await scenario('b6-' + noWindow, { review: [REJ, REJ, REJ] }, { noWindow });
      ok('B6 third review rejection stops before another programmer, window=' + !noWindow, x.trace === corrected &&
        x.r.status === 'stopped' && x.r.decisionRequired && x.row.count === 3 && x.r.counts.rejections === 1, report(x));
    }
    x = await scenario('b7', {}, { task: { prior: { analyst: 'tester-red' } } });
    ok('B7 prior corrective analyst closes the exception', x.trace === pair && x.r.ownerRefusalLimit && events(x) === two, report(x));
    x = await scenario('b8', {}, { initialAnalysis: true });
    ok('B8 preexisting initial analysis does not spend the corrective pass', x.trace === corrected && x.r.status === 'done', report(x));
    x = await scenario('b9', { review: [docs, docs], prog: [PROG, { ...P2, changedFiles: ['README.md'] }] });
    ok('B9 docs-only pair stops after focused review', x.trace === 'pre>prog>test>review>prog>review' && x.r.ownerRefusalLimit &&
      pOf(x, 'review', 1).includes('only the diff'), report(x));
    for (const [id, reviews] of [['b9-first-docs', [docs, REJ]], ['b9-second-docs', [REJ, docs]]]) {
      x = await scenario(id, { review: reviews, prog: [PROG, { ...P2, changedFiles: ['README.md'] }] });
      ok(id + ' a single docs-only finding excludes corrective analysis', !x.trace.includes('analyst') &&
        x.r.ownerRefusalLimit && events(x) === two, report(x));
    }
    x = await scenario('b10', {}, { task: { mode: 'light' } });
    ok('B10 light review pair stops', x.trace === 'pre>prog>review>prog>review' && x.r.ownerRefusalLimit, report(x));
    x = await scenario('a3', { review: [docs, D], prog: [PROG, { ...P2, changedFiles: ['README.md'] }] });
    ok('A3 confirmed docs-only fix keeps the focused review', x.r.status === 'done' &&
      x.trace === 'pre>prog>test>review>prog>review' && pOf(x, 'review', 1).includes('only the diff'), report(x));
    x = await scenario('a4', { review: [{ ...REJ, testsOnly: true }, D], sec: [D, D] }, { task: { security: true } });
    ok('A4 both reviewers participate after a test-only finding on security work',
      x.r.status === 'done' && x.trace === pair.replaceAll('>review', '>review>sec'), report(x));
    for (const securityFirst of [false, true]) {
      const delayed = value => () => new Promise(resolve => setImmediate(() => resolve(value)));
      const responses = (regular, security) => securityFirst
        ? { review: regular.map(delayed), sec: security }
        : { review: regular, sec: security.map(delayed) };
      x = await scenario('c6-' + securityFirst, responses([REJ, REJ, D], [D, D, D]), { task: { security: true } });
      ok('C6 ordinary rejections with security approval count once per joint review, security first=' + securityFirst,
        x.r.status === 'done' && x.trace === corrected.replaceAll('>review', '>review>sec') && events(x) === two, report(x));
      for (const round of [0, 1]) {
        for (const double of [false, true]) {
          const regular = [REJ, REJ], security = [D, D];
          if (!double) regular[round] = D;
          security[round] = REJ;
          x = await scenario(`b11-${securityFirst}-${round}-${double}`, responses(regular, security), { task: { security: true } });
          ok('B11 security rejection preserves the limit ' + [securityFirst, round, double],
            x.r.ownerRefusalLimit && !x.trace.includes('analyst') && x.observations.length === 2 && events(x) === two, report(x));
        }
      }
    }
    x = await scenario('c1', { test: [RED(), GREEN] });
    ok('C1 tester then review refusal hits owner limit', x.r.ownerRefusalLimit && events(x) === 'current:tester,current:review', report(x));
    x = await scenario('c1-reverse', { test: [GREEN, RED()] });
    ok('C1 review then tester refusal hits owner limit', x.r.ownerRefusalLimit && events(x) === 'current:review,current:tester', report(x));
    x = await scenario('c2', { review: [REJ, D], train: [ride(11)] }, { train: true, task: { base: 'arc' } });
    ok('C2 review then train refusal hits owner limit', x.r.ownerRefusalLimit && events(x) === 'current:review,current:train', report(x));
    x = await scenario('c2-review', { review: [REJ, D, REJ], train: [ride(12)] }, { train: true, task: { base: 'arc' } });
    ok('C2 review of train fix cannot trigger corrective analysis', x.r.ownerRefusalLimit && events(x) === two &&
      !x.trace.includes('analyst'), report(x));
    x = await scenario('c3', { test: [RED(), RED()] });
    ok('C3 two tester refusals hit owner limit', x.r.ownerRefusalLimit && x.r.counts.testerReds === 2 &&
      events(x) === 'current:tester,current:tester', report(x));
    x = await scenario('c4', {}, { noWindow: true, setup: 'decided' });
    ok('C4 earlier approval and total >= 3 survive across starts', x.trace === 'pre>analyst' &&
      x.row.count === 3 && x.row.decisions?.[0]?.run === 'earlier' && x.r.analysisHandoff, report(x));
    x = await scenario('c5-active', {}, { setup: 'interrupted' });
    ok('C5 active interrupted run retains its first verdict and blocks a new reservation',
      /unsettled run/.test(x.why) && x.row.count === 1 && x.row.state === 'active' && events(x) === 'earlier:review', JSON.stringify(x));
    x = await scenario('c5-restart', { review: [REJ] }, { setup: 'restart' });
    ok('C5 cross-run review pair retains history and cannot trigger the exception', x.r.ownerRefusalLimit &&
      x.trace === 'pre>prog>test>review' && events(x) === 'earlier:review,current:review', report(x));
    x = await scenario('c5-ledger-restart', {}, { setup: 'restart', requestPair: true });
    ok('C5 ledger denies a corrective pair requested explicitly across runs and keeps both events',
      x.admission === 'owner' && x.row.count === 2 && x.row.state === 'idle' &&
      events(x) === 'earlier:review,current:review', JSON.stringify(x));
    const interrupted = () => new Promise((_resolve, reject) => setImmediate(() => reject(new Error('interrupted security review'))));
    x = await scenario('c5-joint-interrupt', { sec: [interrupted] }, { task: { security: true } });
    ok('C5 first joint verdict survives a second role interruption in both counters',
      x.r.why === 'interrupted security review' && x.row.count === 1 && x.checkpoint?.counts.rejections === 1 &&
      events(x) === 'current:review' && !x.trace.includes('analyst'), report(x));
    x = await scenario('c7', { test: [GREEN, RED(), RED()] }, { noWindow: true, task: { prior: { testerReds: 1 } } });
    ok('C7 other corrective analyses still return to the coordinator', x.r.analysisHandoff && x.r.counts.analyst === 'tester-red' &&
      x.trace.endsWith('>test>analyst'), report(x));
    x = await scenario('c8', { diff: [{ ok: true }, { ok: false, offending: ['changed'] }, { ok: false, offending: ['changed'] }] });
    ok('C8 failed second post-check preserves verdicts without granting analysis', x.trace === pair && x.r.ownerRefusalLimit &&
      events(x) === two && x.r.review.includes('changed'), report(x));
    x = await scenario('c8-missing-security', { sec: [D, null] }, { task: { security: true } });
    ok('C8 missing joint reply preserves the recorded ordinary rejection without granting analysis',
      !x.trace.includes('analyst') && x.r.ownerRefusalLimit && events(x) === two, report(x));
    for (const [id, test, full] of [['c10-red', RED(), false], ['c10-full', { ...GREEN, head: 'tester-change' }, true]]) {
      x = await scenario(id, { test: [GREEN, GREEN, test] }, { noWindow: true, full });
      ok(id + ' one red on the corrective pass stops without another programmer, review or train',
        x.trace === pair + '>analyst>prog>test' && x.r.status === 'stopped' && x.r.counts.testerReds === 1 &&
        x.r.counts.rejections === 0 && x.r.counts.analyst === 'rejection' && x.row.count === 2, report(x));
    }
    for (const [mode, redStep, reason] of [
      ['full', 'full-A1', 'full guard run'],
      ['selection', 'select-A1', 'selection'],
      ['quick', 'A1-0', 'quick checks']
    ]) {
      const prog = mode === 'quick' ? ['a', 'b', 'c'].map(c => ({ ...PROG, head: c.repeat(40) })) : standard().prog;
      for (const noWindow of [false, true]) {
        const id = 'g2-' + mode + (noWindow ? '-open' : '');
        x = await scenario(id, { prog }, { [mode]: true, noWindow, redStep, task: { base: 'arc' } });
        ok('G2 ' + mode + ' red on programmer A1 stops before another programmer or tester, window=' + !noWindow,
          x.trace === pair + '>analyst>prog' && x.r.status === 'stopped' && x.r.why.startsWith('after the analyst:') &&
          x.r.why.includes(reason) && x.r.why.includes(mode === 'quick' ? 'guard regression' : 'A1') &&
          (mode === 'quick' || x.r.full?.includes('exit 1') && x.r.full.includes(redStep + '.guards.txt')) &&
          x.r.counts.testerReds === 0 && x.r.counts.rejections === 0 && x.r.counts.analyst === 'rejection' &&
          x.row.count === 2 && (noWindow ? !x.row.refusalWindows : x.r.ownerRefusalLimit && events(x) === two),
          report(x));
      }
      const infrastructureStage = mode === 'quick' ? 'quick-checks' : mode;
      const environmentReason = mode === 'quick' ? 'quick service unavailable' : 'exit 78';
      x = await scenario('g2-' + mode + '-environment', { prog }, { [mode]: true, redStep, stepResult: 78, task: { base: 'arc' } });
      ok('G2 ' + mode + ' environment on programmer A1 stops with its cause and unchanged refusal history',
        x.trace === pair + '>analyst>prog' && x.r.status === 'stopped' &&
        x.r.infrastructureStage === infrastructureStage && x.r.environment?.includes(environmentReason) &&
        x.r.counts.testerReds === 0 && x.r.counts.rejections === 0 && x.r.counts.analyst === 'rejection' &&
        x.row.state === 'idle' && x.row.count === 2 && events(x) === two && !x.row.decisions, report(x));

      x = await scenario('g2-' + mode + '-green', { prog }, { [mode]: true, redStep, stepResult: 0,
        train: mode === 'quick', task: { base: 'arc' } });
      ok('G2 ' + mode + ' green on programmer A1 admits the tester and one final review',
        x.trace === corrected && x.r.status === 'done' &&
        (mode === 'full' || x.r.train?.verdict === 'green') &&
        x.r.counts.testerReds === 0 && x.r.counts.rejections === 0 && x.r.counts.analyst === 'rejection' &&
        x.row.state === 'done' && x.row.count === 2 && events(x) === two, report(x));
    }

    // Keep both ordinary tester handoffs on the checked HEAD so A1 can reuse its result.
    const sameProg = { ...PROG, head };
    const sameTest = { ...GREEN, head };
    const nextHead = 'f'.repeat(40);
    const nextProg = { ...PROG, head: nextHead };
    const nextTest = { ...GREEN, head: nextHead };
    for (const [mode, step, cause] of [
      ['full', 'full', 'full guard run'],
      ['selection', 'select', 'selection']
    ]) {
      for (const noWindow of [false, true]) {
        for (const variant of ['red', 'green', 'new-head', 'ordinary']) {
          const ordinary = variant === 'ordinary';
          const changed = variant === 'new-head';
          const green = variant === 'green';
          const prog = [sameProg];
          if (!green) prog.push({ ...sameProg, commits: [], changedFiles: [] });
          if (!ordinary) prog.push(sameProg, changed ? nextProg : sameProg);
          const test = ordinary ? [sameTest] : [sameTest, sameTest, changed ? nextTest : sameTest];
          const initial = step + '-1';
          const expected = [initial];
          if (changed) expected.push(step + '-A1');
          if (mode === 'selection' && variant !== 'red') expected.push('train-1');
          const id = 'g2-saved-' + mode + '-' + variant + (noWindow ? '-open' : '');
          x = await scenario(id, { prog, test, ...(ordinary ? { review: [D] } : {}) },
            { [mode]: true, noWindow, redStep: initial, stepResult: green ? 0 : 1, task: { base: 'arc' } });
          const runs = x.checks.map(check => check.name).join('>');
          const original = x.checks[0];
          const explained = !green && x.logs.some(line => line.includes('explained without a commit')) &&
            pOf(x, 'test').includes(original?.guards) && pOf(x, 'test').includes('exit 1') &&
            (ordinary || pOf(x, 'test', 1).includes(original?.guards) && pOf(x, 'test', 1).includes('exit 1'));
          const initialTrace = green ? pair : pair.replace('pre>prog', 'pre>prog>prog');
          const counts = x.r.counts;
          const common = runs === expected.join('>') && (mode !== 'full' || original?.head === head) &&
            (green || explained) && counts?.testerReds === 0 && counts.trainReds === 0 && counts.rejections === 0 &&
            x.row.count === (ordinary ? 0 : 2) && (noWindow ? !x.row.refusalWindows : ordinary || events(x) === two);
          let outcome;
          if (variant === 'red') {
            outcome = x.trace === initialTrace + '>analyst>prog' && x.r.status === 'stopped' &&
              x.r.why === 'after the analyst: the ' + cause + ' after programmer A1 is red' &&
              x.r.full?.includes('exit 1') && x.r.full.includes(original?.log) && x.r.full.includes(original?.guards) &&
              !x.r.environment && (noWindow || x.r.ownerRefusalLimit && x.r.decisionRequired);
          } else {
            outcome = x.trace === (ordinary ? 'pre>prog>prog>test>review' : initialTrace + '>analyst>prog>test>review') &&
              x.r.status === 'done' && x.row.state === 'done' && (mode === 'full' || x.r.train?.verdict === 'green');
            if (changed) outcome = outcome && pOf(x, 'test', 2).includes(x.checks[1]?.guards) &&
              pOf(x, 'test', 2).includes('exit 0') && (mode !== 'full' || x.checks[1]?.head === nextHead);
          }
          ok('G2 saved ' + mode + ' ' + variant + ', window=' + !noWindow,
            common && outcome && counts.analyst === (ordinary ? undefined : 'rejection'), report(x));
        }

        const id = 'g2-saved-' + mode + '-green-to-red' + (noWindow ? '-open' : '');
        x = await scenario(id, { prog: [sameProg, sameProg, nextProg], test: [sameTest, sameTest] },
          { [mode]: true, noWindow, redStep: step + '-A1', task: { base: 'arc' } });
        const [original, fresh] = x.checks;
        ok('G2 saved green ' + mode + ' gives way to a fresh red on the new HEAD, window=' + !noWindow,
          x.checks.length === 2 && original.name === step + '-1' && original.head === head &&
          fresh.name === step + '-A1' && fresh.head === nextHead &&
          x.trace === pair + '>analyst>prog' && x.r.status === 'stopped' &&
          x.r.why === 'after the analyst: the ' + cause + ' after programmer A1 is red' &&
          x.r.full?.includes('exit 1') && x.r.full.includes(fresh.log) && x.r.full.includes(fresh.guards) &&
          !x.r.full.includes(original.guards) && !x.r.environment &&
          x.r.counts.testerReds === 0 && x.r.counts.trainReds === 0 &&
          x.r.counts.rejections === 0 && x.r.counts.analyst === 'rejection' &&
          x.row.count === 2 && (noWindow ? !x.row.refusalWindows : events(x) === two && x.r.decisionRequired),
          report(x));
      }
    }

    x = await scenario('g2-quick-ordinary', { prog: [sameProg, nextProg], test: [nextTest], review: [D] },
      { quick: true, train: true, redStep: '1-0', task: { base: 'arc' } });
    ok('G2 ordinary quick red retries before the tester and checks the new HEAD',
      x.trace === 'pre>prog>prog>test>review' && x.r.status === 'done' && x.r.train?.verdict === 'green' &&
      x.checks.map(check => check.name).join('>') === '1-0>1-1>train-1' &&
      x.checks[0].head === head && x.checks[1].head === nextHead &&
      pOf(x, 'prog', 1).includes('guard regression') && x.r.counts.testerReds === 0 && x.row.count === 0, report(x));
  } finally {
    if (savedHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = savedHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

(async () => {
  let x;
  const facts = { ...T, codexFacts: { name: 'w', untracked: [] } };
  const blockedMatrix = { ok: false, problems: ['missing evidence owner'], blockingQuestions: [] };
  x = await run({ pre: [blockedMatrix] }, facts);
  ok('Codex: missing matrix evidence stops before coding', x.trace === 'pre' && x.r.status === 'stopped'
    && pOf(x, 'pre').includes('coordinator case matrix') && pOf(x, 'pre').includes('evidence owners'), J(x));
  const matrixTask = { ...facts, analystFirst: true };
  delete matrixTask.noAnalysis;
  x = await run({ pre: [PRE], analyst: [{ ...AN, ready: false, questions: ['unresolved case'] }] }, matrixTask);
  ok('Codex: analyst reconciles the matrix independently before coding', x.trace === 'pre>analyst'
    && pOf(x, 'analyst').includes('Derive cases independently') && pOf(x, 'analyst').includes('reconcile stable IDs'), J(x));
  x = await run({ pre: [blockedMatrix] }, { ...matrixTask, kind: 'feature', useCasesFirst: true });
  ok('Codex: use cases precede the matrix', x.trace === 'pre' && !pOf(x, 'pre').includes('coordinator case matrix'), J(x));
  for (const [source, task, script, cfg] of [
    ['initial', matrixTask, {}, CFG],
    ['approved restart', { ...matrixTask, prior: { rejections: 3, mechanism: true } }, {}, CFG],
    ['mechanism', facts, { prog: [MECH, PROG] }, CFG],
    ['tester', withP({ testerReds: 1 }, facts), { prog: [PROG, P2], test: [RED(), GREEN] }, CFG],
    ['train', withP({ trainReds: 1 }, { ...facts, base: 'arc' }), { prog: [PROG, P2], test: [GREEN, GREEN], review: [D, D], train: [ride(11), ride(0)] }, ONE]
  ]) {
    x = await run({ pre: [PRE], analyst: [AN], prog: [PROG], test: [GREEN], review: [D], ...script }, task, cfg);
    ok('Codex coordinator handoff: ' + source, x.r.status === 'stopped' && x.r.analysisHandoff === true &&
      x.r.decisionRequired && x.r.analyst === AN.summary && x.trace.endsWith('>analyst'), J(x));
  }
  const evidence = { ...REJ, testsOnly: true };
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [GREEN, GREEN], review: [evidence, D] }, facts);
  ok('A1 Codex: evidence-only rejection goes through programmer and independent tester to focused review', x.r.status === 'done'
    && x.trace === 'pre>prog>test>review>prog>test>review' && pOf(x, 'prog', 1).includes('/d/review.md')
    && pOf(x, 'prog', 1).includes('rej') && pOf(x, 'test', 1).includes('git diff T..P2')
    && pOf(x, 'test', 1).includes('independent') && pOf(x, 'review', 1).includes('affected dependencies'), J(x));
  x = await run({ pre: [PRE], prog: [PROG, { ...P2, status: 'blocked', questions: ['scope'] }], test: [GREEN], review: [evidence] }, facts);
  ok('A5 Codex: programmer blocker on test finding prevents a tester round', x.trace === 'pre>prog>test>review>prog'
    && x.r.why === 'programmer: an answer is needed', J(x));
  await reviewRoutes(facts);
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [GREEN, GREEN], review: [REJ, D] }, facts);
  ok('Codex: product rejection retains programmer and tester', x.r.status === 'done'
    && x.trace === 'pre>prog>test>review>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG], test: [{ verdict: 'environment', environment: 'host', head: 'P' }] }, facts);
  ok('Codex: tester environment records checked head', x.r.infrastructureStage === 'tester' && x.r.confirmedHead === 'P', J(x));
  x = await run({ pre: [PRE], prog: [PROG], test: [GREEN], review: [null] }, facts);
  ok('Codex: missing review records checked head', x.r.infrastructureStage === 'review' && x.r.confirmedHead === 'T', J(x));
  x = await run({ pre: [PRE], prog: [PROG], test: [GREEN], review: [D], train: [ride(75)] }, { ...facts, base: 'arc' }, ONLY);
  ok('Codex: train infrastructure stop records verified head', x.r.infrastructureStage === 'train' && x.r.confirmedHead === 'T', J(x));
  // The coordinator supplies the gate. Role host, task JSON and project config cannot select it.
  const cycle = { pre: [PRE], prog: [PROG, P2, P3, P4], test: [GREEN, GREEN, GREEN, GREEN],
    review: [REJ, REJ, REJ, D], analyst: [AN] };
  x = await run(cycle, facts);
  ok('Codex-like task fields alone cannot grant an in-place corrective pass',
    x.r.analysisHandoff && x.trace === 'pre>prog>test>review>prog>test>review>analyst', J(x));
  x = await run(cycle, facts, CFG, undefined, { codex: true });
  ok('Codex conductor without a ledger still bounds the corrective pass',
    x.r.decisionRequired && x.r.counts.rejections === 1 &&
    x.trace === 'pre>prog>test>review>prog>test>review>analyst>prog>test>review', J(x));
  const decisions = [];
  x = await run(cycle, T, CFG, (key) => decisions.push(key) >= 3);
  ok('Codex: the third rejection ends the task without a fourth programmer',
    x.r.status === 'stopped' && x.r.decisionRequired === true && decisions.join() === 'x,x,x'
    && x.trace === 'pre>prog>test>review>prog>test>review>analyst>prog>test>review', J(x));
  x = await run(cycle, { ...T, codexReview: true }, { ...CFG, codexReview: true });
  ok('Other coordinators: same route even with lookalike input fields',
    x.r.status === 'done' && x.trace.endsWith('analyst>prog>test>review>prog>test>review'), J(x));
  x = await run({ pre: [PRE], prog: [PROG], test: [GREEN], review: [REJ] },
    withP({ analyst: 'rejection' }), CFG, () => true);
  ok('Codex: the first review after a resumed analyst is final',
    x.r.decisionRequired && x.trace === 'pre>prog>test>review', J(x));
  let saved = 0;
  x = await run({ pre: [PRE], prog: [PROG], test: [GREEN], review: [REJ],
    diff: Array(2).fill({ ok: false, offending: ['unexpected'] }) }, T, CFG, () => ++saved >= 3);
  ok('Codex: a failed post-check preserves the rejection', x.r.status === 'stopped' && saved === 1
    && x.r.counts?.rejections === 1, J(x));
  // ---- V. the field prior, before any agent ----
  x = await run({ pre: [PRE], prog: [PROG, PROG], test: [RED(), GREEN], review: [D] });
  ok('V1. no prior: red -> programmer (the behaviour of 0.4.16)', x.r.status === 'done' && x.trace === 'pre>prog>test>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG, PROG], test: [RED(), GREEN], review: [D] }, withP({}));
  ok('V2. prior {} - as without it', x.r.status === 'done' && x.trace === 'pre>prog>test>prog>test>review', J(x));
  for (const k of ['testerReds', 'trainReds']) {
    for (const v of [-1, 1.5, '1', null, true]) {
      x = await run({}, withP({ [k]: v }));
      ok(`V3. prior.${k} ${JSON.stringify(v)} -> preconditions, no agent, the field named`, refused(x, new RegExp(`prior\\.${k}`)), J(x));
    }
  }
  for (const v of ['x', '', 'tester', 1, null]) {
    x = await run({}, withP({ analyst: v }));
    ok(`V4. prior.analyst ${JSON.stringify(v)} -> preconditions`, refused(x, /prior\.analyst/), J(x));
  }
  for (const v of ['yes', false, 1, null]) {
    x = await run({}, withP({ mechanism: v }));
    ok(`V5. prior.mechanism ${JSON.stringify(v)} -> preconditions (only true)`, refused(x, /prior\.mechanism/), J(x));
  }
  x = await run({}, withP({ testerRed: 1 }));
  ok('V6. an unknown key of prior -> preconditions, the key named', refused(x, /testerRed\b/), J(x));
  for (const v of [1, 'x', [], null]) {
    x = await run({}, withP(v));
    ok(`V6. prior ${JSON.stringify(v)} (not an object) -> preconditions`, refused(x, /prior/), J(x));
  }
  x = await run({}, withP({ testerReds: 1 }, T, { mode: 'light' }));
  ok('V7. light mode with prior.testerReds 1 -> preconditions (no tester in the light mode)', refused(x, /prior\.testerReds[^"]*light/), J(x));
  x = await run({ pre: [PRE], prog: [PROG], review: [D] }, withP({ testerReds: 0, trainReds: 1 }, T, { mode: 'light' }));
  ok('V7. light mode with prior.testerReds 0 and trainReds 1 -> it starts', x.r.status === 'done' && x.trace === 'pre>prog>review', J(x));

  // ---- T. red tester rounds with a seed ----
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [RED('r3'), GREEN], analyst: [AN], review: [D] }, withP({ testerReds: 1 }));
  ok('T1. cvm-wheel-c: relaunch after a red of an earlier run -> the first red of this run -> analyst, then prog -> test -> review',
    x.r.status === 'done' && x.trace === 'pre>prog>test>analyst>prog>test>review', J(x));
  ok('T1. logged "the second red tester round for the product - analyst"', x.logs.some((m) => /the second red tester round for the product - analyst/.test(m)), x.logs.join(' | '));
  x = await run({ pre: [PRE], prog: [PROG, P2, P3], test: [GREEN, RED(), GREEN], analyst: [AN], review: [REJ, D] }, withP({ testerReds: 1 }));
  ok('T2. seed 1, red after the review fix -> analyst, not "tester after the review fix - red"',
    x.r.status === 'done' && x.trace === 'pre>prog>test>review>prog>test>analyst>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG, P2, P3], test: [GREEN, RED('short'), GREEN], analyst: [AN], review: [D, D], train: [ride(11), ride(0)] }, withP({ testerReds: 1 }, TB), ONLY);
  ok('T3. innerSelect false, seed 1: red train -> fix -> short tester red -> analyst (redAnalystRound) -> ride again',
    x.r.status === 'done' && x.trace === 'pre>prog>test>review>prog>test>analyst>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG], test: [{ verdict: 'environment', environment: 'docker down', summary: '' }] }, withP({ testerReds: 1 }));
  ok('T4. seed 1, tester environment -> stopped for the environment, no analyst',
    x.r.status === 'stopped' && /environment/.test(x.r.why) && x.trace === 'pre>prog>test', J(x));
  x = await run({ pre: [PRE], prog: [PROG], test: [GREEN], review: [D] }, withP({ testerReds: 1 }));
  ok('T5. seed 1, green -> done without an analyst', x.r.status === 'done' && x.trace === 'pre>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [RED(), GREEN], analyst: [AN], review: [D] }, withP({ testerReds: 2 }));
  ok('T6. seed 2 without an analyst, first red -> analyst', x.r.status === 'done' && x.trace === 'pre>prog>test>analyst>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG, P2, P3], test: [RED(), RED(), GREEN], analyst: [AN], review: [D] });
  ok('T7. no seed: red, red -> analyst on the second (R1 unchanged)', x.r.status === 'done' && x.trace === 'pre>prog>test>prog>test>analyst>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG], test: [RED('r5')] }, withP({ analyst: 'tester-red' }));
  ok('T8. seeded analyst tester-red, first red -> stopped "tester red after analyst", no analyst, no programmer',
    x.r.status === 'stopped' && x.r.why === 'tester red after analyst' && x.trace === 'pre>prog>test' && x.r.test === 'r5', J(x));
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [GREEN, RED('r6')], review: [REJ] }, withP({ analyst: 'tester-red' }));
  ok('T8. seeded analyst tester-red, red after the review fix -> stopped "tester red after analyst" (the reason of the review loop), no analyst',
    x.r.status === 'stopped' && x.r.why === 'tester red after analyst' && x.trace === 'pre>prog>test>review>prog>test', J(x));
  x = await run({ pre: [PRE], prog: [PROG], test: [GREEN], review: [D] }, withP({ analyst: 'tester-red', testerReds: 3 }));
  ok('T9. seeded analyst and reds, green -> done', x.r.status === 'done' && x.trace === 'pre>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG, P2, P3], test: [RED(), RED(), GREEN], review: [D] }, withP({ analyst: 'rejection' }));
  ok('T10. seeded analyst rejection: red, red -> programmer, programmer (the tester rounds as they were), no analyst',
    x.r.status === 'done' && x.trace === 'pre>prog>test>prog>test>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [GREEN, GREEN], review: [REJ, REJ] }, withP({ analyst: 'tester-red' }));
  ok('T11. seeded analyst, second review rejection for code -> stopped "after the analyst", the analyst is not called again',
    x.r.status === 'stopped' && /after the analyst: second review rejection/.test(x.r.why) && x.trace === 'pre>prog>test>review>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [RED('r3'), GREEN], analyst: [AN], review: [D] }, withP({ testerReds: 1, trainReds: 1 }));
  ok('T12. the start log names the seed', x.logs.some((m) => /prior/.test(m) && /testerReds 1/.test(m) && /trainReds 1/.test(m)), x.logs.join(' | '));
  const an12 = pOf(x, 'analyst');
  ok('T12. the analyst of the second red says the reds of earlier runs are counted, and how many', /1 red tester round[^.]*earlier run/.test(an12) && /prior/.test(an12), an12);
  x = await run({ pre: [PRE], prog: [PROG, P2, P3], test: [RED(), RED(), GREEN], analyst: [AN], review: [D] });
  ok('T12. without a seed the analyst prompt names no earlier runs', !/red tester rounds? of earlier runs of this task/.test(pOf(x, 'analyst')) && !x.logs.some((m) => /prior/.test(m)), pOf(x, 'analyst'));

  // ---- N. the train with a seed (ONE_RUN, the selection inside the task) ----
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [GREEN], review: [D, D], analyst: [AN], train: [ride(11), ride(0)] }, withP({ trainReds: 1 }, TB), ONE);
  ok('N1. seed trainReds 1, the first red train of this run -> analyst', x.r.status === 'done' && x.trace === 'pre>prog>test>review>analyst>prog>review', J(x));
  for (const rc of [12, 13]) {
    x = await run({ pre: [PRE], prog: [PROG, P2], test: [GREEN], review: [D, D], train: [ride(rc), ride(0)] }, withP({ trainReds: 1 }, TB), ONE);
    ok(`N2. seed trainReds 1, train exit ${rc} -> a fix round, no analyst`, x.r.status === 'done' && x.trace === 'pre>prog>test>review>prog>review', J(x));
  }
  x = await run({ pre: [PRE], prog: [PROG], test: [GREEN], review: [D], train: [ride(11)] }, withP({ analyst: 'train-red' }, TB), ONE);
  ok('N3. seeded analyst train-red, red train -> stopped "train red after analyst"', x.r.status === 'stopped' && /^train red after analyst/.test(x.r.why) && x.trace === 'pre>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG, P2, P3], test: [GREEN], review: [D, D, D], train: [ride(11), ride(11), ride(0)] }, withP({ analyst: 'tester-red' }, TB), ONE);
  ok('N4. seeded analyst tester-red, red, red train -> fix rounds, no second analyst', x.r.status === 'done' && x.trace === 'pre>prog>test>review>prog>review>prog>review', J(x));

  // ---- M. the pass "Mechanism" with a seed ----
  x = await run({ pre: [PRE], prog: [MECH] }, withP({ mechanism: true }));
  ok('M1. seeded pass, status mechanism -> stopped for the coordinator, no analyst pass, the earlier run named',
    x.r.status === 'stopped' && /status mechanism again/.test(x.r.why) && /earlier run/.test(x.r.why) && x.trace === 'pre>prog', J(x));
  x = await run({ pre: [PRE], prog: [MECH, PROG], analyst: [AN], test: [GREEN], review: [D] });
  ok('M2. no seed, status mechanism -> the analyst pass as in 0.4.16', x.r.status === 'done' && x.trace === 'pre>prog>analyst>prog>test>review', J(x));

  // ---- L. the light mode ----
  x = await run({ pre: [PRE], prog: [PROG, P2], review: [D, D], analyst: [AN], train: [ride(11), ride(0)] }, withP({ trainReds: 1 }, TB, { mode: 'light' }), ONE);
  ok('L1. light mode, seed trainReds 1, red train -> analyst', x.r.status === 'done' && x.trace === 'pre>prog>review>analyst>prog>review', J(x));

  // ---- C. review 1: the result carries counts, and counts passed as the next prior give the route of one run ----
  const ENV = { verdict: 'environment', environment: 'docker down', summary: '' };
  const okPrior = (c, light) => !!c && typeof c === 'object' && Object.keys(c).every((k) => ['testerReds', 'trainReds', 'rejections', 'analyst', 'mechanism'].includes(k));
  x = await run({ pre: [PRE], prog: [PROG], test: [GREEN], review: [D] });
  ok('C1. a done run without prior carries counts {testerReds 0, trainReds 0, rejections 0}, no analyst, no mechanism',
    JSON.stringify(x.r.counts) === JSON.stringify({ testerReds: 0, trainReds: 0, rejections: 0 }), J(x));
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [RED('r3'), GREEN], analyst: [AN], review: [D] }, withP({ testerReds: 1, trainReds: 1 }));
  ok('C1. the counts include the seed: testerReds 2 (1 seeded + 1), trainReds 1, analyst tester-red',
    x.r.counts && x.r.counts.testerReds === 2 && x.r.counts.trainReds === 1 && x.r.counts.analyst === 'tester-red' && okPrior(x.r.counts), J(x));
  // C2. red, then environment: one red counted, the environment not; the next run with those counts -> analyst on its first red.
  const r1 = await run({ pre: [PRE], prog: [PROG, P2], test: [RED('r1'), ENV] });
  ok('C2. run 1: red, environment -> stopped for the environment, counts testerReds 1 (the environment round not counted)',
    r1.r.status === 'stopped' && /environment/.test(r1.r.why) && r1.r.counts && r1.r.counts.testerReds === 1, J(r1));
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [RED('r2'), GREEN], analyst: [AN], review: [D] }, withP(r1.r.counts));
  ok('C2. run 2 with prior = counts of run 1: the first red -> analyst (as two reds in one run)',
    x.r.status === 'done' && x.trace === 'pre>prog>test>analyst>prog>test>review', J(x));
  // C3. a seeded run that stops on the environment passes its seed on unchanged (not +1).
  const r3 = await run({ pre: [PRE], prog: [PROG], test: [ENV] }, withP({ testerReds: 1 }));
  ok('C3. seeded run stopped on the environment: counts testerReds stays 1', r3.r.counts && r3.r.counts.testerReds === 1, J(r3));
  // C4. rejection 1, then environment after the review fix: counts rejections 1; the next run's first rejection is the second.
  const r4 = await run({ pre: [PRE], prog: [PROG, P2], test: [GREEN, ENV], review: [REJ] });
  ok('C4. run 1: rejection, environment after the fix -> counts rejections 1', r4.r.status === 'stopped' && r4.r.counts && r4.r.counts.rejections === 1, J(r4));
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [GREEN, GREEN], analyst: [AN], review: [REJ, D] }, withP(r4.r.counts));
  ok('C4. run 2 with prior = counts of run 1: the first rejection for code is the second of the task -> analyst',
    x.r.status === 'done' && x.trace === 'pre>prog>test>review>analyst>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [GREEN, GREEN], review: [REJ, D] });
  ok('C4. without the seed the same run: rejection -> a fix round (as before)', x.r.status === 'done' && x.trace === 'pre>prog>test>review>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG], test: [GREEN], review: [Object.assign({}, REJ, { docsOnly: true })] }, withP({ rejections: 1 }));
  ok('C4. seed rejections 1, a docs-only rejection -> stopped as a second rejection for docs (no analyst)',
    x.r.status === 'stopped' && /second review rejection/.test(x.r.why) && x.trace === 'pre>prog>test>review', J(x));
  x = await run({ pre: [PRE], prog: [PROG], test: [GREEN], review: [REJ] }, withP({ rejections: 1, analyst: 'rejection' }));
  ok('C4. seed rejections 1 after the analyst of an earlier run: a rejection -> stopped "after the analyst", no second analyst',
    x.r.status === 'stopped' && /^after the analyst: second review rejection/.test(x.r.why) && x.trace === 'pre>prog>test>review', J(x));
  // C5. the analyst of a rejection resets the count of rejections: one more fix round after it, as in one run.
  x = await run({ pre: [PRE], prog: [PROG, P2, P3], test: [GREEN, GREEN, GREEN], analyst: [AN], review: [REJ, REJ, D] });
  ok('C5. rejection, rejection -> analyst -> done: counts rejections 0, analyst rejection',
    x.r.status === 'done' && x.r.counts && x.r.counts.rejections === 0 && x.r.counts.analyst === 'rejection', J(x));
  // C6. the pass "Mechanism": run 1 makes it and stops on the environment; run 2 with its counts sends a status mechanism to the coordinator.
  const r6 = await run({ pre: [PRE], prog: [MECH, PROG], analyst: [AN], test: [ENV] });
  ok('C6. run 1: the pass, then environment -> counts mechanism true', r6.r.counts && r6.r.counts.mechanism === true, J(r6));
  x = await run({ pre: [PRE], prog: [MECH] }, withP(r6.r.counts));
  ok('C6. run 2 with prior = counts of run 1: status mechanism -> the coordinator', x.r.status === 'stopped' && /status mechanism again/.test(x.r.why) && x.trace === 'pre>prog', J(x));
  // C7. a red train, then a rejected fix review: counts trainReds 1; the next run's first red train -> analyst.
  const r7 = await run({ pre: [PRE], prog: [PROG, P2], test: [GREEN], review: [D, REJ], train: [ride(11)] }, TB, ONE);
  ok('C7. run 1: red train, the fix review rejected -> counts trainReds 1', r7.r.status === 'stopped' && r7.r.counts && r7.r.counts.trainReds === 1, J(r7));
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [GREEN], review: [D, D], analyst: [AN], train: [ride(11), ride(0)] }, withP(r7.r.counts, TB), ONE);
  ok('C7. run 2 with prior = counts of run 1: the first red train -> analyst', x.r.status === 'done' && x.trace === 'pre>prog>test>review>analyst>prog>review', J(x));
  // C8. refusals: a refusal after a valid prior carries the seed; a refused prior carries no counts.
  x = await run({}, withP({ testerReds: 1 }, T), ONE);
  ok('C8. refused on the base (no base with the selection) -> counts = the seed', refused(x, /base/) && JSON.stringify(x.r.counts) === JSON.stringify({ testerReds: 1, trainReds: 0, rejections: 0 }), J(x));
  x = await run({}, withP({ testerReds: -1 }));
  ok('C8. a refused prior -> no counts in the result', refused(x, /prior/) && x.r.counts === undefined, J(x));
  x = await run({ pre: [{ ok: false, problems: ['p'], blockingQuestions: [] }] }, withP({ trainReds: 2 }));
  ok('C8. stopped on the preconditions agent -> counts = the seed', x.r.status === 'stopped' && x.r.counts && x.r.counts.trainReds === 2, J(x));
  // C9. prior.rejections is checked like the other counts, and the light mode counts it too.
  for (const v of [-1, 1.5, '1', null]) {
    x = await run({}, withP({ rejections: v }));
    ok(`C9. prior.rejections ${JSON.stringify(v)} -> preconditions`, refused(x, /prior\.rejections/), J(x));
  }
  x = await run({ pre: [PRE], prog: [PROG], review: [REJ] }, withP({ rejections: 1 }, T, { mode: 'light' }));
  ok('C9. light mode, seed rejections 1, review 1 rejected -> stopped as the second rejection in the light mode, no fix round',
    x.r.status === 'stopped' && /second review rejection in the light mode/.test(x.r.why) && x.trace === 'pre>prog>review' && x.r.counts && x.r.counts.rejections === 2, J(x));

  // C10. the count of rejections in every place it changes: a second rejection counts 2 (full and light), the analyst of
  // a red tester round and of a red train starts it again (one more fix round after it, as after the rejection analyst).
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [GREEN, GREEN], review: [REJ, Object.assign({}, REJ, { docsOnly: true })] });
  ok('C10. rejection, second rejection for docs -> stopped, counts rejections 2', x.r.status === 'stopped' && x.r.counts && x.r.counts.rejections === 2, J(x));
  x = await run({ pre: [PRE], prog: [PROG, P2], review: [REJ, REJ] }, Object.assign({}, T, { mode: 'light' }));
  ok('C10. light: rejection, rejection -> stopped, counts rejections 2', x.r.status === 'stopped' && x.r.counts && x.r.counts.rejections === 2, J(x));
  x = await run({ pre: [PRE], prog: [PROG, P2, P3, P4], test: [GREEN, RED(), GREEN, GREEN], analyst: [AN], review: [REJ, REJ, D] }, withP({ testerReds: 1 }));
  ok('C10. rejection, red after the fix -> analyst tester-red, then a rejection -> a fix round (the count starts again), not a stop',
    x.r.status === 'done' && x.trace === 'pre>prog>test>review>prog>test>analyst>prog>test>review>prog>test>review' && x.r.counts.rejections === 1, J(x));
  x = await run({ pre: [PRE], prog: [PROG, P2], test: [GREEN], review: [D, D], analyst: [AN], train: [ride(11), ride(0)] }, withP({ trainReds: 1, rejections: 1 }, TB), ONE);
  ok('C10. seed rejections 1, the analyst of the second red train -> counts rejections 0',
    x.r.status === 'done' && x.trace === 'pre>prog>test>review>analyst>prog>review' && x.r.counts.rejections === 0, J(x));

  // ---- D. the documents name the field ----
  const rule = (id) => (read('rules/multi-agent.md').match(new RegExp(`[^\\n]*<!-- role:${id} -->`)) || [''])[0];
  ok('D1. rule role:testerred: counted per task across runs, a relaunch passes the counts in prior', /prior/.test(rule('testerred')) && /testerReds/.test(rule('testerred')) && /earlier run/.test(rule('testerred')), rule('testerred'));
  x = await run({ pre: [PRE], prog: [PROG], test: [GREEN], review: [D] });
  ok('D1. RULE_LIST testerred reaches the prompts with the field prior', ['prog', 'test', 'review'].every((r) => /Red tester rounds are counted per task[^\n]*prior/.test(pOf(x, r))), pOf(x, 'prog'));
  ok('D2. rule role:mechanism: a pass of an earlier run is passed as prior.mechanism, not said in start',
    /prior(: \{mechanism: true\}|\.mechanism)/.test(rule('mechanism')) && !/says in `start`/.test(rule('mechanism')), rule('mechanism'));
  ok('D2. RULE_LIST mechanism names prior.mechanism', /prior\.mechanism/.test(pOf(x, 'prog')), pOf(x, 'prog'));
  const rc = flat('skills/role-chain/SKILL.md'), co = flat('skills/coordinator/SKILL.md');
  ok('D3. role-chain skill: a row `prior` with its keys', /\| `prior` \|/.test(rc) && ['testerReds', 'trainReds', 'analyst', 'mechanism'].every((k) => rc.includes(k)) && !/says in `start` when an earlier run/.test(rc), '');
  ok('D3. coordinator skill: a relaunch passes prior from the reports of the earlier run', /`prior`/.test(co) && /testerReds/.test(co) && !/say so in `start`/.test(co), '');
  const cl = read('CHANGELOG.md');
  ok('D4. CHANGELOG: 0.4.17 names prior', /## 0\.4\.17\b[\s\S]*?`prior`[\s\S]*?## 0\.4\.16\b/.test(cl), '');
  const release = '0.4.81';
  const versionBadge = read('README.md').match(/<a href="CHANGELOG\.md">\s*(<img\b[^>]*>)\s*<\/a>/i)?.[1] || '';
  ok(`D4. version ${release} in both manifests, the README badge and the latest changelog entry`,
    ['package.json', '.claude-plugin/plugin.json'].every(f => JSON.parse(read(f)).version === release) &&
    versionBadge.includes(` alt="Version ${release}"`) &&
    versionBadge.includes(` src="https://img.shields.io/badge/version-${release}-informational"`) &&
    /^## (\S+) - /m.exec(read('CHANGELOG.md'))?.[1] === release, versionBadge);
  ok('D5. rule role:testerred and both skills: copy the counts of the run results (counts), the field rejections',
    /`counts`/.test(rule('testerred')) && /rejections/.test(rule('testerred')) && /`counts`/.test(co) && /`counts`/.test(rc), rule('testerred'));
  const prow = (read('skills/role-chain/SKILL.md').match(/^\| `prior` \|.*$/m) || [''])[0];
  ok('D5. role-chain skill: the row `prior` says copy counts of the last result, and names rejections', /`counts`/.test(prow) && /rejections/.test(prow) && /never recount/.test(prow), prow);
  ok('D5. CHANGELOG 0.4.17 names counts and rejections', /## 0\.4\.17\b[\s\S]*?`counts`[\s\S]*?rejections[\s\S]*?## 0\.4\.16\b/.test(cl), '');
  ok('D6. rule role:mechanism and RULE_LIST: the pass is per task, not "inside the run" / "in the run"',
    !/inside the run|in the run\b/.test(rule('mechanism')) && !/pass inside the run|mechanism` in the run|in the run\b/.test((pOf(x, 'prog').match(/Mechanism: for a task[^\n]*/) || [''])[0]), rule('mechanism'));
  ok('D4. meta.whenToUse lists prior?', /prior\?/.test((SRC.match(/whenToUse: '([^\n]*)'/) || ['', ''])[1]), '');
  done();
})();
