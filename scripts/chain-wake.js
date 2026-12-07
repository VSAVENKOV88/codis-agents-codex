'use strict';
// Wake delivery is advisory: results and task locks belong to the conductor, never to the queue sender.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const CJ = require('./chain-journal');
const targetFile = (dir) => path.join(dir, 'wake-target.json');
const recordFile = (dir) => path.join(dir, 'wake.json');
function childEnv(base) {
  const env = { ...base };
  delete env.CODEX_THREAD_ID;
  delete env.CODEX_SESSION_ID;
  return env;
}
// The coordinator may run with its own CODEX_HOME while the Desktop chat lives in the personal profile.
function deliveryHome(env) {
  const home = path.resolve(env.CODEX_HOME || path.join(os.homedir(), '.codex'));
  if (env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE !== 'Codex Desktop' || !env.CODEX_APP_TOOLS_PIPE_PATH ||
      !/^[a-f0-9-]{36}$/i.test(env.CODEX_THREAD_ID) || !fs.existsSync(path.join(home, 'codis-review'))) return home;
  const desktop = path.join(env.HOME || os.homedir(), '.codex');
  const contains = (base, depth) => {
    try {
      return fs.readdirSync(base, { withFileTypes: true }).some(e => depth
        ? e.isDirectory() && /^\d+$/.test(e.name) && contains(path.join(base, e.name), depth - 1)
        : e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith('-' + env.CODEX_THREAD_ID + '.jsonl'));
    } catch { return false; }
  };
  return !contains(path.join(home, 'sessions'), 3) && contains(path.join(desktop, 'sessions'), 3) ? desktop : home;
}
function capture(env) {
  if (!env.CODEX_THREAD_ID) return null;
  for (const dir of (env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const bin = path.resolve(dir, 'codex');
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      if (fs.statSync(bin).isFile()) return { thread: env.CODEX_THREAD_ID, codexHome: deliveryHome(env), bin };
    } catch { /* try the next PATH entry */ }
  }
  return { error: 'codex not found in PATH; no wake will be queued' };
}
function attach(dir, target) {
  if (target && !target.error) CJ.writeAtomic(targetFile(dir), target);
  return target;
}
// Only the subscribed chat can request a reporting window.
function watch(dir, thread, seconds) {
  const target = CJ.readJsonSafe(targetFile(dir));
  if (!thread || target?.thread !== thread || target.error) return false;
  CJ.writeAtomic(path.join(dir, 'watch.json'), { thread, until: Date.now() + seconds * 1000 + 5000 });
  return true;
}
async function handled(dir, target, req, result, task, pause = ms => new Promise(r => setTimeout(r, ms))) {
  // Mixed outcomes and incomplete publication need their own signal.
  if (task || req?.host !== 'codex' || req.args?.tasks?.length !== 1 ||
      result?.runId !== path.basename(dir) || result.exitCode !== 3 ||
      result.results?.length !== 1 || result.results[0]?.status !== 'stopped' ||
      result.results[0].task !== req.args.tasks[0].key) return false;
  const lease = CJ.readJsonSafe(path.join(dir, 'watch.json'));
  const waiting = lease?.thread === target.thread && Number.isSafeInteger(lease.until) && lease.until > Date.now();
  const state = { ...result, state: 'finished' };
  // Receipt checks do not need the review ledger lock.
  const identity = { host: req.host, args: req.args };
  for (let i = 0; ; i++) {
    const [row] = require('./chain-coordinator').actions(dir, identity, state);
    if (!row || !row.task) return false;
    if (row.stage !== 'analysis') {
      const current = CJ.readJsonSafe(path.join(dir, 'results.json'));
      return JSON.stringify(current) === JSON.stringify(result) &&
        CJ.readJsonSafe(targetFile(dir))?.thread === target.thread;
    }
    if (!waiting || i >= 60) return false;
    await pause(2000);
  }
}
function view(dir) {
  const rec = CJ.readJsonSafe(recordFile(dir));
  if (rec) return { ...rec, state: rec.suppressed ? 'suppressed' : rec.rc === 0 ? 'queued' : rec.rc !== undefined || rec.error ? 'failed' : 'sending' };
  return CJ.readJsonSafe(targetFile(dir));
}
function launch(dir, exitCode, task) {
  if (!CJ.readJsonSafe(targetFile(dir))) return;
  try {
    const child = spawn(process.execPath, [path.join(__dirname, 'chain-run.js'), 'wake', dir, String(exitCode), ...(task ? [task] : [])], {
      detached: true, stdio: 'ignore', env: childEnv(process.env),
    });
    child.on('error', () => {});
    child.unref();
  } catch { /* queue delivery must not change the conductor's exit */ }
}
// IPC closes even on SIGKILL. Both senders share the same exclusive wake claim.
function observe(dir) {
  try {
    const child = spawn(process.execPath, [__filename, 'observe', dir], {
      detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: childEnv(process.env),
    });
    child.on('error', () => {});
    child.unref();
    child.channel?.unref();
  } catch { /* The inbox recovers stops if the observer is unavailable. */ }
}
if (require.main === module && process.argv[2] === 'observe' && process.channel) {
  const dir = process.argv[3];
  process.once('disconnect', () => {
    if (!CJ.readJsonSafe(recordFile(dir))) send(dir, 4).catch(() => { process.exitCode = 4; });
  });
}
function queue(target, message, cwd, stderr) {
  return spawn(target.bin, ['queue', '--thread', target.thread, '--message', message], {
    cwd, env: { ...childEnv(process.env), CODEX_HOME: target.codexHome }, stdio: ['ignore', 'ignore', stderr],
  });
}
async function send(dir, exitCode, task) {
  const target = CJ.readJsonSafe(targetFile(dir));
  if (!target || target.error) return;
  const file = task ? path.join(dir, 'wake-task-' + task + '.json') : recordFile(dir);
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600); }
  catch (e) { if (e.code === 'EEXIST') return; throw e; }
  // The exclusive record claims the run before spawning queue. It remains claimed even if sending fails.
  const rec = { at: new Date().toISOString(), thread: target.thread, pid: process.pid };
  try { fs.writeSync(fd, JSON.stringify(rec) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try {
    const result = CJ.readJsonSafe(path.join(dir, 'results.json'));
    const state = result ? 'finished' : 'results.json missing';
    const code = result && Number.isInteger(result.exitCode) ? result.exitCode : exitCode;
    const req = CJ.readJsonSafe(path.join(dir, 'request.json'));
    const config = req?.host === 'codex' && req.args?.config?.configPath;
    const quote = x => /^[A-Za-z0-9_./:-]+$/.test(x) ? x : "'" + x.replaceAll("'", "'\\''") + "'";
    const context = typeof config === 'string' && path.isAbsolute(config) ? ' --config ' + quote(config) : '';
    const id = path.basename(dir);
    const event = task ? 'task stopped while peers may still run' : 'ended (' + state + ', exit ' + code + ')';
    const action = req?.host === 'codex' && (task || code !== 0) ? ' Coordinator: inspect pending stops now. Do not retry automatically.' : '';
    const message = 'codis-agents: run ' + id + ' ' + event + '.' + action + ' Read: node ' +
      quote(path.join(__dirname, 'chain-run.js')) + ' status ' + quote(id) + context;
    let skip = false;
    try { skip = await handled(dir, target, req, result, task); }
    catch { /* Always notify on uncertain evidence. */ }
    if (skip) return CJ.writeAtomic(file, { ...rec, suppressed: true, reason: 'stop reported', checkedAt: new Date().toISOString() });
    rec.queueStartedAt = new Date().toISOString();
    const child = queue(target, message, dir, 'pipe');
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (s) => { stderr = (stderr + s).slice(-4096); });
    if (child.pid) { rec.queuePid = child.pid; CJ.writeAtomic(file, rec); }
    const outcome = await new Promise((resolve) => {
      child.on('error', (e) => resolve({ rc: null, error: e.message }));
      child.on('close', (rc, signal) => resolve({ rc, ...(signal ? { signal } : {}) }));
    });
    CJ.writeAtomic(file, { ...rec, ...outcome, completedAt: new Date().toISOString(), stderr });
  } catch (e) { CJ.writeAtomic(file, { ...rec, rc: null, error: e.message }); }
}
module.exports = { watch, handled, childEnv, capture, attach, view, launch, send, queue, observe };
