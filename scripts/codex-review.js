'use strict';
// These commands administer the coordinator's review profile. Keep them out of the conductor allowlist.
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { isDeepStrictEqual: same } = require('util');
const { readText, writeAtomic, syncVerifiedText, fsyncDir } = require('./chain-journal');
const { legacyPreconditionPrior } = require('./codex-precondition-prior');
const receipts = require('./codex-restart-receipt');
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

function project(dir, cfg, inspect = false) {
  const parent = path.dirname(cfg.configPath);
  const base = path.basename(parent) === '.claude' ? path.dirname(parent) : process.cwd();
  const repo = fs.realpathSync(path.resolve(base, cfg.repoDir));
  const shared = fs.realpathSync(cfg.sharedDir);
  const file = path.join(dir, createHash('sha256').update(common(repo)).digest('hex') + '.json');
  // No lock is held while a role runs. A stale writer lock requires inspection.
  return (change, init = false) => {
    const lock = file + '.lock';
    if (!inspect) for (let i = 0; ; i++) {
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
      let save = !inspect;
      const result = change(state, () => { save = false; });
      if (save) writeAtomic(file, state);
      return result;
    } finally { if (!inspect) fs.rmdirSync(lock); }
  };
}

// Read the same atomically published ledger as admission. Never create a lock or update it from status.
function disposition(req, key, run, root, finished) {
  if (!req.profile) return null;
  try {
    const dir = profile(true);
    if (dir !== req.profile || fs.realpathSync(req.args.config.sharedDir) !== fs.realpathSync(root))
      return { state: 'unknown', approvalRequired: null };
    return project(dir, req.args.config, true)(({ tasks }) => {
      const row = tasks.find(x => x.key === key);
      if (!row) return { state: 'unregistered', approvalRequired: null };
      const restartPrior = finished && row.run === run && ['idle', 'blocked'].includes(row.state) &&
        legacyPreconditionPrior(path.join(root, 'runs', run), key, { ...row, profile: dir }, req, finished);
      return { state: row.state, run: row.run, head: row.head, current: row.run === run,
        ...(restartPrior ? { restartPrior } : {}),
        approvalRequired: !req.coordinatorVersion && row.state === 'blocked',
        ...(req.coordinatorVersion && row.state === 'blocked' ? { coordinatorRequired: true } : {}), count: row.count,
        ownerAnswer: row.ownerAnswers?.find(answer => answer.run === run && answer.head === row.head && row.run === run)?.reportHash,
        checkpoint: row.continuation?.at || null };
    });
  } catch { return { state: 'unknown', approvalRequired: null }; }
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
  const consultation = (task, head, wt, checkRun) => {
    const evidence = require('./analysis-check').closureEvidence(cfg.sharedDir, task.analysis,
      task.key, checkRun, head, wt);
    return createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
  };
  const continuation = require('./codex-continuation');
  const active = (key, fn) => update(({ tasks }) => {
    const r = tasks.find(x => x.key === key);
    if (!r || r.run !== run || r.state !== 'active') fail('no active reservation');
    return fn(r);
  });
  function recordProductRefusal(row, stage) {
    const window = row.refusalWindows?.at(-1);
    if (!window) return false;
    window.events.push({ run, stage, at: new Date().toISOString() });
    return window.events.length >= 2;
  }
  return {
    productRefusal(key, stage) {
      if (!['tester', 'train'].includes(stage)) fail('invalid product refusal stage');
      return active(key, row => recordProductRefusal(row, stage));
    },
    begin(t, ctx, head, receiptProof) {
      const wt = fs.realpathSync(ctx.wt);
      const { key, branch } = t;
      const proof = t.restartReceipt === true ? receiptProof : t.restartToken;
      if (!head || !branch) fail('missing HEAD or branch');
      let rollback;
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
        const window = r.refusalWindows?.at(-1);
        if (window?.events.length >= 2 && !r.ownerAnswers?.some(a => a.run === r.run && a.head === head))
          fail('two product refusals require an owner answer for ' + r.run);
        const decisionIndex = ['idle', 'blocked'].includes(r.state) ? (r.stopDecisions || []).findIndex(d => d.run === r.run) : -1;
        const stopDecision = r.stopDecisions?.[decisionIndex];
        let stoppedRow;
        if (stopDecision) {
          if (!owner || !t.codexFacts || t.restartOf !== r.run || stopDecision.successor)
            fail('expected owner-approved restart of ' + r.run);
          const point = ownerStop(r, cfg, head, dir, repo, ctx);
          if (stopDecision.head !== head || stopDecision.cause !== point.cause || stopDecision.digest !== point.digest)
            fail('owner stop approval digest changed');
          exactRestart(t, point.counts);
          stoppedRow = structuredClone(r);
        }
        const routed = !stopDecision && owner && t.restartOf && r.run === t.restartOf &&
          r.state !== 'approved' && coordinatorReturn(r, cfg, t, head);
        const rotation = r.restartReissues?.find(entry => entry.run === t.restartOf);
        if (rotation && (!routed || rotation.head !== head || rotation.branch !== branch ||
            rotation.revoked || t.restartReceipt !== true || t.restartToken !== undefined ||
            !receipts.isToken(proof) || receipts.digest(proof) !== rotation.digest))
          fail('restart confirmation mismatch');
        if (t.restartReceipt === true && !rotation) fail('no active restart receipt');
        if (routed) stoppedRow = structuredClone(r);
        if (!routed && !stopDecision && (r.state === 'blocked' || (r.count >= 3 && r.state !== 'approved')))
          fail('owner decision required for ' + r.run);
        if (routed) (r.diagnoses ||= []).push({ ...routed, successor: run });
        ctx.previousInfrastructure = r.infrastructure;
        if (r.infrastructure?.count >= 2) {
          const d = t.infrastructureReview;
          if (!d || d.run !== r.run || d.head !== r.head || d.head !== head || !['cause', 'fix'].every(k => typeof d[k] === 'string' && d[k].trim()))
            fail('coordinator diagnosis required for ' + r.run + ' at ' + r.infrastructure.stage);
          (r.diagnoses ||= []).push({ ...d, stage: r.infrastructure.stage, successor: run });
        }
        const decision = r.state === 'approved' && r.decisions.at(-1);
        if (decision && (decision.targetHead || r.head) !== head) fail('decision HEAD changed');
        if (decision?.targetHead && !decision.analysisDigest) fail('missing advance evidence');
        const testerOnly = r.state === 'approved' && !!r.testerApproval;
        const reuse = routed && !r.continuation && !t.analystFirst && (r.count >= 2 || r.analysisHandoff) && t.analysis;
        let checkRun = t.restartOf;
        if (reuse) {
          const point = analysisPoint(r, cfg, t, head, routed, proof);
          checkRun = point.sourceRun || r.run;
          delete point.sourceRun;
          r.checkedSource = { run: checkRun, head, analysisDigest: approvalDigest({ ...r, run: checkRun }, point) };
          t.codexFacts.checkedAnalysis = true;
        } else if (r.state === 'approved' && r.decisions.at(-1).analysisDigest) {
          r.checkedSource = r.decisions.at(-1);
        } else delete r.checkedSource;
        const checked = reuse || (r.state === 'approved' && r.decisions.at(-1).analysisDigest);
        if (checked && !reuse) {
          if (!owner || !t.codexFacts || testerOnly || r.continuation ||
              checked !== approvalDigest(r, analysisPoint(r, cfg, t, head, undefined, proof))) fail('checked analysis changed');
          t.codexFacts.checkedAnalysis = true;
        }
        if (r.analysisHandoff && !checked) {
          if (!owner || !t.codexFacts || r.count >= 3 || r.head !== head || r.continuation || testerOnly)
            fail('checked coordinator return required');
          analysisPoint(r, cfg, t, head, undefined, proof);
          t.codexFacts.checkedAnalysis = true;
        }
        const fresh = !!checked || !!r.analysisHandoff || t.analystFirst === true && !t.resumeAt && !t.useCasesFirst && t.mode !== 'light' && !t.noAnalysis && !t.analysis;
        if (r.count >= 2 && !fresh && !(owner && t.codexFacts && t.restartOf && r.continuation))
          fail('fresh analyst required');
        if (!routed && !stopDecision && r.count === 1 && !t.prior?.rejections) t.prior = { ...t.prior, rejections: 1 };
        if (owner && (t.restartOf !== undefined || (r.run && r.state !== 'approved'))) {
          const source = t.restartOf;
          const CB = require('./chain-brief');
          if (!CB.validId(source) || source !== r.run) fail('expected restart of ' + (r.run || 'no previous run'));
          const runs = fs.realpathSync(path.join(shared, 'runs'));
          const prior = CB.evidence(runs, source, key);
          if (!prior || !CB.pointsTo(prior, CB.pointer(prior.brief))
              || prior.brief !== fs.realpathSync(path.join(ctx.dir, 'BRIEF.md'))) fail('stale restart');
          const identity = receiptIdentity(dir, repo, shared, key, source, rotation?.head, r.branch);
          const confirmation = rotation
            ? checkedRestart(prior.runDir, identity, rotation.confirmationBinding).confirmation
            : confirmedRestart(prior.runDir, key, source).confirmation;
          if (!receipts.isToken(proof) || (rotation || confirmation).digest !== receipts.digest(proof))
            fail('restart confirmation mismatch');
          (r.successors ||= []).push({ source, run });
        }
        let testerVerified = false;
        if (owner && t.codexFacts) {
          const proof = continuation.inputs(t, ctx, cfg, git);
          if ((checked || r.analysisHandoff) && (!proof?.clean || proof.head !== head)) fail('invalid checked analysis inputs');
          const next = continuation.choose(r, t, head, proof, !!routed);
          if (next) {
            Object.assign(t, next);
            ctx.continued = next.resumeAt;
            testerVerified = next.resumeAt === 'tester';
          }
          const check = t.codexFacts.checkedAnalysis ? consultation(t, head, wt, checkRun) : null;
          pending.set(key, { t, ctx, proof, check, checkRun, count: r.count, analyzed: fresh || next?.resumeAt === 'tester' });
        }
        if ((testerOnly || (r.count >= 2 && !fresh)) && !testerVerified)
          fail('verified tester checkpoint required');
        if ((t.ownerRefusalLimit === 2 && !window) || window?.events.length >= 2)
          (r.refusalWindows ||= []).push({ run, events: [] });
        delete r.analysisHandoff;
        delete r.testerApproval;
        delete r.continuation;
        Object.assign(r, { run, head, owner, state: 'active', testerPolicy: 1 });
        if (stoppedRow) {
          if (stopDecision) stopDecision.successor = run;
          const reserved = structuredClone(r);
          rollback = () => {
            update(({ tasks }) => {
              const index = tasks.findIndex(x => x.key === key);
              const current = tasks[index];
              if (current?.run !== run || !same(current.owner, owner) || !same(current, reserved))
                fail('restart reservation changed');
              // Owner stops also require a durable refusal before reuse.
              if (stopDecision) (stoppedRow.stopDecisions[decisionIndex].failedRegistrations ||= []).push(run);
              tasks[index] = stoppedRow;
            });
            pending.delete(key);
          };
        }
      });
      if (legacy) fail('owner decision required for legacy run ' + legacy);
      return rollback;
    },
    registered(t, ctx, head) {
      update(({ tasks, repo, shared }, skipWrite) => {
        skipWrite();
        const row = tasks.find(x => x.key === t.key);
        const entry = row?.restartReissues?.find(x => x.run === t.restartOf);
        if (t.restartReceipt) {
          if (!entry || entry.revoked || entry.head !== head || entry.branch !== t.branch)
            fail('registered restart reservation changed');
        } else {
          // Only a diagnosed coordinator stop can have a prepared, unactivated receipt.
          if (!row?.diagnoses?.some(d => d.runId === t.restartOf && d.successor === run &&
              d.head === head && d.route === 'coordinator')) return;
          if (entry) fail('registered restart reservation changed');
        }
        if (row.run !== run || row.head !== head || row.branch !== t.branch ||
            row.wt !== fs.realpathSync(ctx.wt) || !row.successors?.some(x => x.source === t.restartOf && x.run === run))
          fail('registered restart reservation changed');
        receipts.remove(receiptFile(dir, repo, shared, t.key, t.restartOf, head, t.branch));
      });
    },
    verify(key) {
      const source = pending.get(key);
      if (!source?.ctx.continued && !source?.t.codexFacts?.checkedAnalysis) return false;
      const current = continuation.inputs(source.t, source.ctx, cfg, git);
      if (!current || JSON.stringify(current) !== JSON.stringify(source.proof)) return false;
      if (!source.check) return true;
      try { return consultation(source.t, current.head, fs.realpathSync(source.ctx.wt), source.checkRun) === source.check; }
      catch { return false; }
    },
    reject(key, _head, correctivePair = false) {
      // A workflow failure can still call finish. Never release a reservation after a lost verdict.
      uncertain.add(key);
      const stop = active(key, r => {
        r.count++;
        const ownerLimit = recordProductRefusal(r, 'review');
        const limit = ownerLimit ? 'owner' : r.count >= 3;
        const window = r.refusalWindows?.at(-1);
        // The workflow checks both verdicts and its post-checks. The ledger proves
        // that any active window contains exactly this run's two review refusals.
        if (correctivePair === true && r.count === 2 && (!window ||
            window.events.length === 2 && window.events.every(event => event.run === run && event.stage === 'review')))
          return { correctivePair: true, limit };
        return limit;
      });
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
      if (source && result?.confirmedHead) {
        const proof = continuation.inputs(source.t, source.ctx, cfg, git);
        const point = continuation.capture(result, head, source.proof, proof, r.count, source.analyzed && source.count === r.count);
        if (point) r.continuation = point;
      }
      if (result?.status === 'stopped' && result.analysisHandoff === true) r.analysisHandoff = true;
      pending.delete(key);
      r.head = head;
      r.state = result && result.status === 'done' ? 'done' : r.count >= 3 ? 'blocked' : 'idle';
    }),
  };
}

// An owner may attest current evidence for a pre-checkpoint tester stop. Never infer an
// approval from writable reports. The digest covers current inputs, reports and both counters.
function testerPoint(r, config) {
  const cp = require('./codex-continuation');
  const CB = require('./chain-brief');
  const { key, run, head, wt } = r;
  if (r.state !== 'blocked' || r.infrastructure?.stage !== 'tester' || !CB.validId(run) ||
      !CB.validId(key) || git(wt, 'rev-parse', 'HEAD') !== head ||
      git(wt, 'symbolic-ref', '--short', 'HEAD') !== r.branch || common(wt) !== common(config.repoDir))
    fail('not a blocked tester stop on the current branch');
  const runs = fs.realpathSync(path.join(config.sharedDir, 'runs'));
  const source = CB.evidence(runs, run, key);
  if (!source || !CB.pointsTo(source, CB.pointer(source.brief))) fail('stale tester stop');
  const load = name => JSON.parse(readText(path.join(source.runDir, name + '.json')));
  const req = load('request'), result = load('results'), task = req.args.tasks.find(x => x.key === key);
  const row = result.results.find(x => x.task === key);
  const registration = load('tasks/' + key);
  if (req.host !== 'codex' || req.profile !== profile(true) ||
      result.exitCode !== 3 || result.admission?.tasks?.[key] !== 'held' || registration.state !== 'ended' ||
      !require('util').isDeepStrictEqual(row, registration.result) || row?.stopHead !== head ||
      row.infrastructureStage !== 'tester' || task.branch !== r.branch ||
      fs.realpathSync(path.resolve(config.worktreeRoot, task.wt)) !== wt) fail('invalid tester evidence');
  const profiles = req.adapter?.hostChecks;
  const policy = profiles ? { ...config, codexHostProfiles: profiles } : config;
  const proof = cp.inputs(task, { wt, dir: path.dirname(source.brief) }, policy, git);
  const point = cp.capture(row, head, proof, proof, r.count, true);
  if (!point) fail('missing tester evidence');
  if (r.continuation) {
    if (!require('util').isDeepStrictEqual(r.continuation, point)) fail('tester checkpoint changed');
  } else {
    // 0.4.62 never wrote a checkpoint above the limit. Explicit attestation is the only migration.
    const prior = r.decisions?.at(-1);
    if (r.testerPolicy || req.args.tasks.length !== 1 || req.pluginVersion !== '0.4.62' || !task.analystFirst || row.analysis?.mode !== 'run' ||
        !prior || !r.successors?.some(x => x.source === prior.run && x.run === run) ||
        task.restartOf !== prior.run || row.counts.rejections !== (task.prior?.rejections || 0) ||
        !require('util').isDeepStrictEqual({ ...req.args.config, pluginRoot: config.pluginRoot,
          scriptsDir: config.scriptsDir }, JSON.parse(JSON.stringify(config)))) fail('no eligible legacy checkpoint');
  }
  return point;
}

function exactRestart(t, counts) {
  if (!counts || !same(t.prior, counts) || t.priorReason !== undefined ||
      typeof t.start !== 'string' || !t.start.trim() || t.resume || t.resumeAt || t.resumeSince || t.head)
    fail('expected exact prior and coordinator start');
}

function stopWorktree({ wt, branch }, repo, head, { requireClean = true } = {}) {
  if (common(wt) !== common(repo) || fs.realpathSync(git(wt, 'rev-parse', '--show-toplevel')) !== wt ||
      git(wt, 'rev-parse', 'HEAD') !== head || git(wt, 'symbolic-ref', '--short', 'HEAD') !== branch ||
      (requireClean && git(wt, 'status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none')))
    fail('invalid or dirty stop worktree');
}

function confirmedRestart(dir, key, run, recovery = false) {
  const load = name => {
    try { return maybeRun(dir, 'handoff.restart' + name + '-' + key); }
    catch { fail('restart confirmation mismatch'); }
  };
  const claim = load(''), confirmation = load('.confirmed');
  const records = recovery ? [claim, load('.confirming'), confirmation] : [claim, confirmation];
  if (!receipts.isToken(claim?.token) || typeof confirmation?.digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(confirmation.digest) ||
      records.some(x => x?.runId !== run || x.task !== key || x.effect !== 'restart' || x.token !== claim.token))
    fail('restart confirmation mismatch');
  return { confirmation, records };
}

const receiptIdentity = (dir, repo, shared, key, run, head, branch) => [dir, repo, shared, key, run, head, branch];
const restartConfirmationBinding = (identity, records) => receipts.digest(JSON.stringify([identity, ...records]));

function withRestartAdmission(req, key, write) {
  const dir = profile(true);
  if (dir !== req.profile) fail('restart handoff belongs to another coordinator profile');
  return project(dir, req.args.config)(({ tasks, repo, shared }, skipWrite) => {
    skipWrite();
    const row = tasks.find(t => t.key === key);
    if (!row || row.run !== req.runId) fail('stale restart');
    return write(receiptIdentity(dir, repo, shared, key, req.runId, row.head, row.branch));
  });
}

// Recovery runs under the same project lock as publication and admission of a successor.
function checkedRestart(dir, identity, previous, { observed, inspect = false } = {}) {
  const [, , , key, run] = identity;
  const { confirmation, records } = confirmedRestart(dir, key, run, true);
  const binding = restartConfirmationBinding(identity, records);
  const marker = path.join(dir, 'handoff.restart.validated-' + key + '.json');
  const versioned = records.some(record => Object.hasOwn(record, 'version'))
    || fs.lstatSync(marker, { throwIfNoEntry: false });
  if (!versioned) {
    if (!inspect && ((previous ?? observed) !== binding || (observed !== undefined && observed !== binding)))
      fail('archived restart requires the owner decision for this confirmation');
    return { confirmation, binding };
  }
  if (inspect || observed !== undefined) fail('archive decision applies only to archived confirmations');
  if (![undefined, 1].includes(records[0].version) || records[1].version !== 1 || confirmation.version !== 1 ||
      (previous !== undefined && previous !== binding)) fail('restart confirmation mismatch');
  try {
    syncVerifiedText(marker, bytes => {
      if (!same(JSON.parse(bytes), { version: 1, binding })) throw Error('restart confirmation mismatch');
    });
    fsyncDir(dir);
  } catch (e) { fail('restart confirmation marker unavailable: ' + e.message); }
  return { confirmation, binding };
}

const receiptFile = (dir, ...fields) => receipts.privateFile(dir, receiptIdentity(dir, ...fields));
const readRun = (dir, name) => JSON.parse(readText(path.join(dir, name + '.json')));
function maybeRun(dir, name) {
  try { return readRun(dir, name); } catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
}

function loadRestartReceipt(dir, cfg, t, ctx) {
  return project(dir, cfg)(({ tasks, repo, shared }, skipWrite) => {
    skipWrite();
    const r = tasks.find(x => x.key === t.key);
    const entry = r?.restartReissues?.find(x => x.run === t.restartOf);
    if (r?.state === 'active') fail('restart is busy: unsettled run ' + r.run);
    if (!entry || entry.revoked || r.run !== t.restartOf || r.branch !== t.branch ||
        r.wt !== fs.realpathSync(ctx.wt)) fail('no active restart receipt for this task');
    stopWorktree(r, repo, entry.head);
    const identity = receiptIdentity(dir, repo, shared, t.key, entry.run, entry.head, entry.branch);
    const token = receipts.read(receipts.privateFile(dir, identity), identity);
    if (!token || receipts.digest(token) !== entry.digest) fail('restart receipt is missing or changed');
    return token;
  });
}

function stopSource(dir, config, repo, row, run, head, branch) {
  const CB = require('./chain-brief');
  const runs = fs.realpathSync(path.join(config.sharedDir, 'runs'));
  const source = CB.evidence(runs, run, row.key);
  if (!source) fail('no matching stopped registration');
  const req = readRun(source.runDir, 'request'), done = readRun(source.runDir, 'results');
  const rec = readRun(source.runDir, 'tasks/' + row.key);
  const result = done.results.find(x => x.task === row.key);
  const task = req.args.tasks.find(t => t.key === row.key);
  if (req.host !== 'codex' || req.profile !== dir || req.coordinatorVersion !== 1 ||
      common(req.args.config.repoDir) !== common(repo) || req.runId !== run || done.exitCode !== 3 ||
      done.admission?.tasks?.[row.key] !== 'held' || rec.state !== 'ended' || !same(result, rec.result) ||
      result?.status !== 'stopped' || result.why !== 'preconditions' || result.stopHead !== head ||
      task.branch !== branch || row.branch !== branch ||
      fs.realpathSync(path.resolve(req.args.config.worktreeRoot, task.wt)) !== row.wt)
    fail('invalid coordinator preconditions stop');
  return { runs, source, rec };
}

function followsStop(candidate, source, rec, later) {
  const registeredAt = later.since || later.endedAt;
  return later.reconcile?.restartOf === source.runId ||
    (candidate.brief === source.brief && typeof rec.endedAt === 'string' &&
      typeof registeredAt === 'string' && registeredAt > rec.endedAt);
}

function registeredRestart(dir, row, run, { runs, source, rec }) {
  const CB = require('./chain-brief');
  const busy = { state: 'busy', why: 'successor registration is unresolved' };
  try {
    const successors = row.successors || [];
    const linked = successors.filter(x => x.source === run);
    let next;
    if (linked.length) {
      // Later admissions cannot invalidate the registration of this immediate successor.
      const id = linked[0].run;
      if (linked.length !== 1 || !CB.validId(id) || id === run ||
          successors.some(x => x.run === id && x.source !== run)) return busy;
      next = CB.evidence(runs, id, row.key);
      if (!next) return busy;
    } else {
      const direct = [], legacy = [];
      for (const candidate of CB.registered(runs, row.key, run)) {
        const later = readRun(candidate.runDir, 'tasks/' + row.key);
        const predecessors = new Set(successors.filter(x => x.run === candidate.runId).map(x => x.source));
        if (later.reconcile?.restartOf !== undefined) predecessors.add(later.reconcile.restartOf);
        if (predecessors.has(run)) {
          if (predecessors.size > 1) return busy;
          direct.push(candidate);
        } else if (!predecessors.size && followsStop(candidate, source, rec, later)) {
          legacy.push(candidate);
        }
      }
      const matches = direct.length ? direct : legacy;
      if (!matches.length && row.state !== 'active' && row.run === run) return null;
      if (matches.length !== 1) return busy;
      next = matches[0];
    }
    const registration = readRun(next.runDir, 'tasks/' + row.key);
    const req = readRun(next.runDir, 'request');
    const task = req.args.tasks.find(t => t.key === row.key);
    const reply = maybeRun(next.runDir, 'start-reply');
    const done = maybeRun(next.runDir, 'results');
    if ((task.restartOf !== undefined && task.restartOf !== run) ||
        (registration.reconcile?.restartOf !== undefined && registration.reconcile.restartOf !== run) ||
        req.host !== 'codex' || req.coordinatorVersion !== 1 || req.profile !== dir || req.runId !== next.runId ||
        common(req.args.config.repoDir) !== common(row.wt) || task.branch !== row.branch ||
        fs.realpathSync(path.resolve(req.args.config.worktreeRoot, task.wt)) !== row.wt ||
        (reply?.runId !== next.runId || reply.runDir !== next.runDir || reply.tasks?.[row.key] !== 'held') &&
        done?.admission?.tasks?.[row.key] !== 'held') return busy;
    return { state: 'registered', runId: next.runId };
  } catch {
    // Conflicting or unreadable registration evidence cannot authorize a second successor.
    return busy;
  }
}

function reissueRestart(cmd, config, key, run, head, branch, reason, extra) {
  const CB = require('./chain-brief');
  const inspect = cmd === 'inspect-restart-confirm';
  const revoke = cmd === 'revoke-restart';
  const observed = extra[1];
  if (!CB.validId(key) || !CB.validId(run) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head) ||
      !branch?.trim() || (inspect ? reason !== undefined : !reason?.trim()) ||
      (extra.length && (cmd !== 'reissue-restart' || extra.length !== 2 ||
        extra[0] !== '--observed-confirmed' || !/^[a-f0-9]{64}$/.test(observed))))
    fail('expected ' + cmd + ' CONFIG KEY RUN HEAD BRANCH' + (inspect ? '' : ' REASON'));
  const dir = profile(true);
  const update = project(dir, config);
  const outcome = update(({ tasks, repo, shared }, skipWrite) => {
    const row = tasks.find(t => t.key === key);
    if (!row) fail('no matching task');
    const stop = stopSource(dir, config, repo, row, run, head, branch);
    const entry = row.restartReissues?.find(x => x.run === run);
    if (revoke && entry && (entry.head !== head || entry.branch !== branch))
      fail('restart receipt belongs to a different stop');
    const next = registeredRestart(dir, row, run, stop);
    if (next) {
      if (inspect) fail('restart already has a successor or unresolved registration');
      skipWrite();
      if (next.state === 'registered')
        receipts.remove(receiptFile(dir, repo, shared, key, run, head, branch));
      return { runId: run, ...next, task: key };
    }
    if (!['idle', 'blocked'].includes(row.state) || !CB.pointsTo(stop.source, CB.pointer(stop.source.brief)))
      fail('stale coordinator stop');
    stopWorktree(row, repo, head, { requireClean: !revoke });
    const point = coordinatorPoint(row, config, head);
    if (point.record.route !== 'coordinator' || !point.counts) fail('expected diagnosed coordinator stop');
    const identity = receiptIdentity(dir, repo, shared, key, run, head, branch);
    // Revocation relies on the registered generation at this stop. Issuance requires a durable confirmation.
    const binding = revoke ? undefined :
      checkedRestart(stop.source.runDir, identity, entry?.confirmationBinding, { observed, inspect }).binding;
    if (inspect) {
      skipWrite();
      return { binding };
    }
    const file = receipts.privateFile(dir, identity);
    if (revoke) {
      if (!entry) fail('no active restart receipt to revoke');
      entry.revoked ||= { reason, at: new Date().toISOString() };
      return { state: 'revoked', runId: run, task: key };
    }
    if (entry?.revoked) {
      return { state: 'revoked', runId: run, task: key };
    }
    if (entry) {
      const proof = receipts.read(file, identity);
      if (!proof || receipts.digest(proof) !== entry.digest) fail('restart receipt is missing or changed');
      entry.confirmationBinding = binding;
    } else {
      const digest = receipts.prepare(file, identity);
      (row.restartReissues ||= []).push({ run, head, branch, digest, confirmationBinding: binding, reason, at: new Date().toISOString() });
    }
    return { state: 'reissued', runId: run, task: key };
  });
  if (outcome.state === 'revoked') {
    // Reconcile cleanup only after the revocation is durable.
    update(({ repo, shared }, skipWrite) => {
      skipWrite();
      receipts.remove(receiptFile(dir, repo, shared, key, run, head, branch));
    });
  }
  console.log(JSON.stringify(outcome));
}

function ownerStop(r, config, head, profileDir, repo, ctx, kind = 'cybersecurity-risk') {
  const CB = require('./chain-brief');
  const CO = require('./chain-coordinator');
  const { key, run, wt, branch, count } = r;
  const eligible = count >= 3 ? (kind === 'cybersecurity-risk' || (kind === 'ordinary' && r.refusalWindows?.at(-1)?.events.length >= 2)) && r.state === 'blocked' : r.state === 'idle';
  if (!eligible || !CB.validId(run) || !CB.validId(key) || !head || r.head !== head)
    fail('no matching owner stop');
  stopWorktree(r, repo, head);

  const runs = fs.realpathSync(path.join(config.sharedDir, 'runs'));
  const load = (id, name) => JSON.parse(readText(path.join(runs, id, name + '.json')));
  const registered = CB.registered(runs, key);
  const current = registered.filter(source => CB.pointsTo(source, CB.pointer(source.brief)));
  const source = current[0];
  if (current.length !== 1 || source.runId !== run ||
      (ctx && source.brief !== fs.realpathSync(path.join(ctx.dir, 'BRIEF.md'))) ||
      r.successors?.some(s => s.source === run))
    fail('stale owner stop registration');

  const req = load(run, 'request'), done = load(run, 'results'), rec = load(run, 'tasks/' + key);
  if (registered.some(candidate => {
    if (candidate.runId === run) return false;
    return followsStop(candidate, source, rec, load(candidate.runId, 'tasks/' + key));
  })) fail('stale owner stop registration');
  const task = req.args.tasks.find(t => t.key === key);
  const row = done.results.find(x => x.task === key);
  const counts = row?.counts;
  const rejections = counts?.rejections ?? 0;
  if (req.host !== 'codex' || req.profile !== profileDir || req.coordinatorVersion !== 1 ||
      done.exitCode !== 3 || done.admission?.tasks?.[key] !== 'held' || rec.state !== 'ended' ||
      !same(row, rec.result) || row?.status !== 'stopped' || row.stopHead !== head ||
      task.branch !== branch || fs.realpathSync(path.resolve(config.worktreeRoot, task.wt)) !== wt ||
      fs.realpathSync(path.resolve(req.args.config.worktreeRoot, task.wt)) !== wt ||
      !counts || typeof counts !== 'object' || Array.isArray(counts) || !Number.isSafeInteger(rejections) ||
      rejections < 0 || (kind !== 'ordinary' && count !== rejections + (counts.analyst === 'rejection' ? 2 : 0)))
    fail('invalid owner stop evidence');

  const decision = r.stopDecisions?.find(d => d.run === run);
  for (const id of decision?.failedRegistrations || []) {
    if (!CB.validId(id) || CB.admission(path.join(runs, id), id, load(id, 'request'), load(id, 'results'), key)?.tasks[key] !== 'refused')
      fail('owner stop registration outcome is unknown');
  }
  const action = CO.actions(source.runDir, req, { ...done, state: 'finished' }).find(x => x.task === key);
  if (!action || (action.cause || 'ordinary') !== kind || action.stage !== 'owner' || action.head !== head)
    fail('owner stop requires a cybersecurity-risk report routed to the owner');
  const raw = readText(action.report);
  const report = JSON.parse(raw);
  if (!CO.matchesReport(action, report) || report.route !== 'owner') fail('stale owner stop report');
  const digest = approvalDigest(r, [profileDir, source.brief, req.coordinatorVersion, count, raw]);
  return { cause: action.cause, report, counts, digest, ...(kind === 'ordinary' ? { reportHash: createHash('sha256').update(JSON.stringify(report)).digest('hex') } : {}) };
}

// A recorded diagnosis authorizes no launch by itself. begin still consumes the confirmed handoff.
function coordinatorReturn(r, config, t, head) {
  const CB = require('./chain-brief');
  if (!CB.validId(r.run)) return null;
  const dir = path.join(config.sharedDir, 'runs', r.run);
  const read = file => JSON.parse(readText(path.join(dir, file + '.json')));
  const req = read('request');
  if (!req.coordinatorVersion || !t.codexFacts) {
    // A missing protocol marker cannot convert a service refusal into a legacy restart.
    let done;
    try { done = read('results'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const row = done?.results?.find(x => x.task === r.key);
    const registration = read('tasks/' + r.key);
    const { interruption } = require('./codex-recovery');
    if ([row, registration.result].some(result => interruption(result)?.kind === 'cybersecurity-risk'))
      fail('coordinator diagnosis required for ' + r.run);
    return null;
  }
  const { record, counts } = coordinatorPoint(r, config, head);
  exactRestart(t, counts);
  return record;
}

function coordinatorPoint(r, config, head) {
  const dir = path.join(config.sharedDir, 'runs', r.run);
  const read = file => readRun(dir, file);
  const req = read('request'), done = read('results');
  const row = done.results.find(x => x.task === r.key);
  const registration = read('tasks/' + r.key);
  const action = require('./chain-coordinator').actions(dir, req, { ...done, state: 'finished' })
    .find(x => x.task === r.key);
  if (req.profile !== profile(true) || req.runId !== r.run || done.exitCode !== 3 ||
      done.admission?.tasks?.[r.key] !== 'held' || registration.state !== 'ended' ||
      !same(row, registration.result) || row?.status !== 'stopped' || row.stopHead !== head ||
      head !== r.head || action?.stage !== 'coordinator' || action.cause)
    fail('coordinator diagnosis required for ' + r.run);
  const record = JSON.parse(readText(action.report));
  if (record.token !== action.token || record.head !== head || record.runId !== r.run ||
      record.task !== r.key || !(record.route === 'coordinator' || (record.route === 'owner' && action.ownerAnswered))) fail('stale coordinator report');
  const counts = Object.hasOwn(row, 'counts') ? row.counts :
    legacyPreconditionPrior(dir, r.key, { ...r, profile: req.profile }, req, done);
  return { record, counts };
}

function analysisPoint(r, config, candidate, head = r.head, routed, proof = candidate?.restartToken) {
  const CB = require('./chain-brief');
  const AC = require('./analysis-check');
  const { key, run, wt } = r;
  const advanced = head !== r.head;
  const hash = raw => createHash('sha256').update(raw).digest('hex');
  const same = require('util').isDeepStrictEqual;
  const json = file => JSON.parse(readText(file));
  if (!CB.validId(key) || !CB.validId(run) || (r.count < 3 && !r.analysisHandoff && !routed) || r.testerApproval ||
      git(wt, 'rev-parse', 'HEAD') !== head || git(wt, 'symbolic-ref', '--short', 'HEAD') !== r.branch ||
      common(wt) !== common(config.repoDir) || git(wt, 'status', '--porcelain', '--untracked-files=all'))
    fail('invalid analysis worktree');
  const src = CB.evidence(fs.realpathSync(path.join(config.sharedDir, 'runs')), run, key);
  if (!src || !CB.pointsTo(src, CB.pointer(src.brief))) fail('stale analysis source');
  const req = json(path.join(src.runDir, 'request.json'));
  const done = json(path.join(src.runDir, 'results.json'));
  const row = done.results.find(x => x.task === key);
  const task = req.args.tasks.find(x => x.key === key);
  const registration = json(path.join(src.runDir, 'tasks', key + '.json'));
  const counts = (row && Object.hasOwn(row, 'counts')) ? row.counts : routed &&
    legacyPreconditionPrior(src.runDir, key, { ...r, profile: profile(true) }, req, done);
  const legacyMechanism = row?.decisionRequired === undefined && row?.counts?.mechanism === true &&
    typeof row.mechanism === 'string' && row.mechanism.trim() && !row.infrastructureStage && !row.signal &&
    !r.continuation && row.why === row.fail && typeof row.why === 'string' &&
    /^programmer [1-9][0-9]*m?: status mechanism again after the analyst's pass( made in an earlier run \(prior\.mechanism\))? - the coordinator decides on the mechanism: $/.test(
      row.why.slice(0, -row.mechanism.length)) && row.why.endsWith(row.mechanism);
  if (req.host !== 'codex' || req.profile !== profile(true) || done.exitCode !== 3 ||
      done.admission?.tasks?.[key] !== 'held' || registration?.state !== 'ended' ||
      !same(row, registration.result) || row?.status !== 'stopped' || row.stopHead !== r.head ||
      (r.analysisHandoff && (!row.analysisHandoff || !row.decisionRequired || advanced)) ||
      (!advanced && !routed && !row.decisionRequired && !legacyMechanism) || !counts || task.branch !== r.branch ||
      fs.realpathSync(path.resolve(config.worktreeRoot, task.wt)) !== wt) fail('invalid stopped task');
  let advance;
  if (advanced) {
    if (!/^[a-f0-9]{40}$/.test(head) || !/^[a-f0-9]{40}$/.test(r.head) || r.continuation ||
        row.why !== 'programmer: an answer is needed' || !Array.isArray(row.questions) ||
        !row.questions.some(q => typeof q === 'string' && q.includes('coordinator:')))
      fail('expected a programmer handoff to the coordinator');
    // Walk actual commit parents, excluding unrelated histories, merges and replacement refs.
    const lines = git(wt, '--no-replace-objects', 'rev-list', '--parents', r.head + '..' + head).split('\n');
    let cursor = head;
    const commits = [];
    for (const line of lines) {
      const parts = line.split(' ');
      if (parts.length !== 2 || parts[0] !== cursor) fail('expected a linear advance');
      commits.unshift(cursor);
      cursor = parts[1];
    }
    if (cursor !== r.head || !commits.length) fail('advance does not descend from stopped HEAD');
    const evidence = readText(path.join(path.dirname(src.brief), 'advance-' + run + '.md'));
    const header = ['Codex-advance:', key, run, r.head, ...commits].join(' ') + '\n';
    if (!evidence.startsWith(header) || !evidence.slice(header.length).trim()) fail('missing coordinator evidence');
    advance = { sourceHead: r.head, targetHead: head, commits, evidence: hash(evidence), stop: hash(JSON.stringify(row)) };
  }
  const previous = r.checkedSource || r.decisions?.at(-1);
  const reuse = routed && !advanced && !row.decisionRequired && !row.analysisHandoff &&
    (row.why === 'preconditions' || row.infrastructureStage) && previous?.analysisDigest &&
    previous.head === head && task.analysis === candidate.analysis &&
    r.successors?.at(-1)?.run === run && r.successors.at(-1).source === task.restartOf;
  const sourceRun = reuse ? previous.run : run;
  if (!CB.validId(sourceRun)) fail('invalid analysis source');
  const analysis = path.join(path.dirname(src.brief), 'analysis-' + sourceRun + '.md');
  const text = readText(analysis), sha = hash(text);
  // A preflight correction may change the brief. Authenticate the original header against the ledger.
  const brief = reuse ? text.split('\n', 1)[0].split(' ').at(-1) : hash(readText(src.brief));
  if (!text.startsWith('Codex-return: ' + [key, sourceRun, head, brief].join(' ') + '\n') ||
      !text.slice(text.indexOf('\n')).trim()) fail('analysis source changed');
  const { report, records } = AC.closureEvidence(config.sharedDir, analysis, key, sourceRun, head, wt);
  const fields = ['key','branch','base','kind','security','accept','spec','useCases','feature','title','mode'];
  if (candidate && (candidate.analysis !== analysis || candidate.restartOf !== run || !proof ||
      candidate.analystFirst || candidate.noAnalysis || candidate.resumeAt || candidate.useCasesFirst ||
      candidate.mode === 'light' || !same(candidate.prior, counts) ||
      fields.some(k => !same(task[k], candidate[k])))) fail('checked task changed');
  const files = [task.useCases, ...[task.spec || []].flat()].filter(Boolean);
  const point = { ...(advance ? { advance } : {}), ...(legacyMechanism ? { stop: hash(JSON.stringify(row)) } : {}), analysis, sha, brief, count: r.count, counts, check: records.at(-1).digest,
    evidence: hash(JSON.stringify([records, report, fields.map(k => task[k]), files.map(readText)])) };
  if (reuse) {
    const source = { ...r, run: sourceRun };
    if (approvalDigest(source, point) !== previous.analysisDigest) {
      // Historical host stops omitted zero counters. Authenticate the admitted shape against the original digest.
      if (row.infrastructureStage !== 'host' || !task.prior ||
          !same(row.counts, Object.fromEntries(Object.entries(task.prior).filter(([key, value]) =>
            value !== 0 || !['testerReds', 'trainReds', 'rejections'].includes(key)))))
        fail('prior analysis evidence changed');
      point.counts = task.prior;
      if (approvalDigest(source, point) !== previous.analysisDigest) fail('prior analysis evidence changed');
    }
  }
  return reuse ? { ...point, sourceRun } : point;
}

function approvalDigest(r, point) {
  return createHash('sha256').update(JSON.stringify([r.key, r.run, r.head, r.branch, r.wt, point])).digest('hex');
}

function admin([cmd, file, key, run, head, reason, digest, ...extra]) {
  const { config, errors } = require('./config').load(file);
  if (!config || errors.length) fail(errors.join(', '));
  if (['reissue-restart', 'revoke-restart', 'inspect-restart-confirm'].includes(cmd))
    return reissueRestart(cmd, config, key, run, head, reason, digest, extra);
  if (cmd === 'init') {
    const home = process.env.CODEX_HOME;
    if (!home || !path.isAbsolute(home)) fail('set an absolute CODEX_HOME');
    fs.mkdirSync(config.sharedDir, { recursive: true });
    fs.mkdirSync(path.join(home, 'codis-review'), { recursive: true, mode: 0o700 });
    return project(profile(true), config)(null, true);
  }
  if (cmd === 'answer-owner') {
    if (!reason?.trim() || !digest) fail('expected answer-owner CONFIG KEY RUN HEAD ANSWER TOKEN');
    const dir = profile(true);
    project(dir, config)(({ tasks, repo }) => {
      const row = tasks.find(task => task.key === key);
      if (!row || row.run !== run || row.ownerAnswers?.some(answer => answer.run === run))
        fail('missing, stale or already answered stop');
      const point = ownerStop(row, config, head, dir, repo, undefined, 'ordinary');
      if (point.report.token !== digest) fail('owner report changed');
      (row.ownerAnswers ||= []).push({ run, head, reason, reportHash: point.reportHash, at: new Date().toISOString() });
    });
    return;
  }
  if (cmd === 'inspect-stop' || cmd === 'approve-stop') {
    const dir = profile(true);
    const inspect = cmd === 'inspect-stop';
    if (!inspect && (!reason?.trim() || !digest)) fail('expected approve-stop CONFIG KEY RUN HEAD REASON DIGEST');
    const point = project(dir, config, inspect)(({ tasks, repo }) => {
      const row = tasks.find(x => x.key === key);
      if (!row || row.run !== run) fail('no matching owner stop');
      const point = ownerStop(row, config, head, dir, repo);
      if (inspect) return point;
      if (point.digest !== digest) fail('owner stop approval digest changed');
      if (row.stopDecisions?.some(d => d.run === run)) fail('owner stop already approved');
      (row.stopDecisions ||= []).push({ run, head, cause: point.cause, reason, digest, at: new Date().toISOString() });
    });
    if (inspect) console.log(JSON.stringify(point));
    return;
  }
  if (cmd === 'inspect-analysis' || cmd === 'inspect-advance') {
    const row = project(profile(true), config, true)(({ tasks }) => tasks.find(x => x.key === key));
    if (!row || row.state !== 'blocked' || row.run !== run || !head || (row.head !== head) !== (cmd === 'inspect-advance')) fail('no matching blocked run');
    const point = analysisPoint(row, config, undefined, head);
    console.log(JSON.stringify({ ...point, digest: approvalDigest(row, point) }));
    return;
  }
  if (cmd === 'inspect-tester') {
    const row = project(profile(true), config, true)(({ tasks }) => tasks.find(x => x.key === key));
    if (!row || row.run !== run || row.head !== head) fail('no matching tester stop');
    const point = testerPoint(row, config);
    console.log(JSON.stringify({ ...point, digest: approvalDigest(row, point) }));
    return;
  }
  if (!['approve', 'approve-analysis', 'approve-advance', 'approve-tester', 'recover'].includes(cmd) || !reason || !reason.trim()) fail('expected approve|approve-analysis|approve-advance|approve-tester|recover CONFIG KEY RUN HEAD REASON [DIGEST]');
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
    if (!r || r.state !== 'blocked' || r.run !== run || !head || (r.head !== head) !== (cmd === 'approve-advance')) fail('no matching blocked run');
    if (r.analysisHandoff && cmd !== 'approve-analysis') fail('checked coordinator return required');
    if (cmd === 'approve-analysis' || cmd === 'approve-advance') {
      if (r.continuation || digest !== approvalDigest(r, analysisPoint(r, config, undefined, head))) fail('analysis approval digest changed');
    }
    if (cmd === 'approve-tester') {
      const point = testerPoint(r, config);
      if (digest !== approvalDigest(r, point)) fail('tester approval digest changed');
      r.continuation = point;
      r.testerApproval = point.digest;
    }
    r.state = 'approved';
    (r.decisions ||= []).push({ run, head: r.head, reason,
      ...(cmd === 'approve-advance' ? { targetHead: head, analysisDigest: digest } : {}),
      ...(cmd === 'approve-analysis' ? { analysisDigest: digest } : {}), ...(r.testerApproval ? { testerDigest: digest } : {}), at: new Date().toISOString() });
  });
}

module.exports = { profile, open, disposition, loadRestartReceipt, withRestartAdmission, restartConfirmationBinding };
if (require.main === module) {
  try { admin(process.argv.slice(2)); }
  catch (e) { process.stderr.write(e.message + '\n'); process.exitCode = 1; }
}
