#!/usr/bin/env node
'use strict';
// The conductor: runs workflows/role-chain.js outside the Claude Workflow runtime, as a detached Node
// process, with every role run through the role adapter (scripts/role-exec.js createAgent) on the host CLI - claude or
// codex. The script is loaded as tests/role-chain.test.js loads it (`export const meta` -> `const meta`) with the
// globals agent, pipeline, parallel, log, phase, args, exec and checkpoint; under Workflow there is no exec and no
// checkpoint, and the script runs as before.
// Service steps (the post-checks, the sha of a head, the merge-only check, the wait steps of the selection and the train)
// come as data, exec(step) (owner 2026-11-06, answer 1): the conductor runs their argv itself (execStep), never as an
// agent, on both hosts. Before pre it runs env-check.js the same way and the script hands its result, stamped with the
// time of the check, to the pre prompt (answer 3).
// The outcome of the adapter stays apart from the verdict of a role (answer 4): every call that did not end ok is named
// in the field adapter of its task's result - {label, outcome, cause, error, callDir, rc, signal, stderr?}; cause is the
// outcome when the fields of the call establish it (CAUSE_KNOWN), otherwise "unknown"; the conductor never sets the
// field environment.
// On codex every role call that passes the adapter's static refusals first gets the check of the hook (owner answer 5,
// scripts/codex-hooks-check.js --codex-home <run home> --cwd <task dir> --codex <codex bin>, hookGate): exit 0 runs the
// role, 1 ends the call as hook-untrusted, 2 as refused, 3 or anything else as hook-unverified (cause unknown); the role
// is not started then. Checks of one run home run one after the other. pre runs on codex (preconditionsByConductor).
// prog and test on codex commit through the commit channel of the adapter (adapterCfg: cfg.commit): its state folder is
// <sharedDir>/runs/.commit, one per project (owner 2026-11-09), so the journal of a task survives its runs and every
// event carries the runId of its run; the commits go to the branch of the task, authored by commitAuthor of the config
// or else user.name/user.email of git. Before any role of a codex task the conductor stops it when there is no author
// (authorProblem) or, under the task's lock, when its commit journal is damaged or holds an undetermined step
// (commitJournalProblem): such a task waits for resolve --commits instead of running roles whose commits are refused.
// Every step of a task is journaled (owner 2026-11-06, answer 2; scripts/chain-journal.js, makeSteps): the intent with its
// stepId goes to disk before the step runs, then its launch, then its result, before the script gets the value; a role's
// launch comes through the gate of the adapter before the CLI does any work (cfg.onLaunch), a service step's right after
// its spawn (no gate: an intent without a launch does not prove such a step did not start), a wait step's from the answer
// of wait-step.js start. settled carries the counters of the script (checkpoint) after it took a result. A line or a
// snapshot that cannot be written stops the task ("journal/run-state not written"): what it announces does not run, and
// a result that is not on disk does not reach the script.
//
// usage:
//   chain-run.js start --host claude|codex --tasks <tasks.json> [--owner <file>] [--config <codis-agents.json>]
//                [--bin <host CLI>] [--codex-home <dir>] [--codex-auth chatgpt|apiKeyFile] [--codex-key-file <file>]
//                [--codex-model <slug>] [--codex-effort <level>] [--codex-role-models <json>]
//                [--codex-host-checks <json>] (enrolled codex-start only)
//     Role overrides take priority over run defaults. Host profiles are selected by task key.
//     --codex-model and --codex-effort (only with --host codex; with --host claude exit 64) pick the model and effort of
//     every role of the run: each model alias of the config and "default" map to the slug, the level is the effort of a
//     call that names none (pre names low). Without them the adapter's defaults hold (gpt-6.3-astra, low). The conductor's
//     host check (role-exec.js check --model --effort) refuses a slug outside the catalog of the run home or an effort
//     the model does not support, and every task stops before any role. An empty value is a usage error (exit 64): an
//     unset shell variable would otherwise run every role on the defaults.
//     Checks the tasks file by its form (a JSON array of objects with a key; fields are strings, booleans, lists of
//     strings or a plain object), the config (scripts/config.js json) and the adapter's refusals (task keys, the run
//     home of codex) before anything is written; then makes the run folder <sharedDir>/runs/<run-id>/ and starts the
//     conductor detached, in a session of its own (Ctrl+C or the hang-up of this terminal does not reach it). It waits
//     for the conductor's "ready" over IPC (no timer), which comes after the locks of the tasks, and prints {runId,
//     runDir, pid, tasks: {<key>: "held" or why the task stopped before any role}}. With --wake, briefs carries the predecessor
//     snapshot of each held task whose publication evidence could be read.
//     A state folder (<sharedDir>/runs, or <sharedDir>/runs/.commit through a link) inside a write root of a role
//     (stateRootProblem) and a task key that cannot name files of the state are refused here too. A codex task without
//     an author of its commits, or whose commit journal is undetermined or damaged, is named with that reason.
//     --wake explicitly records the calling Codex session as wake-target.json; without the flag there is no target.
//     A Codex --cascade needs a valid --wake target. Without a cascade, missing codex in PATH reports wake.error
//     and still starts the run. Descendants inherit no session identifiers.
//     Exit: 0 started; 64 arguments, tasks file, owner file, a refusal of the adapter or the place of the state; 65 the
//     config is not found or invalid; 70 the conductor died before it was ready (the tail of its output on stderr).
//   chain-run.js status <run-id|run folder> [--wake | --wait <s> | --watch <s> | --ack <digest> | --claim <token> --generation <id>] [--config <file>]
//     Prints JSON {state: running|finished|dead, ...} (on codex with codexModel and codexEffort of run.json); while the run is not finished each task has its open steps (open:
//     stepId, label, since, effect, pid, text as openStepText gives it) and journal {seq, snapshot, segments, torn, error}; a
//     dead run also its unrecordedCalls, and unrecordedCallsError when calls.jsonl cannot be read.
//     --wait blocks until the run ends or <s> seconds pass, at most
//     270 (the end of the wait means "still running", not an error); without --wait it answers at once. Ctrl+C ends
//     only the watch (exit 130), never the run. Exit: 0 finished (results.json is there; the verdicts are in it);
//     3 running; 4 dead (the conductor is gone without results.json); 64 unknown run or arguments.
//     --ack confirms the subscribed chat received a cascade final publication or a legacy single success.
//     --wake assigns a cascade run (including finished runs) or attaches to a supporting live conductor. No --wait.
//     Wake rc 0 means queued, not that a coordinator turn has started.
//   chain-run.js stop <run-id|run folder> [--config <file>]
//     Sends SIGTERM to the conductor's own pid (never its group), only when run.json names a pid above 1 whose start
//     time (ps, spaces folded on both sides) is the recorded one; it waits for nothing (the end: status --wait). The first
//     check that fires decides. Exit: 0 sent ({sent, pid, runId}); 2 the run is over (results.json is there: {state:
//     finished, exitCode}); 4 the conductor is gone, also when its pid is another process now ({state: dead}); 6 the
//     identity cannot be established - no run.json yet, not readable, a pid that is no integer above 1, no start time,
//     ps or kill(pid, 0) not answering ({state: unknown, why}); 64 arguments or an unknown run. Ctrl+C or the hang-up of
//     the starter's terminal never reach the conductor: stop, or kill <pid> by hand, is the way to stop a run.
//   chain-run.js resolve ... | resolve --list ... | resolve --commits ...; chain-run.js status --commits <dir> --task <k>
//     The coordinator's decisions on what a dead run left (scripts/chain-resolve.js, its header and USAGE). status
//     prints per task its basis and its decisions; a refused start prints the basis of every run it names.
//   chain-run.js status --heavy <state folder> --task <k>; chain-run.js resolve --heavy <state folder> --task <k> --run <id> stop
//     The runs of the heavy channel of a codex task (scripts/heavy-service.js): their states from the journal, a run left
//     without its adapter judged by its group; resolve stops such a group when its leader is the recorded process. A
//     codex task whose heavy journal holds a run running without adapter, an undetermined run or damage does not start.
//   chain-run.js wake <run folder> <exit code>
//     Detached one-shot queue sender; claims wake.json exclusively. No deadline: sending exposes its pid.
//   chain-run.js run <run folder>
//     The conductor itself (started by `start`; it reads <run folder>/request.json). Exit: 0 every task done; 3 a task
//     is not done; 4 the chain script threw, or results.json could not be written; 5 the run folder already has its writer;
//     128+n after its first SIGTERM, SIGINT or SIGHUP (143, 130, 129) that came before results.json, whatever the tasks
//     reached, also when results.json could not be written. On that signal no new step starts, the live roles get SIGTERM
//     and SIGKILL after the pause of the adapter, a running service step ends, a running wait step is left open, and every
//     task not ended gets the result stopped (signalled: <SIG>, signal, counts, head, open, untaken); a later signal changes
//     nothing.
//
// The run folder <sharedDir>/runs/<runId>/ (runId and every name in it come from the conductor; a task key is checked,
// KEY_RE): request.json (what start was given), writer.lock (the one writer of the folder), journal/<key>/ (the journal and
// its snapshot, scripts/chain-journal.js), run.json (runId, pid and start time of the conductor, host,
// task keys, argv, plugin version; on codex codexModel and codexEffort, the model and effort of the roles), log.txt (the conductor's lines: "agent <label> started" and "agent <label> ok|null
// <s> s" for every role call, "exec <label> started" and "exec <label> ok|no-json|null <s> s" for every service step -
// status names an open one with its start -, the hook checks, the script's log and phases, its own stderr),
// tasks/<key>.json (the record of a task registered in this run: running while the conductor holds it, ended with its
// result; reconcile: what the reconciliation found), steps/<key>/ (the files of the task's service steps: the wait steps
// wait-<step>.{json,log,rc}, the copy of a selection log, leftovers.md, the train's copies of its logs; the script gets
// the folder as the task field stepDir, which a tasks file cannot set), results.json ({runId, exitCode, results}: one
// result per task as the Workflow gives it, with the field adapter when a call did not end ok), resolved/<key>/ (the
// decisions of resolve, scripts/chain-resolve.js).
//
// All of it lies outside the write roots of the roles (owner 2026-11-07): no service file in a task folder, a role cannot
// rename the folder or its parents, and a service file is read and written with no link followed and without blocking.
// A new run never meets the step files of an earlier one: each run has its own steps folder, and inside a run a wait
// step id is started once (wait-step.js --once; its retry passes --reuse).
//
// Liveness has three answers (liveness): alive - the process with that pid started at the recorded time (`LC_ALL=C ps -o
// lstart=`), or its process group still has members, which are named; gone - neither; unknown - ps does not answer while
// a process with that pid exists, or a pid or start time that cannot name a process. unknown stops this start and
// writes nothing, so the next start asks again.
//
// The lock of a task, <sharedDir>/runs/.locks/<key>.lock: {pid, lstart, runId, takenAt}, created whole by a hard link (two
// conductors never both take it); one name per task, so conductors of different runs meet at it. It only excludes: the
// truth is the journal. Per task the order is lock -> reconciliation of every earlier run of the task -> registration
// (journal/<key>/, steps/<key>/, then tasks/<key>.json) -> steps (acquireTask). A lock held by a live conductor stops the
// task ("another conductor runs it"); a lock that cannot be read, or whose pid, start time or runId cannot name a run
// (runId by KEY_RE; its runDir field is never used), stops it and stays; unknown liveness stops it. A dead holder: the
// lock is read again (its holder may have released it in between), then taken over under the token
// <key>.lock.takeover (a hard link too): under it the lock is read once more, the reconciliation runs - a run named by the
// dead lock that has no folder refuses - and only then this conductor's lock is renamed onto the dead one; a refusal
// leaves the dead lock as it was. A token whose holder is alive means another conductor is taking over; a token that
// cannot be read or whose holder is dead stays and refuses, a technical cleanup by hand.
//
// The reconciliation (reconcile) reads every run folder but its own and returns data, the text is built apart. A run
// folder without a record of the task (a start that lost the lock, or a run of other tasks) does not count. A record
// that cannot be read, a run.json that cannot be read, a damaged journal or snapshot ahead of it, or no journal while
// the record says running refuses; a conductor alive with the task running refuses (its lock may have been removed by
// hand). Open steps by their class of effect: none never blocks; never blocks once its process was launched (a gate that
// never opened does not); idempotent and reuse block while their process is alive or unknown, and an idempotent step
// without a launch (its pid unknown) blocks; a reuse step without a launch reads the meta of its wait step in the steps
// folder of that run. A verdict the journal shows as not used by the chain (unaccounted, or a result after the end) and
// an intent with no known effect refuse. A decision of resolve on the step (or abort for the run) whose basis is the
// current one closes a reason (a live conductor never); then the start must follow the decisions of the newest run of
// the task (chain-resolve.js startCheck), and the conductor gives the task resumeSince from them, which a tasks file
// cannot set. No mark file is written: removing a lock by hand lifts nothing, the refusal is
// computed again from the run folders at every start. calls.jsonl and the call folders of a task folder are only named.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const TG = require('./trusted-git');
const QC = require('./codex-quick-checks');
const CX = require('./codex-chain-options');
const { createAgent, validate, realish, overlap, procOf, stopAll, DEFAULT_CODEX_MODELS, DEFAULT_CODEX_EFFORT } = require('./role-exec.js');
const { MODEL_ALIASES } = require('./config.js');
const RR = require('./role-roots.js');
const CJ = require('./chain-journal.js');
const RS = require('./chain-resolve.js');
const HS = require('./heavy-service.js');
const CW = require('./chain-wake');
const Cascade = require('./chain-cascade');
const CO = require('./chain-coordinator');
const CB = require('./chain-brief');

const ROOT = path.join(__dirname, '..');
const codexHome = require('./codex-home');
const MAX_WAIT = 270;
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const USAGE = 'usage: chain-run.js start --host claude|codex --tasks <file> [--wake [--cascade <id> [--parent <run-id>]]] [--owner <file>] [--config <file>] [--bin <cli>] [--codex-home <dir>] [--codex-auth chatgpt|apiKeyFile] [--codex-key-file <file>] [--codex-model <slug>] [--codex-effort <level>] [--codex-role-models <json>] [--codex-host-checks <json>]\n'
  + '       chain-run.js publish-briefs <start-reply.json> [--config <file>]\n'
  + '       chain-run.js find-task <key> [--config <file>]\n'
  + '       chain-run.js status --inbox [--config <file>] [--run <id> | --cascade <id> [--watch <s> | --reconcile]]\n       chain-run.js handoff --report <json-file> --run <id> [--config <file>]\n'
  + '       chain-run.js status <run-id|run folder> [--wake | --wait <s> | --watch <s> | --ack <digest> | --claim <token> --generation <id>] [--config <file>]\n'
  + '       chain-run.js handoff <run-id|run folder> [task] [--effect board|restart] [--confirm <token>] [--config <file>]\n       chain-run.js stop <run-id|run folder> [--config <file>]\n'
  + '       chain-run.js resolve <run-id|run folder> --task <key> --as ran|retry|abort [--step <n>] [--verdict <v>] [--head <sha>] --basis <seq:sha256> --note <text>\n'
  + '       chain-run.js resolve --list [--task <key>] [--config <file>]; resolve --commits ...; status --commits <dir> --task <key>\n'
  + '       chain-run.js status --heavy <state folder> --task <key>; resolve --heavy <state folder> --task <key> --run <id> stop [--note <text>]';

const readJson = CJ.readJsonSafe;
const writeJsonAtomic = CJ.writeAtomic;

// ---- the stop of a run (UC-6): one per process, set by the first of SIGTERM, SIGINT, SIGHUP the conductor gets and
// never lifted. Only the required post-checks of a launched shared-stand tester may start after stop; other steps
// throw StopError before recording an intent. After stop, a running role gets SIGTERM through the adapter, a running service step without a wait ends with
// its result, and a running wait step is left open (its detached run lives on, its client is not awaited).
const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];
class StopError extends Error {
  constructor(sig) { super(`signalled: ${sig}`); this.name = 'StopError'; this.signal = sig; }
}
const STOP = { sig: null };
let wakeStop = null;
const stopped$ = new Promise((r) => { wakeStop = r; });
// Sets the stop once: true for the first call, false for every later one.
function beginStop(sig) {
  if (STOP.sig) return false;
  STOP.sig = sig;
  wakeStop(sig);
  stopAll(sig);
  return true;
}
const gate = () => { if (STOP.sig) throw new StopError(STOP.sig); };
// A signal is handled only in the poll phase of the event loop: after the exit of a child, an IPC disconnect or an fs
// callback one setImmediate runs before that phase, two always pass it (experiment of the analysis, Node 22.20).
const settle = () => new Promise((r) => setImmediate(r)).then(() => new Promise((r) => setImmediate(r)));
const signalCode = (sig) => 128 + os.constants.signals[sig];
// The start time of a process as ps prints it in the C locale, or null when there is no such process (or ps fails).
function lstartOf(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  const p = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: Object.assign({}, process.env, { LC_ALL: 'C' }) });
  const s = p.status === 0 ? String(p.stdout).trim() : '';
  return s || null;
}
const normL = (v) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ') : null);
// The cause of a ps that gives nothing, for a refusal: codex sets CODEX_SANDBOX inside its sandbox, where ps is refused,
// and a command that misses the execpolicy rule of the coordinator home runs there. The variable only names the cause;
// every decision rests on the fact that ps gave no answer (a container without procps gives the same refusal unnamed).
const psCause = (env) => (env && env.CODEX_SANDBOX ? `; this process runs in the codex sandbox (CODEX_SANDBOX=${env.CODEX_SANDBOX}), where ps is refused` : '');
// The form of the start that the rule matches: node, the literal path of this script, then the arguments.
const PLAIN_ARGV = `start it as a plain argv, node ${__filename} ${process.argv[2] === 'codex-start' ? 'codex-start' : 'start'} ..., with no node -e, sh -c, env, node flag, other path to node or relative path, so the execpolicy rule of the coordinator home lets it out of the sandbox`;
// Every process as {pid, pgid, lstart, command}, or null when ps does not answer.
function psTable() {
  const p = spawnSync('ps', ['-A', '-o', 'pid=,pgid=,lstart=,command='], { encoding: 'utf8', env: Object.assign({}, process.env, { LC_ALL: 'C' }), maxBuffer: 64 * 1024 * 1024 });
  if (p.status !== 0 || p.error) return null;
  const rows = [];
  for (const l of String(p.stdout).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s?(.*)$/.exec(l);
    if (m) rows.push({ pid: +m[1], pgid: +m[2], lstart: normL(m[3]), command: m[4].slice(0, 200) });
  }
  return rows;
}
// kill(pid, 0) as an answer: true exists, false no such process, null cannot tell. Only for an integer above 1 or below -1.
function exists(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM' ? true : e.code === 'ESRCH' ? false : null; }
}
// Whether a recorded process lives: {state: alive|gone|unknown, members?, why?} (the header of this file). pgid: the
// group the process led, when it was recorded.
function liveness(p) {
  const pid = p && p.pid, lstart = normL(p && p.lstart);
  const pgid = p && Number.isInteger(p.pgid) && p.pgid > 1 ? p.pgid : null;
  if (!Number.isInteger(pid) || pid <= 1) return { state: 'unknown', why: `no process can be named by pid ${JSON.stringify(pid)}` };
  const there = exists(pid);
  const table = psTable();
  if (!table) {
    if (there === false) {
      const g = pgid ? exists(-pgid) : false;
      if (g === false) return { state: 'gone' };
      if (g === true) return { state: 'alive', members: [], why: `its group ${pgid} has members (ps did not answer to name them)` };
    }
    return { state: 'unknown', why: `ps does not answer and pid ${pid} ${there ? 'exists' : 'cannot be checked'}` };
  }
  const row = table.find((r) => r.pid === pid);
  const members = pgid ? table.filter((r) => r.pgid === pgid) : [];
  if (row && lstart && row.lstart === lstart) return { state: 'alive', members: members.length ? members : [row] };
  if (members.length) return { state: 'alive', members, why: `its group ${pgid} has members` };
  if (row && !lstart) return { state: 'unknown', why: `pid ${pid} exists and no start time was recorded, so whose process it is cannot be told` };
  return { state: 'gone' };
}
const liveText = (v) => (v.state === 'alive' ? `alive${(v.members || []).length ? ` (group: ${v.members.slice(0, 8).map((m) => `${m.pid} ${m.command || ''}`.trim()).join('; ')})` : ''}`
  : v.state === 'gone' ? 'gone' : `unknown: ${v.why}`);
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const labelKey = (label) => (/^[a-z]+:([^:#]+)/.exec(String(label)) || [])[1] || null;

function codexPreflight(c, t, ctx, stepDir) {
  if (!Array.isArray(c.testerWritable) || !c.testerWritable.length) throw Error('testerWritable is not set');
  const wt = fs.realpathSync(ctx.wt);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = args => TG.out(['-C', wt, ...args], { encoding: 'utf8', timeout: 10000, env }).trim();
  const root = fs.realpathSync(c.worktreeRoot);
  const gdir = fs.realpathSync(path.resolve(root, t.gdir || ctx.wt));
  if (!fs.statSync(root).isDirectory() || !fs.statSync(gdir).isDirectory()) throw Error('invalid worktreeRoot or gdir');
  if (!fs.statSync(path.join(ctx.dir, 'BRIEF.md')).isFile()) throw Error('expected BRIEF.md');
  if (require('./main-checkout').mainCheckout(wt).main) throw Error('main checkout refused: use a linked task worktree');
  if (git(['symbolic-ref', '--short', 'HEAD']) !== t.branch) throw Error('branch differs from worktree');
  let untracked;
  if (c.codisPluginQuickChecks === true) {
    untracked = QC.preflight(wt, c.repoDir, t.branch);
  } else {
    const status = git(['status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=none']);
    if (status.split('\n').some(line => line && !line.startsWith('?? '))) throw Error('cannot verify clean tracked files');
    untracked = status.split('\n').filter(Boolean);
  }
  const name = require('./config-smoke').logName(c, gdir);
  if (path.dirname(gdir) !== root && !/-[0-9]+$/.test(name)) throw Error('cannot calculate guard log checksum');
  const snapshot = stepDir && CB.snapshotUseCases(t, ctx.dir, stepDir);
  return snapshot ? { name, untracked, useCasesSnapshot: snapshot } : { name, untracked };
}

// The task table of the adapter: the same normalization as workflows/role-chain.js (TASKS: dir by default
// <sharedDir>/<key>, a relative wt under worktreeRoot), so a role runs in the folder the script names in its prompts;
// branch is the branch the commit channel commits to (role-exec.js refuses prog/test of a task without it).
function taskTable(args) {
  const c = args.config || {};
  const abs = (p) => (String(p).startsWith('/') ? p : `${c.worktreeRoot}/${p}`);
  const out = {};
  for (const t of args.tasks || []) {
    out[t.key] = { dir: t.dir || `${c.sharedDir}/${t.key}`, wt: typeof t.wt === 'string' ? abs(t.wt) : t.wt };
    if (typeof t.branch === 'string') out[t.key].branch = t.branch;
    if (t.standAcceptance !== undefined) Object.assign(out[t.key], {
      standAcceptance: t.standAcceptance, standBaseSha: t.standBaseSha, stack: t.stack, light: t.mode === 'light',
    });
    if (t.STAND_TASK !== undefined) out[t.key].STAND_TASK = t.STAND_TASK;
  }
  return out;
}
// The state folder of the commit channel (scripts/commit-service.js): one per project, so the journal of a task,
// <stateDir>/<key>/commits.jsonl, is the same in every run and an undetermined step of one run blocks the next (owner
// 2026-11-09). Its name starts with a dot: the reconciliation and every listing of the runs skip it.
const commitStateDir = (config) => path.join(config.sharedDir, 'runs', '.commit');

// The form of the tasks file, not its meaning (role-chain.js judges the fields): {tasks} or {error}.
function parseTasks(text) {
  let v;
  try { v = JSON.parse(text); } catch (e) { return { error: `the tasks file is not JSON: ${e.message}` }; }
  if (!Array.isArray(v)) return { error: 'the tasks file is not a JSON array of tasks' };
  if (!v.length) return { error: 'the tasks file has no task' };
  const keys = new Set();
  for (const [i, t] of v.entries()) {
    if (!isPlain(t)) return { error: `task ${i + 1} is not an object` };
    if (typeof t.key !== 'string' || !t.key.trim()) return { error: `task ${i + 1} has no key` };
    if (!CJ.KEY_RE.test(t.key)) return { error: `task ${i + 1}: the key ${JSON.stringify(t.key)} cannot name files of the state (letters, digits, . _ - and no leading dot)` };
    // one name on a case-insensitive disk
    if (keys.has(t.key.toLowerCase())) return { error: `two tasks have the key ${t.key}` };
    keys.add(t.key.toLowerCase());
    if (Object.prototype.hasOwnProperty.call(t, 'codexFacts')) return { error: 'codexFacts is reserved for the conductor' };
    if (Object.prototype.hasOwnProperty.call(t, 'stepDir')) return { error: `task ${t.key}: the field stepDir is the conductor's (the steps folder of a run), a tasks file cannot set it` };
    if (Object.prototype.hasOwnProperty.call(t, 'resumeSince')) return { error: `task ${t.key}: the field resumeSince is the conductor's (from the decision of resolve), a tasks file cannot set it` };
    if (t.restartReceipt !== undefined && (t.restartReceipt !== true || !CB.validId(t.restartOf) || t.restartToken !== undefined))
      return { error: `task ${t.key}: restartReceipt requires restartOf and cannot be combined with restartToken` };
    if (t.standAcceptance !== undefined && (!isPlain(t.standAcceptance) ||
        Object.keys(t.standAcceptance).length !== 1 || t.standAcceptance.mode !== 'shared'))
      return { error: `task ${t.key}: standAcceptance must be {"mode":"shared"}` };
    if (Object.hasOwn(t, 'STAND_TASK') && (t.standAcceptance?.mode !== 'shared' || t.mode === 'light' ||
        typeof t.STAND_TASK !== 'string' || !t.STAND_TASK.trim() || t.STAND_TASK.includes('\0')))
      return { error: `task ${t.key}: STAND_TASK requires a path and full shared stand acceptance` };
    if (t.standBaseSha !== undefined && (typeof t.standBaseSha !== 'string' || !/^[a-f0-9]{40}$/i.test(t.standBaseSha)))
      return { error: `task ${t.key}: standBaseSha must be a full commit SHA` };
    for (const [k, x] of Object.entries(t)) {
      if (k === 'ownerRefusalLimit') {
        if (x !== 2) return { error: 'ownerRefusalLimit must be the number 2' };
        continue;
      }
      const fine = typeof x === 'string' || typeof x === 'boolean' || (Array.isArray(x) && x.every((y) => typeof y === 'string'))
        || (isPlain(x) && Object.values(x).every((y) => ['string', 'number', 'boolean'].includes(typeof y)));
      if (!fine) return { error: `task ${t.key}: field ${k} is not a string, a boolean, a list of strings or a plain object` };
    }
  }
  return { tasks: v };
}

// The state of the runs, and in it the state folder of the commit channel, must lie outside the write roots of the
// roles (owner 2026-11-07): the places scripts/role-roots.js gives - on codex every folder a role reaches (the worktree,
// the task folder, /tmp, the role's TMPDIR), on claude the worktree and the task folder. <sharedDir>/runs/.commit is
// resolved apart, since a link there would carry the journal into a role's reach. Text of the overlap, or null.
function stateRootProblem(args, host, env, profile) {
  const states = [['the state folder', '<sharedDir>/runs', realish(path.join(args.config.sharedDir, 'runs'))],
    ['the commit state folder', '<sharedDir>/runs/.commit', realish(commitStateDir(args.config))]];
  if (profile) {
    for (const root of [args.config.sharedDir, args.config.worktreeRoot]) {
      if (overlap(profile, realish(root))) return 'review policy: ledger overlaps a coordinator write root';
    }
    states.push(['the review ledger', 'codis-review', profile]);
  }
  for (const [k, t] of Object.entries(taskTable(args))) {
    // a task without a worktree path still has its task folder as a root
    const r = RR.roleRoots({ wt: typeof t.wt === 'string' ? t.wt : t.dir, tdir: t.dir, tmpdir: env && env.TMPDIR });
    for (const root of host === 'codex' ? r.reach : r.check) {
      for (const [what, name, state] of states) {
        if (overlap(state, root)) return `${what} ${state} (${name}) overlaps ${root}, a write root of a role of task ${k}: put sharedDir outside it`;
      }
    }
  }
  return null;
}

// The author of the commit channel on codex: commitAuthor of the config, else user.name and user.email of git as the
// adapter reads them (the user's config sources seen from the worktree; no GIT_* of this process but GIT_CONFIG_*).
// Text of the refusal, or null: there is no silent default author, the owner sees the author in git log.
const AUTHOR_MISSING = 'the commit channel needs an author: set commitAuthor in the project config or user.name/user.email in git';
function authorProblem(config, wt) {
  if (config.commitAuthor) return null;
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/.test(k) || /^GIT_CONFIG_/.test(k)) env[k] = v;
  let cwd;
  try { if (typeof wt === 'string' && fs.statSync(wt).isDirectory()) cwd = wt; } catch { /* outside a worktree: the user's own config only */ }
  const get = (k) => { const p = spawnSync('git', ['-c', 'core.fsmonitor=false', 'config', '--get', k], { cwd, env, encoding: 'utf8' }); return p.status === 0 ? p.stdout.trim() : ''; };
  return get('user.name') && get('user.email') ? null : AUTHOR_MISSING;
}
// The commit journal of a task before its roles: a damaged journal or an undetermined step makes the adapter refuse
// every request of the task, so the task waits for the coordinator instead of running a programmer whose commits are
// all refused. Text of the refusal, or null. An intent without a result is settled by the adapter at its next open.
function commitJournalProblem(config, key) {
  const dir = commitStateDir(config);
  const file = path.join(dir, key, 'commits.jsonl');
  const st = RS.commitsState(file);
  if (st.damage) return `the commit journal ${file}: ${st.damage}; the commit channel refuses every request of the task until it is repaired by hand (resolve --commits refuses damage)`;
  if (st.undetermined.length) {
    return `the commit journal ${file} has an undetermined commit step (request ${st.undetermined.join(', ')}): the task waits for the coordinator - chain-run.js status --commits ${dir} --task ${key} gives the basis, chain-run.js resolve --commits ${dir} --task ${key} --request <id> --wt <worktree> --as committed|refused --basis <basis> --note <text> decides`;
  }
  return null;
}

// config.js json as the role-chain skill runs it: {config} or {error}.
// The heavy journal of a task before its roles (scripts/heavy-service.js journalProblem): a run whose group lives
// without its adapter, an undetermined run or a damaged journal makes the heavy channel refuse every request of the
// task, so the task waits for resolve --heavy. Text, or null.
const heavyJournalProblem = (config, key) => HS.journalProblem(path.join(commitStateDir(config), key, 'heavy.jsonl'));
// chain-run.js status --heavy <state folder> --task <key>: the runs of the heavy channel of a task, from its journal.
function statusHeavy(argv) {
  const { a, bad } = flagsOf(argv.slice(2), { '--task': 'task' });
  if (bad || !argv[1] || !a.task) usage('status --heavy <state folder> --task <key>');
  process.stdout.write(JSON.stringify(HS.status(path.resolve(argv[1]), a.task), null, 1) + '\n');
}
// chain-run.js resolve --heavy <state folder> --task <key> --run <id> stop [--note <text>]: the coordinator stops a run
// left without its adapter (its leader checked by pid and start time). Exit 0 stopped, 1 refused.
async function resolveHeavy(argv) {
  const { a, bad } = flagsOf(argv.slice(2).filter((x) => x !== 'stop'), { '--task': 'task', '--run': 'run', '--note': 'note' });
  if (bad || !argv[1] || !a.task || !a.run || !argv.includes('stop')) usage('resolve --heavy <state folder> --task <key> --run <id> stop [--note <text>]');
  const ms = (k) => (/^\d+$/.test(process.env[k] || '') ? +process.env[k] : undefined);
  const r = await HS.resolveStop(path.resolve(argv[1]), a.task, a.run, { note: a.note, graceMs: ms('CODIS_HEAVY_KILL_GRACE_MS'), waitMs: ms('CODIS_HEAVY_EMPTY_WAIT_MS') });
  process.stdout.write(JSON.stringify(r) + '\n');
  if (!r.ok) process.stderr.write(`chain-run: resolve --heavy refused: ${r.why}\n`);
  process.exit(r.ok ? 0 : 1);
}

function loadConfig(file) {
  const p = spawnSync(process.execPath, [path.join(__dirname, 'config.js'), 'json'].concat(file ? [file] : []), { encoding: 'utf8' });
  if (p.status !== 0) return { error: (p.stderr || p.stdout || `config.js exit ${p.status}`).trim() };
  try { return { config: JSON.parse(p.stdout) }; } catch (e) { return { error: `config.js json printed no JSON: ${e.message}` }; }
}

// The adapter's config of a run: host, the task table, the host CLI options from start; on codex the model and effort
// of start (--codex-model: every model alias of the config and "default" -> the slug; --codex-effort: the effort of a
// call that names none; either left out keeps the adapter's default), the hook check before each launch, pre allowed (the conductor checks the environment itself) and the commit channel of prog and test:
// the state folder of the project, the runId every event of a task's journal carries, and commitAuthor of the config
// as author (left out: the adapter takes user.name/user.email of git; the conductor stops a task without either).
// The rule of FULL in workflows/role-chain.js (a workflow script requires no module, so the rule is written twice;
// tests/heavy-full-by-workflow.test.js runs the chain on each case and compares the two).
const conductorRunsFull = (config) => !(typeof config.guardSubsetCommand === 'string' && config.guardSubsetCommand.trim() !== '') && config.conductorFullRun !== false;
function adapterCfg(host, args, ad, callsDir, log, runId) {
  const cfg = { host, tasks: taskTable(args), pluginRoot: ROOT, callsDir, log };
  if (host === 'codex') {
    const config = args.config || {};
    cfg.commit = { stateDir: commitStateDir(config) };
    if (runId !== undefined) cfg.commit.runId = runId;
    cfg.stand = { configPath: config.configPath, channelRoot: path.join(config.sharedDir, 'runs'), runId };
    if (config.commitAuthor) cfg.commit.author = { name: config.commitAuthor.name, email: config.commitAuthor.email };
    // the heavy channel of prog and test (scripts/heavy-service.js): the class of a kind from slots.kinds of the config,
    // and the config's own path (configPath of config.js json), whose slot directory the holder queues in; a config
    // without its path (not loaded by config.js) gets no channel, so no holder queues by a lookup from the worktree.
    // fullByWorkflow: the workflow runs the full guard run itself as a wait step (FULL of workflows/role-chain.js: no
    // guardSubsetCommand after trim, conductorFullRun not false; the conductor always gives the workflow its exec), so
    // the channel refuses a full run of the role and the host section does not offer one
    if (typeof config.configPath === 'string') {
      cfg.heavy = { config: config.configPath, kinds: (config.slots && config.slots.kinds) || {} };
      if (conductorRunsFull(config)) cfg.heavy.fullByWorkflow = true;
    }
    cfg.codex = { home: ad.codexHome };
    if (ad.bin) cfg.codex.bin = ad.bin;
    if (ad.codexAuth) cfg.codex.auth = ad.codexAuth;
    if (ad.codexKeyFile) cfg.codex.keyFile = ad.codexKeyFile;
    if (ad.codexModel) cfg.codex.models = Object.fromEntries(MODEL_ALIASES.concat(['default']).map((k) => [k, ad.codexModel]));
    if (ad.roleModels) cfg.codex.roleModels = CX.models(ad.roleModels);
    if (ad.codexEffort) cfg.codex.effort = ad.codexEffort;
    cfg.preconditionsByConductor = true;
    const checkHook = hookGate({ home: ad.codexHome, bin: ad.bin || 'codex', note: log });
    cfg.beforeLaunch = plan => {
      if (ad.roleModels) log('role ' + plan.label + ' model ' + plan.model + ' effort ' + plan.effort);
      return checkHook(plan);
    };
  } else if (ad.bin) cfg.claude = { bin: ad.bin };
  return cfg;
}

// ---- processes of the conductor: {rc, signal, stdout, stderr, error}; never rejects.
function runProcess(argv, o) {
  return new Promise((resolve) => {
    let child, out = '', err = '', fault, timer;
    try { child = spawn(argv[0], argv.slice(1), { cwd: o && o.cwd, env: (o && o.env) || process.env, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { resolve({ rc: null, signal: null, stdout: '', stderr: '', error: e.message }); return; }
    if (o && o.onSpawn && child.pid) o.onSpawn(child.pid);
    if (o?.hostCheck) {
      timer = setTimeout(() => { fault = 'host profile timed out'; child.kill('SIGKILL'); }, 15 * 60 * 1000);
      child.stdout.setEncoding('utf8');
    }
    child.stdout.on('data', d => {
      if (fault) return;
      out += d;
      if (o?.hostCheck && Buffer.byteLength(out) > 1024 * 1024) {
        fault = 'host evidence exceeds the output limit';
        child.kill('SIGKILL');
      }
    });
    child.stderr.on('data', (d) => { err = (err + d).slice(-20000); });
    child.on('error', (e) => resolve({ rc: null, signal: null, stdout: out, stderr: err, error: e.code || e.message }));
    child.on('close', (rc, signal) => {
      clearTimeout(timer);
      resolve({ rc, signal, stdout: out, stderr: err, error: fault || null });
    });
  });
}
const failText = (p) => [p.error ? `cannot run: ${p.error}` : p.signal ? `killed by ${p.signal}` : `exit ${p.rc}`, (p.stderr || '').trim().slice(-600) || (p.stdout || '').trim().slice(-300)]
  .filter(Boolean).join(': ');
// The JSON a command printed: the whole output, else its last line; undefined when there is none.
function jsonOf(text) {
  const t = String(text || '').trim();
  if (!t) return undefined;
  try { return JSON.parse(t); } catch { /* the last line */ }
  try { return JSON.parse(t.split('\n').pop()); } catch { return undefined; }
}

// One service step as processes: {value} or {error}. A step with wait: argv once (its JSON says the run started,
// attached or was reused), then wait.argv again and again until its JSON says done - each call of wait-step.js blocks at
// most its --max, and wait-step.js ends a hung run at its own deadline. A stop ends the wait (StopError): the run is left. hooks.onLaunch registers the process: a step with
// wait by the answer of its start (the detached run in a group of its own; a reused run has ended, so its pid may be
// another process by now and gets no start time), any other step right after its spawn (a child of the conductor, in the
// conductor's group: pgid null).
async function realStep(step, hooks) {
  const onLaunch = (hooks && hooks.onLaunch) || (() => {});
  const p = await runProcess(step.argv, { cwd: step.cwd, env: step.env, hostCheck: step.kind === 'hostcheck', onSpawn: step.wait ? null : (pid) => onLaunch({ pid, pgid: null, lstart: lstartOf(pid) }) });
  if ((step.kind === 'quick' || step.kind === 'hostcheck') && (p.error || p.rc !== 0)) return { error: failText(p) };
  if (step.stdoutField) {
    const line = String(p.stdout || '').trim();
    return p.rc === 0 && line ? { value: { [step.stdoutField]: line } } : { error: `${failText(p)}${line ? '' : ' (nothing printed)'}` };
  }
  if (step.kind === 'hostcheck') {
    try { return { value: JSON.parse(p.stdout) }; } catch { return { error: 'host profile must emit one JSON result' }; }
  }
  const j = jsonOf(p.stdout);
  if (j === undefined) return { error: failText(p) };
  if (!step.wait) return { value: j };
  if (j && Number.isInteger(j.pid)) {
    const proc = j.reused ? null : procOf(j.pid);
    onLaunch({ pid: j.pid, pgid: proc ? proc.pgid : null, lstart: proc ? proc.lstart : null, started: j.started, attached: j.attached, reused: j.reused, rc: j.rc });
  }
  for (;;) {
    gate();
    // a stop does not wait for a running client: it is left behind (it only reads, at most its --max)
    const w = await Promise.race([runProcess(step.wait.argv, { cwd: step.cwd }), stopped$.then(() => null)]);
    if (w === null) throw new StopError(STOP.sig);
    const wj = jsonOf(w.stdout);
    if (wj === undefined || wj === null || typeof wj !== 'object') return { error: failText(w) };
    if (wj.done === true) return { value: wj };
  }
}
// noJson of a step with every "$error" (a string or an item of a list) replaced by the error text.
// The error texts an output carries itself (every string field "error", nested too): a refusal by the schema keeps them,
// so the cause the script named reaches the stop text.
const ownErrors = (v) => (Array.isArray(v) ? v.flatMap(ownErrors)
  : isPlain(v) ? Object.entries(v).flatMap(([k, x]) => (k === 'error' && typeof x === 'string' && x ? [x] : ownErrors(x))) : [])
const fillError = (v, e) => (v === '$error' ? e : Array.isArray(v) ? v.map((x) => fillError(x, e))
  : isPlain(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillError(x, e)])) : v);
// exec(step) of the script: the answer of the step (its schema), or its noJson with the error (for an output off the
// schema: the schema errors and the error texts the output carries). o.runner replaces
// realStep (tests: a fake runtime answers {value} or {error}; its value null passes through as "no result", as an agent of
// the Workflow may give). o.note gets "exec <label> started" and "exec <label> ok|no-json|null <s> s" (status reads them);
// o.onLaunch registers the process (o.runner: a substitute, marked as such), o.onEnd(how, seconds) gets the outcome.
async function execStep(step, o) {
  const note = (o && o.note) || (() => {});
  const runner = (o && o.runner) || realStep;
  note(`exec ${step.label} started`);
  const t0 = Date.now();
  let r;
  if (o && o.runner && o.onLaunch) o.onLaunch({ pid: null, pgid: null, lstart: null, substitute: true });
  try { r = await runner(step, { onLaunch: o && o.onLaunch }); } catch (e) {
    if (e instanceof StopError) { note(`exec ${step.label} left open: stopping ${e.signal}`); throw e; }
    r = { error: `the conductor could not run the step: ${e.message}` };
  }
  let v, how = 'ok';
  if (r && r.value === null && !('error' in r)) { v = null; how = 'null'; }
  else if (r && r.value !== undefined && !r.error) {
    const errs = validate(r.value, step.schema);
    if (errs.length) {
      const own = [...new Set(ownErrors(r.value))];
      v = fillError(step.noJson, `the output does not pass the schema of the step: ${errs.join('; ')}${own.length ? `; its own error: ${own.join('; ')}` : ''}`);
      how = 'no-json';
    }
    else v = r.value;
  } else { v = fillError(step.noJson, (r && r.error) || 'no output'); how = 'no-json'; }
  if (v && how === 'ok' && step.stampAt) v = Object.assign({}, v, { [step.stampAt]: new Date().toISOString() });
  note(`exec ${step.label} ${how} ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (o && o.onEnd) o.onEnd(how, (Date.now() - t0) / 1000);
  return v;
}

// ---- the journal of the steps
const gitOf = (wt, args) => {
  if (typeof wt !== 'string') return null;
  const p = TG.run(['-C', wt].concat(args), { encoding: 'utf8', timeout: 10000 });
  return p.status === 0 ? String(p.stdout).trim() : null;
};
const gitHeadOf = (wt) => gitOf(wt, ['rev-parse', '--verify', '-q', 'HEAD']);

// The journal lines of a run's steps. o: {runId, journals: {<key>: writer of chain-journal.js}, table: {<key>: {wt}}, note}.
// A step number is unique in the run, so stepId = <runId>:<n> names one step whatever its label. Every write that fails
// throws "journal/run-state not written", which ends the chain of the task (pipeline): nothing runs after it.
// settled: a result waits for the script to take it. The script goes on in microtasks up to its next step, so setImmediate
// runs after that; the next step of the task writes it first, so an intent never comes before the settled it depends on.
function makeSteps(o) {
  const getters = {}, pend = {}, left = {};
  let n = 0;
  const write = (key, fields) => {
    try { return o.journals[key].append(fields); } catch (e) { throw new Error(`journal/run-state not written: ${e.message}`); }
  };
  const vals = (key) => { try { return getters[key] ? getters[key]() : {}; } catch { return {}; } };
  const settle = (key) => {
    if (!pend[key] || !pend[key].length) return;
    write(key, Object.assign({ type: 'settled', stepIds: pend[key].slice() }, vals(key)));
    pend[key] = [];
  };
  return {
    has: (key) => !!key && !!o.journals[key],
    register: (key, getter) => { getters[key] = getter; },
    begin(key, fields) {
      settle(key);
      const stepId = `${o.runId}:${++n}`;
      write(key, Object.assign({ type: 'intent', stepId, n, gitHead: gitHeadOf(o.table[key] && o.table[key].wt) }, fields, vals(key)));
      return stepId;
    },
    launch(key, stepId, info) { write(key, Object.assign({ type: 'launch', stepId }, info)); },
    end(key, stepId, fields) {
      write(key, Object.assign({ type: 'result', stepId }, fields));
      (pend[key] = pend[key] || []).push(stepId);
      setImmediate(() => { try { settle(key); } catch (e) { o.note(`[${key}] ${e.message}`); } });
    },
    // A wait step left open by a stop (no result), named in the task's stopped result.
    abandon(key, info) { (left[key] = left[key] || []).push(info); },
    // The fields of a task stopped by a signal: counts and head of the script's getter (those of its end line), the wait
    // steps left open, and the verdicts recorded that the chain had not used yet (the end line clears them).
    stopFields(key) {
      const v = vals(key);
      const j = o.journals[key];
      const un = j && j.state ? j.state.unaccounted || [] : [];
      return { counts: v.counts, head: v.head, open: (left[key] || []).slice(), untaken: un.map((u) => ({ stepId: u.stepId, label: u.label, outcome: u.outcome, value: u.value })) };
    },
    finish(key, r) {
      settle(key);
      write(key, Object.assign({ type: 'end', status: r ? r.status : null }, vals(key), r && r.counts ? { counts: r.counts } : {}));
    },
  };
}
// exec(step) with its journal lines around it; without steps, the step alone (a fake runtime of a test). A stop throws
// StopError before the intent; a wait step it leaves gets no result.
async function stepExec(steps, step, o) {
  // A launched shared-stand tester still owes its bounded post-check after an interrupt.
  if (!step.afterStandTester || !['post', 'left'].includes(step.kind)) gate();
  if (!steps) return execStep(step, o);
  const key = labelKey(step.label);
  if (!steps.has(key)) throw new Error(`the step ${step.label} names no task of this run: a step does not run without its intent`);
  const stepId = steps.begin(key, { kind: 'exec', stepKind: step.kind, label: step.label, phase: step.phase, effect: step.effect, gated: false, waitId: step.wait ? step.wait.id : undefined });
  let lost = null, how = null, seconds = null;
  // The process is already running when its registration fails: the step ends, and then the task stops.
  const onLaunch = (info) => { try { steps.launch(key, stepId, Object.assign({ gated: false }, info)); } catch (e) { lost = e; } };
  let v;
  try { v = await execStep(step, Object.assign({}, o, { onLaunch, onEnd: (h, s) => { how = h; seconds = s; } })); } catch (e) {
    if (e instanceof StopError) steps.abandon(key, { stepId, label: step.label, waitId: step.wait ? step.wait.id : undefined });
    throw e;
  }
  steps.end(key, stepId, { outcome: how, value: v, seconds });
  if (lost) throw lost;
  return v;
}
// An open step as one text (status and the refusal of a restart): the run, the step, the time and the HEAD of its
// intent, its process and its liveness (live: the answer of liveness, else it is asked here), that no result is
// recorded, the HEAD now with the commits since, the call folder and the adapter's record of it. ctx: {runId, wt, dir}.
function openStepText(step, ctx, live) {
  const l = step.launch;
  let proc;
  if (l && l.substitute) proc = 'a substitute launcher, no process';
  else if (l && l.reused) proc = `an ended run reused, pid ${l.pid}, rc ${l.rc}`;
  else if (l) proc = `pid ${l.pid}, group ${l.pgid === null || l.pgid === undefined ? 'of the conductor' : l.pgid}, started ${l.lstart || 'unknown'}: ${liveText(live || liveness(l))}`;
  else if (live) proc = `no launch recorded; the meta of its wait step: ${liveText(live)}`;
  else if (step.gated) proc = 'no launch recorded: the gate never opened, the role did not start';
  else proc = 'no launch recorded: pid unknown, the step may have started';
  const wait = step.waitId ? `; wait step ${step.waitId}` : '';
  const a = step.gitHead || null;
  const b = gitHeadOf(ctx.wt);
  const since = a && b && a !== b ? `; commits since the intent: ${(gitOf(ctx.wt, ['log', '--format=%h %s', '-n', '20', `${a}..${b}`]) || 'unknown').split('\n').join(' | ')}` : '';
  let call = '';
  const cd = l && l.callDir;
  if (cd) {
    const { records, error } = callRecords(ctx.dir);
    const rec = records.find((x) => x.callDir === cd);
    call = `; call folder ${cd}; the adapter's record: ${error ? `unreadable (${error})` : rec ? rec.outcome : 'none'}`;
  }
  return `run ${ctx.runId}, step ${step.n} ${step.label} (${step.effect}): intent at ${step.at}, HEAD then ${a || 'unknown'}; ${proc}${wait}; no result recorded; HEAD now ${b || 'unknown'}${since}${call}`;
}

// Before each Codex role, check hook trust and then the installation snapshot: app-server itself can synchronize
// the cache. Both must match before the adapter launches. Checks on one home are serialized because app-server
// writes home state; queued checks do not start after a stop. o: {home, bin, script? (tests), note}.
function hookGate(o) {
  let tail = Promise.resolve();
  const want = codexHome.expected();
  const script = o.script || path.join(__dirname, 'codex-hooks-check.js');
  const check = async (plan) => {
    if (STOP.sig) return { outcome: 'signalled', error: `the conductor got ${STOP.sig}: the hook check did not start` };
    const p = await runProcess([process.execPath, script, '--codex-home', o.home, '--cwd', plan.cwd, '--codex', o.bin]);
    const hp = codexHome.problem(o.home, want);
    if (hp) return { outcome: 'home-version', error: `Codex home changed from ${want.version} (${want.revision || 'unknown revision'}) during the run. ${hp}` };
    const text = `${(p.stdout || '').trim()}${p.stderr && p.stderr.trim() ? ` ${p.stderr.trim()}` : ''}`.slice(-1500);
    if (o.note) o.note(`hook check ${plan.label}: ${p.signal ? p.signal : `exit ${p.rc}`}`);
    if (p.rc === 0) return null;
    if (p.rc === 1) return { outcome: 'hook-untrusted', error: `codex-hooks-check.js exit 1, the hook of codis-agents does not run in CODEX_HOME=${o.home}: ${text}. ${codexHome.hookHint(o.home)}` };
    if (p.rc === 2) return { outcome: 'refused', error: `codex-hooks-check.js exit 2 (refused before any start): ${text}` };
    return { outcome: 'hook-unverified', error: `codex-hooks-check.js ${p.signal ? `killed by ${p.signal}` : `exit ${p.rc}`}${p.error ? ` (${p.error})` : ''}: ${text || 'no output'}` };
  };
  return (plan) => {
    const run = tail.then(() => check(plan));
    tail = run.then(() => {}, () => {});
    return run;
  };
}

// The cause of an adapter outcome (owner 2026-11-06, answer 4, translated: "an unknown cause is called unknown"): the outcome
// itself when the fields of the call establish it - an API status (rate-limited, auth, schema-refused), a refusal of the
// adapter or of the check (refused), the ceiling of 3 h, a signal the adapter got (signalled), the answer of the hook check
// (hook-untrusted), installation drift (home-version), a launch the conductor could not register (not-registered) - otherwise unknown: an exit code, a signal
// from outside, no result, an answer off the schema, a hook check that could not answer.
const CAUSE_KNOWN = new Set(['rate-limited', 'auth', 'schema-refused', 'refused', 'ceiling', 'signalled', 'hook-untrusted', 'home-version', 'not-registered']);
function adapterEntry(rec, host) {
  const e = { label: rec.label, outcome: rec.outcome, cause: CAUSE_KNOWN.has(rec.outcome) ? rec.outcome : 'unknown', error: rec.error, callDir: rec.callDir, rc: rec.rc, signal: rec.signal };
  if (rec.stand) {
    e.stand = rec.stand;
    if (rec.outcome === 'environment') e.cause = 'environment';
  }
  if (host === 'codex' && require('./codex-recovery').cyberRefusal(rec)) e.cause = 'cybersecurity-risk';
  if (e.cause === 'unknown' && rec.callDir) e.stderr = path.join(rec.callDir, 'stderr.log');
  return e;
}

// The lines of a task folder's calls.jsonl, a torn line left out: {records} with no such file, {records: [], error} when it
// cannot be read. The folder's path may go through a link (a task folder or a sharedDir linked by its owner), so it is
// resolved first; only the file itself is opened with no link followed. role-exec.js writes this file the same way.
function callRecords(dir) {
  let text;
  try { text = CJ.readText(path.join(realish(dir), 'calls.jsonl')); } catch (e) { return { records: [], error: e.code === 'ENOENT' ? null : e.message }; }
  const records = [];
  for (const l of text.split('\n')) {
    try { const r = JSON.parse(l); if (r && typeof r === 'object') records.push(r); } catch { /* a torn line */ }
  }
  return { records, error: null };
}

// Call folders of a task dir that hold a prompt and have no line in calls.jsonl: started, their end not recorded (the
// role may still be alive). {calls, error}: with error set, what records them cannot be read, so calls is every call folder
// it could list and nothing is known about their ends.
function unrecordedCalls(dir) {
  const parent = path.join(dir, 'calls');
  let names = [];
  try { names = fs.readdirSync(parent); } catch (e) { return { calls: [], error: e.code === 'ENOENT' ? null : `${parent} cannot be read: ${e.message}` }; }
  const { records, error } = callRecords(dir);
  const recorded = new Set(records.map((r) => r.callDir));
  return { calls: names.map((n) => path.join(parent, n)).filter((d) => fs.existsSync(path.join(d, 'prompt.txt')) && !recorded.has(d)).sort(),
    error: error ? `calls.jsonl cannot be read: ${error}` : null };
}
const unrecordedText = (u) => (u.error ? `${u.error}, so nothing is known about the end of the calls ${u.calls.join(', ') || '(none)'}`
  : `calls started without a line in calls.jsonl: ${u.calls.join(', ') || 'none'}`);

// ---- the lock of a task (the header of this file)
const lockFileOf = (runsDir, key) => path.join(runsDir, '.locks', `${key}.lock`);
const stepDirOf = (runDir, key) => path.join(runDir, 'steps', key);
const RUN_ID_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const lockData = (me) => Object.assign({ pid: me.pid, lstart: me.lstart, runId: me.runId, takenAt: new Date().toISOString() }, me.by ? { by: me.by } : {});
// What keeps a lock from naming a run, or null.
function lockProblem(d) {
  if (!isPlain(d)) return 'holds no lock';
  if (!Number.isInteger(d.pid) || d.pid <= 1) return `names no process (pid ${JSON.stringify(d.pid)})`;
  if (!normL(d.lstart)) return `names no start time of pid ${d.pid}`;
  if (typeof d.runId !== 'string' || !RUN_ID_RE.test(d.runId)) return `names no run (runId ${JSON.stringify(d.runId)})`;
  return null;
}
const sameLock = (a, b) => ['pid', 'lstart', 'runId', 'takenAt'].every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
// One link of the lock: {ok}, or {held: its data ({} when unreadable), unreadable?, live: liveness of the holder, alive}.
function takeLock(file, me) {
  try { fs.mkdirSync(path.dirname(file)); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  if (!fs.lstatSync(path.dirname(file)).isDirectory()) throw new Error(`${path.dirname(file)} is not a folder`);
  const tmp = `${file}.${me.runId}.${process.pid}.new`;
  writeJsonAtomic(tmp, lockData(me));
  try {
    const r = CJ.linkLock(tmp, file);
    if (r.ok) return { ok: true };
    if (!r.data) return { held: {}, unreadable: r.unreadable, live: { state: 'unknown', why: 'the lock cannot be read' }, alive: false };
    const live = lockProblem(r.data) ? { state: 'unknown', why: `the lock ${lockProblem(r.data)}` } : liveness({ pid: r.data.pid, lstart: r.data.lstart });
    return { held: r.data, live, alive: live.state === 'alive' };
  } finally { try { fs.unlinkSync(tmp); } catch { /* gone */ } }
}
function releaseLock(file, me) {
  const { data } = CJ.readLock(file);
  if (data && data.runId === me.runId && data.pid === me.pid) fs.unlinkSync(file);
}
// The refusal text of a reconciliation: undetermined, every reason, the notes, and what the task folder's calls say.
function refusalText(rc, ctx) {
  const u = ctx && ctx.dir ? unrecordedCalls(ctx.dir) : null;
  const runs = ctx && ctx.key ? [...new Set(rc.reasons.filter((r) => r.runDir).map((r) => r.runDir))] : [];
  const basis = runs.length ? `; the basis to resolve on: ${runs.map((d) => `run ${path.basename(d)} ${RS.basisOf(d, ctx.key)}`).join(', ')}` : '';
  return `undetermined: ${rc.reasons.map((r) => (r.runId && !r.why.startsWith(`run ${r.runId},`) ? `run ${r.runId}: ${r.why}` : r.why)).join('; ')}${rc.notes.length ? `; also: ${rc.notes.join('; ')}` : ''}${u ? `; ${unrecordedText(u)}` : ''}${basis}`;
}
// The takeover of a dead lock under its token: {ok, rc} | {why} | {retry} (the lock moved: take it again).
function takeover(file, dead, me, check) {
  const tok = `${file}.takeover`;
  const tmp = `${tok}.${me.runId}.${process.pid}.new`;
  writeJsonAtomic(tmp, lockData(me));
  let t;
  try { t = CJ.linkLock(tmp, tok); } finally { try { fs.unlinkSync(tmp); } catch { /* gone */ } }
  if (!t.ok) {
    if (!t.data) return { why: `undetermined: the takeover token ${tok} cannot be read (${t.unreadable}); it stays - remove it by hand after checking the processes` };
    const lv = lockProblem(t.data) ? { state: 'gone' } : liveness({ pid: t.data.pid, lstart: t.data.lstart });
    if (lv.state === 'alive') return { why: `another conductor runs it: pid ${t.data.pid}, run ${t.data.runId} is taking over the dead lock (${tok})` };
    return { why: `undetermined: the takeover token ${tok} of conductor run ${t.data.runId || '?'} (pid ${t.data.pid || '?'}) is ${lv.state === 'unknown' ? `of unknown liveness (${lv.why})` : 'not alive'}; it stays - remove it by hand after checking the processes` };
  }
  try {
    const cur = CJ.readLock(file);
    if (!cur.data || !sameLock(cur.data, dead)) return { retry: true };
    // The run a dead lock names must have its folder: without it what that conductor did cannot be read (lockProblem
    // already refused a runId that is no plain name).
    const deadDir = path.join(path.dirname(path.dirname(file)), dead.runId);
    let isDir = false;
    try { isDir = fs.lstatSync(deadDir).isDirectory(); } catch { /* gone */ }
    if (!isDir) return { why: `undetermined: the dead lock ${file} names conductor run ${dead.runId} (pid ${dead.pid}, started ${dead.lstart}), whose folder ${deadDir} is gone, so what it did cannot be read; the lock stays` };
    const rc = check(dead);
    if (rc.reasons.length) return { why: rc.text };
    const own = `${file}.${me.runId}.${process.pid}.own`;
    writeJsonAtomic(own, lockData(me));
    fs.renameSync(own, file);
    return { ok: true, rc, took: dead };
  } finally {
    const mine = CJ.readLock(tok);
    if (mine.data && mine.data.runId === me.runId && mine.data.pid === me.pid) { try { fs.unlinkSync(tok); } catch { /* gone */ } }
  }
}
// Lock -> reconciliation of the task: {ok, rc} with the lock held, or {why} with nothing of this conductor left at the lock.
// check(deadLock | null) -> {reasons, notes, text}: the reconciliation, run while the lock (or its token) is held.
function acquireTask(runsDir, key, me, check) {
  const file = lockFileOf(runsDir, key);
  const checked = (dead) => { const rc = check(dead); return Object.assign({ text: rc.reasons.length ? rc.text || refusalText(rc) : null }, rc); };
  for (;;) {
    const l = takeLock(file, me);
    if (l.ok) {
      const rc = checked(null);
      if (rc.reasons.length) { releaseLock(file, me); return { why: rc.text }; }
      return { ok: true, rc };
    }
    const h = l.held;
    if (l.unreadable) return { why: `undetermined: the lock ${file} cannot be read (${l.unreadable}), so it names no conductor (pid ?); it stays` };
    const bad = lockProblem(h);
    if (bad) return { why: `undetermined: the lock ${file} ${bad}, pid ${h.pid === undefined ? '?' : h.pid}; it stays and nothing is written by what it names` };
    if (l.live.state === 'alive') return { why: `another conductor runs it: pid ${h.pid}, run ${h.runId}` };
    if (l.live.state === 'unknown') return { why: `undetermined: cannot tell whether conductor run ${h.runId} (pid ${h.pid}) holding the lock ${file} lives - ${l.live.why}; nothing written, the next start asks again` };
    const again = CJ.readLock(file);
    if (again.gone || !again.data || !sameLock(again.data, h)) continue;
    const t = takeover(file, h, me, checked);
    if (t.retry) continue;
    return t;
  }
}

// ---- the reconciliation (the header of this file)
const EFFECTS = new Set(['never', 'none', 'idempotent', 'reuse']);
// {data} | {none} | {unreadable}: a service file read with no link followed and without blocking.
function read3(file) {
  let text;
  try { text = CJ.readText(file); } catch (e) { return e.code === 'ENOENT' ? { none: true } : { unreadable: e.message }; }
  try { return { data: JSON.parse(text) }; } catch (e) { return { unreadable: `${file} does not parse: ${e.message}` }; }
}
// An open step of run folder rd: {block, text}.
function openStepVerdict(step, rd, key, ctx) {
  const eff = step.effect;
  const l = step.launch;
  if (!EFFECTS.has(eff)) return { block: true, text: `step ${step.n} ${step.label} has no known class of effect (${JSON.stringify(eff)}), so what a repeat would do is not known` };
  let live = null;
  if (l && (l.substitute || l.reused)) live = { state: 'gone' };
  else if (l) live = liveness(l);
  else if (eff === 'reuse') {
    const sd = path.join(rd, 'steps', key);
    if (typeof step.waitId !== 'string' || path.dirname(step.waitId) !== sd) return { block: true, text: `${openStepText(step, ctx, null)}; its wait step ${step.waitId || '?'} lies outside the steps folder ${sd} of its run, so its process is not known` };
    const m = read3(`${step.waitId}.json`);
    if (!m.data) return { block: true, text: `${openStepText(step, ctx, null)}; the meta of its wait step ${m.none ? 'is not there' : `cannot be read (${m.unreadable})`}, so whether it started is not known` };
    live = liveness({ pid: m.data.pid, lstart: m.data.lstart, pgid: m.data.pid });
  }
  const t = openStepText(step, ctx, live);
  if (eff === 'none') return { block: false, text: t };
  if (eff === 'never') return l || !step.gated ? { block: true, text: t } : { block: false, text: t };
  if (!live) return { block: true, text: `${t}; its process is not known` };
  return { block: live.state !== 'gone', text: t };
}
// Every earlier run of task key, but ownRunId: {reasons: [{runId, runDir, why}], notes: [text]}. ctx: {wt, dir} of the
// task, for the texts.
function reconcile(runsDir, key, ownRunId, ctx) {
  const reasons = [], notes = [];
  let ids;
  try { ids = fs.readdirSync(runsDir).filter((n) => !n.startsWith('.')).sort(); } catch (e) {
    return { reasons: [{ why: `the runs folder ${runsDir} cannot be read: ${e.message}` }], notes };
  }
  for (const id of ids) {
    if (id === ownRunId) continue;
    const rd = path.join(runsDir, id);
    const R = (why, meta) => reasons.push(Object.assign({ runId: id, runDir: rd, why, kind: 'run' }, meta || {}));
    let st;
    try { st = fs.lstatSync(rd); } catch (e) { if (e.code !== 'ENOENT') R(`${rd} cannot be read: ${e.message}`); continue; }
    if (!st.isDirectory()) { notes.push(`${rd} is not a run folder`); continue; }
    const rec = read3(path.join(rd, 'tasks', `${key}.json`));
    if (rec.none) continue;
    if (!rec.data || !isPlain(rec.data) || !['running', 'ended'].includes(rec.data.state)) { R(`tasks/${key}.json cannot be read (${rec.unreadable || 'no state'}), see ${path.join(rd, 'run.json')}`); continue; }
    const running = rec.data.state === 'running';
    const run = read3(path.join(rd, 'run.json'));
    if (!run.data || !isPlain(run.data)) { R(`run.json cannot be read (${run.unreadable || 'not there'}) while the task is registered in it`); continue; }
    const c = { runId: id, wt: ctx && ctx.wt, dir: ctx && ctx.dir };
    if (running) {
      const cl = liveness({ pid: run.data.pid, lstart: run.data.lstart });
      if (cl.state === 'alive') { R(`another conductor runs it: pid ${run.data.pid}, run ${id}, and its task is running (the lock of the task was removed by hand?)`, { kind: 'live' }); continue; }
      if (cl.state === 'unknown') { R(`cannot tell whether conductor run ${id} (pid ${run.data.pid}) with the task running lives - ${cl.why}`, { kind: 'live' }); continue; }
    }
    const jr = CJ.readJournal(rd, key);
    if (jr.error) { R(`${jr.error}; see ${path.join(rd, 'run.json')}`); continue; }
    if (jr.none) {
      if (running) R(`no journal of the task while tasks/${key}.json says running; see ${path.join(rd, 'run.json')}`);
      else notes.push(`run ${id}: the task ended without a journal (a run of an older version)`);
      continue;
    }
    for (const tn of jr.torn) notes.push(`run ${id}: a torn tail of ${tn.bytes} bytes in ${tn.file} (no record)`);
    for (const step of Object.values(jr.state.open)) {
      const v = openStepVerdict(step, rd, key, c);
      if (v.block) R(`${v.text}; see ${path.join(rd, 'run.json')}`, { kind: 'open', n: step.n }); else notes.push(v.text);
    }
    for (const v of jr.state.unaccounted || []) R(`the verdict of step ${v.n} ${v.label} is recorded (${v.outcome}: ${v.value}), but its use by the chain is not proven: no later step that carries a verdict and no end follow it`, { kind: 'unaccounted', n: v.n });
    for (const v of jr.state.afterEnd || []) R(`the verdict of step ${v.n} ${v.label} came after its end (${v.outcome}: ${v.value}): the chain did not take it`, { kind: 'afterEnd', n: v.n });
  }
  return { reasons: RS.closeReasons(reasons, key, notes), notes };
}

const stopped = (key, why) => ({ task: key, status: 'stopped', why });
// The result of a task stopped by a signal (the README, "Stopping a run"): fields from the steps when there are any.
const signalledResult = (key, sig, fields) => Object.assign(stopped(key, `signalled: ${sig} (chain-run.js stop or kill)`), { signal: sig }, fields || { open: [], untaken: [] });

// pipeline(items, fn) of the script: every chain at once; a chain that throws gets its own stopped result with the text
// of the exception. signalled(key, sig, result?) collects stop fields before onTaskEnd clears the journal.
// A stopped workflow may supply its own result after checking a launched tester.
function makePipeline(note, onTaskEnd, signalled) {
  return (items, fn) => Promise.all(items.map(async (it) => {
    let r;
    try {
      r = await fn(it);
      if (r?.status === 'stopped' && r.signal && signalled) r = signalled(it.key, r.signal, r);
    } catch (e) {
      if (e instanceof StopError) {
        note(`[${it.key}] stopped by ${e.signal}`);
        r = signalled ? signalled(it.key, e.signal) : stopped(it.key, `signalled: ${e.signal}`);
      } else {
        note(`[${it.key}] the chain crashed: ${(e && e.stack) || e}`);
        r = stopped(it.key, `the chain crashed: ${(e && e.message) || e}`);
      }
    }
    try { if (onTaskEnd) onTaskEnd(it.key, r); } catch (e) { note(`[${it.key}] the end of the task: ${e.message}`); }
    return r;
  }));
}

// Host case IDs travel on the internal handoff. Public records use only the verdict and trusted text.
function standTesterResult(value) {
  if (!value) return { value: null, hostCases: [] };
  const { verdict, head } = value;
  const request = verdict === 'environment' && /^HOST_MUTATIONS:[ \t]*([^\r\n]*)/.exec(value.environment || '');
  const ids = request ? request[1].split(',').map(x => x.trim()) : [];
  const hostCases = ids.length <= 64 && ids.every(x => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(x)) ? ids : [];
  return {
    value: { verdict, head: /^[a-f0-9]{7,64}$/i.test(head) ? head : '',
      summary: 'See the tester report.',
      ...(verdict === 'environment' ? { environment: 'tester-reported-environment' } : {}) },
    hostCases,
  };
}

// Runs workflows/role-chain.js with args over the adapter: {results, threw}. o: {host, args, pluginRoot?, launch?
// (the adapter's launcher, tests), exec? (a fake runner of service steps, tests), adapter? (host CLI options), callsDir?,
// steps? (makeSteps: the journal of the steps), log (the script's log), note (the conductor's own lines), onTaskEnd?}.
async function runScript(o) {
  const note = o.note || (() => {});
  const args = o.args;
  const ended = new Set();
  const onTaskEnd = (key, r) => { if (ended.has(key)) return; ended.add(key); if (o.onTaskEnd) o.onTaskEnd(key, r); };
  const keys = (args.tasks || []).map((t) => t.key);
  // The calls of each task that did not end ok, from the adapter's records (onRecord), never read back from calls.jsonl.
  const failed = {};
  const withAdapter = (key, r) => (r && failed[key] && failed[key].length ? Object.assign({}, r, { adapter: failed[key].slice() }) : r);
  const threw = (e) => {
    note(`the chain script threw: ${(e && e.stack) || e}`);
    const results = keys.map((k) => withAdapter(k, stopped(k, `the chain script threw: ${(e && e.message) || e}`)));
    results.forEach((r) => onTaskEnd(r.task, r));
    return { results, threw: e };
  };
  try {
    const sharedDir = (args.config && args.config.sharedDir) || os.tmpdir();
    const cfg = adapterCfg(o.host, args, o.adapter || {}, o.callsDir || path.join(sharedDir, 'calls'), note, o.runId);
    if (o.launch) cfg.launch = o.launch;
    const steps = o.steps || null;
    cfg.onRecord = (rec) => {
      if (rec.outcome !== 'ok' && rec.task) (failed[rec.task] = failed[rec.task] || []).push(adapterEntry(rec, o.host));
    };
    if (steps) cfg.onLaunch = (i) => steps.launch(i.key, i.stepId, { gated: !i.substitute, pid: i.pid, pgid: i.pgid, lstart: i.lstart, callDir: i.callDir, substitute: i.substitute });
    const run = createAgent(cfg);
    const quickEnabled = o.host === 'codex' && args.config?.codisPluginQuickChecks === true;
    const table = quickEnabled ? taskTable(args) : null;
    const quick = quickEnabled ? {
      names: Object.keys(QC.CHECKS),
      verify: (key, head) => QC.verifyHandoff(table[key].wt, args.config.repoDir, table[key].branch, head),
    } : null;
    const exec = (step) => {
      if (step.kind === 'quick') {
        const key = labelKey(step.label);
        const t = table && table[key];
        if (!t) throw new Error('quick checks require a configured Codex task');
        step = Object.assign({}, step, {
          argv: [process.execPath, path.join(__dirname, 'codex-quick-checks.js'), key, t.wt, args.config.repoDir, t.branch, step.head],
          cwd: ROOT,
          env: { PATH: process.env.PATH, CODIS_FORBIDDEN_WORDS: process.env.CODIS_FORBIDDEN_WORDS || '' },
        });
      }
      return stepExec(steps, step, { runner: o.exec, note });
    };
    const hostChecks = o.host === 'codex' && o.adapter?.hostChecks ? CX.service({
      dir: o.profile, profiles: o.adapter.hostChecks, table: taskTable(args), repo: args.config.repoDir,
      runDir: o.callsDir, execute: exec,
    }) : null;
    const checkpoint = (key, getter) => { if (steps) steps.register(key, getter); };
    // The role calls of each task in flight (one settle promise per call). Two calls of a task run at once (review and
    // security review, Promise.all of role-chain.js), and Promise.all gives up on the first exception: so a role call
    // throws StopError only once no other call of its task is in flight, i.e. every role of the task has ended and its
    // step is closed in the journal. The end of the task, its lock and the exit of the conductor then never come while
    // a role of the task lives. A call leaves the set right after its own steps.end, before it waits for the others.
    // Service steps (exec) never run beside a role call of their task and are not in the set.
    const inflight = {};
    const othersSettled = async (key) => { while (key && inflight[key] && inflight[key].size) await Promise.allSettled([...inflight[key]]); };
    const agent = async (prompt, opts) => {
      const label = opts && opts.label;
      // A label that names no task of the run: the adapter refuses it with no process, so it needs no intent.
      const key = steps && steps.has(labelKey(label)) ? labelKey(label) : null;
      if (STOP.sig) { const sig = STOP.sig; await othersSettled(key); throw new StopError(sig); }
      const stepId = key ? steps.begin(key, { kind: 'agent', stepKind: String(label).split(':')[0], label, phase: opts.phase, effect: 'never', gated: true }) : undefined;
      let settled;
      const mine = new Promise((r) => { settled = r; });
      const leave = () => { if (key) inflight[key].delete(mine); settled(); };
      if (key) (inflight[key] = inflight[key] || new Set()).add(mine);
      try {
        note(`agent ${label} started`);
        const t0 = Date.now();
        let r = {};
        const v = await run(prompt, { ...opts, stepId, onSettled: rec => { r = rec; } });
        const seconds = (Date.now() - t0) / 1000;
        note(`agent ${label} ${v === null ? 'null' : 'ok'} ${seconds.toFixed(1)} s`);
        const standResult = r.stand && standTesterResult(v);
        if (key) {
          steps.end(key, stepId, { outcome: r.outcome || null, value: standResult ? standResult.value : v,
            rc: r.rc, signal: r.signal, error: r.error, callDir: r.callDir, seconds,
            ...(r.stand ? { stand: r.stand } : {}), ...(r.failureCode ? { cause: r.failureCode } : {}) });
          leave();
          if (r.outcome === 'not-registered') throw new Error(`journal/run-state not written: ${r.error}`);
        }
        const signal = STOP.sig || r.stand?.signal;
        if (r.stand && (!signal || r.stand.started)) return { standResult: {
          ...standResult, started: r.stand.started, signal,
          environment: r.outcome === 'environment' ? r.error : null,
        } };
        // A role that gives no answer while the conductor stops was interrupted by the stop: the chain gets StopError,
        // not null, so no path of role-chain.js turns the interrupt into a product outcome ("... returned no result")
        // before its next gate. The step is already closed in the journal with its outcome.
        if (v === null && STOP.sig) { const sig = STOP.sig; await othersSettled(key); throw new StopError(sig); }
        return v;
      } finally { leave(); }
    };
    const src = fs.readFileSync(path.join(o.pluginRoot || ROOT, 'workflows', 'role-chain.js'), 'utf8').replace(/^export const meta/m, 'const meta');
    const parallel = (fns) => Promise.all(fns.map((f) => f()));
    const log = (m) => (o.log || note)(m);
    const phase = (title) => note(`phase ${title}`);
    const withStopFields = (key, sig, result) => {
      const fields = steps?.has(key) ? steps.stopFields(key) : { open: [], untaken: [] };
      return result ? Object.assign(result, fields) : signalledResult(key, sig, fields);
    };
    const raw = await new AsyncFunction('agent', 'pipeline', 'parallel', 'log', 'phase', 'args', 'exec', 'checkpoint', 'codexReview', 'verifyContinuation', 'codexQuickChecks', 'codexHostChecks', 'codexCoordinator', 'codexProductRefusal', src)(
      agent, makePipeline(note, (k, r) => onTaskEnd(k, withAdapter(k, r)), withStopFields),
      parallel, log, phase, args, exec, checkpoint, o.codexReview, o.verifyContinuation, quick, hostChecks, o.host === 'codex', o.codexProductRefusal);
    const results = raw.map((r, i) => withAdapter(keys[i], r));
    keys.forEach((k, i) => onTaskEnd(k, results[i]));
    return { results, threw: null };
  } catch (e) { return threw(e); }
}

// ---- start
function flagsOf(argv, names) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    if (['--wake', '--reconcile'].includes(argv[i]) && names[argv[i]]) { a[names[argv[i]]] = true; continue; }
    if (!Object.prototype.hasOwnProperty.call(names, argv[i]) || argv[i + 1] === undefined) return { bad: `unknown or empty flag ${argv[i]}` };
    a[names[argv[i]]] = argv[++i];
  }
  return { a };
}
function usage(msg) { process.stderr.write(`chain-run: ${msg}\n${USAGE}\n`); process.exit(64); }

// The record and home checks share the plugin manifest as their version source.
function pluginVersion() {
  try { return codexHome.expected().version; } catch { return null; }
}
function receiveRestartProofs(req, runDir) {
  const tasks = req.args.tasks.filter(t => t.restartReceipt !== undefined);
  if (!tasks.length) return new Map();
  for (const t of tasks) {
    if (t.restartReceipt !== true || !CB.validId(t.restartOf) || t.restartToken !== undefined)
      throw Error('invalid restart receipt task');
  }
  if (req.host !== 'codex' || !req.profile || req.coordinatorVersion !== 1 ||
      req.runId !== path.basename(runDir) || !process.connected || process.ppid !== req.launcher?.pid)
    throw Error('restart receipt requires a connected codex-start launcher');
  const { isToken } = require('./codex-restart-receipt');
  return new Promise((resolve, reject) => {
    const disconnected = () => {
      process.removeListener('message', received);
      reject(Error('restart receipt IPC closed before delivery'));
    };
    const received = message => {
      process.removeListener('disconnect', disconnected);
      const entries = message?.entries;
      if (message?.type !== 'restart-receipts' || message.runId !== req.runId ||
          !Array.isArray(entries) || entries.length !== tasks.length ||
          tasks.some((task, i) => entries[i]?.key !== task.key ||
            entries[i]?.source !== task.restartOf || !isToken(entries[i]?.proof))) {
        reject(Error('invalid restart receipt IPC binding'));
        return;
      }
      resolve(new Map(entries.map(({ key, proof }) => [key, proof])));
    };
    process.once('disconnect', disconnected);
    process.once('message', received);
  });
}

function start(argv, required = false) {
  const { a, bad } = flagsOf(argv, { '--cascade': 'cascade', '--parent': 'parent', '--wake': 'wake', '--host': 'host', '--tasks': 'tasks', '--owner': 'owner', '--config': 'config', '--bin': 'bin',
    '--codex-home': 'codexHome', '--codex-auth': 'codexAuth', '--codex-key-file': 'codexKeyFile', '--codex-model': 'codexModel', '--codex-effort': 'codexEffort',
    '--codex-role-models': 'roleModels', '--codex-host-checks': 'hostChecks' });
  if (bad) usage(bad);
  if (a.host !== 'claude' && a.host !== 'codex') usage(`--host claude|codex, got ${JSON.stringify(a.host)}`);
  const codexOnly = [['--codex-role-models', a.roleModels], ['--codex-host-checks', a.hostChecks], ['--codex-model', a.codexModel], ['--codex-effort', a.codexEffort]].filter(([, v]) => v !== undefined).map(([f]) => f);
  if (a.host !== 'codex' && codexOnly.length) usage(`${codexOnly.join(' and ')}: only with --host codex`);
  const codexEmpty = [['--codex-model', a.codexModel], ['--codex-effort', a.codexEffort]].filter(([, v]) => v === '').map(([f]) => f);
  if (codexEmpty.length) usage(`${codexEmpty.join(' and ')}: must not be empty`);
  if (!a.tasks) usage('--tasks <file> is required');
  let text;
  try { text = fs.readFileSync(a.tasks, 'utf8'); } catch (e) { usage(`the tasks file ${a.tasks}: ${e.code || e.message}`); }
  const pt = parseTasks(text);
  if (pt.error) usage(pt.error);
  const receiptTasks = pt.tasks.filter(t => t.restartReceipt === true);
  if (receiptTasks.length && (!required || a.host !== 'codex'))
    usage('restartReceipt requires codex-start --host codex');
  if (a.host !== 'codex' && pt.tasks.some(t => t.STAND_TASK !== undefined))
    usage('STAND_TASK requires --host codex');
  let owner = '';
  if (a.owner !== undefined) { try { owner = fs.readFileSync(a.owner, 'utf8'); } catch (e) { usage(`the owner file ${a.owner}: ${e.code || e.message}`); } }
  const lc = loadConfig(a.config);
  if (lc.error) { process.stderr.write(`${lc.error}\n`); process.exit(65); }
  let profile;
  try { profile = require('./codex-review').profile(required); }
  catch (e) { usage(e.message); }
  if (profile && a.host === 'codex' && !lc.config.testerWritable?.length) usage('testerWritable is not set');
  if (profile && a.bin !== undefined) usage('review policy: use the installed role CLI');
  const args = { owner, config: lc.config, tasks: pt.tasks };
  const ad = { bin: a.bin, codexHome: a.codexHome, codexAuth: a.codexAuth, codexKeyFile: a.codexKeyFile, codexModel: a.codexModel, codexEffort: a.codexEffort };
  try {
    if (a.roleModels !== undefined) ad.roleModels = CX.models(JSON.parse(a.roleModels));
    if (a.hostChecks !== undefined) {
      if (!required) throw Error('host checks require codex-start');
      ad.hostChecks = CX.profiles(profile, JSON.parse(a.hostChecks), pt.tasks);
    }
  } catch (e) { usage(e.message); }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const runId = `${stamp}-${require('crypto').randomBytes(3).toString('hex')}`;
  const runDir = path.join(realish(lc.config.sharedDir), 'runs', runId);
  try { createAgent(adapterCfg(a.host, args, ad, runDir, () => {}, runId)); } catch (e) { process.stderr.write(`chain-run: ${e.message}\n`); process.exit(64); }
  const where = stateRootProblem(args, a.host, process.env, profile);
  if (where) { process.stderr.write(`chain-run: ${where}\n`); process.exit(64); }
  let entries;
  if (receiptTasks.length) {
    const table = taskTable(args);
    const { loadRestartReceipt } = require('./codex-review');
    try {
      entries = receiptTasks.map(t => ({ key: t.key, source: t.restartOf,
        proof: loadRestartReceipt(profile, args.config, t, table[t.key]) }));
    } catch (e) { usage(e.message); }
  }
  // The conductor names itself in the lock of every task by its start time; without it no task could be taken, so the
  // start is refused before any run folder, request or lock exists (69: the environment, not the arguments).
  const launcherStart = lstartOf(process.pid);
  if (!launcherStart) {
    process.stderr.write(`chain-run: refused - ps does not answer (ps -o lstart= -p ${process.pid} gave no start time)${psCause(process.env)}: the conductor could not name itself in the lock of a task; ${PLAIN_ARGV}\n`);
    process.exit(69);
  }
  let wake = a.wake ? CW.capture(process.env) : null;
  let cascade;
  if (a.cascade !== undefined || a.parent !== undefined) {
    if (a.host !== 'codex' || !a.wake) usage('--cascade requires --host codex --wake');
    try { cascade = Cascade.membership(runDir, a.cascade, a.parent, wake, args.tasks); }
    catch (e) { usage(e.message); }
    wake = cascade.target;
  }
  if (a.host === 'codex') {
    try {
      const inbox = CO.inbox(path.dirname(runDir), runSnapshot);
      if (inbox.rows.length || inbox.errors.length)
        process.stderr.write('Coordinator: pending stops or unreadable runs. Check chain-run.js status --inbox with the original config.\n');
    } catch (e) { process.stderr.write('Coordinator inbox unavailable: ' + e.message + '\n'); }
  }
  const logFile = path.join(runDir, 'log.txt');
  let fd;
  try {
    fs.mkdirSync(path.dirname(runDir), { recursive: true });
    fs.mkdirSync(runDir);
    if (cascade) Cascade.register(runDir, cascade.id);
    writeJsonAtomic(path.join(runDir, 'request.json'), { ...(cascade ? { cascade } : {}), ...(profile || a.wake ? { admissionVersion: 1 } : {}), ...(profile ? { profile } : {}), runId, host: a.host, ...(a.host === 'codex' ? { coordinatorVersion: 1, launcher: { pid: process.pid, lstart: launcherStart } } : {}), args, adapter: ad, argv: process.argv.slice(2),
      pluginVersion: pluginVersion(), requestedAt: new Date().toISOString() });
    wake = CW.attach(runDir, wake, !!cascade);
    fd = fs.openSync(logFile, 'a');
  } catch (e) { process.stderr.write(`chain-run: the state folder ${path.dirname(runDir)} (<sharedDir>/runs) cannot be written: ${e.message}\n`); process.exit(64); }
  const child = spawn(process.execPath, [__filename, 'run', runDir], { detached: true, stdio: ['ignore', fd, fd, 'ipc'], env: CW.childEnv(process.env) });
  fs.closeSync(fd);
  let ready = false;
  child.on('message', (m) => {
    if (!m || m.type !== 'ready' || ready) return;
    ready = true;
    process.stdout.write(JSON.stringify({ runId, runDir, pid: child.pid, tasks: m.tasks, ...(m.briefs ? { briefs: m.briefs } : {}), wake }) + '\n');
    if (child.connected) child.disconnect();
    child.unref();
  });
  child.on('exit', (code, sig) => {
    if (ready) return;
    if (a.host === 'codex') CW.launch(runDir, code || 4);
    let tail = '';
    try { tail = fs.readFileSync(logFile, 'utf8').slice(-3000); } catch { /* none */ }
    process.stderr.write(`chain-run: the conductor died before it was ready (${code === null ? sig : `exit ${code}`}); run folder ${runDir}\n${tail}\n`);
    process.exit(70);
  });
  if (entries && child.connected) child.send({ type: 'restart-receipts', runId, entries }, error => {
    if (error && child.connected) child.disconnect();
  });
}

// ---- the conductor
async function conduct(runDirArg) {
  // Every descendant (both role hosts, commit/heavy services and full-run steps) inherits no coordinator identity.
  delete process.env.CODEX_THREAD_ID;
  delete process.env.CODEX_SESSION_ID;
  // The handlers of a stop come first, before run.json names this process (stop answers 6 until then) and stay until the
  // exit: the first signal starts the stop, a later one is only named. Lines before log.txt is known wait in early.
  let say = null;
  const early = [];
  const line = (m) => (say ? say(m) : early.push(m));
  for (const sig of SIGNALS) {
    process.on(sig, () => {
      if (STOP.sig) { line(`signal ${sig} ignored: stopping since ${STOP.sig}`); return; }
      line(`stopping ${sig}`);
      beginStop(sig);
    });
  }
  // The one resolution of the path: from here on every open follows no link.
  let runDir;
  try { runDir = fs.realpathSync(runDirArg); } catch (e) { process.stderr.write(`chain-run: ${e.message}\n`); process.exit(64); }
  const req = readJson(path.join(runDir, 'request.json'));
  if (!req) { process.stderr.write(`chain-run: no request.json in ${runDir}\n`); process.exit(64); }
  const incoming = receiveRestartProofs(req, runDir);
  const restartProofs = incoming instanceof Map ? incoming : await incoming;
  const writer = CJ.takeWriter(runDir, { pid: process.pid, lstart: lstartOf(process.pid), runId: req.runId });
  if (!writer.ok) { process.stderr.write(`chain-run: the run folder ${runDir} already has its writer (pid ${writer.held.pid || '?'}): one writer per run\n`); process.exit(5); }
  // The observer also covers abrupt exit before publication.
  if (req.host === 'codex' && req.coordinatorVersion) CW.observe(runDir);
  const note = (m) => { try { CJ.appendLine(path.join(runDir, 'log.txt'), `${new Date().toISOString()} ${m}\n`); } catch { /* the log is best effort */ } };
  say = note;
  for (const m of early.splice(0)) note(m);
  const args = req.args;
  const keys = args.tasks.map((t) => t.key);
  const me = { runId: req.runId, runDir, pid: process.pid, lstart: lstartOf(process.pid) };
  // On codex the model and effort the roles run with: the ones of start, else the adapter's defaults.
  const roleModel = req.host === 'codex' ? { codexModel: req.adapter.codexModel || DEFAULT_CODEX_MODELS.default, codexEffort: req.adapter.codexEffort || DEFAULT_CODEX_EFFORT, ...(req.adapter.roleModels ? { codexRoleModels: req.adapter.roleModels } : {}) } : {};
  writeJsonAtomic(path.join(runDir, 'run.json'), Object.assign({ runId: req.runId, pid: me.pid, lstart: me.lstart, host: req.host, tasks: keys, argv: req.argv,
    wakeProtocol: 1, pluginVersion: req.pluginVersion, startedAt: new Date().toISOString(), runDir }, roleModel));
  note(`conductor ${req.runId} pid ${me.pid} host ${req.host}${roleModel.codexModel ? ` model ${roleModel.codexModel} effort ${roleModel.codexEffort}` : ''} tasks ${keys.join(', ')}`);
  const table = taskTable(args);
  const policy = req.adapter.hostChecks ? { ...args.config, codexHostProfiles: req.adapter.hostChecks } : args.config;
  const gate = require('./codex-review').open(req.profile, policy, req.runId, { pid: me.pid, lstart: me.lstart });
  const stateDir = path.join(runDir, 'tasks');
  fs.mkdirSync(stateDir, { recursive: true });
  const runsDir = path.dirname(runDir);
  const journals = {};
  const blocked = {};
  const held = new Set();
  const found = {};
  const briefs = Object.create(null);
  const uncertain = new Set();
  const registeredReceipts = new Map();
  const publish = Boolean(gate || req.argv?.includes('--wake'));
  const block = (key, why) => { blocked[key] = stopped(key, why); note(`[${key}] stopped before any role: ${why}`); };
  for (const t of args.tasks) {
    const dir = table[t.key].dir;
    const lockFile = lockFileOf(runsDir, t.key);
    if (!me.lstart) { block(t.key, `the conductor cannot read its own start time (ps -o lstart)${psCause(process.env)}: the lock of the task cannot name it; ${PLAIN_ARGV}`); continue; }
    const noAuthor = req.host === 'codex' ? authorProblem(args.config, table[t.key].wt) : null;
    if (noAuthor) { block(t.key, noAuthor); continue; }
    try {
      fs.mkdirSync(dir, { recursive: true });
      const ctx = { wt: table[t.key].wt, dir, key: t.key };
      let sc = null;
      const got = acquireTask(runsDir, t.key, me, () => {
        const rc = reconcile(runsDir, t.key, req.runId, ctx);
        // The decisions of resolve: the start follows their next (resumeAt, head, prior) - scripts/chain-resolve.js.
        if (!rc.reasons.length) { sc = RS.startCheck(runsDir, t.key, t, req.runId, ctx, req.host === 'codex' ? req.profile : null); if (sc.why) rc.reasons.push({ why: `undetermined: ${sc.why}`, kind: 'start' }); }
        // the commit journal of the task, read under its lock: no other conductor runs the task meanwhile
        const cj = !rc.reasons.length && req.host === 'codex' ? commitJournalProblem(args.config, t.key) : null;
        if (cj) rc.reasons.push({ why: cj, kind: 'commits' });
        // the heavy journal of the task: a run left running without its adapter, an undetermined run or damage
        const hj = !rc.reasons.length && req.host === 'codex' ? heavyJournalProblem(args.config, t.key) : null;
        if (hj) rc.reasons.push({ why: hj, kind: 'heavy' });
        return Object.assign(rc, { text: rc.reasons.length ? refusalText(rc, ctx) : null });
      });
      if (!got.ok) { block(t.key, got.why); continue; }
      held.add(t.key);
      found[t.key] = { notes: got.rc.notes };
      if (sc && sc.resumeSince) found[t.key].resumeSince = sc.resumeSince;
      if (sc && sc.priorNote) { found[t.key].prior = sc.priorNote; note(`[${t.key}] prior: ${sc.priorNote}`); }
      if (got.took) note(`[${t.key}] took over the lock of dead conductor run ${got.took.runId} (pid ${got.took.pid})`);
      for (const n of got.rc.notes) note(`[${t.key}] reconcile: ${n}`);
      // The registration: the journal and the steps folder, then the record that makes the task part of this run.
      try {
        journals[t.key] = CJ.openJournal(runDir, req.runId, t.key);
        for (const d of [path.join(runDir, 'steps'), stepDirOf(runDir, t.key)]) {
          try { fs.mkdirSync(d, { mode: 0o755 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
          if (!fs.lstatSync(d).isDirectory()) throw new Error(`${d} is not a folder`);
        }
      } catch (e) {
        releaseLock(lockFile, me);
        held.delete(t.key);
        block(t.key, `journal/run-state not written: ${e.message}`);
        continue;
      }
      let restoreUnregisteredStop;
      let head;
      if (gate) {
        try {
          if (req.host === 'codex') t.codexFacts = codexPreflight(args.config, t, table[t.key], stepDirOf(runDir, t.key));
          head = gitHeadOf(table[t.key].wt);
          restoreUnregisteredStop = gate.begin(t, table[t.key], head, restartProofs.get(t.key));
          if (table[t.key].continued) {
            found[t.key].continued = { from: t.restartOf, at: t.resumeAt, head: t.head };
            note('[' + t.key + '] verified continuation from ' + t.restartOf + ' at ' + t.resumeAt + ' on ' + t.head);
          }
        }
        catch (e) {
          releaseLock(lockFile, me);
          held.delete(t.key);
          block(t.key, e.message);
          continue;
        }
      }
      // The task lock orders registrations. A snapshot taken here can distinguish a late publication from a relaunch.
      if (publish) {
        try { briefs[t.key] = CB.predecessors(runsDir, req.runId, t.key); }
        catch (e) { note(`[${t.key}] brief publication evidence unavailable: ${e.message}`); }
      }
      if (gate && t.restartOf) found[t.key].restartOf = t.restartOf;
      const registration = path.join(stateDir, t.key + '.json');
      const registrationDir = restoreUnregisteredStop && fs.lstatSync(stateDir);
      try { writeJsonAtomic(registration, { state: 'running', since: new Date().toISOString(), reconcile: found[t.key] }); }
      catch (e) {
        // A failed directory fsync after rename can leave a visible, unconfirmed registration.
        try { fs.lstatSync(registration); uncertain.add(t.key); }
        catch (check) {
          if (check.code !== 'ENOENT') uncertain.add(t.key);
          else if (restoreUnregisteredStop) {
            try {
              const dir = fs.lstatSync(stateDir);
              const { data: lock } = CJ.readLock(lockFile);
              if (!dir.isDirectory() || dir.dev !== registrationDir.dev || dir.ino !== registrationDir.ino ||
                  lock?.runId !== me.runId || lock.pid !== me.pid || lock.lstart !== me.lstart)
                throw Error('registration directory or task lock changed');
              restoreUnregisteredStop();
            } catch (restore) {
              uncertain.add(t.key);
              const prefix = t.restartReceipt ? 'restart is busy: ' : '';
              throw Error(`${prefix}${e.message}; restart reservation could not be restored: ${restore.message}`);
            }
          }
        }
        if (t.restartReceipt && uncertain.has(t.key)) throw Error(`restart is busy: registration outcome is unknown: ${e.message}`);
        throw e;
      }
      if (restoreUnregisteredStop && t.restartOf) registeredReceipts.set(t, head);
    } catch (e) {
      if (held.has(t.key)) { try { releaseLock(lockFile, me); } catch { /* below */ } held.delete(t.key); }
      block(t.key, `the lock of the task could not be taken: ${e.message}`);
    } finally {
      restartProofs.delete(t.key);
    }
  }
  restartProofs.clear();
  // Freeze under the task locks, before ready. endTask releases each lock independently.
  const admission = publish ? { version: 1, tasks: Object.fromEntries(keys.map(key =>
    [key, uncertain.has(key) ? 'unknown' : held.has(key) ? 'held' : Object.hasOwn(blocked, key) ? 'refused' : 'unknown'])) } : undefined;
  const receipt = {
    runId: req.runId, runDir, pid: process.pid,
    tasks: Object.fromEntries(keys.map(k => [k, held.has(k) ? 'held' : blocked[k].why])),
    briefs: publish ? Object.fromEntries(Object.entries(briefs).filter(([key]) => held.has(key))) : undefined,
  };
  // A lost stdout must not require a second start just to recover publication evidence.
  if (gate) writeJsonAtomic(path.join(runDir, 'start-reply.json'), receipt);
  // The saved reply proves registration even if receipt cleanup or delivery of ready fails.
  for (const [t, head] of registeredReceipts) gate.registered(t, table[t.key], head);
  if (req.host === 'codex' && held.size && Object.keys(blocked).length) {
    try {
      writeJsonAtomic(path.join(runDir, 'refused.json'), blocked);
      CW.launch(runDir, 3, 'admission');
    } catch (e) { note('coordinator: ' + e.message); }
  }
  if (process.send && process.connected) {
    const gone = new Promise((r) => process.once('disconnect', r));
    process.send({ type: 'ready', ...receipt });
    await gone;
  }

  const runnable = args.tasks.filter((t) => held.has(t.key));
  const steps = makeSteps({ runId: req.runId, journals, table, note });
  // A stop before the script: every held task ends stopped with its prior as counts, nothing of it ran.
  const stopBeforeRoles = () => {
    for (const t of runnable) {
      byKey[t.key] = Object.assign(stopped(t.key, `signalled before any role: ${STOP.sig}`), { signal: STOP.sig, counts: req.host === 'codex' ? (t.prior ?? {}) : RS.normCounts(t.prior), open: [], untaken: [] });
      endTask(t.key, byKey[t.key]);
    }
  };
  const endTask = (key, r) => {
    if (!held.has(key)) return;
    if (r) byKey[key] = r;
    const finalHead = (gate || (req.host === 'codex' && r?.status !== 'done')) && gitHeadOf(table[key].wt);
    if (gate && req.host === 'codex' && r?.status === 'stopped') {
      require('./codex-recovery').record(r, table[key].wt, stepDirOf(runDir, key), finalHead);
      if (r.recovery) note('[' + key + '] recovery ' + JSON.stringify(r.recovery));
    }
    if (gate && r?.infrastructureStage) {
      const prev = table[key].previousInfrastructure;
      r.infrastructureCount = prev?.stage === r.infrastructureStage ? prev.count + 1 : 1;
      if (r.infrastructureCount >= 2) r.infrastructureReviewRequired = { run: req.runId, head: finalHead, stage: r.infrastructureStage };
    }
    if (req.host === 'codex' && r && r.status !== 'done' && finalHead) r.stopHead = finalHead;
    if (gate && r && r.decisionRequired) r.decision = { key, runId: req.runId, head: finalHead };
    let recorded = true;
    try { steps.finish(key, r); } catch (e) { recorded = false; note(`[${key}] ${e.message}`); }
    try { writeJsonAtomic(path.join(stateDir, `${key}.json`), { state: 'ended', endedAt: new Date().toISOString(), result: r || null, reconcile: found[key] }); }
    catch (e) { recorded = false; note(`[${key}] tasks/${key}.json could not be written: ${e.message}`); }
    if (gate && recorded) {
      try { gate.finish(key, r, finalHead); }
      catch (e) { recorded = false; note(`[${key}] review ledger: ${e.message}`); }
    }
    if (gate && !recorded && r) Object.assign(r, stopped(key, 'review policy: incomplete registration, inspect the run'));
    try { releaseLock(lockFileOf(runsDir, key), me); } catch (e) { note(`[${key}] the lock could not be removed: ${e.message}`); }
    held.delete(key);
    if (req.host === 'codex' && keys.length > 1 && r?.status !== 'done' && held.size)
      CW.launch(runDir, 3, key);
    note(`[${key}] ended: ${r ? r.status : 'no result'}`);
  };
  const byKey = {};
  let threw = null;
  // (a) a signal that came during the registration or the wait for the starter is seen here
  await settle();
  if (STOP.sig) stopBeforeRoles();
  else if (runnable.length) {
    const flags = ['check', '--host', req.host, '--cwd', runnable[0].dir || path.join(args.config.sharedDir, runnable[0].key)].concat(req.adapter.bin ? ['--bin', req.adapter.bin] : [],
      req.host === 'codex' ? [].concat(req.adapter.codexHome ? ['--home', req.adapter.codexHome] : [], req.adapter.codexAuth ? ['--auth', req.adapter.codexAuth] : [],
        req.adapter.codexKeyFile ? ['--key-file', req.adapter.codexKeyFile] : [], req.adapter.codexModel ? ['--model', req.adapter.codexModel] : [],
        req.adapter.codexEffort ? ['--effort', req.adapter.codexEffort] : []) : ['--plugin-root', ROOT]);
    const ck = spawnSync(process.execPath, [path.join(__dirname, 'role-exec.js')].concat(flags), { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    let cj = null;
    try { cj = JSON.parse(ck.stdout); } catch { /* below */ }
    if (cj?.ok && req.host === 'codex' && req.adapter.roleModels) {
      try {
        const catalog = JSON.parse(fs.readFileSync(path.join(req.adapter.codexHome, require('./role-exec').CATALOG_FILE), 'utf8'));
        const problems = CX.catalogProblems(req.adapter.roleModels, roleModel.codexEffort, catalog);
        if (problems.length) cj = { ok: false, problems };
      } catch (e) { cj = { ok: false, problems: [e.message] }; }
    }
    // (b) a signal that came during the host check
    await settle();
    if (STOP.sig) stopBeforeRoles();
    else if (!cj || !cj.ok) {
      const why = `the host check failed (role-exec.js check --host ${req.host}): ${cj ? cj.problems.join('; ') : (ck.stderr || ck.stdout || `exit ${ck.status}`).trim()}`;
      note(why);
      for (const t of runnable) {
        const row = Object.assign(stopped(t.key, why), { infrastructureStage: 'host' });
        // No roles ran, so the exact prior for a Codex restart is the admitted prior, including explicit zeros.
        if (req.host === 'codex') row.counts = t.prior ?? {};
        endTask(t.key, row);
      }
    } else {
      const x = await runScript({ host: req.host, profile: req.profile, runId: req.runId, args: Object.assign({}, args, { tasks: runnable.map((t) => Object.assign({}, t, { stepDir: stepDirOf(runDir, t.key) }, found[t.key].resumeSince ? { resumeSince: found[t.key].resumeSince } : {})) }), adapter: req.adapter, callsDir: runDir,
        codexProductRefusal: gate && gate.productRefusal, codexReview: gate && gate.reject, verifyContinuation: gate && gate.verify, steps, note, log: (m) => note(`log ${m}`), onTaskEnd: endTask });
      threw = x.threw;
      runnable.forEach((t, i) => { byKey[t.key] ||= x.results[i] || stopped(t.key, 'the chain gave no result'); });
    }
  }
  for (const k of [...held]) endTask(k, byKey[k] || null);
  // (c) a signal before results.json makes the exit 128+n, whatever the tasks reached; one after it is never handled
  // (nothing below yields to the event loop), so the exit is the code results.json holds.
  await settle();
  const results = keys.map((k) => blocked[k] || byKey[k]);
  let exitCode = STOP.sig ? signalCode(STOP.sig) : threw ? 4 : results.every((r) => r && r.status === 'done') ? 0 : 3;
  try { writeJsonAtomic(path.join(runDir, 'results.json'), { runId: req.runId, exitCode, finishedAt: new Date().toISOString(), results, admission }); } catch (e) {
    if (!STOP.sig) exitCode = 4;
    note(`results.json could not be written: ${e.message}`);
    process.stderr.write(`chain-run: results.json could not be written: ${e.message}\n`);
  }
  CW.launch(runDir, exitCode);
  note(`conductor exit ${exitCode}`);
  process.exit(exitCode);
}

// ---- stop: SIGTERM to the conductor of a run, only to its own pid and only when it is the process run.json names
// (owner 2026-11-07, p-codex-threat-scope.md). The first check that fires decides (the README, "Stopping a run").
function stopCmd(argv) {
  const id = argv[0];
  if (!id || id.startsWith('--')) usage('stop <run-id|run folder> [--config <file>]');
  const { a, bad } = flagsOf(argv.slice(1), { '--config': 'config' });
  if (bad) usage(bad);
  const r = runDirOf(id, a.config);
  if (r.error || !fs.existsSync(path.join(r.dir, 'request.json'))) { process.stderr.write(`chain-run: ${r.error || `no run in ${r.dir}`}\n`); process.exit(64); }
  const dir = fs.realpathSync(r.dir);
  const answer = (code, obj) => {
    if (obj.why) process.stderr.write(`chain-run: ${obj.why}\n`);
    process.stdout.write(JSON.stringify(obj) + '\n');
    process.exit(code);
  };
  const res = read3(path.join(dir, 'results.json'));
  if (!res.none) answer(2, { state: 'finished', exitCode: res.data && isPlain(res.data) ? res.data.exitCode : null });
  const unknown = (why) => answer(6, { state: 'unknown', why: `${why}: no signal sent` });
  const run = read3(path.join(dir, 'run.json'));
  if (run.none) unknown(`${dir}/run.json is not there (the conductor has not written it yet)`);
  if (!run.data || !isPlain(run.data)) unknown(`${dir}/run.json cannot be read (${run.unreadable || 'not an object'})`);
  const pid = run.data.pid;
  if (!Number.isInteger(pid) || pid <= 1) unknown(`run.json names no process (pid ${JSON.stringify(pid)})`);
  const recorded = normL(run.data.lstart);
  if (!recorded) unknown(`run.json names no start time of pid ${pid}`);
  const there = exists(pid);
  if (there === false) answer(4, { state: 'dead', why: `the conductor (pid ${pid}) is gone without results.json, see chain-run.js status` });
  if (there === null) unknown(`whether pid ${pid} exists cannot be told`);
  const now = lstartOf(pid);
  if (!now) unknown(`ps does not answer for pid ${pid}`);
  if (normL(now) !== recorded) answer(4, { state: 'dead', why: `pid ${pid} is another process (started ${normL(now)}, the conductor ${recorded}): the conductor is gone without results.json` });
  try { process.kill(pid, 'SIGTERM'); } catch (e) {
    if (e.code === 'ESRCH') answer(4, { state: 'dead', why: `the conductor (pid ${pid}) ended just now` });
    unknown(`kill ${pid} SIGTERM failed (${e.code || e.message})`);
  }
  answer(0, { sent: 'SIGTERM', pid, runId: run.data.runId || path.basename(dir) });
}

// ---- status
function runIds(runs) {
  return fs.readdirSync(runs, { withFileTypes: true }).filter(entry => entry.isDirectory() && CB.validId(entry.name))
    .map(entry => entry.name).sort();
}

function requestsOf(runs, key) {
  const ids = runIds(runs);
  const requests = ids.map(id => ({ id, req: readJson(path.join(runs, id, 'request.json')) }))
    .filter(({ req }) => Array.isArray(req?.args?.tasks) && req.args.tasks.some(task => task?.key === key)).reverse();
  return { ids, requests };
}

function briefLock(runs, key) {
  const lock = CJ.readLock(lockFileOf(runs, key));
  if (lock.gone) return null;
  const problem = lockProblem(lock.data);
  if (problem) throw new Error(`task lock ${problem}: ${key}`);
  return lock.data;
}

function findBrief(runs, key) {
  // A registration can survive a missing or unreadable request. Check it before relying on the request's key.
  const ids = runIds(runs);
  const lock = briefLock(runs, key);
  if (lock && !ids.includes(lock.runId)) ids.push(lock.runId);
  const matches = [];
  const diagnostics = [];
  for (const id of ids) {
    try {
      const candidate = CB.evidence(runs, id, key);
      if (!candidate || !CB.pointsTo(candidate, CB.pointer(candidate.brief))) continue;
      const status = snapshot(candidate.runDir);
      const rows = status.state === 'finished' ? status.results.filter(row => row?.task === key) : null;
      if (status.runId !== id || (rows && (rows.length !== 1 || !['done', 'stopped'].includes(rows[0].status)))) {
        throw new Error('status does not confirm the registered task');
      }
      if (status.state === 'running') {
        const run = readJson(path.join(candidate.runDir, 'run.json'));
        if (run?.runId !== id || (lock?.runId === id && (run.pid !== lock.pid || normL(run.lstart) !== normL(lock.lstart)))) {
          throw new Error('status does not confirm the running task');
        }
      }
      matches.push({ ...candidate, status });
    } catch (e) { diagnostics.push({ runId: id, reason: e.message }); }
  }
  const currentLock = briefLock(runs, key);
  if (currentLock && !matches.some(row => row.runId === currentLock.runId)) {
    diagnostics.push({ runId: currentLock.runId, reason: 'task lock has no confirmed current brief' });
  }
  if (matches.length === 1 && !diagnostics.length) {
    const { runId, runDir, brief, status } = matches[0];
    return { state: 'found', runId, runDir, brief, status };
  }
  return { state: matches.length > 1 ? 'ambiguous' : 'unavailable',
    candidates: matches.map(({ runId, brief }) => ({ runId, brief })), diagnostics };
}

function briefCommand(argv, publish) {
  const [input, ...rest] = argv;
  if (!input || input.startsWith('--') || (!publish && !CJ.KEY_RE.test(input))) usage('invalid brief command argument');
  const { a, bad } = flagsOf(rest, { '--config': 'config' });
  if (bad) usage(bad);
  const answer = (code, fields) => {
    process.stdout.write(JSON.stringify(fields) + '\n');
    process.exitCode = code;
  };
  try {
    const lc = loadConfig(a.config);
    if (lc.error) throw new Error(lc.error);
    const runs = fs.realpathSync.native(path.join(lc.config.sharedDir, 'runs'));
    if (publish) {
      const receipt = JSON.parse(fs.readFileSync(input, 'utf8'));
      if (Object.keys(receipt?.tasks || {}).some(key => !CJ.KEY_RE.test(key))) throw new Error('invalid task key in start reply');
      const result = CB.publish(runs, receipt, briefLock);
      return answer(result.diagnostics.length ? 4 : 0, result);
    }

    const result = findBrief(runs, input);
    return answer(result.state === 'found' ? 0 : 4, result);
  } catch (e) { return answer(4, { state: 'unavailable', diagnostics: [{ reason: e.message }] }); }
}

function runDirOf(arg, configFile) {
  if (arg.includes('/')) return { dir: path.resolve(arg) };
  const lc = loadConfig(configFile);
  if (lc.error) return { error: lc.error };
  const runs = path.join(lc.config.sharedDir, 'runs');
  const dir = path.join(runs, arg);
  if (fs.existsSync(path.join(dir, 'request.json'))) return { dir, runs };
  let ids = [], reqs = [];
  try { ({ ids, requests: reqs } = requestsOf(runs, arg)); } catch { /* runs folder unavailable */ }
  // A task key in place of a run id: the runs whose request names that task, newest first (a run id begins with its
  // start time), and a candidate brief. The listing is for diagnosis.
  if (reqs.length) {
    let brief = path.join(lc.config.sharedDir, arg, 'BRIEF.md');
    // the task folder as the run named it (its dir, or <sharedDir of that run>/<key>); a request without its config: the default
    if (isPlain(reqs[0].req.args.config)) { const t = taskTable(reqs[0].req.args)[arg]; if (typeof t.dir === 'string') brief = path.join(t.dir, 'BRIEF.md'); }
    return { error: `no run ${arg} in ${runs}; ${arg} is a task key - runs of task ${arg}, newest first: ${reqs.map((r) => r.id).join(', ')}; candidate brief ${brief} and its last run: line; use chain-run.js find-task ${arg} with the original config to verify the current run` };
  }
  return { error: `no run ${arg} in ${runs}; runs: ${ids.join(', ') || 'none'}` };
}
function handoff(argv) {
  const [id, ...rest] = argv;
  if (!id || id.startsWith('--')) usage('handoff <run-id|run folder> [task]');
  const key = rest[0] && !rest[0].startsWith('--') ? rest.shift() : undefined;
  if (key && !CJ.KEY_RE.test(key)) usage('invalid handoff task key');
  const { a, bad } = flagsOf(rest, { '--config': 'config', '--effect': 'effect', '--confirm': 'confirm' });
  if (bad) usage(bad);
  if ((a.effect !== undefined && (!key || !['board', 'restart'].includes(a.effect)))
      || (a.confirm !== undefined && (!a.effect || !/^[a-f0-9]{32}$/.test(a.confirm)))) usage('invalid effect or confirmation');
  const r = runDirOf(id, a.config);
  if (r.error) usage(r.error);

  const answer = (code, state, fields = {}) => {
    process.stdout.write(JSON.stringify({ state, ...fields }) + '\n');
    process.exitCode = code;
  };
  try {
    const dir = fs.realpathSync.native(r.dir);
    const runId = path.basename(dir);
    const runs = path.dirname(dir);
    const canonical = fs.realpathSync.native;
    const historyPath = (shared) => typeof shared === 'string' && path.isAbsolute(shared)
      ? path.join(shared, 'runs') : null;
    const belongsTo = (root) => root && fs.existsSync(root) && canonical(root) === runs;
    const local = r.runs ? null : loadConfig(a.config);
    const configuredRuns = r.runs || historyPath(local?.config?.sharedDir);
    const inputParent = path.dirname(r.dir);
    const source = r.runs || (belongsTo(configuredRuns) ? configuredRuns
      : path.basename(inputParent) === 'runs' ? inputParent : null);

    function readFinished() {
      if (canonical(r.dir) !== dir || (source && !belongsTo(source))) {
        throw new Error(`run directory no longer belongs to its source: ${runId}`);
      }
      const req = readJson(path.join(dir, 'request.json'));
      const done = readJson(path.join(dir, 'results.json'));
      if (!req || !done) throw new Error(`missing or unreadable request or results for ${runId}`);
      if ((!id.includes('/') && id !== runId) || req?.runId !== runId
          || done?.runId !== runId || !Array.isArray(done.results)
          || !Array.isArray(req.args?.tasks)) return null;
      const tasks = parseTasks(JSON.stringify(req.args.tasks));
      if (tasks.error) return null;

      // A shared launch needs a request that confirms its canonical history, even on direct path entry.
      const savedRuns = historyPath(req.args.config?.sharedDir);
      const inHistory = Boolean(source || path.basename(runs) === 'runs'
        || Object.hasOwn(req.args, 'config') || req.host);
      if (inHistory && (!belongsTo(savedRuns) || canonical(path.join(runs, runId)) !== dir)) {
        throw new Error(`invalid request history for ${runId}`);
      }
      const map = CB.admission(dir, runId, req, done);
      return { req, admission: map?.tasks, tasks: tasks.tasks, rows: done.results, history: inHistory ? savedRuns : null };
    }

    const finished = readFinished();
    if (!finished) return answer(4, 'unavailable');
    const current = (snapshot, row) => {
      const { task } = row;
      if (typeof task !== 'string' || !CJ.KEY_RE.test(task)) return false;
      if (snapshot.admission?.[task] === 'refused') return false;
      const named = snapshot.tasks.find((t) => t.key === task);
      const candidate = snapshot.history ? CB.evidence(runs, runId, task)
        : typeof named?.dir === 'string' && path.isAbsolute(named.dir) && CB.registration(dir, runId, task)
          && { runId, runDir: dir, brief: path.join(named.dir, 'BRIEF.md') };
      if (candidate) return CB.pointsTo(candidate, CB.pointer(candidate.brief));
      if (snapshot.history && named) {
        const address = CB.requestAddress(runs, runId, task);
        if (CB.pointsTo(address, CB.pointer(address.brief))) {
          throw new Error(`missing registration for ${runId}/${task}`);
        }
      }
      return false;
    };
    const refusalFor = (snapshot, task) => {
      if (!snapshot.history) return null;
      const { state, runId: confirmed, candidates, diagnostics } = findBrief(runs, task);
      if (state !== 'found') return { state, task, candidates, diagnostics };
      return confirmed === runId ? null : { state: 'unavailable', task };
    };
    const stopped = (snapshot, task) => {
      const rows = snapshot.rows.filter((row) => row?.task === task);
      return rows.length === 1 && (rows[0].status === 'stopped' || (a.effect && rows[0].status === 'done')) && current(snapshot, rows[0]);
    };
    if (!key) {
      const results = [];
      for (const row of finished.rows) {
        if (!row || !['done', 'stopped'].includes(row.status) || !current(finished, row)) continue;
        const refusal = refusalFor(finished, row.task);
        if (refusal) return answer(4, refusal.state, refusal);
        results.push(row);
      }
      return answer(0, 'finished', { runId, results });
    }
    const reserve = (identity, bind) => {
      const current = identity ? readFinished() : finished;
      if (!current || current.req.profile !== finished.req.profile || !stopped(current, key))
        return answer(4, 'unavailable');
      const refusal = refusalFor(current, key);
      if (refusal) return answer(4, refusal.state, refusal);

      // Keep even an incomplete claim: another coordinator cannot infer that the external action is safe to retry.
      const base = a.effect ? 'handoff.' + a.effect + '-' + key : 'handoff-' + key;
      const claim = path.join(dir, base + '.json');
      const token = a.confirm || (a.effect && require('crypto').randomBytes(16).toString('hex'));
      const saved = a.confirm ? CJ.readJsonSafe(claim) : null;
      if (a.confirm && (saved?.runId !== runId || saved.task !== key || saved.effect !== a.effect || saved.token !== token))
        return answer(4, 'unavailable');

      const file = a.confirm ? path.join(dir, 'handoff.' + a.effect + '.confirming-' + key + '.json') : claim;
      const fields = { runId, task: key, ...(a.effect ? { effect: a.effect, token } : {}) };
      const record = identity ? { ...fields, version: 1 } : fields;
      const persist = (target, data) => {
        const fd = fs.openSync(target, 'wx', 0o600);
        try {
          fs.writeFileSync(fd, JSON.stringify(data) + '\n');
          fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        CJ.fsyncDir(dir);
      };
      persist(file, record);
      // Recheck request, result, registration and brief history after persisting the reservation.
      const fresh = readFinished();
      if (!fresh || fresh.history !== current.history || fresh.req.profile !== current.req.profile || !stopped(fresh, key))
        return answer(4, 'unavailable');
      const afterClaim = refusalFor(fresh, key);
      if (afterClaim) return answer(4, afterClaim.state, afterClaim);
      if (!a.confirm) return answer(0, 'granted', fields);

      // Only a successful confirm reply carries the restart proof. Recovery requires separate evidence.
      const crypto = require('crypto');
      const proof = crypto.randomBytes(16).toString('hex');
      const digest = crypto.createHash('sha256').update(proof).digest('hex');
      const confirmed = { ...record, digest };
      persist(path.join(dir, 'handoff.' + a.effect + '.confirmed-' + key + '.json'), confirmed);
      if (identity) {
        const marker = path.join(dir, 'handoff.restart.validated-' + key + '.json');
        try {
          persist(marker, { version: 1, binding: bind(identity, [saved, record, confirmed]) });
        } catch {
          return answer(4, 'unavailable', { why: 'restart confirmation publication is uncertain' });
        }
      }
      return answer(0, 'confirmed', { ...fields, token: proof });
    };
    if (a.effect !== 'restart' || finished.req.host !== 'codex' || !finished.req.profile) return reserve();
    const policy = require('./codex-review');
    return policy.withRestartAdmission(finished.req, key, identity => reserve(identity, policy.restartConfirmationBinding));
  } catch (e) {
    return answer(4, e.code === 'EEXIST' ? 'held' : 'unavailable', { why: e.code || e.message });
  }
}
function logState(runDir) {
  let text = '';
  try { text = CJ.readText(path.join(runDir, 'log.txt')); } catch { /* none yet */ }
  const open = {}, last = {};
  let phase = null;
  for (const l of text.split('\n')) {
    const m = /^(\S+) (?:agent|exec) (\S+) (started|ok|null|no-json)(?: ([\d.]+) s)?$/.exec(l);
    if (m) {
      const k = (/^[a-z]+:([^:#]+)/.exec(m[2]) || [])[1] || '?';
      open[k] = open[k] || {};
      if (m[3] === 'started') open[k][m[2]] = m[1];
      else { delete open[k][m[2]]; last[k] = `${m[2]} ${m[3]} ${m[4]} s at ${m[1]}`; }
      continue;
    }
    const p = /^\S+ phase (.*)$/.exec(l);
    if (p) phase = p[1];
  }
  return { open, last, phase };
}
function snapshot(runDir) {
  const state = runSnapshot(runDir, true);
  const req = readJson(path.join(runDir, 'request.json'));
  const coordinator = CO.actions(runDir, req, state);
  return { ...state, ...(coordinator.length ? { coordinator } : {}), wake: CW.view(runDir, coordinator) };
}
function runSnapshot(runDir, includeWakeAck = false) {
  const res = () => { const r = readJson(path.join(runDir, 'results.json')); return r && Array.isArray(r.results) ? r : null; };
  const req = readJson(path.join(runDir, 'request.json')) || {};
  const done = res();
  const decided = (k) => ({ basis: RS.basisOf(runDir, k), resolved: (() => { const d = RS.decisionsOf(runDir, k); return d.list.concat(d.abort ? [d.abort] : []).map(RS.decisionLine); })() });
  const keys0 = ((req.args && req.args.tasks) || []).map((t) => t.key);
  const run = readJson(path.join(runDir, 'run.json'));
  // the model and effort of the roles of a codex run, as run.json records them
  const rm = run && run.codexModel ? { codexModel: run.codexModel, codexEffort: run.codexEffort, ...(run.codexRoleModels ? { codexRoleModels: run.codexRoleModels } : {}) } : {};
  const finished = result => ({
    state: 'finished', runId: result.runId, exitCode: result.exitCode, ...rm,
    results: result.results, tasks: Object.fromEntries(keys0.map(k => [k, decided(k)])),
    ...(includeWakeAck ? { wakeAckDigest: CW.ackDigest(runDir, req, result) } : {}),
  });
  if (done) return finished(done);
  // unknown counts as running: a conductor that cannot be told dead is not declared dead; the field why names the cause.
  // Before the conductor publishes its identity, the launcher still owns startup.
  const processInfo = run || (req.coordinatorVersion && req.launcher);
  const lv = processInfo ? liveness({ pid: processInfo.pid, lstart: processInfo.lstart }) : null;
  const live = !!lv && lv.state !== 'gone';
  const why = lv && lv.state === 'unknown' ? { why: `${lv.why}${/^ps does not answer/.test(lv.why) ? psCause(process.env) : ''}` } : {};
  const again = live ? null : res();
  if (again) return finished(again);
  const ls = logState(runDir);
  const keys = ((req.args && req.args.tasks) || []).map((t) => t.key);
  const table = req.args ? taskTable(req.args) : {};
  const tasks = {};
  for (const k of keys) {
    const st = readJson(path.join(runDir, 'tasks', `${k}.json`));
    const jr = CJ.readJournal(runDir, k);
    const ctx = { runId: req.runId || path.basename(runDir), wt: table[k] && table[k].wt, dir: table[k] && table[k].dir };
    // The open steps come from the journal; without one (a run of an older version, damage), from the lines of the log.
    const open = jr.state ? Object.values(jr.state.open).map((x) => ({ stepId: x.stepId, label: x.label, since: x.at, effect: x.effect, pid: x.launch ? x.launch.pid : null, text: openStepText(x, ctx) }))
      : Object.entries(ls.open[k] || {}).map(([label, since]) => ({ label, since }));
    tasks[k] = Object.assign({ state: st ? st.state : 'not taken', open, last: ls.last[k] || null }, decided(k));
    if (!jr.none) tasks[k].journal = { seq: jr.seq, snapshot: jr.snapshot, segments: jr.segments, torn: jr.torn, error: jr.error };
    if (!live && table[k]) {
      const u = unrecordedCalls(table[k].dir);
      tasks[k].unrecordedCalls = u.calls;
      if (u.error) tasks[k].unrecordedCallsError = u.error;
    }
  }
  const base = Object.assign({ runId: req.runId || path.basename(runDir), pid: run ? run.pid : null, startedAt: run ? run.startedAt : null }, rm, why, { phase: ls.phase, tasks });
  return live ? Object.assign({ state: 'running' }, base)
    : Object.assign({ state: 'dead', note: 'the conductor is gone without results.json: its locks stay, and a start of its tasks is refused while the reconciliation finds an open step of a live or unknown process, a launched role without a result, a verdict whose use is not proven or damage' }, base);
}
function coordinator(argv, writing) {
  const { a, bad } = flagsOf(argv, { '--config': 'config', '--run': 'run', ...(writing ? { '--report': 'report' } : { '--cascade': 'cascade', '--watch': 'watch', '--reconcile': 'reconcile' }) });
  if (bad || (writing && (!a.report || !a.run))) usage(bad || '--report requires --run');
  const lc = loadConfig(a.config);
  if (lc.error) usage(lc.error);
  try {
    const root = path.join(lc.config.sharedDir, 'runs');
    if (a.reconcile && (!a.cascade || a.watch !== undefined)) usage('--reconcile requires cascade without watch');
    if (a.cascade !== undefined || a.watch !== undefined) {
      if (a.run || (a.watch !== undefined && !/^[1-9][0-9]*$/.test(a.watch))) usage('invalid cascade watch');
      const sample = Cascade.observer(root, a.cascade, runSnapshot, process.env);
      const end = Date.now() + Math.min(MAX_WAIT, Number(a.watch || 0)) * 1000;
      process.on('SIGINT', () => process.exit(130));
      return (function tick() {
        try {
          const batch = sample();
          if (batch.events.length || batch.rows.length || batch.errors.length || Date.now() >= end) {
            const source = batch.rows[0] || batch.events[0];
            if (a.reconcile && source) CW.launch(path.join(root, source.runId), 4);
            batch.attempts = require('./cascade-delivery').history(root, a.cascade,
              { thread: process.env.CODEX_THREAD_ID, codexHome: CW.deliveryHome(process.env) });
            console.log(JSON.stringify(batch));
            if (batch.errors.length) process.exitCode = 4;
            return;
          }
          setTimeout(tick, Math.min(1000, Math.max(50, end - Date.now())));
        } catch (e) { process.stderr.write(e.message + '\n'); process.exitCode = 4; }
      })();
    }
    const pending = CO.inbox(root, runSnapshot, a.run);
    if (a.run && !/^\d{8}T\d{6}Z-[a-f0-9]{6}$/.test(a.run)) throw Error('invalid run id');
    if (a.report) {
      const input = CJ.readJsonSafe(a.report);
      if (!input) throw Error('invalid report');
      console.log(JSON.stringify(CO.record(pending.rows.find(x => x.token === input.token), input, process.env, runSnapshot)));
    } else {
      console.log(JSON.stringify(pending));
      if (pending.errors.length) process.exitCode = 4;
    }
  } catch (e) { process.stderr.write('coordinator: ' + e.message + '\n'); process.exitCode = 4; }
}

function status(argv) {
  const id = argv[0];
  if (id === '--commits') return RS.statusCommits(argv);
  if (id === '--heavy') return statusHeavy(argv);
  if (!id || id.startsWith('--')) usage('status <run-id|run folder>');
  const { a, bad } = flagsOf(argv.slice(1), { '--watch': 'watch', '--wake': 'wake', '--wait': 'wait', '--ack': 'ack', '--claim': 'claim', '--generation': 'generation', '--config': 'config' });
  if (bad) usage(bad);
  if ((a.claim !== undefined || a.generation !== undefined) &&
      (!/^[a-f0-9]{64}$/.test(a.claim) || !a.generation || a.wake || a.wait !== undefined ||
        a.watch !== undefined || a.ack !== undefined)) usage('--claim requires token and --generation only');
  if (a.ack !== undefined && (!/^[a-f0-9]{64}$/.test(a.ack) || a.wake || a.wait !== undefined || a.watch !== undefined))
    usage('--ack requires a digest and excludes --wake, --wait and --watch');
  if (a.watch !== undefined) {
    if (a.wake || a.wait !== undefined || !/^[1-9][0-9]*$/.test(a.watch)) usage('--watch requires positive seconds and excludes --wake and --wait');
    a.wait = a.watch;
  }
  if (a.wake && a.wait !== undefined) usage('--wake cannot be combined with --wait');
  const target = a.wake ? CW.capture(process.env) : null;
  if (a.wake && !target) usage('no Codex session to wake');
  if (a.wait !== undefined && !/^\d+$/.test(a.wait)) usage(`--wait <seconds>, got ${JSON.stringify(a.wait)}`);
  const max = a.wait === undefined ? 0 : Math.min(MAX_WAIT, +a.wait);
  const r = runDirOf(id, a.config);
  if (r.error || !fs.existsSync(path.join(r.dir, 'request.json'))) { process.stderr.write(`chain-run: ${r.error || `no run in ${r.dir}`}\n`); process.exit(64); }
  r.dir = fs.realpathSync(r.dir);
  process.on('SIGINT', () => process.exit(130));
  if (a.ack !== undefined) {
    try { CW.acknowledge(r.dir, process.env.CODEX_THREAD_ID, a.ack); }
    catch (e) { process.stderr.write(`chain-run: ${e.message}\n`); process.exit(4); }
  }
  let claim;
  if (a.claim) {
    try { claim = require('./cascade-delivery').claim(r.dir, a.claim, a.generation); }
    catch (e) { process.stderr.write('chain-run: ' + e.message + '\n'); process.exit(4); }
  }
  let wakeError = null;
  if (a.wake) {
    const req = readJson(path.join(r.dir, 'request.json'));
    if (req?.host === 'codex' && req.cascade) {
      if (!CW.validTarget(target) || !CW.requestKeys(req, path.basename(r.dir)) ||
          !CB.validId(req.runId) || !Cascade.valid(req.cascade.id)) usage('invalid cascade target or request');
      CO.withCascadeWriter(r.dir, () => CW.attach(r.dir, { ...target, generation: require('crypto').randomUUID() }));
      Cascade.register(r.dir, req.cascade.id);
      CW.launch(r.dir, 4);
    } else if (snapshot(r.dir).state === 'running') {
      const run = readJson(path.join(r.dir, 'run.json'));
      if (!run || run.wakeProtocol !== 1) wakeError = { error: 'conductor wake protocol is unsupported or not established' };
      else if (target.error) wakeError = target;
      else {
        // Publish the new target before the final result read: the sender reads it after results are published.
        try { CW.attach(r.dir, target); } catch (e) { wakeError = { error: `wake target: ${e.message}` }; }
      }
    }
  }
  const t0 = Date.now();
  if (a.watch && snapshot(r.dir).state === 'running' && !CW.watch(r.dir, process.env.CODEX_THREAD_ID, max))
    usage('--watch requires the subscribed chat');
  const CODES = { finished: 0, running: 3, dead: 4 };
  (function tick() {
    const s = snapshot(r.dir);
    if (claim) s.claim = claim;
    if (wakeError && s.state === 'running') s.wake = wakeError;
    const waited = Math.round((Date.now() - t0) / 1000);
    if (s.state !== 'running' || (a.watch && s.coordinator?.some(row => row.stage === 'analysis')) || Date.now() - t0 >= max * 1000) {
      process.stdout.write(JSON.stringify(Object.assign({ max, waited }, s)) + '\n');
      process.exitCode = CODES[s.state];
      return;
    }
    setTimeout(tick, Math.min(1000, Math.max(50, max * 1000 - (Date.now() - t0))));
  })();
}

// Before the command line: resolve (scripts/chain-resolve.js) takes these functions at call time.
module.exports = { runSnapshot, codexPreflight, authorProblem, commitJournalProblem, heavyJournalProblem, commitStateDir, beginStop, StopError, lockData, liveText, read3, openStepVerdict, lockFileOf, loadConfig, runDirOf, refusalText, makeSteps, stepExec, openStepText, stateRootProblem, runScript, makePipeline, taskTable, parseTasks, lstartOf, normL, psCause, liveness, reconcile, acquireTask, unrecordedCalls, takeLock, releaseLock, execStep, hookGate, adapterCfg, logState, CAUSE_KNOWN, MAX_WAIT };

if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'codex-start') process.once('exit', code => {
    if (code) process.stderr.write('Coordinator action required: inspect startup failure before retrying.\n');
  });
  if (cmd === 'start' || cmd === 'codex-start') start(rest, cmd === 'codex-start');
  else if (cmd === 'status' && rest[0] === '--inbox') coordinator(rest.slice(1), false);
  else if (cmd === 'handoff' && rest[0] === '--report') coordinator(rest, true);
  else if (cmd === 'status') status(rest);
  else if (cmd === 'publish-briefs') briefCommand(rest, true);
  else if (cmd === 'find-task') briefCommand(rest, false);
  else if (cmd === 'handoff') handoff(rest);
  else if (cmd === 'stop') stopCmd(rest);
  else if (cmd === 'resolve' && rest[0] === '--heavy') resolveHeavy(rest).catch((e) => { process.stderr.write(`chain-run: ${e.stack}\n`); process.exit(4); });
  else if (cmd === 'resolve') RS.main(rest);
  else if (cmd === 'wake' && (rest.length === 2 || (rest.length === 3 && CJ.KEY_RE.test(rest[2]))) && /^\d+$/.test(rest[1])) CW.send(fs.realpathSync(rest[0]), +rest[1], rest[2]).catch((e) => { process.stderr.write(`chain-run wake: ${e.message}\n`); process.exitCode = 4; });
  else if (cmd === 'run' && rest.length === 1) conduct(path.resolve(rest[0])).catch((e) => { process.stderr.write(`chain-run: the conductor failed: ${e.stack}\n`); process.exit(4); });
  else usage(`unknown command ${JSON.stringify(cmd)}`);
}
