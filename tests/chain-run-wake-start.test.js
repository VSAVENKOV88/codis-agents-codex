#!/usr/bin/env node
'use strict';
// guards:needs ps — real conductor process identities
// Real starts and conductor exits. Run outside the role sandbox: the process identity checks are unchanged.
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const { isDeepStrictEqual } = require('util');
const { ok, done } = require('./lib');
const { install } = require('./fixtures/codex-home');
const W = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wake-start-')));
const ROOT = path.resolve(__dirname, '..'), CR = path.join(ROOT, 'scripts/chain-run.js');
const BIN = path.join(__dirname, 'fixtures/chain-run/bin');
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const read = (f) => { try { return JSON.parse(fs.readFileSync(f)); } catch { return null; } };
const put = (f, o) => fs.writeFileSync(f, JSON.stringify(o));
const lines = (f) => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map(JSON.parse) : [];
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
  if (process.argv[1] !== cli) return;
  const fs = require('fs'), path = require('path');
  const cp = require('child_process');
  const spawn = cp.spawn;
  const failure = process.env.WAKE_TEST_FAILURE;
  if (process.argv[2] === 'start' && failure) {
    cp.spawn = function (bin, args, ...options) {
      const child = spawn.call(this, bin, args, ...options);
      if (bin === process.execPath && args[0] === cli && args[1] === 'run') {
        // Keep the launcher as the parent so the test can collect the conductor's OS exit status.
        child.unref = () => child;
        const exit = process.exit;
        process.exit = (code) => { if (code !== 0) exit(code); };
        child.on('exit', (code, signal) =>
          fs.writeFileSync(path.join(args[2], 'conductor-exit.json'), JSON.stringify({ code, signal })));
      }
      return child;
    };
    return;
  }
  if (process.argv[2] !== 'run') return;
  const runDir = process.argv[3];
  const runFile = path.join(runDir, 'run.json');
  const requestFile = path.join(runDir, 'request.json');
  const request = JSON.parse(fs.readFileSync(requestFile, 'utf8'));
  const claim = process.env.WAKE_TEST_REQUEST_PROTOCOL;
  if (claim) {
    // Exercise a launcher and conductor that claim different protocol versions.
    request.wakeProtocol = Number(claim);
    fs.writeFileSync(requestFile, JSON.stringify(request));
  }
  if (claim || failure === 'write') {
    const send = process.send;
    process.send = function (message, ...args) {
      if (message.type === 'ready') {
        const protocol = fs.existsSync(runFile) ? JSON.parse(fs.readFileSync(runFile, 'utf8')).wakeProtocol : null;
        fs.writeFileSync(path.join(runDir, 'protocol-at-ready.json'), JSON.stringify({ protocol }));
        if (failure === 'write') fs.mkdirSync(path.join(runDir, 'results.json'));
      }
      return send.call(this, message, ...args);
    };
  }
  if (failure === 'workflow') {
    const workflowFile = path.resolve(path.dirname(cli), '../workflows/role-chain.js');
    const read = fs.readFileSync;
    fs.readFileSync = function (file, ...options) {
      if (file === workflowFile) return 'throw new Error("wake fixture workflow exception");\n' + read.call(this, file, ...options);
      return read.call(this, file, ...options);
    };
  }
  cp.spawn = function (bin, args, ...options) {
    if (bin === process.execPath && args[0] === cli && args[1] === 'wake' && args[2] === runDir) {
      fs.appendFileSync(path.join(runDir, 'sender-spawns.jsonl'), JSON.stringify({ args }) + '\n');
    }
    return spawn.call(this, bin, args, ...options);
  };
  const wake = require(path.join(path.dirname(cli), 'chain-wake.js'));
  const launch = wake.launch;
  wake.launch = function (dir, exitCode, task) {
    // The sender may run after finalization even if it was launched too early.
    const locks = request.args.tasks.filter(({ key }) =>
      fs.existsSync(path.join(path.dirname(dir), '.locks', `${key}.lock`))).map(({ key }) => key);
    fs.appendFileSync(path.join(dir, 'launch-observations.jsonl'), JSON.stringify({
      resultsExist: fs.existsSync(path.join(dir, 'results.json')), locks, exitCode,
    }) + '\n');
    return launch(dir, exitCode, task);
  };
}
fs.appendFileSync(preload, `\n(${observeConductor.toString()})(${JSON.stringify(CR)});\n`);

// Keep real sender and observer processes while shortening only their polling interval.
function accelerateWake(cli, wake) {
  const mode = process.argv[2];
  if (!((process.argv[1] === cli && mode === 'wake') || (process.argv[1] === wake && mode === 'observe'))) return;
  const timeout = global.setTimeout;
  global.setTimeout = (fn, ms, ...args) => timeout(fn, ms === 2000 ? 1 : ms, ...args);
}
fs.appendFileSync(preload, `\n(${accelerateWake.toString()})(${JSON.stringify(CR)}, ${JSON.stringify(path.join(ROOT, 'scripts/chain-wake.js'))});\n`);

function holdFakeRole(claude, codex) {
  const invoked = process.argv[1];
  const mode = process.argv[2];
  const isRole = (invoked === claude && mode === '-p') || (invoked === codex && mode === 'exec');
  const dir = process.env.FAKE_CLI_DIR;
  if (!isRole || !dir) return;
  const fs = require('fs'), path = require('path');
  const gateFile = path.join(dir, 'role-gate.json');
  const readyFile = path.join(dir, 'role-held.json');
  if (!fs.existsSync(gateFile) || fs.existsSync(readyFile)) return;
  const { nested } = JSON.parse(fs.readFileSync(gateFile, 'utf8'));
  const held = { pid: process.pid, mode };
  if (nested) {
    const { spawnSync } = require('child_process');
    const p = spawnSync(process.execPath, nested.argv, {
      env: { ...process.env, FAKE_CLI_DIR: nested.dir }, encoding: 'utf8', timeout: 30000,
    });
    Object.assign(held, { childStatus: p.status, child: p.stdout, stderr: p.stderr,
      thread: process.env.CODEX_THREAD_ID, session: process.env.CODEX_SESSION_ID });
  }
  fs.writeFileSync(readyFile + '.tmp', JSON.stringify(held));
  fs.renameSync(readyFile + '.tmp', readyFile);
  const release = path.join(dir, 'role-release');
  const deadline = Date.now() + 60000;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  while (!fs.existsSync(release)) {
    if (Date.now() >= deadline) throw Error('fixture role was never released');
    Atomics.wait(sleeper, 0, 0, 50);
  }
}
const claude = path.join(BIN, 'claude');
const codex = path.join(BIN, '../codex-fake.js');
fs.appendFileSync(preload, `\n(${holdFakeRole.toString()})(${JSON.stringify(claude)}, ${JSON.stringify(codex)});\n`);
const cfg = path.join(W, 'config.json');
put(cfg, { repoDir: repo, worktreeRoot: path.join(W, 'wt'), sharedDir: path.join(W, 'shared'), guardCommand: 'true {wt}', testerWritable: ['(^|/)tests/'], conductorFullRun: false, commitAuthor: { name: 'test', email: 'test@example.com' } });
const env = { ...process.env, PATH: `${queue}:${BIN}:${process.env.PATH}`, CODEX_HOME: home, CODEX_THREAD_ID: 'coord-thread', CODEX_SESSION_ID: 'coord-session', NODE_OPTIONS: `--require=${preload}`, TMPDIR: path.join(W, 'tmp') }; fs.mkdirSync(env.TMPDIR);
const systemBin = path.join(W, 'system-bin'); fs.mkdirSync(systemBin);
fs.symlinkSync(process.execPath, path.join(systemBin, 'node'));
const withoutCodex = [systemBin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter);
const cr = (args, e = env) => spawnSync(process.execPath, [CR, ...args], { env: e, encoding: 'utf8', timeout: 120000 });
const calls = () => lines(path.join(home, 'calls'));
let seq = 0;
function prepare({ wake = true, slow = false, host = 'claude', stopped = false, delay = 60,
  requestProtocol = '', thread = env.CODEX_THREAD_ID, searchPath = env.PATH, gate, failure = '' } = {}) {
  const key = `task-${++seq}`, wt = path.join(W, 'wt', key), fd = path.join(W, key);
  git('-C', repo, 'worktree', 'add', '-q', '-b', key, wt, head); fs.mkdirSync(fd);
  const prog = { status: 'ready', changedFiles: [], commits: [], head, mutations: '', fullRun: '', questions: [], summary: '' };
  const answers = { default: { 'gp:blockingQuestions,ok,problems': { ok: !stopped, problems: stopped ? ['deliberate stop'] : [], blockingQuestions: [] } }, programmer: [slow ? { $sleep: delay, then: prog } : prog], tester: [{ verdict: 'green', head, summary: '' }], reviewer: [{ verdict: 'done', docsOnly: false, summary: '' }] };
  if (host === 'codex') for (const [role, schema] of [['programmer', 'PROG_SCHEMA'], ['tester', 'TEST_SCHEMA'], ['reviewer', 'REVIEW_SCHEMA']]) answers[schemaKey(schema)] = answers[role];
  put(path.join(fd, 'answers.json'), answers);
  if (gate) put(path.join(fd, 'role-gate.json'), gate);
  const tf = path.join(W, `${key}.json`); put(tf, [{ key, title: 'PRIVATE OWNER TEXT', wt, branch: key, kind: 'tail', noAnalysis: 'test', accept: 'test' }]);
  const args = ['start', '--host', host, '--tasks', tf, '--config', cfg,
    '--bin', path.join(BIN, host), ...(host === 'codex' ? ['--codex-home', roleHome] : []), ...(wake ? ['--wake'] : [])];
  return { key, fd, host, args, env: { ...env, PATH: searchPath, CODEX_THREAD_ID: thread,
    FAKE_CLI_DIR: fd, WAKE_TEST_REQUEST_PROTOCOL: String(requestProtocol), WAKE_TEST_FAILURE: failure } };
}
function started({ key, fd, host }, p) {
  let j; try { j = JSON.parse(p.stdout); } catch {}
  ok(`A1 start ${key} ready`, p.status === 0 && j && j.pid, p.stdout + p.stderr);
  if (!j) throw Error('start failed'); groups.add(j.pid); runs.push(j.runDir);
  return { ...j, fd, key, host };
}
function start(options) {
  const spec = prepare(options);
  return started(spec, cr(spec.args, spec.env));
}
const targetFile = (s) => path.join(s.runDir, 'wake-target.json');
const runRecord = (s) => fs.readFileSync(path.join(s.runDir, 'run.json'), 'utf8');
const senderSpawns = (s) => lines(path.join(s.runDir, 'sender-spawns.jsonl'));
const launchesOf = (s) => lines(path.join(s.runDir, 'launch-observations.jsonl'));
const queueCalls = (s) => calls().filter((call) => call.d === s.runDir);
const release = (s) => fs.writeFileSync(path.join(s.fd, 'role-release'), '');
function awaitHeld(s) {
  const held = until(() => read(path.join(s.fd, 'role-held.json')));
  if (!held) throw Error(`fixture role never reached hold: ${s.host} ${s.runDir}`);
  groups.add(held.pid);
  return held;
}
function response(s, args = [], e = env) {
  const p = cr(['status', s.runDir, ...args], e);
  return { rc: p.status, body: JSON.parse(p.stdout) };
}
const finished = (s) => response(s, ['--wait', '120']);
const delivered = (s) => until(() => {
  const wake = read(path.join(s.runDir, 'wake.json'));
  return wake?.rc !== undefined && wake;
});
const queuedTo = (s, thread, message) => {
  const entries = queueCalls(s);
  return entries.length === 1 && entries[0].argv.slice(0, 4).join(' ') === `queue --thread ${thread} --message`
    && entries[0].argv[4].includes(`run ${s.runId} ended (${message})`)
    && entries[0].argv[4].endsWith(`status ${s.runId}` + (read(path.join(s.runDir, 'request.json')).host === 'codex' ? ' --config ' + cfg : ''));
};
const recordMatches = (s, record) => {
  const r = JSON.parse(record);
  return r.runId === s.runId && r.runDir === s.runDir && r.pid === s.pid && r.host === s.host
    && r.wakeProtocol === 1 && read(path.join(s.runDir, 'protocol-at-ready.json'))?.protocol === 1;
};
function verifyIsolation(cell, selected, neighbor, held, expectedThread, neighborThread) {
  const label = `${cell} ${selected.host} selected / ${neighbor.host} neighbor`;
  const selectedRecord = runRecord(selected), neighborRecord = runRecord(neighbor);
  const neighborTarget = fs.readFileSync(targetFile(neighbor), 'utf8');
  const running = [selected, neighbor].map((s) => response(s));
  ok(`${label}: both runs and their held roles are live before attach`,
    selected.runId !== neighbor.runId && selected.runDir !== neighbor.runDir
      && path.dirname(selected.runDir) === path.dirname(neighbor.runDir)
      && recordMatches(selected, selectedRecord) && recordMatches(neighbor, neighborRecord)
      && running.every(({ rc, body }, i) => rc === 3 && body.state === 'running' && body.runId === [selected, neighbor][i].runId)
      && [selected.pid, neighbor.pid, ...held.map((role) => role.pid)].every(alive)
      && JSON.parse(neighborTarget).thread === neighborThread
      && (cell === 'W5.2'
        ? selected.wake === null && !fs.existsSync(targetFile(selected))
        : selected.wake?.thread === `${cell}-selected` && read(targetFile(selected))?.thread === selected.wake.thread));
  const attached = response(selected, ['--wake'], { ...env, CODEX_THREAD_ID: expectedThread });
  ok(`${label}: status changes only the selected target`,
    attached.rc === 3 && attached.body.state === 'running' && attached.body.runId === selected.runId
      && attached.body.wake?.thread === expectedThread && read(targetFile(selected))?.thread === expectedThread
      && fs.readFileSync(targetFile(neighbor), 'utf8') === neighborTarget
      && runRecord(selected) === selectedRecord && runRecord(neighbor) === neighborRecord
      && queueCalls(selected).length === 0 && queueCalls(neighbor).length === 0
      && senderSpawns(selected).length === 0 && senderSpawns(neighbor).length === 0,
    JSON.stringify(attached));
  release(selected);
  release(neighbor);
  for (const [s, thread] of [[selected, expectedThread], [neighbor, neighborThread]]) {
    const result = finished(s);
    const wake = fs.existsSync(targetFile(s)) && delivered(s);
    ok(`${label}: ${s.host} delivers once for its own run and target`,
      result.rc === 0 && result.body.runId === s.runId && result.body.exitCode === 0
        && wake?.rc === 0 && wake.thread === thread && queuedTo(s, thread, 'finished, exit 0'));
  }
}
try {
  for (const host of ['claude', 'codex']) {
    const requestProtocol = 99;
    const s = start({ wake: false, host, requestProtocol });
    const claim = read(path.join(s.runDir, 'request.json'))?.wakeProtocol;
    const protocol = read(path.join(s.runDir, 'protocol-at-ready.json'))?.protocol;
    ok(`W1/W5 ${host} publishes its own capability before ready without flag`,
      claim === requestProtocol && protocol === 1 && recordMatches(s, runRecord(s)),
      `request: ${claim}, at ready: ${protocol}`);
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
    ok('G1 unrequested run never queues', !fs.existsSync(path.join(s.runDir, 'wake.json')));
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
      && launches.length === 1 && atLaunch.resultsExist && atLaunch.locks.length === 0
      && senderSpawns(s).length === 1,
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
  s = start({ failure: 'write' });
  w = delivered(s);
  const missing = response(s);
  ok('B4.1 failed result write exits 4, queues missing results and leaves status dead',
    !read(path.join(s.runDir, 'results.json')) && /results.json could not be written/.test(fs.readFileSync(path.join(s.runDir, 'log.txt'), 'utf8'))
      && isDeepStrictEqual(read(path.join(s.runDir, 'conductor-exit.json')), { code: 4, signal: null })
      && missing.rc === 4 && missing.body.state === 'dead' && missing.body.runId === s.runId
      && w?.rc === 0 && queuedTo(s, 'coord-thread', 'results.json missing, exit 4'), JSON.stringify(missing));
  s = start({ failure: 'workflow' });
  w = delivered(s);
  const exceptional = response(s);
  const published = read(path.join(s.runDir, 'results.json'));
  const stopped = published?.results?.[0];
  ok('B4.2 workflow exception exits 4, publishes stopped and queues finished after unlocking',
    isDeepStrictEqual(read(path.join(s.runDir, 'conductor-exit.json')), { code: 4, signal: null })
      && published?.runId === s.runId && published.exitCode === 4 && published.results.length === 1
      && stopped.task === s.key && stopped.status === 'stopped'
      && stopped.why === 'the chain script threw: wake fixture workflow exception'
      && exceptional.rc === 0 && exceptional.body.state === 'finished' && exceptional.body.exitCode === 4
      && exceptional.body.runId === s.runId && isDeepStrictEqual(exceptional.body.results, published.results)
      && isDeepStrictEqual(launchesOf(s), [{ resultsExist: true, locks: [], exitCode: 4 }])
      && w?.rc === 0 && queuedTo(s, 'coord-thread', 'finished, exit 4'), JSON.stringify({ exceptional, published }));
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
  const first = prepare({ host: 'codex', gate: {}, wake: false });
  const active = started(first, cr(first.args, first.env));
  awaitHeld(active);
  const second = prepare({ host: 'codex', gate: {} });
  const tasksFile = spec => spec.args[spec.args.indexOf('--tasks') + 1];
  put(tasksFile(second), [...read(tasksFile(first)), ...read(tasksFile(second))]);
  const mixed = started(second, cr(second.args, second.env));
  awaitHeld(mixed);
  const earlyNotice = until(() => queueCalls(mixed)[0]);
  const wrongChat = cr(['status', mixed.runDir, '--watch', '5'], { ...env, CODEX_THREAD_ID: 'wrong' });
  ok('Foreign watch cannot claim the subscribed thread', wrongChat.status === 64 && !read(path.join(mixed.runDir, 'watch.json')));
  const interim = response(mixed, ['--watch', '20']);
  ok('Watch returns pending stop before timeout', interim.body.waited < 20 &&
    read(path.join(mixed.runDir, 'watch.json'))?.thread === env.CODEX_THREAD_ID);
  ok('Codex refusal reaches coordinator while peer is running', interim.rc === 3 &&
    interim.body.coordinator?.length === 1 && interim.body.coordinator[0].task === first.key &&
    earlyNotice?.argv[4].includes('Coordinator:') && !read(path.join(mixed.runDir, 'wake.json')));
  release(mixed);
  const final = response(mixed, ['--wait', '120']);
  ok('Early notice preserves final delivery and stop identity', delivered(mixed)?.rc === 0 &&
    queueCalls(mixed).length === 2 && final.body.coordinator?.[0].token === interim.body.coordinator?.[0].token);
  release(active);
  finished(active);
  s = start({ host: 'codex', slow: true });
  process.kill(s.pid, 'SIGKILL');
  const crash = delivered(s);
  const afterCrash = response(s);
  ok('Codex SIGKILL reaches the coordinator once and is recoverable without results', crash?.rc === 0 &&
    afterCrash.rc === 4 && afterCrash.body.coordinator?.[0]?.stage === 'analysis' &&
    queuedTo(s, 'coord-thread', 'results.json missing, exit 4'));
  for (const host of ['claude', 'codex']) {
    const other = host === 'claude' ? 'codex' : 'claude';
    const nestedSpec = prepare({ host, wake: false, gate: {} });
    const outer = start({ host: other, thread: 'outer-thread', requestProtocol: 99,
      gate: { nested: { argv: [CR, ...nestedSpec.args], dir: nestedSpec.fd } } });
    const outerRole = awaitHeld(outer);
    const inner = started(nestedSpec, { status: outerRole.childStatus, stdout: outerRole.child, stderr: outerRole.stderr });
    const innerRole = awaitHeld(inner);
    ok(`W5.2 ${other} role starts inner ${host} without coordinator identifiers`,
      outerRole.mode === (other === 'claude' ? '-p' : 'exec') && !outerRole.thread && !outerRole.session);
    verifyIsolation('W5.2', inner, outer, [innerRole, outerRole], 'inner-new-thread', 'outer-thread');

    const selected = start({ host, thread: 'W5.3-selected', requestProtocol: 99, gate: {} });
    const neighbor = start({ host: other, thread: 'W5.3-neighbor', requestProtocol: 99, gate: {} });
    verifyIsolation('W5.3', selected, neighbor, [awaitHeld(selected), awaitHeld(neighbor)], 'selected-new-thread', 'W5.3-neighbor');

    s = start({ host, searchPath: withoutCodex });
    const result = finished(s);
    ok(`A7.1 ${host} starts and finishes with a Codex PATH diagnostic and no delivery`,
      s.runId && s.pid > 0 && /codex not found in PATH/.test(s.wake?.error)
        && result.rc === 0 && result.body.runId === s.runId && result.body.exitCode === 0
        && until(() => !alive(s.pid)) && senderSpawns(s).length === 0
        && result.body.results[0].status === 'done' && !fs.existsSync(targetFile(s))
        && !fs.existsSync(path.join(s.runDir, 'wake.json')) && queueCalls(s).length === 0,
      JSON.stringify({ wake: s.wake, result }));

    for (const thread of [env.CODEX_THREAD_ID, '']) {
      s = start({ host, thread, wake: false });
      const result = finished(s);
      const finalized = until(() => !alive(s.pid));
      ok(`B8.${thread ? 1 : 2} ${host} finalizes without spawning a sender`,
        s.wake === null && result.rc === 0 && result.body.runId === s.runId && result.body.exitCode === 0
          && finalized && !fs.existsSync(targetFile(s)) && senderSpawns(s).length === 0
          && !fs.existsSync(path.join(s.runDir, 'wake.json')) && queueCalls(s).length === 0,
        JSON.stringify({ runId: s.runId, spawns: senderSpawns(s), finalized }));
    }
  }
} catch (e) { ok('guard completes without exception', false, e.stack); } finally {
  for (const dir of runs) { const w = read(path.join(dir, 'wake.json')); if (w && w.rc === undefined) for (const pid of [w.queuePid, w.pid]) if (pid) { try { process.kill(pid, 'SIGKILL'); } catch {} } }
  for (const pid of groups) { try { process.kill(-pid, 'SIGKILL'); } catch {} }
  fs.rmSync(W, { recursive: true, force: true }); done();
}
