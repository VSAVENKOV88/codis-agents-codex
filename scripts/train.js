#!/usr/bin/env node
'use strict';
// The train dispatcher (p-train, part C1). Branches whose review is accepted wait in one queue per project; a train is
// one full guard run of a temporary commit "head of the arc branch + every ready branch", and a green train moves the
// arc branch to exactly the tree that ran. Trains go one at a time ("a train leaves as soon as the previous one is
// back and a branch is ready"); a branch that arrives while a train is in transit rides the next one.
//
// Interface (shared with the chain, p-train-c3), all under <sharedDir>/train/:
//   queue/<ms>-<task>.json   {task, branch, head, base, dir, enqueuedAt} - written through a temporary file + rename;
//                            the order of the names is the order of arrival. base = the arc branch, dir = the task folder.
//   result/<task>-<head>.json {verdict, task, branch, head, base, train, sha, ref, arc, log, passengers, merged?,
//                            reason?, files?, guards?, attribution?, partner?, partnerBranch?, pair?}; verdict green |
//                            green-unmerged | conflict | red | seam (the attribution of a red train, below). A result is
//                            written before its queue entry is removed.
//   lock/                    the dispatcher's lock: mkdir is atomic (macOS has no flock(1)); lock/owner.json names the
//                            holder {pid, child, pgid, train, base, wt, since, by?}; by: 'watch' when train.js watch took it; base = the arc branch the train moves,
//                            written as soon as the train has chosen it, before the arc head is read (the session hook
//                            refuses a commit or a reset of that branch while the holder lives: scripts/hooks/guard-bash.js;
//                            the reading of the lock is scripts/train-lock.js). A holder whose pid, child and process group (any
//                            process of it, unless it is the waiter's own group) are all gone is dead:
//                            the next dispatcher breaks its lock under lock.break (a second mkdir lock naming its pid in
//                            lock.break/owner.json, the holder rechecked inside, so a fresh lock is never removed; a break
//                            lock is removed by others only when its pid is gone, or it has no pid and is older than 60 s)
//                            by renaming it to lock.dead-<pid>-<ms>; then, under its own lock, it removes the dead train's
//                            worktree, its attribution refs refs/runs/train/<id>-<label> and that directory, and departs -
//                            the passengers were never taken out of the queue.
//   halt                     {reason, train, log, at, verdict?, guards?, attribution?}: the queue stands until the
//                            coordinator runs `resume`. Written on the environment (the run's exit 69, 124, 77, 78, 72,
//                            73, 64, 66, or a signal: no code or 128+n; a red exit whose log has no tally; the worktree
//                            could not be made; an attribution run that could not run), on a git error while building
//                            the train, on arc-red (verdict arc-red: `await` prints it), and on a red train the
//                            attribution cannot decide (verdict coordinator: several red pairs, a guard now red now green,
//                            more than three passengers, one passenger green alone, no repeated red named). The passengers without a result stay in the queue.
//   trains/<id>.json, logs/<id>.txt   the record and the log of every train.
//   waiters/<task>-<head>-<pid>.json  {pid, procStart, state: waiting | claimed | left, at} (p-verdict-orphan-a): written
//                            by a `ride` or an `await` of its own entry when it starts to wait; on its exit marked, never
//                            removed: claimed when it took its own result, else left. A killed waiter leaves it waiting.
//                            procStart is the start of the process as now - etime of `LC_ALL=C ps -o etime=` (no locale:
//                            `lstart` is localized under ru_RU.UTF-8 and Date cannot read it); a waiter is alive when it is
//                            waiting, its pid is alive and its start now is within 2 s of procStart (a reused pid is not).
//                            Removed by whoever takes the result (after claimedAt is written) and, for the other heads
//                            of the task, by the enqueue of a new head.
//   A result is a verdict without an addressee when it is not taken (no claimedAt: neither a ride or an await printed it
//   as its own, nor `ack`), there is at least one waiter file of its task and head (an entry of an older ride has none:
//   never an orphan), none of them is a live waiting process, and it is not superseded (another head of the task, queued
//   or decided, with a later enqueuedAt - finish copies the entry's enqueuedAt into the result). `status` names such
//   verdicts, `watch` (the coordinator's background wait) ends on a new one. Why: cvy-text-reader-1 2026-11-03 - its ride
//   left with 75 under a halt, its entry rode the next train, the verdict red came at 15:17 and nobody waited for it; the
//   coordinator found it and relaunched at 15:41.
// There is no daemon: the dispatcher is whoever takes the lock - the waiting step of a chain (`await`) or a `run`; after
// its train it releases the lock and the next waiter takes it.
//
// A train (one call that holds the lock):
//   1. The queue in the order of arrival, without the entries that already have a result; the arc branch is that of the
//      first entry (base), the passengers are the entries of that base. The arc head is read now (it may have moved
//      since the entries were queued).
//   2. Each passenger is merged into the chain without a worktree and without writing any branch:
//      git merge-tree --write-tree (rc 0: the tree; rc 1: a conflict, --name-only names the files) and git commit-tree
//      with the parents "chain so far" and "the head of the queue" - the head the review accepted, even when the branch
//      has moved since (that difference goes into the log). A conflicting passenger leaves with the result conflict and
//      its files; the others ride. Nobody left -> no train. Any other git failure (no common ancestor, a missing object)
//      -> no train, the halt with "git: ...".
//   3. The train commit gets refs/runs/train/<id> (never a branch or a tag) and a temporary worktree
//      <worktreeRoot>/train-<id> detached at it, with the ignored data cloned (wt-setup.sh --detach, never a symlink);
//      guards-all.sh runs there as it is - on the remote runner when the project has one, else in a heavy slot here,
//      with the rerun of new reds, the known reds and the quarantine of any full run. The worktree is removed afterwards,
//      only the one this train made, by its path.
//   4. Green: every passenger gets green with the train's log (the header names the arc head and each passenger's head;
//      a copy goes into the task folder), and the arc branch moves to the train commit - only if its head has not moved
//      since the departure:
//        not checked out anywhere -> git update-ref refs/heads/<arc> <train> <old> (compare-and-swap);
//        checked out in a worktree -> git -C <that worktree> merge --ff-only <train>, and only when that worktree has no
//          tracked changes (a bare update-ref there leaves its index at the old tree: its next commit would undo the
//          train); a refusal of ff-only, or tracked changes -> green-unmerged with the reason, for the coordinator, who
//          merges refs/runs/train/<id>.
//      The arc head moved during the run (or the compare-and-swap lost) -> nobody gets a verdict: the tree that ran is
//      not the one that would be merged, so the passengers ride the next train on the new head.
//   5. Red: the attribution and the seam (redTrain below, p-train-c2).
//
// usage: train.js enqueue --task <t> --branch <b> --head <sha> --base <arc> [--dir <task folder>]
//          -> the entry (same task and head already queued: kept; another head of the task: replaced; a result for this
//             task and head already there: printed, nothing queued); refused before the queue (exit 65) when base is a
//             protected branch or not a branch of the repository; a queue that cannot be written -> exit 74. A branch
//             rides the same way whichever host its roles ran on; --requires-isolation is an unknown option (64).
//        train.js ride (the same arguments)     -> the chain after the review (p-train-c3): enqueue + await, the exit code is
//             the verdict: 0 green, 10 green-unmerged, 11 red, 12 seam (after the partner's own result: the fix starts on
//             the arc head that holds it), 13 conflict, 14 arc-red, 15 coordinator, 75 the queue halted (environment)
//        train.js run                         -> one dispatch; JSON {departed, train?, sha?, verdict?, passengers?, ...}
//        train.js await --task <t> --head <sha> [--poll <s>]
//          -> waits for the result of this entry, dispatching trains while it waits; prints the result JSON, or
//             {verdict: environment, halted: true, reason} while the queue is halted (the entry stays); exit 0;
//             no entry and no result -> exit 66. A ride and an await write their waiter file and take (claimedAt) the
//             result they print as their own; a ride takes it only when its exit code is that result's verdict.
//        train.js status [--target <ref-or-sha>] -> the halt, the lock (its train and arc) and the queue (each entry with
//             "waiter pid N alive" or "no live waiter" when it has waiter files), the detached watches, then "verdicts
//             without an addressee"; stand freshness uses only the explicit target
//        train.js resume                      -> the coordinator: removes the halt; names the entries without a live waiter
//        train.js ack --task <t> --head <sha> -> the coordinator takes a verdict by hand (claimedAt); no result -> exit 66
//        train.js watch --detach [--poll <s>] -> starts the watch below as a process of its own session, its output in
//             <sharedDir>/train/logs/watch-<time>.log, its record in <sharedDir>/train/watches/<pid>.json, prints
//             {pid, log} and exits 0: the background of a coordinator whose shell tool has none (Codex, where a command
//             still attached to a turn dies with the turn); while a detached watch for the same target lives it prints that one
//             {pid, log, running: true} and starts none; status names each detached watch: alive, ended with its event,
//             or gone without an event
//        train.js watch [--poll <s>]          -> the coordinator's background wait: dispatches trains like any waiter (it
//             is no waiter itself and takes nothing) and exits 0 with {orphans: [...]} on a verdict without an addressee
//             that was not there when it started, or with {halt, entriesWithoutWaiter} on a halt that was not there
//             when it started and leaves an entry whose waiters are all gone without reporting it (none alive, none
//             left with 75/14/15 after the halt came), or {stand} on a new stale snapshot of --target; events use
//             the poll of await, and stand refs are resolved anew each time
// The project config is found as config.js finds it (CODIS_AGENTS_CONFIG first); no config -> exit 78.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { randomUUID } = require('crypto');
const TG = require('./trusted-git');
const C = require('./config');
const GR = require('./guards-result');
const TL = require('./train-lock');
const TW = require('./train-wake');

const H = __dirname;
const STALE_MS = 60000;
// Exit codes of guards-all.sh that are the environment, not the product (role-chain.js ENV_RC, guards-remote.js 69),
// plus its usage and missing-worktree codes, which here mean the dispatcher's own setup failed.
const ENV_RC = new Set([69, 124, 77, 78, 72, 73, 64, 66]);
// A run ended by a signal: node reports no code (rc null), and a shell that dies by signal n, or the slot trap of
// guards-all.sh (slots.zsh: INT/TERM/HUP -> exit 143), exits 128+n (POSIX: the status of a command killed by a signal
// is above 128). Either way the run was cut off before its tally: the environment, never a red train (D19).
const SIGNAL_NAME = Object.fromEntries(Object.entries(os.constants.signals).map(([k, v]) => [v, k]));
const bySignal = (rc) => rc === null || (Number.isInteger(rc) && !!SIGNAL_NAME[rc - 128]);

const die = (rc, m) => { process.stderr.write(`train: ${m}\n`); process.exit(rc); };
const readJ = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const writeAtomic = (f, data) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const t = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(t, typeof data === 'string' ? data : JSON.stringify(data, null, 1) + '\n');
  fs.renameSync(t, f);
};
// The liveness of a holder - pid, child, process group (coordinator's decision for c3) - is one rule with the session
// hook's: scripts/train-lock.js.
const { alive, holderAlive, procStart, START_SLACK_MS } = TL;
const OWN_PGID = TL.ownPgid();
const ageMs = (f) => { try { return Date.now() - fs.statSync(f).mtimeMs; } catch { return 0; } };
const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');

const { freshness, freshnessText } = require('./stand');
const { hash } = TW;
// Observations are scoped to the pinned project and explicit target, never inferred from train history.
// A notification claims its snapshot once; observing fresh rearms that target after a manual rebuild.
function observeStand(P, target, notify = false, onFailure = () => {}) {
  const stand = freshness(P.c, { target, env: P.env });
  if (!stand) return null;
  const scope = hash([P.c.configPath, P.c.stand.project, target || null]);
  const prefix = `stand-notified-${scope}-`;
  const key = hash([stand.targetSha, stand.imageBase, stand.state, stand.files]);
  let event = false;
  try {
    writeAtomic(path.join(P.D, `stand-observation-${scope}.json`), stand);
    if (stand.state === 'fresh') {
      for (const name of fs.readdirSync(P.D)) if (name.startsWith(prefix)) fs.rmSync(path.join(P.D, name), { force: true });
    } else if (notify && stand.state === 'stale') {
      try { fs.writeFileSync(path.join(P.D, prefix + key), '', { flag: 'wx' }); event = true; }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
  } catch (e) {
    // Failure to save a diagnostic must not change the code verdict or silently lose a stale notification.
    console.error(`stand notification state unavailable: ${e.code || 'write failed'}`);
    event = notify && stand.state === 'stale';
    if (event) onFailure();
  }
  return { ...stand, event };
}

function project(configPath) {
  const file = configPath ? path.resolve(configPath) : C.find();
  if (!file) die(78, 'no project config (.claude/codis-agents.json) found');
  const r = C.load(file);
  if (!r.config || r.errors.length) die(78, `project config ${file}: ${r.errors.join('; ')}`);
  const c = r.config, D = path.join(c.sharedDir, 'train');
  return { c, D, Q: path.join(D, 'queue'), RES: path.join(D, 'result'), LOGS: path.join(D, 'logs'), TR: path.join(D, 'trains'),
    LOCK: path.join(D, 'lock'), HALT: path.join(D, 'halt'), W: path.join(D, 'waiters'), WATCH: path.join(D, 'watches'), env: Object.assign({}, process.env, { CODIS_AGENTS_CONFIG: c.configPath }) };
}

const git = (P, cwd, args, opts = {}) => {
  const r = TG.run(['-C', cwd, ...args], Object.assign({ encoding: 'utf8', env: P.env, maxBuffer: 64 * 1024 * 1024 }, opts));
  return { rc: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() || (r.error ? r.error.message : '') };
};
const rev = (P, ref) => { const r = git(P, P.c.repoDir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]); return r.rc === 0 ? r.out : ''; };

const TASK = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// A full object name: 40 hex digits (SHA-1), or 64 in a SHA-256 repository (git init --object-format=sha256), as the
// chain's FULL_SHA (workflows/role-chain.js).
const SHA = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const branchOk = (b) => typeof b === 'string' && !b.startsWith('-') && TG.run(['check-ref-format', `refs/heads/${b}`]).status === 0;
const resultFile = (P, task, head) => path.join(P.RES, `${task}-${head}.json`);

// ---- the waiters (p-verdict-orphan-a) ----
const WAITER = /^(.+)-([0-9a-f]{40}|[0-9a-f]{64})-(\d+)\.json$/;
const RESULT = /^(.+)-([0-9a-f]{40}|[0-9a-f]{64})\.json$/;
function waiterLive(w) {
  if (!w || w.state !== 'waiting' || !alive(w.pid)) return false;
  if (typeof w.procStart !== 'number') return true;
  const now = procStart(w.pid);
  return now === null || Math.abs(now - w.procStart) <= START_SLACK_MS;
}
// every waiter file: [{file, task, head, pid, procStart, state, at}]
function waiters(P) {
  let names = [];
  try { names = fs.readdirSync(P.W).filter((n) => WAITER.test(n)); } catch { /* none yet */ }
  const list = [];
  for (const n of names) {
    const m = WAITER.exec(n), w = readJ(path.join(P.W, n));
    if (w) list.push(Object.assign(w, { file: path.join(P.W, n), task: m[1], head: m[2] }));
  }
  return list;
}
const waitersOf = (all, task, head) => all.filter((w) => w.task === task && w.head === head);
// The waiter file of this process for its own entry; '' when it cannot be written (then it is an older ride's entry:
// nobody calls its verdict an orphan).
function registerWaiter(P, task, head) {
  const f = path.join(P.W, `${task}-${head}-${process.pid}.json`);
  try { writeAtomic(f, { pid: process.pid, procStart: procStart(process.pid), state: 'waiting', at: new Date().toISOString() }); return f; } catch { return ''; }
}
function markWaiter(f, state) {
  const w = f && readJ(f);
  if (!w) return;
  try { writeAtomic(f, Object.assign(w, { state, at: new Date().toISOString() })); } catch { /* the file stays waiting with our dead pid */ }
}
function dropWaiters(P, keep) {
  for (const w of waiters(P)) if (keep(w)) fs.rmSync(w.file, { force: true });
}
// Takes the result of (task, head): claimedAt first, then the mark of the own waiter file, then the removal of the
// waiter files of (task, head) - in this order there is no moment when the result is not taken and has no live waiter.
// CODIS_TRAIN_CLAIM_PAUSE (seconds, tests only) holds the moment between the first two steps.
function claim(P, task, head, own, extra = {}) {
  const f = resultFile(P, task, head), r = readJ(f);
  if (r && !r.claimedAt) writeAtomic(f, Object.assign(r, { claimedAt: new Date().toISOString() }, extra));
  const pause = Number(process.env.CODIS_TRAIN_CLAIM_PAUSE);
  if (pause > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause * 1000);
  if (own) markWaiter(own, 'claimed');
  dropWaiters(P, (w) => w.task === task && w.head === head);
  return r;
}
const leave = (own) => markWaiter(own, 'left');
// R superseded: another head of the task, queued or decided, with a later enqueuedAt.
function superseded(P, task, head, r) {
  const t = Date.parse(r && r.enqueuedAt);
  if (isNaN(t)) return false;
  const later = (o) => o && o.head !== head && Date.parse(o.enqueuedAt) > t;
  if (entries(P).some((e) => e.task === task && later(e))) return true;
  let names = [];
  try { names = fs.readdirSync(P.RES); } catch { /* none */ }
  return names.some((n) => { const m = RESULT.exec(n); return m && m[1] === task && m[2] !== head && later(readJ(path.join(P.RES, n))); });
}
// ---- the detached watches (watch --detach) ----
// Subscribed watches keep their own registration and log after exit. Numeric records remain readable for older launches.
const WATCH_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const watchLog = (P, id) => path.join(P.LOGS, `watch-${id}.log`);
function detachedWatches(P) {
  let names = [];
  try {
    names = fs.readdirSync(P.WATCH).filter(n => n.endsWith('.json') &&
      (/^\d+\.json$/.test(n) || WATCH_ID.test(n.slice(0, -5))));
  } catch { /* none yet */ }
  const list = [];
  for (const n of names) {
    const w = readJ(path.join(P.WATCH, n));
    if (!w || !Number.isInteger(w.pid) || w.pid <= 1) continue;
    let event = null;
    try { event = JSON.parse(fs.readFileSync(w.log, 'utf8').trim().split('\n').pop()); } catch { /* no event line */ }
    const ended = event && (event.orphans || event.halt || event.stand);
    const state = w.notification
      ? ended ? 'ended' : TW.instanceState(w)
      : waiterLive({ ...w, state: 'waiting' }) ? 'alive' : ended ? 'ended' : 'gone';
    list.push(Object.assign(w, { file: path.join(P.WATCH, n), state, event: state === 'ended' ? event : null }));
  }
  return list;
}
function watchLine(w) {
  if (w.state === 'alive') return `detached watch pid ${w.pid} alive, log ${w.log}`;
  if (w.state === 'uncertain') return `detached watch pid ${w.pid} uncertain, log ${w.log}: check status manually`;
  if (w.state === 'gone') return `detached watch pid ${w.pid} gone without an event, log ${w.log}: start it again with train.js watch --detach${w.notification ? ' --notify' : ''}`;
  const e = w.event;
  const what = e.stand ? freshnessText(e.stand) : e.orphans ? `orphans ${e.orphans.map((o) => `${o.task} ${o.head}`).join(', ')}`
    : `halt ${e.halt.reason || '-'}, entries without a waiter ${(e.entriesWithoutWaiter || []).map((x) => `${x.task} ${x.head}`).join(', ') || '-'}`;
  return `detached watch pid ${w.pid} ended: ${what}, log ${w.log}`;
}
const watchSnapshot = P => ({ orphans: orphans(P).map(TW.orphanKey), halt: TW.haltKey(readJ(P.HALT)) });

function pendingWatch(P, owner) {
  const child = owner?.watchTransfer;
  return child && !readJ(path.join(P.WATCH, `${child.instance}.json`)) && TW.instanceState(child) !== 'gone';
}

async function detachWatch(P, a, args, notify) {
  // The target reservation spans publication and acknowledgement without taking the dispatcher's lock.
  const start = { ...P, LOCK: path.join(P.D, 'watch-start-' + hash(a.target || null)), processOnly: true };
  let acquired, log, transfer;
  try {
    acquired = lockTake(start).ok;
    if (!acquired) {
      out({ running: false, ...(notify ? { notification: 'starting' } : {}), reason: 'watch startup in progress; retry' });
      return 0;
    }
    for (const name of fs.readdirSync(P.D)) {
      if (name.startsWith(path.basename(start.LOCK) + '.dead-')) fs.rmSync(path.join(P.D, name), { recursive: true, force: true });
    }
    const ws = detachedWatches(P);
    const live = ws.find(w => w.state === 'alive' && (w.target || null) === (a.target || null));
    const uncertain = ws.find(w => w.state === 'uncertain' && (w.target || null) === (a.target || null));
    if (uncertain) {
      out({ pid: uncertain.pid, log: uncertain.log, running: false, notification: 'uncertain',
        reason: 'watch instance could not be verified; check status manually' });
      return 0;
    }
    const recipient = notify ? TW.capture(process.env) : null;
    if (live) {
      out({ pid: live.pid, log: live.log, running: true, ...(notify ? TW.reuse(live, recipient) : {}) });
      return 0;
    }
    for (const w of ws) {
      if (w.state !== 'alive' && !w.notification) fs.rmSync(w.file, { force: true });
    }
    fs.mkdirSync(P.LOGS, { recursive: true });
    fs.mkdirSync(P.WATCH, { recursive: true });
    const id = notify ? randomUUID() : null;
    log = watchLog(P, id || `${new Date().toISOString().replace(/[-:.]/g, '')}-${process.pid}`);
    const target = a.target || null;
    const subscription = notify ? { id, log, recipient, snapshot: watchSnapshot(P), config: P.c.configPath, target } : null;
    const fd = fs.openSync(log, 'a');
    let child;
    try {
      const env = { ...P.env };
      delete env.CODIS_TRAIN_WATCH_START;
      if (subscription) env.CODIS_TRAIN_WATCH_START = '1';
      child = spawn(process.execPath, [__filename, 'watch', ...(id ? [TW.instanceArg(id)] : []), ...args], { detached: true,
        stdio: subscription ? ['ignore', fd, fd, 'ipc'] : ['ignore', fd, fd], env });
    } finally { fs.closeSync(fd); }
    child.on('error', () => {});
    child.unref();
    if (!child.pid) throw new Error('could not start detached watch');
    if (subscription) {
      await TW.handoff(child, subscription, () => {
        // Reserve the authorized child through publication, even if the starter exits first.
        const watchTransfer = { pid: child.pid, instance: id };
        setOwner(start, { watchTransfer });
        transfer = { watchTransfer };
      });
    } else {
      const record = { pid: child.pid, procStart: procStart(child.pid), log, target, at: new Date().toISOString() };
      writeAtomic(path.join(P.WATCH, `${child.pid}.json`), record);
    }
    out({ pid: child.pid, log, ...(notify ? TW.registration(recipient, false) : {}) });
    return 0;
  } catch (e) {
    if (!notify) throw e;
    out({ log, notification: 'failed', reason: `watch registration failed (${e.code || e.message}); check status before retrying` });
    return 70;
  } finally { if (acquired && !pendingWatch(start, transfer)) lockRelease(start); }
}

async function registerSubscription(P, target, instance) {
  const request = await TW.receive();
  if (typeof request?.id !== 'string' || !WATCH_ID.test(request.id) || instance !== TW.instanceArg(request.id) || request.config !== P.c.configPath ||
      request.target !== target || request.log !== watchLog(P, request.id) || !TW.validSubscription(request) ||
      !process.connected) return null;
  const { id, config, log, recipient } = request;
  const record = { id, instance: id, config, log, target, pid: process.pid,
    at: new Date().toISOString(), ...TW.registration(recipient) };
  // Only the child authorized for this UUID can publish and begin observing.
  if (!await TW.authorized(id)) return null;
  writeAtomic(path.join(P.WATCH, `${id}.json`), record);
  await TW.acknowledge(id);
  return request;
}

// The verdicts without an addressee: [{task, head, result, r}].
function orphans(P) {
  const all = waiters(P), seen = new Set(), list = [];
  for (const w of all) {
    const k = `${w.task} ${w.head}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const f = resultFile(P, w.task, w.head), r = readJ(f);
    if (!r || r.claimedAt) continue;
    if (waitersOf(all, w.task, w.head).some(waiterLive)) continue;
    if (superseded(P, w.task, w.head, r)) continue;
    list.push({ task: w.task, head: w.head, result: f, r });
  }
  return list;
}
// What status says of an orphan, after "<task> <head> <verdict> train <id>".
function orphanDetail(o) {
  const r = o.r;
  if (r.verdict === 'green' && r.merged) return `merged ${r.merged} into ${r.base}`;
  if (r.verdict === 'green-unmerged') return `merge ${r.ref} into ${r.base} (${r.reason || 'not merged'})`;
  if (r.verdict === 'conflict') return `files ${(r.files || []).join(', ')}`;
  if (r.verdict === 'seam') return `partner ${r.partner}${r.partnerBranch ? ` (${r.partnerBranch})` : ''}`;
  if (r.verdict === 'red' && Array.isArray(r.guards)) return `guards ${r.guards.join(', ')}`;
  return '';
}
const orphanView = (o) => Object.assign({ task: o.task, head: o.head, verdict: o.r.verdict, train: o.r.train, result: o.result },
  ...['branch', 'base', 'merged', 'ref', 'files', 'partner', 'partnerBranch', 'guards', 'reason'].filter((k) => o.r[k] !== undefined).map((k) => ({ [k]: o.r[k] })));
// The state of the waiters of a queue entry: {live: [pid], files: n, left: [at]}.
function entryWaiters(all, e) {
  const ws = waitersOf(all, e.task, e.head);
  return { files: ws.length, live: ws.filter(waiterLive).map((w) => w.pid), left: ws.filter((w) => w.state === 'left').map((w) => w.at) };
}
// The entries that have waiter files and no live waiter. With `since` (the at of a halt): only those whose waiters did
// not leave at or after it - a ride that left with 75/14/15 on that halt has told its chain.
function entriesWithoutWaiter(P, since) {
  const all = waiters(P), t = since ? Date.parse(since) : NaN;
  return entries(P).filter((e) => {
    const s = entryWaiters(all, e);
    if (!s.files || s.live.length) return false;
    return isNaN(t) || !s.left.some((a) => Date.parse(a) >= t);
  }).map((e) => ({ task: e.task, branch: e.branch, head: e.head, base: e.base, enqueuedAt: e.enqueuedAt }));
}

function entries(P) {
  let names = [];
  try { names = fs.readdirSync(P.Q).filter((f) => f.endsWith('.json')).sort(); } catch { /* no queue yet */ }
  const list = [];
  for (const n of names) {
    const e = readJ(path.join(P.Q, n));
    if (e && TASK.test(e.task || '') && SHA.test(e.head || '') && e.branch && e.base) list.push(Object.assign(e, { file: path.join(P.Q, n) }));
  }
  return list;
}

// ---- the lock ----
const ownerFile = (P) => TL.ownerFile(P.LOCK);
// the command of this process: a lock taken by watch says so (by: 'watch'), since a train it drives dies with it
let CMD = '';
function setOwner(P, extra) {
  const o = Object.assign(readJ(ownerFile(P)) || Object.assign({ pid: process.pid, host: os.hostname(), since: new Date().toISOString() }, OWN_PGID && !P.processOnly ? { pgid: OWN_PGID } : {}), extra);
  writeAtomic(ownerFile(P), o);
}
function lockTake(P) {
  fs.mkdirSync(P.D, { recursive: true });
  const live = o => P.processOnly ? (waiterLive({ ...o, state: 'waiting' }) || pendingWatch(P, o)) : holderAlive(o, P.LOCK);
  const brk = `${P.LOCK}.break`, brkOwner = path.join(brk, 'owner.json');
  for (let i = 0; i < 3; i++) {
    let created = false;
    try {
      fs.mkdirSync(P.LOCK);
      created = true;
    } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (created) {
      try {
        setOwner(P, P.processOnly ? { procStart: procStart(process.pid) } : CMD === 'watch' ? { by: 'watch' } : {});
      } catch (e) {
        if (P.processOnly) fs.rmSync(P.LOCK, { recursive: true, force: true });
        throw e;
      }
      return { ok: true };
    }
    const o = readJ(ownerFile(P));
    if (live(o)) return { busy: o };
    if (!o && ageMs(P.LOCK) < STALE_MS) return { busy: { pid: null, note: 'a lock without its owner file yet' } };
    try { fs.mkdirSync(brk); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // a break lock is left behind only by a dead breaker: its pid is gone (or it never wrote one and is old)
      const bo = readJ(brkOwner);
      if (bo ? !alive(bo.pid) : ageMs(brk) > STALE_MS) { try { fs.rmSync(brk, { recursive: true, force: true }); } catch { /* gone */ } }
      return { busy: o || {} };
    }
    try {
      writeAtomic(brkOwner, { pid: process.pid, since: new Date().toISOString() });
      const o2 = readJ(ownerFile(P));
      const sameDead = o2 ? (o && o2.pid === o.pid && !live(o2)) : (!o && ageMs(P.LOCK) >= STALE_MS);
      if (sameDead) {
        // a rename, not the removal of the dead train's worktree: that worktree (a cloned corpus) is removed by reapDead
        // under the breaker's own lock, so the break lock is held for milliseconds and nobody can break again meanwhile
        fs.renameSync(P.LOCK, `${P.LOCK}.dead-${process.pid}-${Date.now()}`);
        process.stderr.write(`train: broke the lock of a dead dispatcher (pid ${o2 ? o2.pid : '?'}, train ${o2 && o2.train || '?'})\n`);
      }
    } finally {
      const bo = readJ(brkOwner);
      if (bo && bo.pid === process.pid) { try { fs.rmSync(brk, { recursive: true, force: true }); } catch { /* gone */ } }
    }
  }
  return { busy: readJ(ownerFile(P)) || {} };
}
// Under our own lock: the broken locks of dead dispatchers (lock.dead-*) - their train worktrees are removed, then the lock
// directory itself; a worktree that cannot be removed keeps its lock.dead-* for the next train to retry.
function reapDead(P) {
  let names = [];
  try { names = fs.readdirSync(P.D).filter((n) => n.startsWith(`${path.basename(P.LOCK)}.dead-`)); } catch { /* none */ }
  for (const n of names) {
    const dir = path.join(P.D, n), o = readJ(path.join(dir, 'owner.json'));
    const why = o && o.wt ? removeTrainWt(P, o.wt) : '';
    if (why && !why.startsWith('not a train worktree')) { process.stderr.write(`train: the dead train's worktree stays: ${why}\n`); continue; }
    // the attribution refs refs/runs/train/<id>-<label> the dead train left (its own refs/runs/train/<id> is the record
    // of the commit that ran and stays, as for every train)
    if (o && typeof o.train === 'string' && TASK.test(o.train)) {
      const refs = git(P, P.c.repoDir, ['for-each-ref', '--format=%(refname)', `refs/runs/train/${o.train}-*`]).out.split('\n').filter(Boolean);
      for (const ref of refs) git(P, P.c.repoDir, ['update-ref', '-d', ref]);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
function lockRelease(P) {
  const o = readJ(ownerFile(P));
  if (o && o.pid === process.pid) fs.rmSync(P.LOCK, { recursive: true, force: true });
}

// Removes a temporary train worktree: only a registered worktree of the repository, directly under worktreeRoot, named
// train-*. Returns '' or the reason it was not removed.
function removeTrainWt(P, wt) {
  const abs = path.resolve(wt);
  if (path.dirname(abs) !== path.resolve(P.c.worktreeRoot) || !path.basename(abs).startsWith('train-')) return `not a train worktree: ${abs}`;
  const list = git(P, P.c.repoDir, ['worktree', 'list', '--porcelain']).out.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => path.resolve(l.slice(9)));
  let real = abs; try { real = fs.realpathSync(abs); } catch { /* gone */ }
  if (!list.includes(abs) && !list.includes(real)) { git(P, P.c.repoDir, ['worktree', 'prune']); return fs.existsSync(abs) ? `not a registered worktree: ${abs}` : ''; }
  const r = git(P, P.c.repoDir, ['worktree', 'remove', '--force', abs]);
  git(P, P.c.repoDir, ['worktree', 'prune']);
  return r.rc === 0 ? '' : `git worktree remove ${abs}: ${r.err}`;
}

// ---- results ----
function halt(P, reason, extra = {}) {
  writeAtomic(P.HALT, Object.assign({ reason, at: new Date().toISOString() }, extra));
}
function finish(P, e, res) {
  writeAtomic(resultFile(P, e.task, e.head), Object.assign({ task: e.task, branch: e.branch, head: e.head, base: e.base }, e.enqueuedAt ? { enqueuedAt: e.enqueuedAt } : {}, res));
  fs.rmSync(e.file, { force: true });
}

// The worktree where the branch is checked out, or ''.
function checkedOut(P, branch) {
  const blocks = git(P, P.c.repoDir, ['worktree', 'list', '--porcelain']).out.split(/\n\n+/);
  for (const b of blocks) {
    const ls = b.split('\n');
    if (ls.includes(`branch refs/heads/${branch}`)) return (ls.find((l) => l.startsWith('worktree ')) || '').slice(9);
  }
  return '';
}

function trainId() {
  const d = new Date(), p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}-${process.pid}`;
}

// The identity of the train's merge commits: the repository's own when it has one, else a neutral one.
function identity(P) {
  if (git(P, P.c.repoDir, ['var', 'GIT_COMMITTER_IDENT']).rc === 0) return P.env;
  return Object.assign({}, P.env, { GIT_AUTHOR_NAME: 'codis-agents train', GIT_AUTHOR_EMAIL: 'train@example.com', GIT_COMMITTER_NAME: 'codis-agents train', GIT_COMMITTER_EMAIL: 'train@example.com' });
}

// --priority: the full run of the train and its attribution are ahead of the waiting task runs in the heavy queue
// (slots.zsh SLOT_PRIORITY; coordinator's decisions 2-5 of 2026-10-30 in p-runq): the arc waits for the train.
// SLOT_EXEC_NOTE: the slot's command runs in a process group of its own, noted in <lock>/exec (train-lock.js). Before
// each run <lock>/exec keeps only the groups still alive (a group not gone after KILL stays): a pgid of an earlier run
// of this train, given later to an unrelated group, would hold the lock of a dead dispatcher.
const pruneNoted = (P) => {
  const f = path.join(P.LOCK, 'exec');
  if (!fs.existsSync(f)) return;
  try { fs.writeFileSync(`${f}.tmp`, TL.notedGroups(P.LOCK).filter(TL.groupAlive).map((g) => `${g}\n`).join('')); fs.renameSync(`${f}.tmp`, f); } catch { /* the lock is ours; a failed prune leaves the file as it was */ }
};
const runGuards = (P, wt, extra = []) => new Promise((res) => {
  pruneNoted(P);
  const ch = spawn('zsh', [path.join(H, 'guards-all.sh'), '--priority', ...extra, wt], { cwd: P.c.repoDir, env: Object.assign({}, P.env, { SLOT_EXEC_NOTE: path.join(P.LOCK, 'exec') }), stdio: ['ignore', 'pipe', 'pipe'] });
  let s = '';
  ch.stdout.on('data', (x) => { s += x; }); ch.stderr.on('data', (x) => { s += x; });
  try { setOwner(P, { child: ch.pid }); } catch { /* the lock is ours; a failed note only weakens the liveness check */ }
  ch.on('error', (e) => { s += `\n${e.message}\n`; });
  ch.on('close', (code) => res({ rc: code, out: s }));
});

async function departure(P) {
  const id = trainId();
  const all = entries(P);
  for (const e of all) if (fs.existsSync(resultFile(P, e.task, e.head))) fs.rmSync(e.file, { force: true });
  const waiting = all.filter((e) => !fs.existsSync(resultFile(P, e.task, e.head)));
  if (!waiting.length) return { departed: false, empty: true, note: 'the queue is empty: nothing leaves' };
  const base = waiting[0].base;
  // the lock names the arc before its head is read below: from now on the session hook refuses to move it
  setOwner(P, { train: id, base });
  const pass = waiting.filter((e) => e.base === base);
  const lines = [];
  const record = (o) => writeAtomic(path.join(P.TR, `${id}.json`), Object.assign({ id, base, at: new Date().toISOString() }, o));
  const gitError = (why) => {
    const reason = `git: ${why} - train ${id} not built, the passengers stay in the queue`;
    halt(P, reason, { train: id });
    record({ verdict: 'git-error', reason, passengers: pass.map((e) => e.task) });
    return { departed: false, halted: true, train: id, verdict: 'git-error', reason };
  };
  const arc = rev(P, `refs/heads/${base}`);
  if (!arc) return gitError(`the arc branch ${base} is not a branch of ${P.c.repoDir}`);
  lines.push(`train ${id}: ${pass.length} in the queue for arc ${base}`, `arc ${base} ${arc}`);
  const idEnv = identity(P);
  let cur = arc;
  const riders = [], excluded = [];
  for (const e of pass) {
    const bh = rev(P, `refs/heads/${e.branch}`);
    const note = !bh ? ' (no such branch now: the head of the queue rides)' : bh !== e.head ? ` (branch head ${bh} differs: the head of the queue rides, the one the review accepted)` : '';
    if (git(P, P.c.repoDir, ['cat-file', '-e', `${e.head}^{commit}`]).rc !== 0) return gitError(`the head ${e.head} of ${e.task} is not a commit of the repository`);
    const m = git(P, P.c.repoDir, ['merge-tree', '--write-tree', '--name-only', '--no-messages', cur, e.head]);
    if (m.rc === 1) {
      const ls = m.out.split('\n');
      const files = [...new Set(ls.slice(1).filter(Boolean))];
      lines.push(`excluded ${e.task} ${e.branch} ${e.head}${note}: conflict in ${files.join(', ')}`);
      excluded.push({ e, files });
      continue;
    }
    if (m.rc !== 0) return gitError(`git merge-tree ${e.task} (${e.head}): exit ${m.rc}: ${m.err || m.out}`);
    const tree = m.out.split('\n')[0];
    const cm = git(P, P.c.repoDir, ['commit-tree', tree, '-p', cur, '-p', e.head, '-m', `train ${id}: ${e.task} (${e.branch})`], { env: idEnv });
    if (cm.rc !== 0 || !SHA.test(cm.out)) return gitError(`git commit-tree for ${e.task}: exit ${cm.rc}: ${cm.err}`);
    cur = cm.out;
    riders.push(e);
    lines.push(`passenger ${e.task} ${e.branch} ${e.head}${note}`);
  }
  const logFile = path.join(P.LOGS, `${id}.txt`);
  const writeLog = (extra) => writeAtomic(logFile, lines.join('\n') + '\n' + (extra || ''));
  for (const { e, files } of excluded) {
    writeLog();
    finish(P, e, { verdict: 'conflict', train: id, arc, files, log: logFile, reason: `merging ${e.branch} into the train conflicts in ${files.join(', ')}: merge the head of ${base} into the branch and resolve` });
  }
  if (!riders.length) {
    record({ verdict: 'empty', arc, excluded: excluded.map((x) => x.e.task), log: logFile });
    return { departed: false, empty: true, train: id, excluded: excluded.map((x) => x.e.task), note: 'every passenger was excluded: no train' };
  }
  const ref = `refs/runs/train/${id}`;
  const u = git(P, P.c.repoDir, ['update-ref', ref, cur]);
  if (u.rc !== 0) return gitError(`git update-ref ${ref}: ${u.err}`);
  lines.push(`train commit ${cur} (${ref})`);
  const base0 = { train: id, sha: cur, ref, arc, log: logFile, passengers: riders.map((e) => e.task) };

  // the temporary worktree, the run, the removal
  const name = `train-${id}`, wt = path.join(P.c.worktreeRoot, name);
  setOwner(P, { train: id, wt });
  const ws = spawnSync('zsh', [path.join(H, 'wt-setup.sh'), '--detach', name, cur], { cwd: P.c.repoDir, env: P.env, encoding: 'utf8' });
  let run = null;
  if (ws.status === 0) {
    lines.push(`worktree ${wt} (detached, ignored data cloned)`);
    run = await runGuards(P, wt);
  } else lines.push(`worktree ${wt}: wt-setup.sh exit ${ws.status}: ${(ws.stderr || ws.stdout || '').trim()}`);
  const rm = removeTrainWt(P, wt);
  lines.push(rm ? `worktree not removed: ${rm}` : `worktree ${wt} removed`);
  const guardsLog = path.join(P.c.sharedDir, `guards-${name}.txt`);
  const body = () => (run ? `\n==== guards-all.sh ${wt}: exit ${run.rc} ====\n${run.out}\n==== ${guardsLog} ====\n${read(guardsLog) || '(no log)\n'}` : '');

  if (!run || bySignal(run.rc) || ENV_RC.has(run.rc)) {
    const why = !run ? `the worktree could not be made (wt-setup.sh exit ${ws.status})`
      : run.rc === null ? 'guards-all.sh exit by a signal'
        : bySignal(run.rc) ? `guards-all.sh exit ${run.rc} by a signal (${SIGNAL_NAME[run.rc - 128]}), cut off before its tally` : `guards-all.sh exit ${run.rc}`;
    const reason = `environment: ${why} on train ${id} - not counted, the passengers stay in the queue; log ${logFile}`;
    lines.push(reason); writeLog(body());
    halt(P, reason, { train: id, log: logFile });
    record(Object.assign({ verdict: 'environment', reason }, base0));
    return Object.assign({ departed: true, verdict: 'environment', halted: true, reason }, base0);
  }
  if (run.rc !== 0) return redTrain(P, { id, base, arc, riders, lines, logFile, rc: run.rc, text: read(guardsLog) || '', base0, record, writeLog: () => writeLog(body()) });

  // green: move the arc branch only onto the tree that ran
  let verdict = 'green', reason = '', moved = '';
  const now = rev(P, `refs/heads/${base}`);
  if (now !== arc) moved = `the head of ${base} moved during the run (${arc} -> ${now || 'gone'})`;
  else {
    const w = checkedOut(P, base);
    if (!w) {
      const r = git(P, P.c.repoDir, ['update-ref', `refs/heads/${base}`, cur, arc]);
      if (r.rc !== 0) moved = `the compare-and-swap of ${base} failed (${r.err})`;
      else lines.push(`merged: ${base} ${arc} -> ${cur} (update-ref, compare-and-swap; ${base} is checked out nowhere)`);
    } else {
      const st = git(P, w, ['status', '--porcelain', '--untracked-files=no']);
      const wh = git(P, w, ['rev-parse', 'HEAD']).out;
      if (st.rc !== 0 || st.out) { verdict = 'green-unmerged'; reason = `the worktree ${w} of ${base} has tracked changes: not merged there; the coordinator merges ${ref}`; }
      else if (wh !== arc) moved = `the worktree ${w} of ${base} is at ${wh}, not at ${arc}`;
      else {
        const f = git(P, w, ['merge', '--ff-only', '-q', cur]);
        if (f.rc === 0) lines.push(`merged: ${base} ${arc} -> ${cur} (git -C ${w} merge --ff-only)`);
        else { verdict = 'green-unmerged'; reason = `git -C ${w} merge --ff-only ${cur} refused (exit ${f.rc}: ${f.err || f.out}); the coordinator merges ${ref}`; }
      }
    }
  }
  if (moved) {
    const note = `${moved}: the tree that ran is not the one that would be merged - no verdict, the passengers ride the next train`;
    lines.push(note); writeLog(body());
    record(Object.assign({ verdict: 'arc-moved', reason: note }, base0));
    return Object.assign({ departed: true, verdict: 'arc-moved', reason: note }, base0);
  }
  if (verdict === 'green') {
    const stand = observeStand(P, `refs/heads/${base}`);
    if (stand) lines.push(freshnessText(stand));
  }
  if (reason) lines.push(`green-unmerged: ${reason}`);
  writeLog(body());
  const text = read(logFile);
  for (const e of riders) {
    if (e.dir && fs.existsSync(e.dir)) { try { fs.writeFileSync(path.join(e.dir, `train-${id}.txt`), text); } catch { /* the shared log stays */ } }
    finish(P, e, Object.assign({ verdict }, base0, verdict === 'green' ? { merged: cur } : { reason }));
  }
  record(Object.assign({ verdict, reason: reason || undefined }, base0));
  return Object.assign({ departed: true, verdict, reason: reason || undefined }, base0);
}

// ---- a red train: the attribution and the seam (p-train-c2, UC-8 and UC-9) ----
// The repeated new reds R of the train's log (the rerun's "new red, red again alone") run again, only for the
// attribution and never for a verdict of their own, in the selection mode of guards-all.sh (--guards: guardSubsetCommand
// with {onlyArgs} = R; the rerun of new reds, the known reds, the quarantine read only, the remote runner as for any
// selection), each in a temporary worktree train-<id>-<label> detached at a commit built like the train's:
//   1. the bare arc head. A guard of R red there -> arc-red: the arc itself is red, the passengers are not to blame;
//      the train does not count, they stay in the queue, the queue halts (verdict arc-red) until the coordinator.
//   2. "arc head + X" for every passenger X. A guard of R red there -> X gets red (the train's log, the attribution log
//      and the guards; copies in its task folder) and leaves; the others get no verdict and ride the next train by the
//      departure rule (the train came back, a train leaves with what is ready), with no halt.
//   3. Green on every X alone -> a seam: two passengers -> the earlier by arrival stays in the queue and rides the next
//      train, the later gets seam naming it (partner); three -> R on the three pairs, at most three runs: one red pair ->
//      that pair is the seam (its later one gets seam, its earlier one and the passenger outside the pair ride); no red
//      pair -> the seam of the three: the earliest rides, the other two get seam with it. More than three passengers,
//      several red pairs, a guard of R flaky on a passenger or a pair (now red, now green), or one passenger green alone
//      on the tree that was red in the train -> no automatic decision: the halt for the coordinator, nobody gets a verdict.
// A guard of R that is a file of the train's tree runs only on the trees that hold it (p-train-only): a new guard a
// passenger brought is absent on the bare arc head - not run there and not the arc's red -, and red on "arc + X" only
// for the X that brought it; a tree that holds none of R gets no run (green there).
// An attribution run that could not run R (the environment codes or a signal, a log without its tally, no repeated red
// named for a red exit, the worktree or the commit not made) -> that passenger stays in the queue without a verdict and
// the queue halts with the reason ("environment: ..."); the others keep the verdicts of their own results.
// Before any of that, coordinator's decision for p-train-c2: the train's log without its tally (guardRerun.tallyPattern)
// is the environment, not a red train - the run was cut off before it ended.
async function redTrain(P, t) {
  const { id, base, arc, riders, lines, logFile, rc, base0, record } = t;
  const rr = P.c.guardRerun;
  const alog = path.join(P.LOGS, `train-${id}.attribution.txt`), al = [], given = [];
  const writeA = () => writeAtomic(alog, al.join('\n') + '\n');
  const copy = (e) => {
    if (!e.dir || !fs.existsSync(e.dir)) return;
    try { fs.writeFileSync(path.join(e.dir, `train-${id}.txt`), read(logFile) || ''); fs.writeFileSync(path.join(e.dir, path.basename(alog)), read(alog) || ''); } catch { /* the shared logs stay */ }
  };
  // the copies go into the task folders once the logs are complete (copyAll before every return)
  const copyAll = () => { for (const e of given) copy(e); };
  const stop = (verdict, reason, extra = {}) => {
    lines.push(reason); t.writeLog();
    if (al.length) { al.push(reason); writeA(); }
    copyAll();
    const x = Object.assign(al.length ? { attribution: alog } : {}, extra);
    halt(P, reason, Object.assign({ train: id, log: logFile }, verdict === 'arc-red' || verdict === 'coordinator' ? { verdict } : {}, x));
    record(Object.assign({ verdict, reason }, base0, x));
    return Object.assign({ departed: true, verdict, halted: true, reason }, base0, x);
  };
  const where = `the passengers stay in the queue; log ${logFile}`;
  if (rr && rr.tallyPattern && !GR.newReds(t.text, rr).tally) {
    return stop('environment', `environment: guards-all.sh exit ${rc} without the tally of its log (cut off before it) on train ${id} - not counted, ${where}`);
  }
  const R = GR.repeatedInLog(t.text);
  const why = !rr ? 'the project config has no guardRerun, so no repeated new red is named'
    : !R.length ? 'no repeated new red is named in its log (no "new red, red again alone")'
      : !P.c.guardSubsetCommand ? `the attribution of ${R.join(', ')} needs guardSubsetCommand (its selection mode)` : '';
  if (why) return stop('coordinator', `red train ${id} (guards-all.sh exit ${rc}): ${why} - not attributed, the coordinator decides; ${where}`);

  // A guard of R that is a file of the train's tree is run only on a tree that holds it (p-train-only; train
  // 20261101-132215552-80147: a new guard of the passenger, absent on the bare arc head, accounted for 0 of 2 there and
  // halted the queue as the environment). A guard absent from a tree is not red on it: absent on the bare arc head - not
  // the arc's red; red on "arc + X" - X brought it, X's red. A name that is not a file of the train's tree is run as before.
  const isFile = (commit, n) => git(P, P.c.repoDir, ['cat-file', '-e', `${commit}:${n}`]).rc === 0;
  const files = new Set(R.filter((n) => isFile(base0.sha, n)));
  al.push(`attribution of train ${id}: the repeated new reds ${R.join(', ')}, each alone in the selection mode (guards-all.sh --guards)`, `arc ${base} ${arc}`);
  lines.push(`red train ${id}: the repeated new reds ${R.join(', ')}; attribution ${alog}`);
  const idEnv = identity(P);
  // one attribution run: the arc head plus `heads` in that order -> {state: ok | cannot, red, flaky, why}
  const attempt = async (label, ps) => {
    const desc = ps.length ? `arc + ${ps.map((e) => e.task).join(' + ')}` : 'the bare arc head';
    const cannot = (w) => { al.push(`==== ${desc}: could not run: ${w}`); writeA(); return { state: 'cannot', red: [], flaky: [], why: `${desc}: ${w}`, desc }; };
    let cur = arc;
    for (const e of ps) {
      const m = git(P, P.c.repoDir, ['merge-tree', '--write-tree', '--no-messages', cur, e.head]);
      if (m.rc !== 0) return cannot(`git merge-tree ${e.task} (${e.head}): exit ${m.rc}`);
      const cm = git(P, P.c.repoDir, ['commit-tree', m.out.split('\n')[0], '-p', cur, '-p', e.head, '-m', `train ${id} attribution: ${e.task}`], { env: idEnv });
      if (cm.rc !== 0 || !SHA.test(cm.out)) return cannot(`git commit-tree for ${e.task}: exit ${cm.rc}: ${cm.err}`);
      cur = cm.out;
    }
    const absent = R.filter((n) => files.has(n) && !isFile(cur, n));
    const here = R.filter((n) => !absent.includes(n));
    if (absent.length) { al.push(`==== ${desc}: not in its tree: ${absent.join(', ')} (not run there, not red there)`); writeA(); }
    if (!here.length) return { state: 'ok', red: [], flaky: [], desc };
    const names = path.join(P.TR, `${id}-${label}.guards.json`);
    writeAtomic(names, here);
    const ref = `refs/runs/train/${id}-${label}`;
    if (ps.length && git(P, P.c.repoDir, ['update-ref', ref, cur]).rc !== 0) return cannot(`git update-ref ${ref}`);
    const name = `train-${id}-${label}`, wt = path.join(P.c.worktreeRoot, name);
    setOwner(P, { wt });
    const ws = spawnSync('zsh', [path.join(H, 'wt-setup.sh'), '--detach', name, cur], { cwd: P.c.repoDir, env: P.env, encoding: 'utf8' });
    const run = ws.status === 0 ? await runGuards(P, wt, ['--guards', names]) : null;
    const rm = removeTrainWt(P, wt);
    fs.rmSync(names, { force: true });
    if (ps.length) git(P, P.c.repoDir, ['update-ref', '-d', ref]);
    if (!run) return cannot(`wt-setup.sh exit ${ws.status}: ${(ws.stderr || ws.stdout || '').trim()}`);
    const slog = read(path.join(P.c.sharedDir, `guards-${name}.select.txt`)) || '';
    al.push(`==== ${desc}: commit ${cur}: guards-all.sh --guards exit ${run.rc}${rm ? ` (worktree not removed: ${rm})` : ''}`, slog.trimEnd());
    writeA();
    if (bySignal(run.rc) || ENV_RC.has(run.rc)) return cannot(run.rc === null ? 'guards-all.sh exit by a signal' : `guards-all.sh exit ${run.rc}${bySignal(run.rc) ? ` by a signal (${SIGNAL_NAME[run.rc - 128]})` : ''}`);
    const flaky = GR.flakyInLog(slog).filter((n) => here.includes(n));
    if (run.rc === 0) return { state: 'ok', red: [], flaky, desc };
    if (rr.tallyPattern && !GR.newReds(slog, rr).tally) return cannot(`guards-all.sh exit ${run.rc} without the tally of its log`);
    const red = GR.repeatedInLog(slog).filter((n) => here.includes(n));
    if (!red.length) return cannot(`guards-all.sh exit ${run.rc}, but none of ${here.join(', ')} is named red again alone`);
    return { state: 'ok', red, flaky, desc };
  };
  const give = (e, res) => { al.push(`${e.task}: ${res.verdict}${res.partner ? ` with ${res.partner}` : ''} (${res.guards.join(', ')})`); writeA(); given.push(e); finish(P, e, Object.assign(res, base0, { attribution: alog })); };

  // 1. the bare arc head
  const A = await attempt('arc', []);
  if (A.state !== 'ok') return stop('environment', `environment: the attribution of train ${id} could not run on ${A.why} - not counted, ${where}; attribution ${alog}`);
  if (A.red.length) return stop('arc-red', `arc-red: ${A.red.join(', ')} red on the bare arc head ${base} ${arc} alone - train ${id} not counted, the passengers are not to blame and stay in the queue; the coordinator fixes ${base} and runs train.js resume; log ${logFile}; attribution ${alog}`, { guards: A.red });

  // 2. every passenger alone on the arc head
  const per = [];
  for (const [i, e] of riders.entries()) per.push({ e, a: await attempt(`p${i + 1}`, [e]) });
  const reds = per.filter((p) => p.a.state === 'ok' && p.a.red.length), cannot = per.filter((p) => p.a.state !== 'ok');
  for (const p of reds) give(p.e, { verdict: 'red', guards: p.a.red, reason: `${p.a.red.join(', ')} red on arc ${base} + ${p.e.branch} alone (train ${id}): fix it on the branch; the others ride the next train` });
  if (cannot.length) {
    return stop('environment', `environment: the attribution of train ${id} could not run on ${cannot.map((p) => p.a.why).join('; ')} - ${cannot.map((p) => p.e.task).join(', ')} stay in the queue without a verdict${reds.length ? `; red: ${reds.map((p) => p.e.task).join(', ')}` : ''}; the coordinator decides; log ${logFile}; attribution ${alog}`, { red: reds.map((p) => p.e.task) });
  }
  if (reds.length) {
    const red = reds.map((p) => p.e.task), note = `red train ${id}: red alone on the arc head: ${red.join(', ')}; the others ride the next train`;
    lines.push(note); al.push(note); writeA(); t.writeLog(); copyAll();
    record(Object.assign({ verdict: 'red', reason: note, red, attribution: alog }, base0));
    return Object.assign({ departed: true, verdict: 'red', reason: note, red, attribution: alog }, base0);
  }

  // 3. green on every passenger alone: a seam
  const coord = (w) => stop('coordinator', `red train ${id}: ${R.join(', ')} ${w} - no automatic decision, the coordinator decides; ${where}; attribution ${alog}`, { guards: R });
  const unstable = (list) => list.filter((p) => p.a.flaky.length).map((p) => `${p.a.flaky.join(', ')} flaky (red, then green alone) on ${p.a.desc}`);
  if (riders.length === 1) return coord(`red in the train and on its rerun alone, but green alone on the same tree (arc + ${riders[0].task})`);
  if (riders.length > 3) return coord(`seam red, passengers {${riders.map((e) => e.task).join(', ')}}: green on each alone; a seam among more than three passengers is not searched`);
  const u1 = unstable(per);
  if (u1.length) return coord(`now red, now green: ${u1.join('; ')}`);
  const seam = (earlier, laters, group, guards) => {
    const g = group.map((e) => e.task);
    for (const e of laters) {
      give(e, { verdict: 'seam', partner: earlier.task, partnerBranch: earlier.branch, partnerHead: earlier.head, pair: g, guards,
        reason: `seam red: ${guards.join(', ')} red on arc ${base} + ${g.join(' + ')} together, green on each alone (train ${id}): ${earlier.task} arrived first and rides the next train; fix the seam with ${earlier.branch} on the arc head once it is merged` });
    }
    const note = `seam train ${id}: ${guards.join(', ')} on {${g.join(', ')}}; ${earlier.task} rides the next train, seam: ${laters.map((e) => e.task).join(', ')}`;
    lines.push(note); al.push(note); writeA(); t.writeLog(); copyAll();
    const o = { seam: laters.map((e) => e.task), partner: earlier.task, pair: g, guards, attribution: alog };
    record(Object.assign({ verdict: 'seam', reason: note }, base0, o));
    return Object.assign({ departed: true, verdict: 'seam', reason: note }, base0, o);
  };
  if (riders.length === 2) return seam(riders[0], [riders[1]], riders, R);
  const pairs = [];
  for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) pairs.push({ ps: [riders[i], riders[j]], a: await attempt(`p${i + 1}p${j + 1}`, [riders[i], riders[j]]) });
  const pc = pairs.filter((p) => p.a.state !== 'ok');
  if (pc.length) return stop('environment', `environment: the attribution of train ${id} could not run on ${pc.map((p) => p.a.why).join('; ')} - the seam is not named, the passengers stay in the queue; the coordinator decides; log ${logFile}; attribution ${alog}`);
  const u2 = unstable(pairs);
  if (u2.length) return coord(`now red, now green on a pair: ${u2.join('; ')}`);
  const redPairs = pairs.filter((p) => p.a.red.length);
  if (redPairs.length > 1) return coord(`red on several pairs (${redPairs.map((p) => p.a.desc).join('; ')}): no one seam pair`);
  if (redPairs.length === 1) { const [a, b] = redPairs[0].ps; return seam(a, [b], [a, b], redPairs[0].a.red); }
  return seam(riders[0], [riders[1], riders[2]], riders, R);
}

async function dispatch(P) {
  const h = readJ(P.HALT);
  if (h) return { departed: false, halted: true, reason: h.reason };
  const lk = lockTake(P);
  if (!lk.ok) return { departed: false, busy: true, note: 'a train is in transit', holder: lk.busy };
  try {
    reapDead(P);
    const h2 = readJ(P.HALT);
    if (h2) return { departed: false, halted: true, reason: h2.reason };
    return await departure(P);
  } finally { lockRelease(P); }
}

function args(list) {
  const o = {};
  for (let i = 0; i < list.length; i++) {
    if (!list[i].startsWith('--')) die(64, `unexpected argument ${list[i]}`);
    o[list[i].slice(2)] = list[i + 1]; i++;
  }
  return o;
}

// A head that is not a full sha is refused with its own text and the value as given (p-noghost-d F3/F4): the usage line
// alone hid an abbreviated head of a role ("3fb1d6dd", 2026-10-30). The chain resolves an abbreviation before the ride
// (workflows/role-chain.js fullHead); the queue, the result file and the attribution are keyed by the full sha.
const headOk = (h) => {
  if (!SHA.test(h || '')) die(64, `head is not a full sha: ${h === undefined ? '(none)' : h === '' ? "''" : h} (40 hex digits, or 64 in a SHA-256 repository; git rev-parse <commit>)`);
};

// The verdict of a result or a halt as the exit code of `ride` (the chain's wait step returns only the exit code; the
// workflow reads no files, so the code is the verdict and the details stay in the result file).
const RIDE_RC = { green: 0, 'green-unmerged': 10, red: 11, seam: 12, conflict: 13, 'arc-red': 14, coordinator: 15 };
const RC_ENV = 75, RC_QUEUE = 74, RC_REFUSED = 65;
const rideRc = (o) => (o && Object.prototype.hasOwnProperty.call(RIDE_RC, o.verdict) && !(o.halted && !['arc-red', 'coordinator'].includes(o.verdict)) ? RIDE_RC[o.verdict] : RC_ENV);

// enqueue: {decided, result} | {queued, existing?}; exits on a refusal (65) or a queue that cannot be written (74).
function enqueue(P, a, USAGE) {
  headOk(a.head);
  if (!TASK.test(a.task || '') || !branchOk(a.branch) || !branchOk(a.base)) die(64, `${USAGE}\n  (task: letters, digits . _ -; head: a full sha; branch and base: branch names)`);
  // Refused before the queue (coordinator's decisions for c3): the dispatcher moves the arc branch, so the base is a
  // branch of the repository (a commit cannot be moved) and never a protected one (rule push: merges into a protected
  // branch are the owner's call).
  const prot = Array.isArray(P.c.protectedBranches) ? P.c.protectedBranches : [];
  if (prot.includes(a.base)) die(RC_REFUSED, `refused before the queue: base ${a.base} is a protected branch (protectedBranches: ${prot.join(', ')}) - the train moves only the branch of the arc`);
  if (!rev(P, `refs/heads/${a.base}`)) die(RC_REFUSED, `refused before the queue: base ${a.base} is not a branch of ${P.c.repoDir} (refs/heads/${a.base}) - the train needs the branch of the arc, not a commit`);
  const done = readJ(resultFile(P, a.task, a.head));
  if (done) return { decided: true, result: done };
  try {
    for (const e of entries(P).filter((x) => x.task === a.task)) {
      if (e.head === a.head) return { queued: e.file, existing: true };
      fs.rmSync(e.file, { force: true });
    }
    const f = path.join(P.Q, `${String(Date.now()).padStart(13, '0')}-${a.task}.json`);
    try { dropWaiters(P, (w) => w.task === a.task && w.head !== a.head); } catch { /* no waiters yet */ }
    writeAtomic(f, { task: a.task, branch: a.branch, head: a.head, base: a.base, dir: a.dir ? path.resolve(a.dir) : '', enqueuedAt: new Date().toISOString() });
    return { queued: f };
  } catch (e) {
    die(RC_QUEUE, `the train queue ${P.Q} is unavailable (${e.code || e.message}): ${a.task} ${a.branch} head ${a.head} is not queued - the review accepted it, the coordinator queues it by hand`);
  }
}

// await: the result of the entry, or the halt as {verdict: environment | arc-red | coordinator, halted: true, ...};
// null when there is neither an entry nor a result.
async function awaitEntry(P, task, head, poll) {
  for (;;) {
    const r = readJ(resultFile(P, task, head));
    if (r) return r;
    const h = readJ(P.HALT);
    if (h) return Object.assign({ verdict: 'environment', halted: true, task, head }, h);
    if (!entries(P).some((e) => e.task === task && e.head === head)) {
      // finish() writes the result before it removes the entry: read the result again, it may have come in between
      return readJ(resultFile(P, task, head));
    }
    const d = await dispatch(P);
    if (!d.departed) await sleep(poll);
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  CMD = cmd;
  const USAGE = 'usage: train.js enqueue --task <t> --branch <b> --head <sha> --base <arc> [--dir <folder>] | ride (the same) | run | await --task <t> --head <sha> [--poll <s>] | status [--config <file>] [--target <ref-or-sha>] | resume [--config <file>] | ack --task <t> --head <sha> | watch [--detach [--notify]] [--config <file>] [--poll <s>] [--target <ref-or-sha>]';
  if (!['enqueue', 'ride', 'run', 'await', 'status', 'resume', 'ack', 'watch'].includes(cmd)) die(64, USAGE);
  const detach = cmd === 'watch' && rest.includes('--detach');
  const notify = detach && rest.includes('--notify');
  if (!notify && rest.includes('--notify')) die(64, USAGE);
  // args() takes the word after every option as its value, so a flag without a value would eat the next option
  // (--requires-isolation --task x): the flag a caller of an older plugin may still pass is refused by name, anywhere
  // in argv, before the queue and before any result.
  if (rest.includes('--requires-isolation')) die(64, `unknown option --requires-isolation (a branch rides the same way whichever host its roles ran on)\n${USAGE}`);
  const list = detach ? rest.filter(x => x !== '--detach' && x !== '--notify') : rest;
  const started = process.env.CODIS_TRAIN_WATCH_START === '1' && cmd === 'watch' && !detach;
  delete process.env.CODIS_TRAIN_WATCH_START;
  const a = args(started ? list.slice(1) : list);
  const P = project(['watch', 'status', 'resume'].includes(cmd) ? a.config : null);
  if (detach) return detachWatch(P, a, list, notify);
  const subscription = started ? await registerSubscription(P, a.target || null, list[0]) : null;
  if (started && !subscription) return 70;
  const poll = 1000 * (Number(a.poll || process.env.CODIS_TRAIN_POLL) || 10);
  if (cmd === 'enqueue') { out(enqueue(P, a, USAGE)); return 0; }
  if (cmd === 'ride') {
    // the chain after the review (p-train-c3): enqueue, then await; the exit code is the verdict (RIDE_RC)
    const q = enqueue(P, a, USAGE);
    out(q);
    // the waiter file of this ride for its own entry (p-verdict-orphan-a): never for the partner of a seam below
    const own = registerWaiter(P, a.task, a.head);
    let r = q.decided ? q.result : await awaitEntry(P, a.task, a.head, poll);
    if (!r) { leave(own); die(66, `no queue entry and no result for ${a.task} ${a.head}`); }
    // a seam is fixed on the arc head that holds the earlier branch: wait for the partner's result first (it rides the
    // next train), so the fix round starts after it
    if (!r.halted && r.verdict === 'seam' && r.partner && TASK.test(r.partner) && SHA.test(r.partnerHead || '')) {
      const pr = await awaitEntry(P, r.partner, r.partnerHead, poll);
      // the partner's train halted: its verdict is ours (arc-red 14, coordinator 15, otherwise environment 75); our own
      // seam is not taken - its verdict goes to the coordinator without an addressee
      if (pr && pr.halted) { out(Object.assign({}, r, { partnerResult: pr })); leave(own); return rideRc(pr); }
      r = Object.assign({}, r, { partnerResult: pr || { verdict: 'none', reason: `no queue entry and no result for ${r.partner} ${r.partnerHead}` } });
    }
    out(r);
    const rc = rideRc(r);
    // printed first, then taken: only when the exit code is this result's own verdict
    if (!r.halted && rc === RIDE_RC[r.verdict]) claim(P, a.task, a.head, own); else leave(own);
    return rc;
  }
  if (cmd === 'run') { out(await dispatch(P)); return 0; }
  if (cmd === 'await') {
    headOk(a.head);
    if (!TASK.test(a.task || '')) die(64, USAGE);
    const own = registerWaiter(P, a.task, a.head);
    const r = await awaitEntry(P, a.task, a.head, poll);
    if (!r) { if (own) fs.rmSync(own, { force: true }); die(66, `no queue entry and no result for ${a.task} ${a.head}`); }
    out(r);
    if (!r.halted) claim(P, a.task, a.head, own); else leave(own);
    return 0;
  }
  if (cmd === 'status') {
    const stand = observeStand(P, a.target);
    if (stand) console.log(freshnessText(stand));
    const h = readJ(P.HALT), o = readJ(ownerFile(P));
    console.log(h ? `halt: ${h.reason} (since ${h.at}); the coordinator lifts it with train.js resume` : 'halt: none');
    console.log(o ? `lock: train ${o.train || '-'}${o.base ? ` for arc ${o.base}` : ''} by ${o.by === 'watch' ? 'watch ' : ''}pid ${o.pid} (${holderAlive(o, P.LOCK) ? 'alive' : 'dead'}) since ${o.since}` : 'lock: free');
    const q = entries(P), all = waiters(P);
    console.log(`queue: ${q.length}`);
    for (const e of q) {
      // an entry without waiter files (a ride of an older version) keeps the line of 0.4.21
      const s = entryWaiters(all, e);
      const note = !s.files ? '' : s.live.length ? ` - waiter pid ${s.live.join(', ')} alive` : ' - no live waiter: its verdict comes without an addressee';
      console.log(`  ${e.task} ${e.branch} ${e.head} -> ${e.base} (since ${e.enqueuedAt})${note}`);
    }
    for (const w of detachedWatches(P)) {
      console.log(watchLine(w));
      if (w.notification) console.log(TW.status(w));
    }
    const os_ = orphans(P);
    if (os_.length) {
      console.log(`verdicts without an addressee: ${os_.length} (no live ride took them: relaunch the task alone - its ride takes the ready verdict - or take it by hand with train.js ack --task <t> --head <sha>)`);
      for (const o of os_) { const d = orphanDetail(o); console.log(`  ${o.task} ${o.head} ${o.r.verdict} train ${o.r.train || '-'}${d ? ` ${d}` : ''} result ${o.result}`); }
    }
    return 0;
  }
  if (cmd === 'resume') {
    const h = readJ(P.HALT);
    fs.rmSync(P.HALT, { force: true });
    console.log(h ? `halt removed (it was: ${h.reason})` : 'no halt');
    const lost = entriesWithoutWaiter(P);
    if (lost.length) {
      console.log(`entries without a live waiter: ${lost.length} - their verdict comes without an addressee: train.js status names it, train.js watch (in the background) ends on it`);
      for (const e of lost) console.log(`  ${e.task} ${e.head} (${e.branch} -> ${e.base})`);
    }
    return 0;
  }
  if (cmd === 'ack') {
    headOk(a.head);
    if (!TASK.test(a.task || '')) die(64, USAGE);
    const r = readJ(resultFile(P, a.task, a.head));
    if (!r) die(66, `no result for ${a.task} ${a.head}: nothing to take`);
    const was = r.claimedAt;
    claim(P, a.task, a.head, '', { ackedAt: new Date().toISOString() });
    console.log(was ? `already taken at ${was}: ${a.task} ${a.head} ${r.verdict}` : `taken: ${a.task} ${a.head} ${r.verdict}`);
    return 0;
  }
  if (cmd === 'watch') {
    // the coordinator's background wait: no waiter file, takes nothing; ends on a new orphan or on a new halt that
    // leaves an entry without a live waiter, or a new stale snapshot of the explicit stand target
    const key = subscription ? TW.orphanKey : o => `${o.task} ${o.head}`;
    const haltKey = subscription ? TW.haltKey : h => h ? h.at : null;
    const baseline = subscription ? subscription.snapshot : { orphans: orphans(P).map(key), halt: haltKey(readJ(P.HALT)) };
    const before = new Set(baseline.orphans);
    const end = (event, eligibleKeys, standClaimFailed) => {
      // The event remains the final log line even if the independent queue sender fails.
      out(event);
      if (subscription?.recipient.bin) {
        TW.deliver(P.D, subscription, P.c.configPath, a.target, eligibleKeys?.(), standClaimFailed);
      }
      return 0;
    };
    for (;;) {
      let standClaimFailed = false;
      const stand = observeStand(P, a.target, true, () => { standClaimFailed = true; });
      if (stand && stand.event) return end({ stand }, null, standClaimFailed);
      const fresh = orphans(P).filter(o => !before.has(key(o)));
      if (fresh.length) return end({ orphans: fresh.map(orphanView) }, () => {
        const seen = new Set(fresh.map(key));
        return orphans(P).map(key).filter(k => seen.has(k));
      });
      const h = readJ(P.HALT);
      if (h && haltKey(h) !== baseline.halt) {
        const lost = entriesWithoutWaiter(P, h.at);
        if (lost.length) return end({ halt: h, entriesWithoutWaiter: lost }, () =>
          haltKey(readJ(P.HALT)) === haltKey(h) && entriesWithoutWaiter(P, h.at).length ? [haltKey(h)] : []);
      }
      const d = await dispatch(P);
      if (!d.departed) await sleep(poll);
    }
  }
  return 64;
}

main().then((rc) => process.exit(rc), (e) => { process.stderr.write(`train: ${e && e.stack || e}\n`); process.exit(70); });
