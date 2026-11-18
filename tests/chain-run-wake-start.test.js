#!/usr/bin/env node
'use strict';
// guards:needs ps — real conductor process identities
// Real starts and conductor exits. Run outside the role sandbox: the process identity checks are unchanged.
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const { ok, done } = require('./lib');
const { install } = require('./fixtures/codex-home');
const W = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wake-start-')));
const ROOT = path.resolve(__dirname, '..'), CR = path.join(ROOT, 'scripts/chain-run.js');
const BIN = path.join(__dirname, 'fixtures/chain-run/bin');
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const read = (f) => { try { return JSON.parse(fs.readFileSync(f)); } catch { return null; } };
const put = (f, o) => fs.writeFileSync(f, JSON.stringify(o));
const until = (fn, attempts = 600) => { for (let i = 0; i < attempts; i++) { const x = fn(); if (x) return x; sleep(50); } return null; };
const alive = (pid) => {
  try { process.kill(pid, 0); return true; }
  catch (e) { if (e.code === 'ESRCH') return false; throw e; }
};
const groups = new Set(), runs = [];
const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
const repo = path.join(W, 'repo'); fs.mkdirSync(repo);
git('-C', repo, 'init', '-q'); fs.writeFileSync(path.join(repo, 'a'), 'a'); git('-C', repo, 'add', 'a'); git('-C', repo, 'commit', '-qm', 'base');
const head = git('-C', repo, 'rev-parse', 'HEAD').stdout.trim();
const home = path.join(W, 'coord'), roleHome = path.join(W, 'roles'); install(home); install(roleHome);
fs.writeFileSync(path.join(roleHome, 'fake-hooks.json'), JSON.stringify({ trust: 'trusted' }));
const queue = path.join(W, 'queue-bin'); fs.mkdirSync(queue);
fs.writeFileSync(path.join(queue, 'codex'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(W, 'queue.js')}" "$@"\n`, { mode: 0o755 });
const holdQueue = path.join(home, 'hang');
fs.writeFileSync(path.join(W, 'queue.js'), `
const fs = require('fs'), path = require('path');
const d = process.cwd(), h = process.env.CODEX_HOME;
const hold = path.join(h, 'hang');
const holding = fs.existsSync(hold);
if (holding) {
  const timer = setInterval(() => { if (!fs.existsSync(hold)) clearInterval(timer); }, 50);
}
fs.appendFileSync(path.join(h, 'calls'), JSON.stringify({ argv: process.argv.slice(2), d,
  pid: process.pid, holding, thread: process.env.CODEX_THREAD_ID, session: process.env.CODEX_SESSION_ID }) + '\\n');
`);
// Codex addresses answers by schema properties; Claude addresses them by role name.
const workflow = fs.readFileSync(path.join(ROOT, 'workflows/role-chain.js'), 'utf8');
const schemaKey = (name) => {
  const start = workflow.indexOf(`const ${name} = {`);
  let end = workflow.indexOf('{', start), depth = 0;
  for (; end < workflow.length; end++) { if (workflow[end] === '{') depth++; else if (workflow[end] === '}' && !--depth) break; }
  const schema = require('vm').runInNewContext('(' + workflow.slice(workflow.indexOf('{', start), end + 1) + ')');
  return 'gp:' + Object.keys(schema.properties).sort().join(',');
};
const probes = path.join(W, 'env-probes.jsonl'), preload = path.join(W, 'probe.js');
// Observe the actual environment supplied to each service factory; neither process identity nor service behavior changes.
fs.writeFileSync(preload, `const Module=require('module'),fs=require('fs'); const load=Module._load; Module._load=function(id,...rest){ const x=load.call(this,id,...rest); for(const key of ['openCommitService','openHeavyService']) if(x && typeof x[key]==='function' && !x[key].observed){ const orig=x[key]; const wrapped=function(o){fs.appendFileSync(${JSON.stringify(probes)},JSON.stringify({kind:key,thread:o.userEnv.CODEX_THREAD_ID,session:o.userEnv.CODEX_SESSION_ID})+String.fromCharCode(10)); return orig(o);};wrapped.observed=true;x[key]=wrapped;} return x; };`);
function observeConductor(cli) {
  if (process.argv[1] !== cli || process.argv[2] !== 'run') return;
  const fs = require('fs'), path = require('path');
  const runDir = process.argv[3];
  const runFile = path.join(runDir, 'run.json');
  const requestFile = path.join(runDir, 'request.json');
  const request = JSON.parse(fs.readFileSync(requestFile, 'utf8'));
  const claim = process.env.WAKE_TEST_REQUEST_PROTOCOL;
  if (claim) {
    // Exercise a launcher and conductor that claim different protocol versions.
    request.wakeProtocol = Number(claim);
    fs.writeFileSync(requestFile, JSON.stringify(request));
    const send = process.send;
    process.send = function (message, ...args) {
      if (message.type === 'ready') {
        const protocol = fs.existsSync(runFile) ? JSON.parse(fs.readFileSync(runFile, 'utf8')).wakeProtocol : null;
        fs.writeFileSync(path.join(runDir, 'protocol-at-ready.json'), JSON.stringify({ protocol }));
      }
      return send.call(this, message, ...args);
    };
  }
  const wake = require(path.join(path.dirname(cli), 'chain-wake.js'));
  const launch = wake.launch;
  wake.launch = function (dir, exitCode) {
    // The sender may run after finalization even if it was launched too early.
    const locks = request.args.tasks.filter(({ key }) =>
      fs.existsSync(path.join(path.dirname(dir), '.locks', `${key}.lock`))).map(({ key }) => key);
    fs.appendFileSync(path.join(dir, 'launch-observations.jsonl'), JSON.stringify({
      resultsExist: fs.existsSync(path.join(dir, 'results.json')), locks, exitCode,
    }) + '\n');
    return launch(dir, exitCode);
  };
}
fs.appendFileSync(preload, `\n(${observeConductor.toString()})(${JSON.stringify(CR)});\n`);
const cfg = path.join(W, 'config.json');
put(cfg, { repoDir: repo, worktreeRoot: path.join(W, 'wt'), sharedDir: path.join(W, 'shared'), guardCommand: 'true {wt}', testerWritable: ['(^|/)tests/'], conductorFullRun: false, commitAuthor: { name: 'test', email: 'test@example.com' } });
const env = { ...process.env, PATH: `${queue}:${BIN}:${process.env.PATH}`, CODEX_HOME: home, CODEX_THREAD_ID: 'coord-thread', CODEX_SESSION_ID: 'coord-session', NODE_OPTIONS: `--require=${preload}`, TMPDIR: path.join(W, 'tmp') }; fs.mkdirSync(env.TMPDIR);
const cr = (args, e = env) => spawnSync(process.execPath, [CR, ...args], { env: e, encoding: 'utf8', timeout: 120000 });
const calls = () => { try { return fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; } };
let seq = 0;
function start({ wake = true, slow = false, host = 'claude', stopped = false, delay = 60, requestProtocol = '' } = {}) {
  const key = `task-${++seq}`, wt = path.join(W, 'wt', key), fd = path.join(W, key);
  git('-C', repo, 'worktree', 'add', '-q', '-b', key, wt, head); fs.mkdirSync(fd);
  const prog = { status: 'ready', changedFiles: [], commits: [], head, mutations: '', fullRun: '', questions: [], summary: '' };
  const answers = { default: { 'gp:blockingQuestions,ok,problems': { ok: !stopped, problems: stopped ? ['deliberate stop'] : [], blockingQuestions: [] } }, programmer: [slow ? { $sleep: delay, then: prog } : prog], tester: [{ verdict: 'green', head, summary: '' }], reviewer: [{ verdict: 'done', docsOnly: false, summary: '' }] };
  if (host === 'codex') for (const [role, schema] of [['programmer', 'PROG_SCHEMA'], ['tester', 'TEST_SCHEMA'], ['reviewer', 'REVIEW_SCHEMA']]) answers[schemaKey(schema)] = answers[role];
  put(path.join(fd, 'answers.json'), answers);
  const tf = path.join(W, `${key}.json`); put(tf, [{ key, title: 'PRIVATE OWNER TEXT', wt, branch: key, kind: 'tail', noAnalysis: 'test', accept: 'test' }]);
  const p = cr(['start', '--host', host, '--tasks', tf, '--config', cfg, ...(host === 'codex' ? ['--bin', path.join(BIN, 'codex'), '--codex-home', roleHome] : []), ...(wake ? ['--wake'] : [])], { ...env, FAKE_CLI_DIR: fd, WAKE_TEST_REQUEST_PROTOCOL: String(requestProtocol) });
  let j; try { j = JSON.parse(p.stdout); } catch {}
  ok(`A1 start ${key} ready`, p.status === 0 && j && j.pid, p.stdout + p.stderr);
  if (!j) throw Error('start failed'); groups.add(j.pid); runs.push(j.runDir);
  return { ...j, fd, key };
}
try {
  for (const host of ['claude', 'codex']) {
    const requestProtocol = 99;
    const s = start({ wake: false, host, requestProtocol });
    const claim = read(path.join(s.runDir, 'request.json'))?.wakeProtocol;
    const protocol = read(path.join(s.runDir, 'protocol-at-ready.json'))?.protocol;
    ok(`W1/W5 ${host} publishes its own capability before ready without flag`,
      claim === requestProtocol && protocol === 1, `request: ${claim}, at ready: ${protocol}`);
    ok('G1 env alone never creates a target', s.wake === null && !fs.existsSync(path.join(s.runDir, 'wake-target.json')));
    const finished = cr(['status', s.runDir, '--wait', '120']);
    ok('G1 unrequested run completes successfully', finished.status === 0 && JSON.parse(finished.stdout).exitCode === 0, finished.stdout + finished.stderr);
    if (finished.status !== 0 || JSON.parse(finished.stdout).exitCode !== 0) throw Error(`fixture ${host} run failed before environment observations: ${finished.stdout}${finished.stderr}`);
    if (host === 'codex') {
      const events = fs.readFileSync(probes, 'utf8').trim().split('\n').map(JSON.parse);
      for (const kind of ['openCommitService', 'openHeavyService']) ok(`E1 ${kind} receives stripped userEnv`, events.some((e) => e.kind === kind) && events.filter((e) => e.kind === kind).every((e) => !e.thread && !e.session));
      const trace = fs.readFileSync(path.join(s.fd, 'trace.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter((x) => x.ev === 'start');
      ok('E1 Codex role inherits no coordinator identity', trace.length && trace.every((e) => !e.coordinatorThread && !e.coordinatorSession));
    }
    ok('G1 nested unrequested run never queues', !fs.existsSync(path.join(s.runDir, 'wake.json')));
  }
  let s = start();
  ok('A1 start target and response', s.wake && s.wake.thread === 'coord-thread' && read(path.join(s.runDir, 'wake-target.json')).codexHome === home);
  let p = cr(['status', s.runDir, '--wait', '120']);
  let w = until(() => { const x = read(path.join(s.runDir, 'wake.json')); return x && x.rc !== undefined && x; });
  const observationsFile = path.join(s.runDir, 'launch-observations.jsonl');
  const launches = fs.existsSync(observationsFile) ? fs.readFileSync(observationsFile, 'utf8').trim().split('\n').map(JSON.parse) : [];
  const [atLaunch] = launches;
  ok('B1 complete conductor queues once after results and lock release',
    p.status === 0 && JSON.parse(p.stdout).exitCode === 0 && w?.rc === 0
      && s.tasks[s.key] === 'held' && calls().filter((x) => x.d === s.runDir).length === 1
      && launches.length === 1 && atLaunch.resultsExist && atLaunch.locks.length === 0,
    JSON.stringify(launches));
  // All descendant paths inherit the conductor environment, including service/wait/full-run commands.
  const traces = fs.readFileSync(path.join(s.fd, 'trace.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter((x) => x.ev === 'start');
  ok('E1 Claude roles do not receive coordinator identifiers', traces.length && traces.every((x) => !x.coordinatorThread && !x.coordinatorSession));
  s = start({ slow: true });
  p = cr(['status', s.runDir, '--wake'], { ...env, CODEX_THREAD_ID: 'new-thread' });
  ok('A3 new session replaces live target', p.status === 3 && read(path.join(s.runDir, 'wake-target.json')).thread === 'new-thread');
  cr(['stop', s.runDir]); p = cr(['status', s.runDir, '--wait', '120']);
  w = until(() => { const x = read(path.join(s.runDir, 'wake.json')); return x && x.rc !== undefined && x; });
  ok('B3 stop retains exit 143 and queues new target', p.status === 0 && JSON.parse(p.stdout).exitCode === 143 && w && w.thread === 'new-thread' && calls().at(-1).argv[4].includes('exit 143'));
  s = start({ stopped: true }); p = cr(['status', s.runDir, '--wait', '120']);
  w = until(() => { const x = read(path.join(s.runDir, 'wake.json')); return x && x.rc !== undefined && x; });
  ok('B2 stopped task queues exit 3', p.status === 0 && JSON.parse(p.stdout).exitCode === 3 && w && w.rc === 0 && calls().at(-1).argv[4].includes('exit 3'));
  s = start({ slow: true, delay: 2 });
  const reached = until(() => { try { return fs.readFileSync(path.join(s.fd, 'trace.jsonl'), 'utf8').includes('"key":"programmer"'); } catch { return false; } });
  ok('B4 role reached before result write failure', reached);
  fs.mkdirSync(path.join(s.runDir, 'results.json'));
  w = until(() => { const x = read(path.join(s.runDir, 'wake.json')); return x && x.rc !== undefined && x; });
  p = cr(['status', s.runDir]);
  ok('B4 failed result write still queues missing-results exit 4', p.status === 4 && w && w.rc === 0 && calls().at(-1).argv[4].includes('results.json missing, exit 4'));
  fs.writeFileSync(holdQueue, '');
  try {
    s = start(); p = cr(['status', s.runDir, '--wait', '120']);
    const queued = until(() => calls().find((x) => x.d === s.runDir && x.holding));
    const conductorExited = queued && until(() => !alive(s.pid), 100);
    w = read(path.join(s.runDir, 'wake.json'));
    const queueStillHeld = queued && w?.queuePid === queued.pid && w.rc === undefined
      && fs.existsSync(holdQueue) && alive(queued.pid);
    ok('B7 conductor PID exits while queue PID is held',
      p.status === 0 && JSON.parse(p.stdout).exitCode === 0 && conductorExited && queueStillHeld,
      JSON.stringify({ conductorPid: s.pid, conductorExited: Boolean(conductorExited),
        queuePid: queued?.pid, queueStillHeld: Boolean(queueStillHeld) }));
  } finally {
    fs.unlinkSync(holdQueue);
  }
  until(() => read(path.join(s.runDir, 'wake.json'))?.rc !== undefined);
  s = start({ slow: true }); process.kill(s.pid, 'SIGKILL');
  until(() => cr(['status', s.runDir]).status === 4);
  p = cr(['status', s.runDir]);
  ok('B5 SIGKILL retains known gap without queue', p.status === 4 && !fs.existsSync(path.join(s.runDir, 'wake.json')));
} catch (e) { ok('guard completes without exception', false, e.stack); } finally {
  for (const dir of runs) { const w = read(path.join(dir, 'wake.json')); if (w && w.rc === undefined) for (const pid of [w.queuePid, w.pid]) if (pid) { try { process.kill(pid, 'SIGKILL'); } catch {} } }
  for (const pid of groups) { try { process.kill(-pid, 'SIGKILL'); } catch {} }
  fs.rmSync(W, { recursive: true, force: true }); done();
}
