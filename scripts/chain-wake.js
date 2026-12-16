'use strict';
// Wake delivery is advisory: results and task locks belong to the conductor, never to the queue sender.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { createHash, randomUUID } = require('crypto');
const { isDeepStrictEqual } = require('util');
const CJ = require('./chain-journal');
const CB = require('./chain-brief');
const CO = require('./chain-coordinator');
const targetFile = (dir) => path.join(dir, 'wake-target.json');
const recordFile = (dir) => path.join(dir, 'wake.json');
const ackFile = (dir) => path.join(dir, 'wake-ack.json');
const read = (dir, name) => CJ.readJsonSafe(path.join(dir, name));
const readTarget = dir => CJ.readJsonSafe(targetFile(dir));
const validTarget = target => !target?.error && typeof target?.thread === 'string' && target.thread.trim()
  && !/[\x00-\x1f\x7f]/.test(target.thread)
  && [target.codexHome, target.bin].every(value => typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0'));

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
function attach(dir, target, initial = false) {
  if (initial) {
    // A coordinator may already have reassigned the published request.
    const tmp = targetFile(dir) + '.' + randomUUID();
    try {
      CJ.writeAtomic(tmp, target);
      const linked = CJ.linkLock(tmp, targetFile(dir));
      if (!linked.ok && !validTarget(linked.data)) throw Error('invalid wake assignment');
      if (!linked.ok) return linked.data;
    } finally { fs.rmSync(tmp, { force: true }); }
  } else if (target && !target.error) CJ.writeAtomic(targetFile(dir), target);
  return target;
}
// Only the subscribed chat can request a reporting window.
function watch(dir, thread, seconds) {
  const target = CJ.readJsonSafe(targetFile(dir));
  if (!thread || target?.thread !== thread || target.error) return false;
  CJ.writeAtomic(path.join(dir, 'watch.json'), { thread, until: Date.now() + seconds * 1000 + 5000 });
  return true;
}
function requestKeys(req, id) {
  const tasks = req?.args?.tasks;
  if (req?.host !== 'codex' || req.runId !== id || !Array.isArray(tasks) || !tasks.length) return;
  const keys = tasks.map(task => task?.key);
  if (!keys.every(key => typeof key === 'string' && CJ.KEY_RE.test(key))) return;
  const unique = new Set(keys);
  if (unique.size === keys.length) return unique;
}

function publicationMatches(result, id, keys) {
  const rows = result?.results;
  return keys && result?.runId === id && Number.isInteger(result.exitCode) &&
    Array.isArray(rows) && rows.length === keys.size &&
    isDeepStrictEqual(keys, new Set(rows.map(row => row?.task))) &&
    (result.exitCode !== 0 || rows.every(row => row.status === 'done'));
}

function eligible(dir, req, result) {
  const id = path.basename(dir);
  const keys = requestKeys(req, id);
  if (keys?.size !== 1 || !publicationMatches(result, id, keys)) return false;
  if (!(result.exitCode === 0 || (result.exitCode === 3 && result.results[0].status === 'stopped'))) return false;
  try { CB.admission(dir, id, req, result); } catch { return false; }
  return true;
}

// A crash before attach leaves the initial assignment in the request. Never fall
// back across a damaged reassignment or use the request as a queue executable.
function assignment(dir, req) {
  const saved = CJ.readLock(targetFile(dir));
  const target = saved.gone ? req.cascade.target : saved.data;
  if (!validTarget(target) || typeof target.generation !== 'string' || !target.generation) throw Error('invalid cascade assignment');
  return target;
}
const receipt = (dir, digest) => path.join(dir, 'cascade-ack-' + digest + '.json');
const received = (dir, digest) => CJ.readJsonSafe(receipt(dir, digest))?.digest === digest;

function ackDigest(dir, req, result, target) {
  if (req?.cascade) {
    target ||= assignment(dir, req);
    const id = path.basename(dir);
    if (!publicationMatches(result, id, requestKeys(req, id)) ||
        !result.results.every(row => typeof row.status === 'string' && row.status)) return;
    try { CB.admission(dir, id, req, result); } catch { return; }
    return createHash('sha256').update(JSON.stringify([
      fs.realpathSync(dir), req.cascade.id, target.thread, target.codexHome, target.generation, result,
    ])).digest('hex');
  }
  target ||= readTarget(dir);
  if (!validTarget(target) || result?.exitCode !== 0 || !eligible(dir, req, result)) return;
  return createHash('sha256').update(JSON.stringify([
    fs.realpathSync(dir), req.runId, result.results[0].task, target.thread, target.codexHome, result,
  ])).digest('hex');
}

function acknowledge(dir, thread, digest) {
  const target = readTarget(dir);
  const req = read(dir, 'request.json'), result = read(dir, 'results.json');
  if (req?.cascade) {
    const current = () => {
      const recipient = assignment(dir, req);
      if (!thread || thread !== recipient.thread || deliveryHome(process.env) !== recipient.codexHome ||
          !isDeepStrictEqual(req, read(dir, 'request.json')) ||
          digest !== ackDigest(dir, req, read(dir, 'results.json'), recipient))
        throw Error('stale cascade publication or wrong recipient');
    };
    CO.withCascadeWriter(dir, () => {
      current();
      CJ.writeAtomic(receipt(dir, digest), { digest });
      current();
    });
    return;
  }
  if (!thread || thread !== target?.thread || digest !== ackDigest(dir, req, result, target) ||
      !isDeepStrictEqual(target, readTarget(dir)) ||
      !isDeepStrictEqual(req, read(dir, 'request.json')) || !isDeepStrictEqual(result, read(dir, 'results.json'))) {
    throw Error('wake acknowledgment requires the subscribed chat and current successful result digest');
  }
  CJ.writeAtomic(ackFile(dir), { runId: req.runId, task: result.results[0].task, thread, digest });
}

function successor(dir, id, key) {
  try {
    const runs = path.dirname(dir);
    const address = CB.requestAddress(runs, id, key);
    const pointer = CB.pointer(address.brief);
    const candidates = pointer.id
      ? [CB.validId(pointer.id) && pointer.id !== id && CB.evidence(runs, pointer.id, key)]
      : CB.registered(runs, key, id);
    const matches = candidates.filter(candidate =>
      candidate?.host === 'codex' && candidate.brief === address.brief &&
      (!pointer.id || CB.pointsTo(candidate, pointer)) &&
      read(candidate.runDir, 'request.json')?.args?.tasks?.some(task => task.key === key && task.restartOf === id));
    if (matches.length === 1) return matches[0].runId;
  } catch { /* Successor evidence is supplementary to the diagnosis. */ }
}

function evidence(dir, target, req, result) {
  if (result.exitCode === 0) {
    const digest = ackDigest(dir, req, result, target);
    if (req.cascade && digest && received(dir, digest)) return { reason: 'success acknowledged' };
    const ack = CJ.readJsonSafe(ackFile(dir));
    if (digest && ack?.digest === digest && ack.runId === req.runId &&
        ack.task === result.results[0].task && ack.thread === target.thread) return { reason: 'success acknowledged' };
    return;
  }
  const [row] = CO.actions(dir, req, { ...result, state: 'finished' });
  if (!row?.task || row.stage === 'analysis') return;
  const report = CJ.readLock(row.report).data;
  if (!CO.matchesReport(row, report)) return;
  const next = successor(dir, row.runId, row.task);
  return { reason: 'stop reported', ...(next ? { successor: next } : {}) };
}

// The current brief may point past the immediate restart. Only expose a
// complete, unambiguous chain to that pointer within the original audience.
function successors(dir, req, target, rows) {
  const root = fs.realpathSync(path.dirname(dir));
  return rows.flatMap(({ task, token, stage }) => {
    if (!task || stage === 'analysis') return [];
    try {
      const original = CB.evidence(root, req.runId, task);
      if (!original) return [];
      const links = new Map();
      for (const candidate of CB.registered(root, task, req.runId)) {
        const child = read(candidate.runDir, 'request.json');
        const parent = child.args.tasks.find(t => t.key === task)?.restartOf;
        if (!parent) continue;
        links.set(parent, links.has(parent) ? null : { candidate, child });
      }
      const runs = [];
      let current = original;
      while (links.has(current.runId)) {
        const link = links.get(current.runId);
        if (!link || link.candidate.brief !== original.brief || link.child.host !== 'codex' ||
            link.child.cascade?.id !== req.cascade.id) return [];
        const recipient = assignment(link.candidate.runDir, link.child);
        if (recipient.thread !== target.thread || recipient.codexHome !== target.codexHome) return [];
        links.delete(current.runId);
        current = link.candidate;
        runs.push(current.runId);
      }
      if (runs.length && CB.pointsTo(current, CB.pointer(original.brief))) return [{ token, task, runs }];
    } catch { /* Missing evidence leaves the handoff unverified. */ }
    return [];
  });
}

function view(dir, rows = []) {
  const rec = CJ.readJsonSafe(recordFile(dir));
  const req = read(dir, 'request.json');
  if (req?.cascade) {
    const target = assignment(dir, req);
    const attempts = require('./cascade-delivery').history(path.dirname(dir), req.cascade.id, target)
      .filter(a => a.members.some(m => m.runId === req.runId && m.generation === target.generation));
    return { ...target, ...(rec ? { attempt: rec } : {}), attempts, successors: successors(dir, req, target, rows) };
  }
  if (rec) return { ...rec, state: rec.suppressed ? 'suppressed' : rec.rc === 0 ? 'queued' : rec.rc !== undefined || rec.error ? 'failed' : 'sending' };
  return CJ.readJsonSafe(targetFile(dir));
}
function launch(dir, exitCode, task) {
  if (!readTarget(dir) && !read(dir, 'request.json')?.cascade) return;
  try {
    const child = spawn(process.execPath, [path.join(__dirname, 'chain-run.js'), 'wake', dir, String(exitCode), ...(task ? [task] : [])], {
      detached: true, stdio: 'ignore', env: childEnv(process.env),
    });
    child.on('error', () => {});
    child.unref();
  } catch { /* queue delivery must not change the conductor's exit */ }
}
// IPC closes even on SIGKILL. Cascade recovery rechecks the whole assignment.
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
    if (read(dir, 'request.json')?.cascade || !CJ.readJsonSafe(recordFile(dir))) send(dir, 4).catch(() => { process.exitCode = 4; });
  });
}
function queue(target, message, cwd, stderr) {
  return spawn(target.bin, ['queue', '--thread', target.thread, '--message', message], {
    cwd, env: { ...childEnv(process.env), CODEX_HOME: target.codexHome }, stdio: ['ignore', 'ignore', stderr],
  });
}
async function send(dir, exitCode, task) {
  const target = readTarget(dir);
  const request = read(dir, 'request.json');
  if (request?.cascade) {
    const current = assignment(dir, request);
    // Before attach only the address is trusted from the request.
    const bin = target?.bin || capture({ ...process.env, CODEX_THREAD_ID: current.thread })?.bin;
    return require('./cascade-delivery').send(dir, request, { ...current, bin });
  }
  if (!target || target.error) return;
  const file = task ? path.join(dir, 'wake-task-' + task + '.json') : recordFile(dir);
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600); }
  catch (e) { if (e.code === 'EEXIST') return; throw e; }
  // The exclusive record claims the run before spawning queue. It remains claimed even if sending fails.
  const rec = { at: new Date().toISOString(), thread: target.thread, pid: process.pid };
  try { fs.writeSync(fd, JSON.stringify(rec) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try {
    const snapshot = () => ({ req: read(dir, 'request.json'), result: read(dir, 'results.json'), target: readTarget(dir) });
    const req = read(dir, 'request.json'), result = read(dir, 'results.json');
    const initial = { req, result, target };
    const codex = req?.host === 'codex';
    const id = path.basename(dir);
    const keys = requestKeys(req, id);
    const sameRequest = ({ req }) => keys && isDeepStrictEqual(keys, requestKeys(req, id));
    let current = codex ? snapshot() : initial;

    // A success ACK binds the current result and recipient. A stop report carries no recipient.
    let proof;
    if (!task && sameRequest(current) && validTarget(current.target) &&
        (current.result?.exitCode === 0 || isDeepStrictEqual(current, initial))) {
      try {
        if (eligible(dir, current.req, current.result)) proof = evidence(dir, current.target, current.req, current.result);
      } catch { /* Always notify on uncertain evidence. */ }
    }
    if (proof) {
      const verified = snapshot();
      if (isDeepStrictEqual(current, verified)) {
        return CJ.writeAtomic(file, { ...rec, thread: current.target.thread, suppressed: true,
          ...proof, checkedAt: new Date().toISOString() });
      }
      current = verified;
    }

    // Only the address may change while this sender owns the claim.
    const delivery = validTarget(current.target) ? { ...current.target, bin: target.bin } : target;
    rec.thread = delivery.thread;
    const finished = codex ? sameRequest(current) && publicationMatches(current.result, id, keys) : Boolean(current.result);
    const state = finished ? 'finished' : current.result ? 'results.json unverified' : 'results.json missing';
    const code = finished && Number.isInteger(current.result.exitCode) ? current.result.exitCode : exitCode;
    const config = (finished ? current.req : keys && req)?.args?.config?.configPath;
    const quote = x => /^[A-Za-z0-9_./:-]+$/.test(x) ? x : "'" + x.replaceAll("'", "'\\''") + "'";
    const context = codex && typeof config === 'string' && path.isAbsolute(config) ? ' --config ' + quote(config) : '';
    const event = task ? 'task stopped while peers may still run' : 'ended (' + state + ', exit ' + code + ')';
    const action = codex && (task || code !== 0) ? ' Coordinator: inspect pending stops now. Do not retry automatically.' : '';
    const message = 'codis-agents: run ' + id + ' ' + event + '.' + action + ' Read: node ' +
      quote(path.join(__dirname, 'chain-run.js')) + ' status ' + quote(id) + context;
    rec.queueStartedAt = new Date().toISOString();
    const child = queue(delivery, message, dir, 'pipe');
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
module.exports = { assignment, receipt, received, validTarget, deliveryHome, requestKeys, watch, ackDigest, acknowledge, childEnv, capture, attach, view, launch, send, queue, observe };
