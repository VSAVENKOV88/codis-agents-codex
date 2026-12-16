'use strict';
// The index is a discovery hint. Only a published request admits a run.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const CJ = require('./chain-journal');
const CB = require('./chain-brief');
const CO = require('./chain-coordinator');
const CW = require('./chain-wake');
const valid = id => typeof id === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(id);
const index = (root, id) => path.join(root, '.cascade-' + id);
const request = dir => CJ.readJsonSafe(path.join(dir, 'request.json'));

function register(dir, id) {
  if (!valid(id)) throw Error('invalid cascade');
  const folder = index(path.dirname(dir), id);
  fs.mkdirSync(folder, { recursive: true });
  if (!fs.lstatSync(folder).isDirectory()) throw Error('invalid cascade index');
  CJ.writeAtomic(path.join(folder, path.basename(dir)), {});
}

function membership(dir, id, parent, target, tasks) {
  if (!valid(id) || !CW.validTarget(target)) throw Error('cascade requires an id and a Codex wake target');
  const parents = new Set(tasks.map(t => t.restartOf).filter(Boolean));
  if (parent !== undefined) parents.add(parent);
  for (const run of parents) {
    if (!CB.validId(run)) throw Error('invalid cascade parent');
    const previous = request(path.join(path.dirname(dir), run));
    if (previous?.runId !== run || previous.host !== 'codex' || previous.cascade?.id !== id)
      throw Error('parent outside cascade');
  }
  return { id, parent, target: { ...target, generation: randomUUID() } };
}

function observer(root, id, snapshot, env) {
  if (!valid(id) || !env.CODEX_THREAD_ID) throw Error('cascade requires an id and a Codex session');
  const home = CW.deliveryHome(env);
  const folder = index(root, id);
  const active = new Set();
  let stamp;
  function discover() {
    // Sample before listing so a registration racing the listing is reconsidered.
    const stat = fs.lstatSync(folder, { bigint: true, throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw Error('invalid cascade index');
    const version = stat ? stat.ino + '/' + stat.mtimeNs : 'missing';
    if (stamp === undefined && fs.existsSync(root)) {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory() && CB.validId(entry.name) &&
            request(path.join(root, entry.name))?.cascade?.id === id) active.add(entry.name);
      }
    }
    if (version !== stamp && stat) {
      for (const name of fs.readdirSync(folder)) if (CB.validId(name)) active.add(name);
    }
    stamp = version;
  }
  return function sample() {
    discover();
    const rows = [], routed = [], events = [], errors = [], members = [];
    for (const runId of active) {
      const dir = path.join(root, runId);
      try {
        const req = request(dir);
        if (!req) continue; // Registration may precede the atomic request rename.
        if (req.cascade?.id !== id || req.host !== 'codex') { active.delete(runId); continue; }
        if (!fs.lstatSync(dir).isDirectory() || !CW.requestKeys(req, runId) ||
            fs.realpathSync(path.join(req.args.config.sharedDir, 'runs')) !== fs.realpathSync(root))
          throw Error('invalid cascade request');
        const target = CW.assignment(dir, req);
        if (target.thread !== env.CODEX_THREAD_ID || target.codexHome !== home) { active.delete(runId); continue; }
        const published = CJ.readJsonSafe(path.join(dir, 'results.json'));
        const state = published ? { state: 'finished' } : snapshot(dir);
        const result = published || (state.state === 'finished' && CJ.readJsonSafe(path.join(dir, 'results.json')));
        // Use the same publication for action tokens and the final receipt.
        const actions = CO.actions(dir, req, result ? { ...result, state: 'finished' } : state);
        const digest = result && CW.ackDigest(dir, req, result, target);
        const open = digest && !CW.received(dir, digest);
        const current = CW.assignment(dir, req);
        if (target.generation !== current.generation || target.thread !== current.thread ||
            target.codexHome !== current.codexHome) continue;
        const tasks = req.args.tasks.map(({ key, restartOf }) => ({ key, restartOf }));
        members.push({ runId, tasks, parent: req.cascade.parent, state: state.state, generation: target.generation });
        if (state.why) errors.push({ runId, error: state.why });
        if (state.state === 'finished' && !digest) errors.push({ runId, error: 'unverified publication' });
        if (open) events.push({ runId, digest, generation: target.generation, exitCode: result.exitCode,
          results: result.results.map(({ task, status }) => ({ task, status })), stops: actions });
        for (const row of actions) {
          if (row.stage === 'analysis') rows.push(row);
          else if (row.stage !== 'closed') routed.push(row);
        }
        if (digest && !open && actions.every(row => row.stage === 'closed')) active.delete(runId);
      } catch (e) { errors.push({ runId, error: e.message }); }
    }
    return { cascade: id, members, rows, routed, events, errors };
  };
}

module.exports = { valid, register, membership, observer };
