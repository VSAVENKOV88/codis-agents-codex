'use strict';
// Only the owner runs this file as a command. Keep init and approve out of the conductor allowlist.
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { readText, writeAtomic } = require('./chain-journal');
const fail = message => { throw new Error('review policy: ' + message); };

function profile(required) {
  const home = process.env.CODEX_HOME;
  if (home && path.isAbsolute(home)) {
    const dir = path.join(home, 'codis-review');
    let present;
    try { present = fs.lstatSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (present) return fs.realpathSync(dir);
  }
  if (required) fail('enroll this coordinator home first');
  return null;
}

function git(wt, ...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return require('./trusted-git').out(['-C', wt, ...args], { encoding: 'utf8', timeout: 10000, env }).trim();
}
const common = wt => fs.realpathSync(git(wt, 'rev-parse', '--path-format=absolute', '--git-common-dir'));

function project(dir, cfg) {
  const parent = path.dirname(cfg.configPath);
  const base = path.basename(parent) === '.claude' ? path.dirname(parent) : process.cwd();
  const repo = fs.realpathSync(path.resolve(base, cfg.repoDir));
  const shared = fs.realpathSync(cfg.sharedDir);
  const file = path.join(dir, createHash('sha256').update(common(repo)).digest('hex') + '.json');
  // No lock is held while a role runs. A stale writer lock requires inspection.
  return (change, init = false) => {
    const lock = file + '.lock';
    for (let i = 0; ; i++) {
      try { fs.mkdirSync(lock); break; } catch (e) {
        if (e.code !== 'EEXIST' || i >= 100) fail('cannot acquire ' + lock);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    try {
      if (init) {
        if (fs.readdirSync(dir).includes(path.basename(file))) fail('already enrolled');
        writeAtomic(file, { version: 1, repo, shared, tasks: [] });
        return;
      }
      const state = JSON.parse(readText(file));
      if (state.version !== 1 || state.repo !== repo || state.shared !== shared || !Array.isArray(state.tasks)
        || state.tasks.some(r => !r.key || !r.wt || !r.run || !Number.isSafeInteger(r.count) || r.count < 0
          || (r.infrastructure !== undefined && (!r.infrastructure || typeof r.infrastructure.stage !== 'string'
              || !Number.isSafeInteger(r.infrastructure.count) || r.infrastructure.count < 1))
          || !['active', 'blocked', 'approved', 'idle', 'done'].includes(r.state)
          || !r.branch || !r.head || (r.count >= 3 && r.state === 'idle')
          || (['blocked', 'approved'].includes(r.state) && r.count < 3)
          || (r.state === 'approved' && (!Array.isArray(r.decisions) || r.decisions.at(-1)?.run !== r.run
            || r.decisions.at(-1)?.head !== r.head)))) fail('invalid ledger or project mismatch');
      const result = change(state);
      writeAtomic(file, state);
      return result;
    } finally { fs.rmdirSync(lock); }
  };
}

// Import evidence from pre-enrollment runs without trusting replacement counts from start.
function history(shared, key) {
  const runs = path.join(shared, 'runs');
  let count = 0, source;
  for (const id of fs.readdirSync(runs)) {
    let rec;
    try { rec = JSON.parse(readText(path.join(runs, id, 'tasks', key + '.json'))); }
    catch (e) { if (['ENOENT', 'ENOTDIR'].includes(e.code)) continue; throw e; }
    const c = rec.result && rec.result.counts;
    if (!c) continue;
    const total = (c.analyst === 'rejection' ? 2 : 0) + (c.rejections || 0);
    if (total > count) { count = total; source = id; }
  }
  return { count, source };
}

function open(expected, cfg, run, owner) {
  const dir = profile(!!expected);
  if (expected && dir !== expected) fail('coordinator profile changed');
  if (!dir) return null;
  const update = project(dir, cfg);
  const uncertain = new Set();
  const pending = new Map();
  const continuation = require('./codex-continuation');
  const active = (key, fn) => update(({ tasks }) => {
    const r = tasks.find(x => x.key === key);
    if (!r || r.run !== run || r.state !== 'active') fail('no active reservation');
    return fn(r);
  });
  return {
    begin(t, ctx, head) {
      const wt = fs.realpathSync(ctx.wt);
      const { key, branch } = t;
      if (!head || !branch) fail('missing HEAD or branch');
      const legacy = update(({ tasks, shared, repo }) => {
        if (common(wt) !== common(repo) || fs.realpathSync(git(wt, 'rev-parse', '--show-toplevel')) !== wt)
          fail('worktree does not belong to the enrolled repository');
        const ref = git(wt, 'rev-parse', '--abbrev-ref', 'HEAD');
        if (ref !== 'HEAD' && ref !== branch) fail('branch differs from worktree');
        let r = tasks.find(x => x.key === key);
        if (tasks.some(x => x !== r && x.state !== 'done' && (x.wt === wt || x.branch === branch)))
          fail('another task owns this worktree or branch');
        if (!r) {
          const { count, source } = history(shared, key);
          r = { key, wt, branch, count, state: 'idle' };
          if (owner) {
            const CB = require('./chain-brief');
            const runs = fs.realpathSync(path.join(shared, 'runs'));
            const current = CB.registered(runs, key, run).filter(row => CB.pointsTo(row, CB.pointer(row.brief)));
            if (current.length > 1) fail('ambiguous previous run');
            if (current.length) r.run = current[0].runId;
          }
          tasks.push(r);
          if (count >= 3) {
            Object.assign(r, { run: source, head, state: 'blocked' });
            return source;
          }
        }
        if (r.wt !== wt || r.branch !== branch) fail('task identity changed');
        if (r.state === 'active') fail('unsettled run ' + r.run);
        if (r.state === 'blocked' || (r.count >= 3 && r.state !== 'approved'))
          fail('owner decision required for ' + r.run);
        ctx.previousInfrastructure = r.infrastructure;
        if (r.infrastructure?.count >= 2) {
          const d = t.infrastructureReview;
          if (!d || d.run !== r.run || d.head !== r.head || d.head !== head || !['cause', 'fix'].every(k => typeof d[k] === 'string' && d[k].trim()))
            fail('coordinator diagnosis required for ' + r.run + ' at ' + r.infrastructure.stage);
          (r.diagnoses ||= []).push({ ...d, stage: r.infrastructure.stage, successor: run });
        }
        if (r.state === 'approved' && r.head !== head) fail('decision HEAD changed');
        if (r.count >= 2 && (t.analystFirst !== true || t.resumeAt || t.useCasesFirst || t.mode === 'light' || t.noAnalysis || t.analysis))
          fail('fresh analyst required');
        if (r.count === 1 && !t.prior?.rejections) t.prior = { ...t.prior, rejections: 1 };
        if (owner && (t.restartOf !== undefined || (r.run && r.state !== 'approved'))) {
          const source = t.restartOf;
          const CB = require('./chain-brief');
          if (!CB.validId(source) || source !== r.run) fail('expected restart of ' + (r.run || 'no previous run'));
          const runs = fs.realpathSync(path.join(shared, 'runs'));
          const prior = CB.evidence(runs, source, key);
          if (!prior || !CB.pointsTo(prior, CB.pointer(prior.brief))
              || prior.brief !== fs.realpathSync(path.join(ctx.dir, 'BRIEF.md'))) fail('stale restart');
          const base = path.join(prior.runDir, 'handoff.restart-' + key);
          const claim = JSON.parse(readText(base + '.json'));
          const confirmation = JSON.parse(readText(path.join(prior.runDir, 'handoff.restart.confirmed-' + key + '.json')));
          if (typeof t.restartToken !== 'string' || !/^[a-f0-9]{32}$/.test(t.restartToken)
              || confirmation.digest !== createHash('sha256').update(t.restartToken).digest('hex')
              || !/^[a-f0-9]{32}$/.test(claim.token) || confirmation.token !== claim.token
              || [claim, confirmation].some(c => c.runId !== source || c.task !== key || c.effect !== 'restart'))
            fail('restart confirmation mismatch');
          (r.successors ||= []).push({ source, run });
        }
        if (owner && t.codexFacts) {
          const proof = continuation.inputs(t, ctx, cfg, git);
          const next = continuation.choose(r, t, head, proof);
          if (next) {
            Object.assign(t, next);
            ctx.continued = next.resumeAt;
          }
          pending.set(key, { t, ctx, proof });
        }
        delete r.continuation;
        Object.assign(r, { run, head, owner, state: 'active' });
      });
      if (legacy) fail('owner decision required for legacy run ' + legacy);
    },
    verify(key) {
      const source = pending.get(key);
      if (!source?.ctx.continued) return false;
      const current = continuation.inputs(source.t, source.ctx, cfg, git);
      return !!current && JSON.stringify(current) === JSON.stringify(source.proof);
    },
    reject(key) {
      // A workflow failure can still call finish. Never release a reservation after a lost verdict.
      uncertain.add(key);
      const stop = active(key, r => ++r.count >= 3);
      uncertain.delete(key);
      return stop;
    },
    finish: (key, result, head) => active(key, r => {
      if (uncertain.has(key)) fail('review verdict was not recorded');
      if (!head) fail('cannot verify final HEAD');
      const stage = result?.status === 'stopped' && result.infrastructureStage;
      if (stage) {
        const count = r.infrastructure?.stage === stage ? r.infrastructure.count + 1 : 1;
        r.infrastructure = { stage, count };
      } else if (result?.status === 'done' || (result && !result.signal)) {
        delete r.infrastructure;
      }
      const source = pending.get(key);
      if (source && result?.confirmedHead && r.count < 2) {
        const proof = continuation.inputs(source.t, source.ctx, cfg, git);
        const point = continuation.capture(result, head, source.proof, proof, r.count);
        if (point) r.continuation = point;
      }
      pending.delete(key);
      r.head = head;
      r.state = result && result.status === 'done' ? 'done' : r.count >= 3 ? 'blocked' : 'idle';
    }),
  };
}

function admin([cmd, file, key, run, head, reason]) {
  const { config, errors } = require('./config').load(file);
  if (!config || errors.length) fail(errors.join(', '));
  if (cmd === 'init') {
    const home = process.env.CODEX_HOME;
    if (!home || !path.isAbsolute(home)) fail('set an absolute CODEX_HOME');
    fs.mkdirSync(config.sharedDir, { recursive: true });
    fs.mkdirSync(path.join(home, 'codis-review'), { recursive: true, mode: 0o700 });
    return project(profile(true), config)(null, true);
  }
  if (!['approve', 'recover'].includes(cmd) || !reason || !reason.trim()) fail('expected approve|recover CONFIG KEY RUN HEAD REASON');
  project(profile(true), config)(({ tasks }) => {
    const r = tasks.find(x => x.key === key);
    if (cmd === 'recover') {
      if (!r || r.state !== 'active' || r.run !== run || git(r.wt, 'rev-parse', 'HEAD') !== head)
        fail('no matching interrupted run');
      if (require('./chain-run').liveness(r.owner).state !== 'gone') fail('conductor not confirmed dead');
      (r.recoveries ||= []).push({ run, head, reason, count: r.count, at: new Date().toISOString() });
      // Lost verdicts are possible. Recovery never grants another run.
      Object.assign(r, { state: 'blocked', count: Math.max(3, r.count), head });
      return;
    }
    if (!r || r.state !== 'blocked' || r.run !== run || r.head !== head) fail('no matching blocked run');
    r.state = 'approved';
    (r.decisions ||= []).push({ run, head, reason, at: new Date().toISOString() });
  });
}

module.exports = { profile, open };
if (require.main === module) {
  try { admin(process.argv.slice(2)); }
  catch (e) { process.stderr.write(e.message + '\n'); process.exitCode = 1; }
}
