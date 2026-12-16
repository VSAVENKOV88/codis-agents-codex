'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const CJ = require('./chain-journal');
const CO = require('./chain-coordinator');
const CW = require('./chain-wake');
const Cascade = require('./chain-cascade');

function scope(root, id, target) {
  const key = createHash('sha256').update(JSON.stringify([id, target.thread, target.codexHome])).digest('hex');
  const base = path.join(root, '.delivery-' + key);
  return { file: base + '.json', lock: base + '.lock' };
}

function read(file) {
  const saved = CJ.readLock(file);
  if (saved.gone) return [];
  if (!Array.isArray(saved.data?.attempts)) throw Error('invalid cascade delivery history');
  return saved.data.attempts;
}

// A released sender lock proves interruption even when the OS has reused its pid.
function history(root, id, target) {
  const { file, lock } = scope(root, id, target);
  const attempts = read(file);
  if (attempts.at(-1)?.state !== 'sending') return attempts;
  const fd = CO.acquire(lock, true);
  if (fd === null) return read(file);
  try {
    const current = read(file);
    if (current.at(-1)?.state === 'sending') current.at(-1).state = 'unknown';
    return current;
  } finally { fs.closeSync(fd); }
}

function composition(batch) {
  const generations = new Map(batch.members.map(m => [m.runId, m.generation]));
  return [
    ...batch.events.map(({ runId, digest, generation }) => ({ runId, digest, generation })),
    ...batch.rows.map(({ runId, task, token }) => ({ runId, task, token, generation: generations.get(runId) })),
  ].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function register(root, sample, file, attempts) {
  // Lock only candidates in stable order. Later publications have their own
  // sender and are also reconsidered when the queue call returns.
  const ids = new Set(composition(sample()).map(m => m.runId).sort());
  const ordered = [...ids];
  function next(index) {
    if (index < ordered.length)
      return CO.withCascadeWriter(path.join(root, ordered[index]), () => next(index + 1));
    const members = composition(sample()).filter(m => ids.has(m.runId));
    const covered = new Set(attempts.filter(a => a.state !== 'failed')
      .flatMap(a => a.members.map(m => JSON.stringify(m))));
    if (!members.some(m => !covered.has(JSON.stringify(m)))) return;
    const attempt = { id: randomUUID(), at: Date.now(), pid: process.pid, state: 'sending', members };
    attempts.push(attempt);
    CJ.writeAtomic(file, { attempts });
    return attempt;
  }
  return next(0);
}

async function deliver(target, dir, id, config) {
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const message = 'codis-agents: recheck open cascade publications. Never restart from a notification. Read: node ' +
    quote(require.resolve('./chain-run')) + ' status --inbox --cascade ' + quote(id) +
    (typeof config === 'string' && path.isAbsolute(config) ? ' --config ' + quote(config) : '');
  try {
    const child = CW.queue(target, message, dir, 'pipe');
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
    return await new Promise(resolve => {
      child.once('error', error => resolve({ state: 'failed', error: error.message }));
      child.once('close', (rc, signal) => resolve({
        state: signal || rc === null ? 'unknown' : rc === 0 ? 'queued' : 'failed', rc, signal, stderr,
      }));
    });
  } catch (error) { return { state: 'failed', error: error.message }; }
}

async function send(dir, req, target) {
  const root = path.dirname(dir), id = req.cascade.id;
  if (!CW.validTarget(target) || req.host !== 'codex' || !CW.requestKeys(req, path.basename(dir)) ||
      fs.realpathSync(path.join(req.args.config.sharedDir, 'runs')) !== fs.realpathSync(root)) return;
  const sample = Cascade.observer(root, id, require('./chain-run').runSnapshot,
    { CODEX_THREAD_ID: target.thread, CODEX_HOME: target.codexHome });
  const { file, lock } = scope(root, id, target);
  const fd = CO.acquire(lock);
  try {
    const attempts = read(file);
    if (attempts.at(-1)?.state === 'sending') {
      attempts.at(-1).state = 'unknown';
      CJ.writeAtomic(file, { attempts });
    }
    for (;;) {
      const attempt = register(root, sample, file, attempts);
      if (!attempt) return;
      const outcome = await deliver(target, dir, id, req.args.config.configPath);
      Object.assign(attempt, outcome, { completedAt: Date.now() });
      CJ.writeAtomic(file, { attempts });
      if (outcome.state === 'failed') return;
    }
  } finally { fs.closeSync(fd); }
}
module.exports = { send, history };
