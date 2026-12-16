'use strict';
// The run is authoritative even when a notification or the coordinator session is lost.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { readJsonSafe: read, readLock, writeAtomic, KEY_RE } = require('./chain-journal');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const valid = r => ['diagnosis', 'evidence', 'next'].every(k => typeof r?.[k] === 'string' && r[k].trim())
  && ['owner', 'coordinator', 'closed'].includes(r.route);

function matchesReport(row, saved) {
  return valid(saved) && saved.token === row.token && saved.runId === row.runId &&
    saved.task === row.task && saved.head === row.head;
}

function actions(dir, req, state) {
  if (req?.host !== 'codex') return [];
  const rows = [];
  const id = path.basename(dir);
  function add(task, result, reason) {
    const head = result?.decision?.head || result?.stopHead || null;
    const token = digest([fs.realpathSync(dir), id, task, head, result, reason]);
    const report = path.join(dir, 'analysis-' + token + '.json');
    const saved = readLock(report).data;
    const complete = req.cascade ? matchesReport({ runId: id, task, head, token }, saved)
      : saved?.token === token && valid(saved);
    const ledger = task && require('./codex-review').disposition(req, task, id, path.dirname(path.dirname(dir)),
      done && result?.why === 'preconditions' && !Object.hasOwn(result, 'counts') ? state : null);
    const ids = result?.hostMutations;
    const mutations = Array.isArray(ids) && ids.length && ids.length <= 128 &&
      ids.every(x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(x));
    const event = require('./codex-recovery').interruption(result);
    const ownerAnswered = event?.kind !== 'cybersecurity-risk' && saved?.route === 'owner' &&
      matchesReport({ runId: id, task, head, token }, saved) && ledger?.current && ledger.ownerAnswer &&
      ledger.ownerAnswer === digest(saved);
    rows.push({ ...(ownerAnswered ? { ownerAnswered: true } : {}), runId: id, task, head, token, reason, report,
      ...(event?.kind === 'cybersecurity-risk' ? { cause: event.kind, autoRetry: false } : {}),
      ...(ledger ? { ledger } : {}), ...(mutations ? { hostMutations: ids } : {}),
      stage: ownerAnswered ? 'coordinator' : complete ? saved.route : 'analysis', approvalRequired: complete && saved.route === 'owner' && !ownerAnswered ? true : ledger ? (ledger.approvalRequired ?? (result?.decisionRequired ? true : null)) : !!result?.decisionRequired });
  }
  const done = state.state === 'finished';
  const refused = read(path.join(dir, 'refused.json'));
  const results = new Map((state.results || []).map(r => [r?.task, r]));
  for (const { key } of req.args.tasks) {
    if (!KEY_RE.test(key)) throw Error('invalid task key');
    const record = done ? null : read(path.join(dir, 'tasks', key + '.json'));
    const r = done ? results.get(key) : (record?.state === 'ended' && record.result) || (refused && Object.hasOwn(refused, key) && refused[key]);
    if (r && r.status !== 'done') add(key, r, r.why || r.fail || r.status || 'unknown result');
    else if (!r && (done || state.state === 'dead')) add(key, null, done ? 'missing task result' : 'conductor lost');
  }
  if (!rows.length && (state.state === 'dead' || (done && state.exitCode !== 0)))
    add(null, null, done ? 'conductor exit ' + state.exitCode : 'results.json missing');
  return rows;
}

function addressed(dir, req, env = process.env) {
  if (!req.cascade) return true;
  const wake = require('./chain-wake');
  const target = wake.assignment(dir, req);
  return target.thread === env.CODEX_THREAD_ID && target.codexHome === wake.deliveryHome(env);
}

function actionState(dir, snapshot) {
  const res = read(path.join(dir, 'results.json'));
  return Array.isArray(res?.results) ? { ...res, state: 'finished' } : snapshot(dir);
}

// Pre-upgrade history is opt-in. No receipt existed for those runs.
function inbox(root, snapshot, only) {
  const rows = [], errors = [], routed = [];
  if (!fs.existsSync(root)) {
    if (only) throw Error('run not found');
    return { rows, errors, routed };
  }
  let found = false;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\d{8}T\d{6}Z-[a-f0-9]{6}$/.test(entry.name) || (only && entry.name !== only)) continue;
    found = true;
    const dir = path.join(root, entry.name);
    try {
      const req = read(path.join(dir, 'request.json'));
      if (!req || req.runId !== entry.name) throw Error('invalid request');
      if (req.host !== 'codex' || (!only && !req.coordinatorVersion) || !addressed(dir, req)) continue;
      const state = actionState(dir, snapshot);
      if (state.state === 'running' && state.why) errors.push({ runId: entry.name, error: state.why });
      for (const item of actions(dir, req, state)) {
        if (item.stage === 'analysis') rows.push(item);
        else if (item.stage !== 'closed') routed.push(item);
      }
    } catch (e) { errors.push({ runId: entry.name, error: e.message }); }
  }
  if (only && !found) throw Error('run not found');
  return { rows, errors, routed };
}

// flock belongs to the open file description shared with fd 3. Node keeps it
// across the helper's exit until close or process death. Never unlink the inode.
function acquire(file, probe = false) {
  const fd = fs.openSync(file,
    fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
  try {
    const locked = require('node:child_process').execFileSync('python3', ['-I', '-S', '-c',
      `import fcntl
try:
    fcntl.flock(3, fcntl.LOCK_EX ${probe ? '| fcntl.LOCK_NB' : ''})
    print("locked")
except BlockingIOError:
    print("busy")`],
      { stdio: ['ignore', 'pipe', 'pipe', fd], encoding: 'utf8' });
    if (probe && locked.trim() === 'busy') { fs.closeSync(fd); return null; }
    if (locked.trim() !== 'locked') throw Error('cannot lock cascade writer');
    return fd;
  } catch (error) { fs.closeSync(fd); throw error; }
}

function withCascadeWriter(dir, write) {
  const fd = acquire(path.join(dir, 'cascade-writer.lock'));
  try {
    return write();
  } finally { fs.closeSync(fd); }
}

function record(row, input, env = process.env, snapshot) {
  if (!row || !valid(input) || row.token !== input.token) throw Error('missing or stale stop, or incomplete diagnosis');
  const { token, diagnosis, evidence, next, route } = input;
  const tmp = row.report + '.' + randomUUID();
  writeAtomic(tmp, { token, runId: row.runId, task: row.task, head: row.head, diagnosis, evidence, next, route });
  try {
    const dir = path.dirname(row.report);
    const request = path.join(dir, 'request.json');
    const req = read(request);
    if (!req) throw Error('missing request');
    if (!req.cascade) fs.linkSync(tmp, row.report);
    else withCascadeWriter(dir, () => {
      // Reports follow the stop across assignments. Only its current recipient may publish.
      const current = read(request);
      if (!current?.cascade || !addressed(dir, current, env)) throw Error('wrong report recipient');
      const state = actionState(dir, snapshot);
      if (!actions(dir, current, state).some(r => r.token === token && r.stage === 'analysis'))
        throw Error('missing or stale stop');
      fs.linkSync(tmp, row.report);
    });
  } finally { fs.unlinkSync(tmp); }
  return { recorded: row.report, route };
}
module.exports = { acquire, actions, inbox, matchesReport, record, withCascadeWriter };
