#!/usr/bin/env node
'use strict';
// `train.js watch --detach` starts the coordinator's background wait as a process of its own session with its output in
// a log, records it in <sharedDir>/train/watches/<pid>.json {pid, procStart, log, at}, prints one JSON line {pid, log}
// and exits 0 at once. The coordinator on Codex runs in a sandbox that cannot see a process outside it (kill -0 and ps
// answer "Operation not permitted"), so train.js status, run under its own rule, tells it what became of the watch.
//   D1 exit 0 at once with {pid, log}; the log lies under <sharedDir>/train/logs/
//   D2 the pid is alive after the starter has exited, in a session and process group of its own (pid = pgid = sid)
//   D3 the pid runs `train.js watch` with the other arguments (--poll) and without --detach; status answers while it runs
//   D5 status names the live detached watch and its log
//   D6 a second --detach while it lives returns that watch ({pid, log, running: true}) and starts no other
//   D4 the watch's output goes to the log: on a new verdict without an addressee it writes {orphans} there and exits
//   D7 status names the ended watch with its event
//   D8 a detached watch killed without an event (SIGKILL) is named "gone without an event"; a new --detach starts a new
//      watch and drops the records of the watches that are no longer alive
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { ok, done } = require('./lib');

const ROOT = path.join(__dirname, '..');
const TRAIN = path.join(ROOT, 'scripts', 'train.js');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const ps = (pid, f) => (spawnSync('ps', ['-o', `${f}=`, '-p', String(pid)], { encoding: 'utf8', env: Object.assign({}, process.env, { LC_ALL: 'C' }) }).stdout || '').trim();
const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
if (!process.argv.includes('--wake-only')) legacy();

function legacy() {
  const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'watch-detach-')));
  const main = path.join(T, 'main'), shared = path.join(T, 'shared');
  fs.mkdirSync(main, { recursive: true });
  fs.mkdirSync(shared, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main', main]);
  spawnSync('git', ['-C', main, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  const cfgFile = path.join(T, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ repoDir: main, worktreeRoot: path.join(T, 'wts'), sharedDir: shared, protectedBranches: ['main'],
    guardCommand: 'cd {wt} && true', worktreeSetup: { scan: [], skip: [], link: [] }, slots: { lockDir: path.join(T, 'slots'), legacyLock: path.join(T, 'guards.lock') } }));
  const env = Object.assign({}, process.env, { CODIS_AGENTS_CONFIG: cfgFile, CODIS_TRAIN_POLL: '0.2' });
  const tr = (...a) => spawnSync(process.execPath, [TRAIN, ...a], { cwd: T, encoding: 'utf8', env, timeout: 30000 });
  let pid = 0;
  try {
    const t0 = Date.now();
    const r = tr('watch', '--detach', '--poll', '0.2');
    let j = null;
    try { j = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* none */ }
    ok('D1 watch --detach exits 0 at once with one JSON line {pid, log}', r.status === 0 && j && Number.isInteger(j.pid) && j.pid > 1 && typeof j.log === 'string' && Date.now() - t0 < 15000,
      `${r.status} ${r.stdout} ${r.stderr}`);
    pid = j && j.pid;
    ok('D1 the log lies under <sharedDir>/train/logs/ and exists', !!j && path.dirname(j.log) === path.join(shared, 'train', 'logs') && fs.existsSync(j.log), j && j.log);
    ok('D2 the watch is alive after the starter has exited', !!pid && alive(pid), String(pid));
    ok('D2 its own session and process group (pgid = pid)', !!pid && ps(pid, 'pgid') === String(pid), `pgid ${pid && ps(pid, 'pgid')}`);
    const args = pid ? ps(pid, 'args') : '';
    ok('D3 the detached process runs train.js watch --poll 0.2 without --detach', /train\.js watch --poll 0\.2$/.test(args) && !/--detach/.test(args), args);
    const st = tr('status');
    ok('D3 status answers while the detached watch runs', st.status === 0 && /^halt: none/m.test(st.stdout), st.stdout);
    const st5 = tr('status');
    ok('D5 status names the live detached watch and its log', new RegExp(`^detached watch pid ${pid} alive, log ${j && j.log}$`, 'm').test(st5.stdout), st5.stdout);
    const r6 = tr('watch', '--detach', '--poll', '0.2');
    let j6 = null;
    try { j6 = JSON.parse(r6.stdout.trim().split('\n').pop()); } catch { /* none */ }
    ok('D6 a second --detach while it lives returns that watch and starts no other', r6.status === 0 && j6 && j6.pid === pid && j6.running === true && j && j6.log === j.log
      && ls(path.join(shared, 'train', 'watches')).length === 1, `${r6.status} ${r6.stdout} ${r6.stderr}`);
    if (j6 && j6.pid && j6.pid !== pid) { try { process.kill(j6.pid, 'SIGKILL'); } catch { /* gone */ } }
    // D4: a verdict without an addressee that comes after the start ends the watch, its JSON in the log
    const res = path.join(shared, 'train', 'result'), wd = path.join(shared, 'train', 'waiters');
    fs.mkdirSync(res, { recursive: true }); fs.mkdirSync(wd, { recursive: true });
    const head = 'a'.repeat(40);
    fs.writeFileSync(path.join(res, `k1-${head}.json`), JSON.stringify({ verdict: 'red', task: 'k1', branch: 'b-k1', head, base: 'arc', train: 't1' }));
    fs.writeFileSync(path.join(wd, `k1-${head}-999999.json`), JSON.stringify({ pid: 999999, procStart: 1, state: 'left', at: new Date().toISOString() }));
    for (let i = 0; i < 100 && alive(pid); i++) sleep(100);
    const log = j ? fs.readFileSync(j.log, 'utf8') : '';
    ok('D4 a new verdict without an addressee ends the detached watch; {orphans} is in its log', !alive(pid) && /"orphans"/.test(log) && /k1/.test(log), `${alive(pid)} ${log}`);
    const st7 = tr('status');
    ok('D7 status names the ended watch with its event', new RegExp(`^detached watch pid ${pid} ended: orphans k1 ${head}, log `, 'm').test(st7.stdout), st7.stdout);
    const r8 = tr('watch', '--detach', '--poll', '0.2');
    let j8 = null;
    try { j8 = JSON.parse(r8.stdout.trim().split('\n').pop()); } catch { /* none */ }
    const pid8 = j8 && j8.pid;
    ok('D8 a new --detach after the end starts a new watch and drops the record of the ended one', r8.status === 0 && !!pid8 && pid8 !== pid && alive(pid8) && !j8.running
      && JSON.stringify(ls(path.join(shared, 'train', 'watches'))) === JSON.stringify([`${pid8}.json`]), `${r8.stdout} ${r8.stderr}`);
    if (pid8) { try { process.kill(pid8, 'SIGKILL'); } catch { /* gone */ } }
    for (let i = 0; i < 50 && pid8 && alive(pid8); i++) sleep(100);
    const st8 = tr('status');
    ok('D8 a watch killed without an event is "gone without an event"', new RegExp(`^detached watch pid ${pid8} gone without an event, log .*: start it again with train\\.js watch --detach$`, 'm').test(st8.stdout), st8.stdout);
  } finally {
    if (pid && alive(pid)) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
    fs.rmSync(T, { recursive: true, force: true });
  }
}

// Exercise the real detached entry point with a queue that accepts only local fixture messages.
const wakeRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'watch-queue-')));
const wakeShared = path.join(wakeRoot, 'shared');
const wakeConfig = path.join(wakeRoot, 'project config.json');
const bin = path.join(wakeRoot, 'codex');
const calls = path.join(wakeRoot, 'calls');
const fakeQueue = [
  '#!' + process.execPath,
  "require('fs').appendFileSync(process.env.TEST_QUEUE_CALLS, JSON.stringify({ args: process.argv.slice(2), home: process.env.CODEX_HOME }) + '\\n');",
  "if (process.env.TEST_QUEUE_HOLD) for (let i = 0; i < 300 && !require('fs').existsSync(process.env.TEST_QUEUE_HOLD); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);",
  "if (process.env.TEST_QUEUE_SIGNAL) process.kill(process.pid, 'SIGTERM');",
  "if (process.env.TEST_QUEUE_CRASH) process.kill(process.ppid, 'SIGKILL');",
  "process.stderr.write('private queue error');",
  "process.exitCode = Number(process.env.TEST_QUEUE_EXIT) || 0;",
].join('\n');
const putQueue = () => fs.writeFileSync(bin, fakeQueue, { mode: 0o700 });
putQueue();
const config = { repoDir: wakeRoot, worktreeRoot: path.join(wakeRoot, 'wts'), sharedDir: wakeShared,
  guardCommand: 'cd {wt} && true' };
const put = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};
put(wakeConfig, config);
const wakeEnv = { ...process.env, CODIS_TRAIN_POLL: '0.1', CODIS_AGENTS_CONFIG: wakeConfig, PATH: wakeRoot + path.delimiter + process.env.PATH,
  HOME: path.join(wakeRoot, 'home'), CODEX_HOME: path.join(wakeRoot, 'cli'), CODEX_THREAD_ID: 'fixture-thread', TEST_QUEUE_CALLS: calls };
const run = (overrides, ...a) => spawnSync(process.execPath, [TRAIN, ...a], { cwd: os.tmpdir(), encoding: 'utf8',
  env: { ...wakeEnv, ...overrides }, timeout: 5000 });
const wt = (...a) => run({}, ...a);
const trainDir = path.join(wakeShared, 'train');
const addOrphan = (task, extra = {}, waiterState = {}) => {
  const head = 'b'.repeat(40);
  const result = path.join(trainDir, 'result', task + '-' + head + '.json');
  const waiter = path.join(trainDir, 'waiters', task + '-' + head + '-999999.json');
  fs.mkdirSync(path.dirname(result), { recursive: true });
  fs.mkdirSync(path.dirname(waiter), { recursive: true });
  fs.writeFileSync(result, JSON.stringify({ verdict: 'red', task, head, train: 'test-train', branch: 'private-branch', ...extra }));
  fs.writeFileSync(waiter, JSON.stringify({ pid: 999999, state: 'left', at: new Date().toISOString(), ...waiterState }));
  return result;
};
const tail = w => {
  try { return JSON.parse(fs.readFileSync(w.log, 'utf8').trim().split('\n').pop()); } catch { return {}; }
};
const waitFor = fn => {
  for (let i = 0; i < 80; i++) { if (fn()) return true; sleep(50); }
  return false;
};
const queueCalls = () => fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse) : [];
const wakePids = new Set();
const watchWith = (overrides, ...args) => {
  const r = run(overrides, 'watch', '--detach', '--notify', ...args);
  if (!r.stdout) throw new Error(r.stderr || r.error?.message || 'empty starter response');
  const w = JSON.parse(r.stdout);
  if (w.pid) wakePids.add(w.pid);
  return w;
};
const watch = (...args) => watchWith({}, ...args);
const outcome = w => {
  try { return JSON.parse(fs.readFileSync(w.log + '.notification.json', 'utf8')); } catch { return {}; }
};
const isOutcome = (w, state) => waitFor(() => outcome(w).state === state);
const reset = () => {
  for (const pid of wakePids) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  waitFor(() => [...wakePids].every(pid => !alive(pid)));
  wakePids.clear();
  fs.rmSync(trainDir, { recursive: true, force: true });
  fs.rmSync(calls, { force: true });
  putQueue();
  put(wakeConfig, config);
};
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const sameHead = 'b'.repeat(40);
const waiterPath = task => path.join(trainDir, 'waiters', task + '-' + sameHead + '-999999.json');
const holdDispatch = () => put(path.join(trainDir, 'lock', 'owner.json'), { pid: process.pid });
const haltPath = path.join(trainDir, 'halt');
const addHalt = (reason = 'arc-red', time = Date.now()) => put(haltPath, { reason, train: 'halted-train', at: new Date(time).toISOString() });
const addEntry = (task, waiter) => {
  put(path.join(trainDir, 'queue', `00-${task}.json`), { task, head: sameHead, branch: 'arc', base: 'arc' });
  if (waiter) put(waiterPath(task), { pid: 999999, state: 'left', at: new Date(0).toISOString(), ...waiter });
};
const gone = w => waitFor(() => !alive(w.pid));

// Inject writes at the child-spawn boundary. No scheduling assumptions enter the production code.
const preload = path.join(wakeRoot, 'boundary.js');
fs.writeFileSync(preload, `
  const cp = require('child_process');
  const fs = require('fs');
  const spawn = cp.spawn;
  const spawnSync = cp.spawnSync;
  const processArgs = ${JSON.stringify(path.join(wakeRoot, 'process-args'))};
  cp.spawnSync = function (bin, argv) {
    if (bin === 'ps' && argv[1] === 'etime=' && process.env.TEST_NO_ETIME) return { status: 1, stdout: '' };
    if (bin === 'ps' && argv[1] === 'etime=' && argv[3] === process.env.TEST_REUSED_PID) {
      return { status: 0, stdout: '00:01' };
    }
    if (bin === 'ps' && argv.includes('args=')) {
      const pid = argv[argv.indexOf('-p') + 1];
      if (process.env.TEST_UNKNOWN_PID === pid) return { status: 1, stdout: '' };
      try { return { status: 0, stdout: fs.readFileSync(processArgs + '-' + pid, 'utf8') }; } catch {}
    }
    return spawnSync.apply(this, arguments);
  };
  function barrier(ready, release) {
    if (!release) return;
    if (ready) fs.writeFileSync(ready, '');
    for (let i = 0; i < 80 && !fs.existsSync(release); i++) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  if (process.env.TEST_STAND_CLAIM_ERROR) {
    const write = fs.writeFileSync;
    fs.writeFileSync = function (file, data, opts) {
      if (typeof file === 'string' && require('path').basename(file).startsWith('stand-notified-') && opts?.flag === 'wx')
        throw Object.assign(new Error('fixture stand marker failure'), { code: 'EIO' });
      return write.apply(this, arguments);
    };
  }
  const starting = process.env.CODIS_TRAIN_WATCH_START;
  if (starting && process.send) {
    if (process.env.TEST_REQUIRE_GRANT) {
      let granted = false;
      const send = process.send;
      const emit = process.emit;
      process.emit = function (event, message, ...rest) {
        if (event === 'message' && message.type === 'grant') granted = true;
        return emit.call(this, event, message, ...rest);
      };
      process.send = function (message, callback) {
        if (message.type === 'ready' && !granted) fs.writeFileSync(process.env.TEST_REQUIRE_GRANT, '');
        return send.apply(this, arguments);
      };
    }
    if (process.env.TEST_EARLY_EXIT) process.exit(70);
    if (process.env.TEST_INVALID_REQUEST) {
      const emit = process.emit;
      process.emit = function (event, data, ...rest) {
        return emit.call(this, event, event === 'message' ? { ...data, target: 'wrong-target' } : data, ...rest);
      };
    }
    const send = process.send;
    process.send = function (message, callback) {
      if (message.type !== 'ready') return send.apply(this, arguments);
      barrier(process.env.TEST_ACK_READY, process.env.TEST_ACK_RELEASE);
      if (process.env.TEST_DROP_ACK) {
        process.disconnect();
        callback(new Error('fixture lost acknowledgement'));
        return;
      }
      return send.call(this, process.env.TEST_INVALID_ACK ? { ...message, id: 'mismatched-id' } : message, err => {
        barrier(null, process.env.TEST_CHILD_RELEASE);
        callback(err);
      });
    };
  }
  if (process.env.TEST_BEFORE_RECHECK) {
    const write = process.stdout.write;
    process.stdout.write = function (chunk) {
      const result = write.apply(this, arguments);
      if (starting && /^\\s*\\{"(?:orphans|halt)":/.test(chunk)) {
        const [file, value] = JSON.parse(process.env.TEST_BEFORE_RECHECK);
        fs.writeFileSync(file, JSON.stringify(value));
      }
      return result;
    };
  }
  const mkdir = fs.mkdirSync;
  fs.mkdirSync = function (file) {
    if (file === process.env.TEST_DISPATCH_LOCK) fs.writeFileSync(process.env.TEST_WATCH_READY, '');
    return mkdir.apply(this, arguments);
  };
  const rename = fs.renameSync;
  fs.renameSync = function (from, to) {
    const dir = require('path').dirname(to);
    if (starting && dir === process.env.TEST_WATCH_RECORDS) {
      barrier(process.env.TEST_PUBLISH_READY, process.env.TEST_PUBLISH_RELEASE);
    }
    if ((process.env.TEST_FAIL_RESERVATION && /watch-start-[^/]+\\/owner\\.json$/.test(to)) ||
        process.env.TEST_FAIL_REGISTRATION === dir) {
      throw Object.assign(new Error('fixture registration failure'), { code: 'EIO' });
    }
    return rename.apply(this, arguments);
  };
  if (starting && !process.send && process.env.TEST_CHILD_RELEASE) {
    for (let i = 0; i < 80 && !fs.existsSync(process.env.TEST_CHILD_RELEASE); i++) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  cp.spawn = function (bin, argv, opts) {
    if (argv[1] === 'watch' && opts.env.CODIS_TRAIN_WATCH_START) {
      for (const [file, value] of JSON.parse(process.env.TEST_BOUNDARY_WRITES || '[]')) {
        fs.writeFileSync(file, JSON.stringify(value));
      }
      if (process.env.TEST_BOUNDARY_READY) {
        fs.writeFileSync(process.env.TEST_BOUNDARY_READY, '');
        for (let i = 0; i < 80 && !fs.existsSync(process.env.TEST_BOUNDARY_RELEASE); i++) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        }
      }
    }
    if (argv[1] === 'watch' && opts.env.CODIS_TRAIN_WATCH_START && process.env.TEST_SPAWN_FAILURE) {
      throw Object.assign(new Error('fixture spawn failure'), { code: 'EIO' });
    }
    const child = spawn.apply(this, arguments);
    if (argv[1] === 'watch' && opts.env.CODIS_TRAIN_WATCH_START) {
      fs.writeFileSync(processArgs + '-' + child.pid, [bin, ...argv].join(' '));
      if (process.env.TEST_HANDOFF_PID) fs.writeFileSync(process.env.TEST_HANDOFF_PID, String(child.pid));
      if (process.env.TEST_PARENT_RELEASE) {
        child.prependListener('message', message => {
          if (message.type === 'ready') barrier(process.env.TEST_PARENT_READY, process.env.TEST_PARENT_RELEASE);
        });
      }
      if (process.env.TEST_DROP_GRANT || process.env.TEST_DISCONNECT_AFTER_GRANT || process.env.TEST_WRONG_GRANT_ID) {
        const send = child.send;
        child.send = function (message, callback) {
          if (message.type !== 'grant') return send.apply(this, arguments);
          if (process.env.TEST_DROP_GRANT) {
            child.disconnect();
            callback(new Error('fixture withheld authorization'));
            return;
          }
          if (process.env.TEST_WRONG_GRANT_ID) {
            return send.call(this, { ...message, id: 'mismatched-id' }, callback);
          }
          return send.call(this, message, error => {
            if (child.connected) child.disconnect();
            callback(error);
          });
        };
      }
    }
    if (argv[1] === 'watch' && opts.env.CODIS_TRAIN_WATCH_START && process.env.TEST_SEND_FAILURE) {
      const err = Object.assign(new Error('fixture lost request'), { code: 'EPIPE' });
      if (child.send) {
        child.send = (_, callback) => callback(err);
      } else {
        child.stdin.end = (_, callback) => {
          callback(err);
          child.stdin.emit('error', err);
          child.stdin.destroy();
        };
      }
    }
    return child;
  };
`);
const boundary = { NODE_OPTIONS: '--require=' + preload };
Object.assign(wakeEnv, boundary);
(async () => {
try {
  addOrphan('previous');
  const w = watch();
  ok('W1 the starter records a ready subscription', w.notification === 'subscribed', JSON.stringify(w));
  const result = addOrphan('new');
  ok('W1 the original CLI thread is notified exactly once', waitFor(() => queueCalls().length > 0) &&
    queueCalls().length === 1 && queueCalls()[0].home === wakeEnv.CODEX_HOME &&
    queueCalls()[0].args.slice(0, 3).join(' ') === 'queue --thread fixture-thread', JSON.stringify(queueCalls()));
  const message = queueCalls()[0]?.args[4] || '';
  ok('W18 the wake names the pinned config without branch data', message.includes(wakeConfig) && !message.includes('private-branch'), message);
  ok('W1 the event stays the final JSON and the orphan stays unclaimed',
    tail(w).orphans?.map(o => o.task).join(' ') === 'new' && !JSON.parse(fs.readFileSync(result)).claimedAt);
  ok('W16 status independently reports queue acceptance and the result',
    waitFor(() => /notification: queued/.test(wt('status').stdout)) && wt('status').stdout.includes(result));

  const statusArgs = JSON.parse(message.split('JSON arguments: ')[1] || '[]');
  const wrongConfig = path.join(wakeRoot, 'other.json');
  put(wrongConfig, { ...config, sharedDir: path.join(wakeRoot, 'other') });
  ok('W18 literal status arguments override another project from another cwd',
    run({ CODIS_AGENTS_CONFIG: wrongConfig }, 'status', ...statusArgs).stdout.includes(result) &&
    !run({ CODIS_AGENTS_CONFIG: wrongConfig }, 'status').stdout.includes(result));

  reset();
  const thread = '1'.repeat(8) + '-1111-1111-1111-' + '1'.repeat(12);
  const desktop = { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop', CODEX_APP_TOOLS_PIPE_PATH: '/unused',
    CODEX_THREAD_ID: thread };
  const desktopHome = path.join(wakeEnv.HOME, '.codex');
  fs.mkdirSync(path.join(wakeEnv.CODEX_HOME, 'codis-review'), { recursive: true });
  const rollout = home => put(path.join(home, 'sessions', '2026', '12', '07', `rollout-example-${thread}.jsonl`), {});
  rollout(desktopHome);
  const dw = watchWith(desktop);
  addOrphan('desktop');
  ok('W2 Desktop routes to the profile with the original rollout', isOutcome(dw, 'queued') && queueCalls()[0]?.home === desktopHome &&
    queueCalls()[0]?.args[2] === thread);
  reset();
  rollout(wakeEnv.CODEX_HOME);
  const cw = watchWith(desktop);
  addOrphan('coordinator-profile');
  ok('W2 the coordinator profile wins when it has the rollout', isOutcome(cw, 'queued') && queueCalls()[0]?.home === wakeEnv.CODEX_HOME);

  for (const [name, overrides] of [['no thread', { CODEX_THREAD_ID: '' }], ['no CLI', { PATH: '' }]]) {
    reset();
    const missing = watchWith(overrides);
    const file = addOrphan('missing');
    ok('W3 ' + name + ' reports unavailable and keeps the event observable', missing.notification === 'unavailable' &&
      gone(missing) && tail(missing).orphans?.length === 1 && wt('status').stdout.includes(file) && !queueCalls().length);
  }

  reset();
  const earlier = addOrphan('earlier');
  const early = addOrphan('early', { claimedAt: 'held until spawn' });
  const earlyValue = read(early);
  delete earlyValue.claimedAt;
  const bw = watchWith({ ...boundary, TEST_BOUNDARY_WRITES: JSON.stringify([[early, earlyValue]]) });
  ok('W4 orphan written between snapshot and child is delivered without replaying the old orphan', isOutcome(bw, 'queued') &&
    tail(bw).orphans?.map(o => o.task).join(' ') === 'early' && wt('status').stdout.includes(earlier));
  reset();
  holdDispatch();
  addEntry('queued', {});
  addHalt('old-halt', 100);
  const hw = watchWith({ ...boundary, TEST_BOUNDARY_WRITES: JSON.stringify([[haltPath, { reason: 'new-halt', at: new Date().toISOString() }]]) });
  ok('W4 a replacement halt at the spawn boundary is delivered', isOutcome(hw, 'queued') && tail(hw).halt?.reason === 'new-halt');

  reset();
  const filtered = watch();
  const liveResult = addOrphan('live', {}, { pid: process.pid, state: 'waiting' });
  addOrphan('claimed', { claimedAt: 'taken' });
  const oldRide = addOrphan('old-ride', { claimedAt: 'held until waiter is removed' });
  fs.unlinkSync(waiterPath('old-ride'));
  const legacyResult = read(oldRide); delete legacyResult.claimedAt; put(oldRide, legacyResult);
  const supersedingHead = 'c'.repeat(40);
  put(path.join(trainDir, 'result', `superseded-${supersedingHead}.json`), { verdict: 'green', enqueuedAt: '2026-02-01' });
  const superseded = addOrphan('superseded', { enqueuedAt: '2026-01-01' });
  const filteredStatus = wt('status').stdout;
  ok('W5 live, taken, old-ride and superseded results have no orphan notification', alive(filtered.pid) &&
    [liveResult, oldRide, superseded].every(file => !filteredStatus.includes(file)) && !queueCalls().length);

  reset();
  const owner = watch();
  const same = watch();
  const outsider = watchWith({ CODEX_THREAD_ID: 'other-chat', CODEX_HOME: path.join(wakeRoot, 'other-profile') });
  addOrphan('original-chat');
  ok('W6 repeat and competing chats reuse the same watch and keep its address', same.pid === owner.pid && same.running &&
    outsider.pid === owner.pid && outsider.notification === 'owned' && isOutcome(owner, 'queued') && queueCalls()[0]?.args[2] === 'fixture-thread');

  reset();
  const unsigned = JSON.parse(wt('watch', '--detach').stdout);
  wakePids.add(unsigned.pid);
  const denied = watchWith({ TEST_NO_ETIME: '1' });
  const distinctTarget = watch('--target', 'separate');
  ok('R2-7 a different target starts independently', distinctTarget.pid !== unsigned.pid &&
    distinctTarget.notification === 'subscribed');
  process.kill(distinctTarget.pid, 'SIGTERM');
  gone(distinctTarget);
  addOrphan('unsigned');
  ok('W7/W19 an old watch continues without a subscription or queue call', denied.pid === unsigned.pid &&
    denied.notification === 'unsubscribed' && !unsigned.notification && gone(unsigned) && tail(unsigned).orphans?.length === 1 &&
    !outcome(unsigned).state && !queueCalls().length);

  reset();
  const ready = path.join(wakeRoot, 'ready'), release = path.join(wakeRoot, 'release');
  const starterLog = path.join(wakeRoot, 'starter');
  const fd = fs.openSync(starterLog, 'w');
  const starter = spawn(process.execPath, [TRAIN, 'watch', '--detach', '--notify'], { stdio: ['ignore', fd, fd], env: {
    ...wakeEnv, ...boundary, TEST_BOUNDARY_READY: ready, TEST_BOUNDARY_RELEASE: release,
  } });
  fs.closeSync(fd);
  wakePids.add(starter.pid);
  const firstInStartup = waitFor(() => fs.existsSync(ready));
  const contender = watchWith({ CODEX_THREAD_ID: 'second-starter' });
  fs.writeFileSync(release, '');
  let winner;
  waitFor(() => { try { winner = read(starterLog); return true; } catch { return false; } });
  if (winner?.pid) { wakePids.delete(starter.pid); wakePids.add(winner.pid); }
  addOrphan('concurrent-start');
  ok('W8 concurrent starts reserve one target without replacing its subscriber', firstInStartup && contender.notification === 'starting' &&
    winner?.notification === 'subscribed' && isOutcome(winner, 'queued') && queueCalls().length === 1 &&
    queueCalls()[0].args[2] === 'fixture-thread');

  reset();
  const childRelease = path.join(wakeRoot, 'child-release');
  const left = watchWith({ ...boundary, TEST_CHILD_RELEASE: childRelease }, '--target', 'left');
  const right = watch('--target', 'right');
  addOrphan('shared');
  ok('W9 the fast target delivers its shared orphan', isOutcome(right, 'queued'));
  addOrphan('new-batch-member');
  fs.writeFileSync(childRelease, '');
  ok('W10 a partial batch preserves the full event and delivers only if it has a new claim', isOutcome(left, 'queued') &&
    tail(left).orphans?.length === 2 && queueCalls().length === 2);
  const anotherConfig = path.join(wakeRoot, 'independent.json');
  put(anotherConfig, { ...config, sharedDir: path.join(wakeRoot, 'independent') });
  const independent = watchWith({ CODIS_AGENTS_CONFIG: anotherConfig });
  for (const [from, to] of [['result', 'result'], ['waiters', 'waiters']]) {
    fs.cpSync(path.join(trainDir, from), path.join(wakeRoot, 'independent', 'train', to), { recursive: true });
  }
  ok('W9 an independent project has independent event claims', isOutcome(independent, 'queued') && queueCalls().length === 3);

  reset();
  holdDispatch();
  const beforeHalt = watch('--target', 'before-halt');
  const otherHalt = watch('--target', 'other-halt');
  addEntry('lost', {});
  addHalt();
  ok('W11 different targets report the halt, one sends and neither resumes', gone(beforeHalt) && gone(otherHalt) &&
    isOutcome(outcome(beforeHalt).state === 'deduplicated' ? otherHalt : beforeHalt, 'queued') &&
    [beforeHalt, otherHalt].every(w => tail(w).entriesWithoutWaiter?.[0]?.task === 'lost') &&
    queueCalls().length === 1 && fs.existsSync(haltPath) && wt('status').stdout.includes('halt: arc-red'));

  reset();
  holdDispatch();
  const haltFiltered = watch();
  const at = Date.now();
  addEntry('live', { pid: process.pid, state: 'waiting' });
  addEntry('already-left', { at: new Date(at + 1000).toISOString() });
  addEntry('legacy');
  addHalt('already-reported', at);
  sleep(250);
  ok('W12 live, informed and legacy riders give no halt notification', alive(haltFiltered.pid) && !queueCalls().length);

  reset();
  holdDispatch();
  addEntry('resume', {});
  addHalt('old');
  const resumed = watch();
  const resumeOutput = wt('resume', '--config', wakeConfig);
  const resumedResult = addOrphan('resume');
  ok('W20 subscription is ready before resume and later reports the unclaimed outcome', resumed.notification === 'subscribed' &&
    resumeOutput.stdout.includes('halt removed') && isOutcome(resumed, 'queued') && !read(resumedResult).claimedAt);
  const noReplay = watch();
  addOrphan('resume', { train: 'another-train' });
  ok('W15 another result instance for the same task and head is a new event', isOutcome(noReplay, 'queued') && queueCalls().length === 2);
  const replayResult = path.join(trainDir, 'result', 'resume-' + sameHead + '.json');
  const replay = (file, contents) => {
    // Hide the result from the next baseline, then expose the same instance at spawn.
    put(file, { ...contents, claimedAt: 'fixture baseline' });
    return watchWith({ ...boundary, TEST_BOUNDARY_WRITES: JSON.stringify([[file, contents]]) });
  };
  const successfulReplay = replay(replayResult, read(replayResult));
  ok('W15 replay of a successfully queued result is deduplicated after restart',
    isOutcome(successfulReplay, 'deduplicated') && gone(successfulReplay) &&
    tail(successfulReplay).orphans?.[0]?.task === 'resume' && queueCalls().length === 2);

  for (const [label, overrides, problem] of [
    ['nonzero queue', { TEST_QUEUE_EXIT: '9' }, 'queue exit 9'],
    ['signal', { TEST_QUEUE_SIGNAL: '1' }, 'SIGTERM'],
    ['missing executable', {}, 'ENOENT'],
  ]) {
    reset();
    const fw = watchWith(overrides);
    if (label === 'missing executable') fs.unlinkSync(bin);
    const file = addOrphan('failed');
    const before = fs.readFileSync(file, 'utf8');
    ok('W16 ' + label + ' leaves final JSON and a separate failed state', isOutcome(fw, 'failed') &&
      outcome(fw).reason === problem && tail(fw).orphans?.length === 1 &&
      fs.readFileSync(file, 'utf8') === before && !wt('status').stdout.includes('private queue error'));
    if (label !== 'nonzero queue') continue;
    const failedReplay = replay(file, read(file));
    const failureStatus = wt('status', '--config', wakeConfig).stdout;
    ok('W15 replay of a failed queue attempt is deduplicated after restart',
      isOutcome(failedReplay, 'deduplicated') && gone(failedReplay) &&
      tail(failedReplay).orphans?.[0]?.task === 'failed' && queueCalls().length === 1 &&
      failureStatus.includes('notification: failed') && failureStatus.includes(file) &&
      fs.readFileSync(file, 'utf8') === before);
    const repeated = watch();
    addOrphan('next');
    ok('W15 a new result is still delivered after a failed attempt', isOutcome(repeated, 'queued') &&
      tail(repeated).orphans?.map(o => o.task).join(' ') === 'next' && queueCalls().length === 2);
  }

  reset();
  const releaseSender = path.join(wakeRoot, 'release-sender');
  const sendingWatch = watchWith({ TEST_QUEUE_HOLD: releaseSender });
  addOrphan('sending');
  try {
    const started = waitFor(() => queueCalls().length === 1);
    const sender = outcome(sendingWatch);
    const identity = path.join(wakeRoot, 'process-args-' + sender.pid);
    const actual = wt('status').stdout;
    fs.writeFileSync(identity, 'node train-wake.js --train-instance=ffffffff-ffff-ffff-ffff-ffffffffffff');
    const mismatch = run(boundary, 'status').stdout;
    fs.unlinkSync(identity);
    const unavailable = run({ ...boundary, TEST_UNKNOWN_PID: String(sender.pid) }, 'status').stdout;
    ok('W17 only a live sender with the recorded UUID is sending', started && sender.state === 'sending'
      && sender.pid !== sendingWatch.pid && alive(sender.pid) && /^[0-9a-f-]{36}$/.test(sender.instance)
      && actual.includes('notification: sending') && mismatch.includes('notification: unknown')
      && unavailable.includes('notification: unknown') && wt('status').stdout.includes('notification: sending')
      && queueCalls().length === 1, JSON.stringify({ sender, actual, mismatch, unavailable }));
  } finally { fs.writeFileSync(releaseSender, ''); }
  ok('W17 releasing the live sender finishes once', isOutcome(sendingWatch, 'queued') && queueCalls().length === 1);

  reset();
  const dead = watch();
  process.kill(dead.pid, 'SIGKILL');
  ok('W17 death before an event shows gone and queues nothing', gone(dead) && /notification: no event/.test(wt('status').stdout) && !queueCalls().length);
  const crashed = watchWith({ TEST_QUEUE_CRASH: '1' });
  const crashedResult = addOrphan('crashed');
  const crashContents = read(crashedResult);
  ok('W17 death during queue leaves its claim and reports an unknown outcome', waitFor(() => queueCalls().length === 1) &&
    waitFor(() => !alive(outcome(crashed).pid)) && /notification: unknown/.test(wt('status').stdout));
  put(crashedResult, { ...crashContents, claimedAt: 'temporarily hidden' });
  const afterCrash = watchWith({ ...boundary, TEST_BOUNDARY_WRITES: JSON.stringify([[crashedResult, crashContents]]) });
  ok('W17 the same event cannot retry after an interrupted send', isOutcome(afterCrash, 'deduplicated') && queueCalls().length === 1);

  reset();
  const chainWake = require('../scripts/chain-wake');
  const chainDir = path.join(wakeRoot, 'chain');
  fs.mkdirSync(chainDir);
  put(path.join(chainDir, 'results.json'), { exitCode: 0 });
  chainWake.attach(chainDir, { bin, thread: 'chain-chat', codexHome: path.join(wakeRoot, 'chain-profile') });
  const chain = spawn(process.execPath, ['-e',
    'require(process.argv[1]).send(process.argv[2], 0)', path.join(ROOT, 'scripts', 'chain-wake.js'), chainDir], {
    stdio: 'ignore', env: wakeEnv,
  });
  const tw = watch();
  addOrphan('train-channel');
  ok('W21 chain and train each use their own address and claim', isOutcome(tw, 'queued') && waitFor(() => queueCalls().length === 2) &&
    queueCalls().map(o => o.args[2]).sort().join(' ') === 'chain-chat fixture-thread' && chain.pid > 0);

  reset();
  const claimFailure = watch();
  fs.writeFileSync(path.join(trainDir, 'wake-claims'), '');
  addOrphan('claim-failure');
  ok('W22 failed claim reports a delivery failure without bypassing dedupe', isOutcome(claimFailure, 'failed') &&
    tail(claimFailure).orphans?.length === 1 && !queueCalls().length);
  reset();
  const tentative = addOrphan('registration', { claimedAt: 'until spawn' });
  const tentativeContents = read(tentative);
  delete tentativeContents.claimedAt;
  const registrationFailure = run({
    ...boundary, TEST_FAIL_REGISTRATION: path.join(trainDir, 'watches'),
    TEST_BOUNDARY_WRITES: JSON.stringify([[tentative, tentativeContents]]),
  }, 'watch', '--detach', '--notify');
  ok('W22 failed registration stops the subscription and keeps the result visible', registrationFailure.status !== 0 &&
    JSON.parse(registrationFailure.stdout).notification === 'failed' && wt('status').stdout.includes(tentative) && !queueCalls().length);

  reset();
  const watchRecords = path.join(trainDir, 'watches');
  const publishReady = path.join(wakeRoot, 'publish-ready'), publishRelease = path.join(wakeRoot, 'publish-release');
  const ackReady = path.join(wakeRoot, 'ack-ready'), ackRelease = path.join(wakeRoot, 'ack-release');
  const parentReady = path.join(wakeRoot, 'parent-ready'), parentRelease = path.join(wakeRoot, 'parent-release');
  const ipcLog = path.join(wakeRoot, 'ipc-starter');
  const ipcFD = fs.openSync(ipcLog, 'w');
  const ipcStarter = spawn(process.execPath, [TRAIN, 'watch', '--detach', '--notify'], { stdio: ['ignore', ipcFD, ipcFD], env: {
    ...wakeEnv, ...boundary, TEST_WATCH_RECORDS: watchRecords, TEST_PUBLISH_READY: publishReady,
    TEST_PUBLISH_RELEASE: publishRelease, TEST_ACK_READY: ackReady, TEST_ACK_RELEASE: ackRelease,
    TEST_PARENT_READY: parentReady, TEST_PARENT_RELEASE: parentRelease,
  } });
  fs.closeSync(ipcFD);
  wakePids.add(ipcStarter.pid);
  const starterAnswered = () => fs.statSync(ipcLog).size > 0;
  waitFor(() => fs.existsSync(publishReady) || starterAnswered());
  const earlyPublication = addOrphan('before-publication');
  ok('W23 no ready record or watch pass before child publication', fs.existsSync(publishReady) &&
    !ls(watchRecords).some(n => n.endsWith('.json')) && !wt('status').stdout.includes('detached watch pid') && !queueCalls().length);
  fs.writeFileSync(publishRelease, '');
  waitFor(() => fs.existsSync(ackReady) || starterAnswered());
  const published = ls(watchRecords).filter(n => n.endsWith('.json')).map(n => read(path.join(watchRecords, n)))[0];
  if (published?.pid) wakePids.add(published.pid);
  ok('W23 publication is readable while the starter waits for a matching acknowledgement',
    fs.existsSync(ackReady) && published?.notification === 'subscribed' && !starterAnswered() &&
    watchWith({ CODEX_THREAD_ID: 'contender' }).notification === 'starting' &&
    run({ CODIS_AGENTS_CONFIG: wrongConfig }, 'status', '--config', wakeConfig).stdout.includes(published.log) && !queueCalls().length);
  fs.writeFileSync(ackRelease, '');
  ok('W23 watch can report and deliver the early event before the starter answers',
    waitFor(() => fs.existsSync(parentReady) || starterAnswered()) && fs.existsSync(parentReady) &&
    published && isOutcome(published, 'queued') && !starterAnswered() &&
    tail(published).orphans?.[0]?.result === earlyPublication && queueCalls().length === 1);
  fs.writeFileSync(parentRelease, '');
  const startupSettled = waitFor(() => starterAnswered() && !ls(trainDir).some(n => n.startsWith('watch-start-')));
  if (startupSettled) wakePids.delete(ipcStarter.pid);
  ok('W23 acknowledgement releases the starter', startupSettled && read(ipcLog).notification === 'subscribed');

  for (const [label, vars] of [
    ['spawn failure', { TEST_SPAWN_FAILURE: '1' }],
    ['request send failure', { TEST_SEND_FAILURE: '1' }],
    ['invalid request binding', { TEST_INVALID_REQUEST: '1' }],
    ['early exit', { TEST_EARLY_EXIT: '1' }],
    ['invalid acknowledgement', { TEST_INVALID_ACK: '1' }],
    ['lost acknowledgement', { TEST_DROP_ACK: '1' }],
    ['owner write failure', { TEST_FAIL_RESERVATION: '1' }],
  ]) {
    reset();
    const r = run({ ...boundary, ...vars }, 'watch', '--detach', '--notify');
    const records = ls(watchRecords).filter(n => n.endsWith('.json')).map(n => read(path.join(watchRecords, n)));
    for (const w of records) wakePids.add(w.pid);
    const publishedBeforeFailure = vars.TEST_INVALID_ACK || vars.TEST_DROP_ACK;
    let response;
    try { response = JSON.parse(r.stdout); } catch { /* a failed start must still return JSON */ }
    ok('W24/W25/W26 ' + label + ' reports failed and releases its reservation', r.status === 70 &&
      response?.notification === 'failed' && records.length === (publishedBeforeFailure ? 1 : 0) &&
      !ls(trainDir).some(n => n.startsWith('watch-start-')) && !queueCalls().length);
    if (vars.TEST_DROP_ACK) {
      const ownerAgain = watch();
      const differentChat = watchWith({ CODEX_THREAD_ID: 'alien' });
      addOrphan('after-lost-ack');
      ok('W25 registration survives lost acknowledgement with its original owner', records[0] &&
        ownerAgain.pid === records[0].pid && ownerAgain.notification === 'subscribed' &&
        differentChat.notification === 'owned' && isOutcome(records[0], 'queued') && queueCalls().length === 1);
    }
    if (vars.TEST_FAIL_RESERVATION) {
      ok('W26 next independent start can subscribe immediately', watch().notification === 'subscribed');
    }
  }

  reset();
  const earlyReady = path.join(wakeRoot, 'ready-without-grant');
  const authorized = watchWith({ ...boundary, TEST_REQUIRE_GRANT: earlyReady });
  ok('R2-1/R2-3 ready requires separate authorization', authorized.notification === 'subscribed' && !fs.existsSync(earlyReady));

  reset();
  const unauthorizedPidFile = path.join(wakeRoot, 'unauthorized-pid');
  const pending = addOrphan('before-grant');
  const original = read(pending);
  put(pending, { ...original, claimedAt: 'hidden at snapshot' });
  const unauthorized = run({ TEST_DROP_GRANT: '1', TEST_HANDOFF_PID: unauthorizedPidFile,
    TEST_BOUNDARY_WRITES: JSON.stringify([[pending, original]]) }, 'watch', '--detach', '--notify');
  const unauthorizedPid = Number(fs.readFileSync(unauthorizedPidFile, 'utf8'));
  wakePids.add(unauthorizedPid);
  ok('R2-1 disconnect before grant prevents publication and observation',
    unauthorized.status === 70 && JSON.parse(unauthorized.stdout).notification === 'failed' && gone({ pid: unauthorizedPid }) &&
    !ls(watchRecords).some(n => n.endsWith('.json')) && !fs.existsSync(path.join(trainDir, 'lock')) && !queueCalls().length,
    unauthorized.stdout);

  reset();
  const wrongGrantPidFile = path.join(wakeRoot, 'wrong-grant-pid');
  put(pending, { ...original, claimedAt: 'hidden at snapshot' });
  const wrongGrant = run({ TEST_WRONG_GRANT_ID: '1', TEST_HANDOFF_PID: wrongGrantPidFile,
    TEST_BOUNDARY_WRITES: JSON.stringify([[pending, original]]) }, 'watch', '--detach', '--notify');
  const wrongGrantPid = Number(fs.readFileSync(wrongGrantPidFile, 'utf8'));
  wakePids.add(wrongGrantPid);
  ok('R2-1 a grant for another instance cannot authorize publication or observation',
    wrongGrant.status === 70 && JSON.parse(wrongGrant.stdout).notification === 'failed' && gone({ pid: wrongGrantPid }) &&
    !ls(watchRecords).some(n => n.endsWith('.json')) && !queueCalls().length, wrongGrant.stdout);

  for (const disconnect of ['starter death', 'live starter loses IPC']) {
    reset();
    const publishReady = path.join(wakeRoot, 'transfer-ready-' + disconnect);
    const publishRelease = path.join(wakeRoot, 'transfer-release-' + disconnect);
    const pidFile = path.join(wakeRoot, 'transfer-pid-' + disconnect);
    const response = path.join(wakeRoot, 'transfer-response-' + disconnect);
    const fd = fs.openSync(response, 'w');
    const dies = disconnect === 'starter death';
    const starter = spawn(process.execPath, [TRAIN, 'watch', '--detach', '--notify'], { stdio: ['ignore', fd, fd], env: {
      ...wakeEnv, TEST_WATCH_RECORDS: watchRecords, TEST_PUBLISH_READY: publishReady,
      TEST_PUBLISH_RELEASE: publishRelease, TEST_HANDOFF_PID: pidFile,
      TEST_DISCONNECT_AFTER_GRANT: dies ? '' : '1',
    } });
    fs.closeSync(fd);
    wakePids.add(starter.pid);
    const starterExit = require('events').once(starter, 'exit');
    const blocked = waitFor(() => fs.existsSync(publishReady));
    if (fs.existsSync(pidFile)) wakePids.add(Number(fs.readFileSync(pidFile, 'utf8')));
    if (dies && alive(starter.pid)) process.kill(starter.pid, 'SIGKILL');
    const [exitCode, signal] = await starterExit;
    wakePids.delete(starter.pid);
    const exited = dies ? signal === 'SIGKILL' : exitCode === 70;
    const event = addOrphan('after-grant');
    const contender = watchWith({ CODEX_THREAD_ID: 'contender' });
    ok('R2-2/R2-3 transfer keeps reservation after ' + disconnect, blocked && exited &&
      (dies || (read(response).notification === 'failed' && read(response).reason.includes('check status before retrying'))) &&
      contender.notification === 'starting' && !ls(watchRecords).some(n => n.endsWith('.json')) && !queueCalls().length,
      JSON.stringify(contender));
    fs.writeFileSync(publishRelease, '');
    ok('R2-2 authorized child delivers exactly once after ' + disconnect,
      waitFor(() => queueCalls().length === 1) && queueCalls()[0]?.args[2] === 'fixture-thread' &&
      ls(watchRecords).filter(n => n.endsWith('.json')).length === 1 &&
      wt('status', '--config', wakeConfig).stdout.includes(event) && !read(event).claimedAt);
  }

  reset();
  const liveIdentity = watch();
  const recordPath = path.join(watchRecords, ls(watchRecords).find(n => n.endsWith('.json')));
  const oldFormat = read(recordPath);
  delete oldFormat.instance;
  put(recordPath, oldFormat);
  const identityStatus = wt('status').stdout;
  ok('R2-4 a live PID without an instance proof is uncertain in status and blocks a second watch',
    identityStatus.includes('uncertain') && watch().notification === 'uncertain' && alive(liveIdentity.pid));

  reset();
  holdDispatch();
  const recycled = watch();
  const oldWatch = path.join(watchRecords, ls(watchRecords).find(n => n.endsWith('.json')));
  const newRecord = read(oldWatch);
  const oldLog = path.join(wakeRoot, 'previous-watch');
  const oldOutcome = path.join(wakeRoot, 'interrupted-watch');
  const oldPidRecord = path.join(watchRecords, recycled.pid + '.json');
  put(oldLog, { halt: { reason: 'previous-halt' } });
  put(oldLog + '.notification.json', { state: 'failed', reason: 'queue exit 9' });
  put(oldOutcome, { halt: { reason: 'interrupted-halt' } });
  put(oldOutcome + '.notification.json', { state: 'sending', pid: recycled.pid, procStart: 1 });
  put(oldPidRecord, { ...newRecord, log: oldLog, procStart: 1 });
  put(path.join(watchRecords, '999998.json'), { ...newRecord, pid: 999998, log: oldOutcome, procStart: 1 });
  const historical = run({ ...boundary, TEST_REUSED_PID: String(recycled.pid) }, 'status').stdout;
  ok('W27 reused PID preserves both registrations and reports the old send as unknown',
    oldWatch !== oldPidRecord && historical.includes('previous-halt') && historical.includes('interrupted-halt') &&
    historical.includes(recycled.log) && historical.includes('notification: unknown') &&
    historical.includes('notification: failed') && !queueCalls().length);

  const fakeArgs = path.join(wakeRoot, 'process-args-' + recycled.pid);
  const originalArgs = fs.readFileSync(fakeArgs, 'utf8');
  const unknown = { TEST_UNKNOWN_PID: String(recycled.pid) };
  const unknownResponse = watchWith(unknown);
  ok('R2-4 a live PID with unavailable identity blocks a second watch',
    unknownResponse.pid === recycled.pid && unknownResponse.notification === 'uncertain' &&
    run(unknown, 'status').stdout.includes('uncertain') && !queueCalls().length, JSON.stringify(unknownResponse));
  ok('R2-5 a matched instance preserves ownership', watch().pid === recycled.pid &&
    watchWith({ CODEX_THREAD_ID: 'other-chat' }).notification === 'owned');
  fs.writeFileSync(fakeArgs, originalArgs.replace(newRecord.id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'));
  const replacement = watch();
  ok('R2-5 an exact mismatch permits a new UUID even for a live PID', replacement.pid !== recycled.pid &&
    replacement.notification === 'subscribed' && fs.existsSync(oldWatch) && fs.existsSync(oldLog + '.notification.json'));
  put(oldLog + '.notification.json', { state: 'queued' });
  const endedUnknown = run(unknown, 'status').stdout;
  ok('R2-6 historical outcomes survive unavailable identity', endedUnknown.includes('previous-halt') &&
    endedUnknown.includes('notification: queued') && endedUnknown.includes('notification: unknown') && !queueCalls().length);

  for (const kind of ['orphan', 'halt']) {
    reset();
    holdDispatch();
    const task = 'recipient-changed';
    const file = kind === 'orphan' ? path.join(trainDir, 'result', task + '-' + sameHead + '.json') : waiterPath(task);
    const updated = kind === 'orphan' ? { claimedAt: 'taken' } : { pid: process.pid, state: 'waiting' };
    const racing = watchWith({ ...boundary, TEST_BEFORE_RECHECK: JSON.stringify([file, updated]) });
    if (kind === 'orphan') addOrphan(task);
    else { addEntry(task, {}); addHalt(); }
    ok('W28 ' + kind + ' keeps the selected event and suppresses delivery after recipient changes',
      isOutcome(racing, 'recipient changed') && !!(tail(racing).orphans || tail(racing).halt) && !queueCalls().length);
  }

  reset();
  holdDispatch();
  const replacementTime = Date.now();
  const replacementHalt = { reason: 'replacement-halt', train: 'halted-train', at: new Date(replacementTime).toISOString() };
  const replaced = watchWith({ ...boundary, TEST_BEFORE_RECHECK: JSON.stringify([haltPath, replacementHalt]) });
  addEntry('halt-replaced', {});
  addHalt('selected-halt', replacementTime);
  ok('W28 replacing a halt with the same timestamp suppresses delivery of the selected halt',
    isOutcome(replaced, 'recipient changed') && tail(replaced).halt?.reason === 'selected-halt' &&
    read(haltPath).reason === 'replacement-halt' && !queueCalls().length);

  reset();
  const repo = path.join(wakeRoot, 'stand-repo');
  const git = (...args) => {
    const r = spawnSync('git', ['-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  fs.mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  const dockerfile = path.join(repo, 'Dockerfile');
  fs.writeFileSync(dockerfile, 'FROM scratch\n');
  git('add', '--', 'Dockerfile');
  git('commit', '-qm', 'base');
  const standBase = git('rev-parse', 'HEAD');
  fs.writeFileSync(dockerfile, 'FROM scratch\n# changed\n');
  git('commit', '-qam', 'image change');
  const target = 'refs/heads/main';
  const baseFile = path.join(wakeRoot, 'stand-base');
  const standTarget = git('rev-parse', target);
  fs.writeFileSync(baseFile, standBase);
  const stand = { project: 'fixture-stand', up: 'false', down: 'false', deploy: 'false {wt}', reset: 'false',
    status: 'true', imageBase: `cat '${baseFile}'`, imageFiles: ['Dockerfile'] };
  put(wakeConfig, { ...config, repoDir: repo, stand });
  const brokenMarker = watchWith({ ...boundary, TEST_STAND_CLAIM_ERROR: '1' }, '--target', target);
  ok('W22 stale marker write failure preserves the event and forbids delivery',
    isOutcome(brokenMarker, 'failed') && outcome(brokenMarker).reason === 'stand claim failed'
    && tail(brokenMarker).stand?.state === 'stale' && tail(brokenMarker).stand?.event === true
    && !queueCalls().length && !fs.readdirSync(trainDir).some(name => name.startsWith('stand-notified-')),
    JSON.stringify({ event: tail(brokenMarker), result: outcome(brokenMarker), calls: queueCalls().length }));
  reset();
  put(wakeConfig, { ...config, repoDir: repo, stand });
  const unscoped = watch();
  const stale = watch('--target', target);
  ok('W13 stale notification pins the explicit target and status sees the stale snapshot', isOutcome(stale, 'queued') &&
    tail(stale).stand?.state === 'stale' && queueCalls()[0]?.args[4].includes(JSON.stringify(target)) &&
    wt('status', '--target', target).stdout.includes('stand stale'));
  const rearmed = watch('--target', target);
  sleep(250);
  ok('W13/W14 an identical snapshot and a watch without a target do not send', alive(rearmed.pid) &&
    alive(unscoped.pid) && !outcome(rearmed).state && queueCalls().length === 1);
  fs.writeFileSync(baseFile, standTarget);
  const freshStatus = wt('status', '--target', target).stdout;
  fs.writeFileSync(baseFile, standBase);
  ok('W13 observing fresh rearms a later stale snapshot', freshStatus.includes('stand fresh') &&
    isOutcome(rearmed, 'queued') && tail(rearmed).stand?.state === 'stale' && queueCalls().length === 2);
  put(wakeConfig, { ...config, repoDir: repo, stand: { ...stand, imageBase: 'false' } });
  const unchecked = watch('--target', standTarget);
  const diagnostic = wt('status', '--target', standTarget).stdout;
  ok('W14 unsuccessful stand probes produce diagnostics without a wake', diagnostic.includes('stand unknown') &&
    alive(unchecked.pid) && queueCalls().length === 2);

  reset();
  holdDispatch();
  const foregroundLog = path.join(wakeRoot, 'foreground');
  const foregroundFD = fs.openSync(foregroundLog, 'w');
  const foregroundReady = path.join(wakeRoot, 'foreground-ready');
  const foreground = spawn(process.execPath, [TRAIN, 'watch'], { env: { ...wakeEnv, ...boundary,
    TEST_DISPATCH_LOCK: path.join(trainDir, 'lock'), TEST_WATCH_READY: foregroundReady,
  }, stdio: ['ignore', foregroundFD, foregroundFD] });
  fs.closeSync(foregroundFD);
  wakePids.add(foreground.pid);
  // A legacy foreground observer starts with no halt and no orphan.
  const readyForHalt = waitFor(() => fs.existsSync(foregroundReady));
  addEntry('foreground', {});
  addHalt();
  ok('W19 foreground watch keeps its original halt JSON and does not use Codex',
    readyForHalt && waitFor(() => tail({ log: foregroundLog }).halt?.reason === 'arc-red') && !queueCalls().length);
  wakePids.delete(foreground.pid);
} finally {
  for (const pid of wakePids) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  fs.rmSync(wakeRoot, { recursive: true, force: true });
}

})().then(done).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
