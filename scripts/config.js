#!/usr/bin/env node
'use strict';
// Project configuration for codis-agents: `.claude/codis-agents.json` in the consumer project.
// Everything project-specific (paths, guard command, branch names, report language) lives there; the plugin code
// itself carries no project names or personal paths.
//
// Lookup order: $CODIS_AGENTS_CONFIG; $CLAUDE_PROJECT_DIR/.claude/codis-agents.json; the nearest
// .claude/codis-agents.json from the working directory upwards; the main worktree of the current git repository
// (so linked worktrees find the config even when it is not committed).
//
// usage: config.js path                 -> absolute path of the config in use (exit 1 when none)
//        config.js path --from <dir>    -> the same lookup from <dir> instead of the cwd, without $CLAUDE_PROJECT_DIR
//                                          ($CODIS_AGENTS_CONFIG still first): guards-all.sh <absolute worktree>
//        config.js check [file]         -> validation errors, exit 1 when any
//        config.js json [file]          -> resolved config as JSON (defaults applied, ~ expanded, plugin paths added)
//        config.js shell [file]         -> zsh lines `: ${VAR:=value}` for the slot scripts (environment wins); with no
//                                         project config, the machine lines alone
//        config.js get <key.path> [file]
//        config.js default-branch [file] -> the default branch (exit 0); when it cannot be derived, the reason with the
//                                         fix on stdout and exit 78 (scripts/wt-setup.sh prints it)
//        config.js migrate [file] [--write] -> the older machine keys of the project config moved into the machine
//                                         file: shown, or written with --write; the project config is never edited
//                                         (the keys to remove are named); two values - exit 1, nothing written
//        config.js smoke <worktree> <guard> [<guard of the part here>] [--main-checkout]
//                                       -> one guard on every path that narrows a guard command to named guards (the
//                                          selection here, the runner's selection, the part here of a remote run): red
//                                          (exit 1) on a config error or a path that ran 0 of it; 78 on the main working
//                                          copy (scripts/config-smoke.js; heavy slots - run it in the background)
//
// The machine file (owner 2026-10-21, U2a): settings of the machine shared by every project on it - slot counts and
// their lock directory, the swap and disk floors, the limit of chains with acceptance in Docker, the coordinator's
// context signpost. Path: $CODIS_AGENTS_MACHINE (tests), else ${XDG_CONFIG_HOME:-~/.config}/codis-agents/machine.json
// (a relative XDG_CONFIG_HOME is ignored, as the XDG Base Directory specification says). No file: the built-in
// defaults, with a note. A project config may still carry the older machine keys (slots.*, preconditions.*): equal
// to the machine file - a warning, different - an error (two queues, two ceilings); with no machine file the project's
// values apply, with a warning to run config.js migrate (below). The newer machine keys are never read from a project.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const TG = require('./trusted-git');

const FILE = path.join('.claude', 'codis-agents.json');
const PLUGIN_ROOT = path.resolve(__dirname, '..');

// key -> [type, default]. Types: string, number, boolean, string[], object (validated below).
const SPEC = {
  repoDir: ['path', undefined],
  worktreeRoot: ['path', undefined],
  sharedDir: ['path', undefined],
  guardCommand: ['string', ''],
  guardCommandLegacy: ['string', ''],
  guardAdaptiveProbe: ['object', null],
  guardRerun: ['object', null],
  // Known reds of the project (owner decision U-20): a JSON file {"<guard name>": "<reason>"} in the project's
  // repository, this path relative to the worktree; scripts/guards-result.js subtracts them after the full run. Needs
  // guardRerun (the names come from the log by its newRedPattern).
  guardBaseline: ['string', ''],
  // Guards that share a machine resource run one at a time under the exclusive lock (scripts/slots.zsh): a guard file
  // whose name matches one of glob and that has a line `<marker> guards:exclusive — <reason>`. Without the key the
  // default below (resolve()); with it both members are required and replace the default.
  guardExclusive: ['object', null],
  // Guards that need what the executor of a codex role does not give (a browser, a file watcher, ps, a nested sandbox,
  // Docker, a disk image): a guard file whose path matches one of glob (default guardFiles) and that has a line
  // `<marker> guards:needs <need>[, <need>...] — <reason>` (marker: one line-comment marker or a list of them). In a guard
  // run of a codex role (CODIS_GUARDS_EXEC, scripts/heavy-service.js) such a guard never runs: a full run passes it to
  // the runner through {skipArgs} of guardCommand (required with this key), a selection leaves it out; the run that
  // would be green ends incomplete (scripts/guards-result.js). Without the key - nothing is excluded; outside the channel
  // the marker is ignored.
  guardNeeds: ['object', null],
  // The selection of a task's guards (scripts/guards-select.js, guards-all.sh --select): what a guard file is, which
  // guards always run, the subset command ({jobs} and {limitFile} as guardCommand, else counted as the whole budget).
  guardFiles: ['string[]', ['*-run.js', '*-run.mjs', '*-run.cjs']],
  guardAlways: ['string[]', []],
  guardSubsetCommand: ['string', ''],
  // Globs of the docs files of the project (p-merge-docs): a train conflict round that only merges the arc and resolves
  // these files by hand skips the selection (scripts/merge-only.js). Empty - off, every round gets its selection.
  mergeOnlyFiles: ['string[]', []],
  // With guardSubsetCommand: false - no selection inside the task (p-train-only, owner 2026-11-01): the programmer and the
  // tester run only their own guards, the integration train is the first run of all guards, and a red train fixed in the
  // product gets a short tester round (workflows/role-chain.js INNER). true - the selection after every programmer round.
  innerSelect: ['boolean', true],
  codisPluginQuickChecks: ['boolean', false],
  // Without guardSubsetCommand, under the conductor (scripts/chain-run.js): true - the workflow runs the full guard run on
  // every new programmer HEAD and on a green tester's own commits as a wait step outside the roles' sandbox
  // (workflows/role-chain.js FULL); false - the programmer runs it itself. The Workflow runtime ignores the key.
  conductorFullRun: ['boolean', true],
  worktreeSetup: ['object', null],
  slots: ['object', null],
  reportLanguage: ['string', 'English'],
  // The default branch: this key, else what refs/remotes/origin/HEAD of the repository points to (branches() below).
  defaultBranch: ['string', ''],
  // Without the key: [defaultBranch]; null when that is unknown - the hooks then refuse every branch push.
  protectedBranches: ['string[]', null],
  protectedTagPattern: ['string', '^v'],
  ownerStackReadOnly: ['string', ''],
  medianTaskIE: ['number', 5e6],
  featureIELimit: ['number', null],
  // The paths the tester may change: the project's own guards and fixtures. No default - the plugin cannot know them;
  // without the key the role chain refuses to start (workflows/role-chain.js).
  testerWritable: ['string[]', null],
  roleNotes: ['object', null],
  // The model of the role agents (owner 2026-10-22: the coordinator on one model, the roles no higher than another):
  // an alias the Workflow agent() takes as opts.model; roleModels overrides it per role. Empty - no model is passed
  // and every role inherits the main session's model, as before.
  roleModel: ['string', ''],
  roleModels: ['object', null],
  threatModel: ['string', ''],
  gitHooks: ['object', null],
  standingPush: ['object', null],
  preconditions: ['object', null],
  stand: ['object', null],
  // The full run on the remote runner of the machine file (scripts/guards-remote.js): what the runner needs that this
  // machine has by other means. Left out - the runs stay on this machine even with a runner set.
  remoteRun: ['object', null],
  // AGENTS.md for Codex generated from CLAUDE.md (scripts/agents-md.js): true - connected, the generated file must exist
  // and be fresh (agents-md.js check); false or left out - not used.
  agentsMd: ['boolean', false],
  // The author and committer of the commits the commit channel makes for prog and test on codex under the conductor
  // (scripts/chain-run.js): {name, email}. Left out - user.name and user.email of git; without either the conductor stops
  // a codex task before any role, since there is no silent default author.
  commitAuthor: ['object', null],
  $schema: ['string', ''],
};
const AUTHOR_SPEC = { name: ['string', ''], email: ['string', ''] };
const REQUIRED = ['repoDir', 'worktreeRoot', 'sharedDir'];
const SLOT_SPEC = {
  medium: ['number', 2], heavy: ['number', 2], total: ['number', 4], lockDir: ['path', '~/.cache/codis-agents/slots'],
  legacyLock: ['path', ''], jobsAlone: ['number', 6], jobsShared: ['number', 3],
  // The class of a heavy command a role on codex runs through the heavy channel (scripts/heavy-service.js), by its kind:
  // {<kind>: "medium" | "heavy"}; a kind not here, or no kind, is heavy (owner decision 1 of p-codex-A2b). A project
  // key, not a machine one: the kinds are the project's work.
  kinds: ['object', null],
};
const WT_SPEC = { scan: ['string[]', []], skip: ['string[]', []], link: ['string[]', []] };
// Rerun of new reds one by one after a full run (scripts/guards-result.js explains why): command ({wt}, {name}),
// newRedPattern (per log line, group 1 = name), tallyPattern (the log reached its tally), maxReruns, uncountedIsRed (the
// single rerun is counted by the group of tallyPattern only with this key: F3, owner's variant B of 2026-10-31).
const RERUN_SPEC = { command: ['string', undefined], newRedPattern: ['string', undefined], tallyPattern: ['string', ''], maxReruns: ['number', 10], uncountedIsRed: ['boolean', false] };
const EXCL_SPEC = { glob: ['string[]', undefined], marker: ['string', undefined] };
const EXCL_DEFAULT = { glob: ['*-run.js', '*-run.mjs'], marker: '//' };
const NEEDS_SPEC = { glob: ['string[]', undefined], marker: ['any', undefined] };
const PROBE_SPEC = { file: ['string', undefined], contains: ['string', undefined] };
const HOOKS_SPEC = { blockICloudCopies: ['boolean', false], preCommit: ['string[]', []] };
const STANDING_SPEC = { branches: ['string[]', []], check: ['string', ''] };
// Environment floors of the preconditions (scripts/env-check.js documents why these defaults).
const PRE_SPEC = { minFreeDiskGB: ['number', 10], minSwapGB: ['number', 4] };
// The project's shared stand (scripts/stand.sh): one Docker stack that tasks take in turn by ticket instead of building
// their own. The plugin calls these commands in stand.cwd (or repoDir); what they do is the project's. Placeholders:
// {project}, {port} (first of ports), {ports}, {repo}, and {wt} (deploy only: the worktree whose committed HEAD goes in).
// status exits 0 only while the stand is up. imageFiles: globs of files that define the stand's image (a task whose
// commits touch one builds its own stack); a glob without "/" matches the file name at any depth, * and ? stay
// within one path segment, ** crosses them. memLimitMB: the stand's memory ceiling, for reference and status.
// cwd: an existing absolute or ~ directory; empty means repoDir. Optional read-only imageBase returns the full
// actual image-base SHA; missing means unchecked freshness, invalid output means unknown.
const STAND_SPEC = {
  project: ['string', undefined], ports: ['number[]', []], up: ['string', undefined], deploy: ['string', undefined],
  reset: ['string', undefined], status: ['string', undefined], down: ['string', undefined], imageFiles: ['string[]', []],
  memLimitMB: ['number', null], cwd: ['path', ''], imageBase: ['string', ''], codis: ['object', undefined],
};
const CODIS_STAND_SPEC = {
  script: ['path', ''], stateHome: ['path', ''], docker: ['path', ''], dockerSocket: ['path', ''], address: ['string', ''],
};
const STAND_REQUIRED = ['project', 'up', 'deploy', 'reset', 'status', 'down'];
// remoteRun (scripts/guards-remote.js): command / commandLegacy - the guard command on the runner (default guardCommand /
// guardCommandLegacy; placeholders as guardCommand); deps - [{files, install, link}]: files (relative to the worktree,
// distinct base names) are copied into a cache directory <root>/deps/<hash of their contents, install and the node
// version>, install runs there once per hash (medium slot of the runner), link maps worktree paths to paths inside that
// directory ("" = the directory itself), each a link straight to its real path; prepare - commands run in the runner's
// worktree before the run (medium slot); localPattern - a regexp over the runner's log lines, group 1 a ", "-separated
// list of guards the runner did not run: they run on this machine after it in a heavy slot by localCommand ({wt},
// {onlyArgs}; default guardSubsetCommand), and the worse exit code is the run's; subsetCommand - the selection of a task's
// guards on the runner (guards-all.sh --select; {wt}, {onlyArgs}, needs guardSubsetCommand; {jobs} and {limitFile} as
// in command, else it is counted as the whole budget and selections go one at a time - config check notes it): without
// it the selection runs in a heavy slot of this machine, which is not a fallback of an unreachable runner (that stays 69).
const REMOTE_RUN_SPEC = { command: ['string', ''], commandLegacy: ['string', ''], subsetCommand: ['string', ''], deps: ['any', []], prepare: ['string[]', []], localPattern: ['string', ''], localCommand: ['string', ''] };
const DEP_SPEC = { files: ['string[]', undefined], install: ['string', undefined], link: ['object', undefined] };
// A path inside the worktree or the cache directory: relative, no .., no empty or . segment, no quote or newline.
const relPath = (p, emptyOk) => typeof p === 'string' && (p === '' ? !!emptyOk : !path.isAbsolute(p) && !/^~/.test(p) && !/['\n\0\\]/.test(p) && p.split('/').every((x) => x && x !== '.' && x !== '..'));
const ROLES = ['analyst', 'programmer', 'tester', 'reviewer', 'security-reviewer'];
// The model aliases of the Workflow agent() option model; roleModels keys: the roles, the preconditions agent, and wait
// (the repeat of a post-check or wait step; their first attempt always runs on haiku).
const MODEL_ALIASES = ['sonnet', 'opus', 'haiku', 'fable'];
const MODEL_ROLES = ROLES.concat(['preconditions', 'wait']);

// The machine file. Defaults measured on a 16 GB Mac of the project the process was first built for (slots.zsh and
// scripts/env-check.js explain each number); swapMinMB is in MB for both the slot scripts and env-check (4000: a
// 4 GiB swap file shows a little under 4096 MB). extraHeavy left out: null - the slot scripts decide by OS (U2a-2).
const MACHINE_VERSION = 1;
const MACHINE_DEFAULTS_NOTE = 'defaults measured on a 16 GB Mac of the source project';
const MACHINE_SPEC = {
  configVersion: ['number', undefined], source: ['string', ''], swapMinMB: ['number', 4000], minFreeDiskGB: ['number', 10],
  maxDockerChains: ['number', 2], coordinatorContextK: ['number', 700], slots: ['object', null], remote: ['object', null], $schema: ['string', ''],
};
// The remote runner of this machine (scripts/corpus-sync.js): ssh as user@host with only this key and only this
// known_hosts file (both on this machine: absolute or ~); root - the runner's directory of donor and run copies, on the
// runner (absolute or ~/..., never the home or / itself: the wipe removes what lies under it). Left out - null, and no
// script contacts a runner.
// plugin - the directory of this plugin on the runner (scripts/guards-remote.js runs its guards-all.sh there; the
// runner's plugin must have the same version as this one). The remote full run also needs the project key remoteRun.
const REMOTE_SPEC = { host: ['string', undefined], user: ['string', undefined], key: ['string', undefined], knownHosts: ['string', undefined], root: ['string', undefined],
  plugin: ['string', '~/.claude/plugins/marketplaces/codis-agents'] };
const REMOTE_REQUIRED = ['host', 'user', 'key', 'knownHosts', 'root'];
// Values go into ssh and rsync arguments and into the -e string of rsync (single quotes there): no quote, no newline,
// and a host or user never starts with a dash (it would be read as an option).
function remoteErrors(r, errs) {
  for (const k of REMOTE_REQUIRED) if (r[k] === undefined) errs.push(`remote.${k}: required`);
  const bad = (v) => typeof v === 'string' && /['\n\0]/.test(v);
  // No ":": git and rsync take user@host:path apart at the first colon (an IPv6 address would need brackets there).
  if (typeof r.host === 'string' && !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(r.host)) errs.push(`remote.host: a host name or IPv4 address (letters, digits, . -, not starting with -, no ":"), not ${JSON.stringify(r.host)}`);
  if (typeof r.user === 'string' && !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(r.user)) errs.push(`remote.user: a user name (letters, digits, _ . -, not starting with -), not ${JSON.stringify(r.user)}`);
  for (const k of ['key', 'knownHosts']) {
    if (typeof r[k] === 'string' && (!absOrTilde(r[k]) || bad(r[k]))) errs.push(`remote.${k}: an absolute path or one starting with ~, without quotes, not ${JSON.stringify(r[k])}`);
  }
  // rsync and git hand these paths to the runner's shell: only characters no shell reads specially, and ~ only as the
  // leading ~/ (~name would be another user's home there, while the runner's scripts read it literally).
  const runnerDir = (v) => {
    const tilde = /^~\//.test(v);
    const norm = tilde ? path.posix.normalize(v.slice(2)) : path.posix.normalize(v);
    return (tilde || v.startsWith('/')) && /^[A-Za-z0-9._\/-]+$/.test(tilde ? v.slice(2) : v) && !v.split('/').includes('..') && norm !== '/' && norm !== '.' && norm !== '';
  };
  if (typeof r.root === 'string' && !runnerDir(r.root)) {
    errs.push(`remote.root: a directory on the runner, absolute or ~/..., of letters, digits and . _ - / only (~ only as the leading ~/), without .., not the home or / itself - not ${JSON.stringify(r.root)}`);
  }
  if (typeof r.plugin === 'string' && !runnerDir(r.plugin)) {
    errs.push(`remote.plugin: the plugin directory on the runner, absolute or ~/..., of letters, digits and . _ - / only, without .. - not ${JSON.stringify(r.plugin)}`);
  }
}
const MACHINE_SLOT_SPEC = Object.assign({}, SLOT_SPEC, { extraHeavy: ['any', null] });
delete MACHINE_SLOT_SPEC.kinds; // the kinds of work are the project's
const EXTRA_SPEC = { freePct: ['number', 50], swapGrowMB: ['number', 256], windowS: ['number', 300] };
// Machine keys a project config may still carry (until config.js migrate): project key -> machine key, and the
// conversion of the project's value into the machine's unit.
const MOVED = [
  ...['medium', 'heavy', 'total', 'lockDir', 'legacyLock', 'jobsAlone', 'jobsShared'].map((k) => [`slots.${k}`, `slots.${k}`, (v) => v]),
  ['preconditions.minFreeDiskGB', 'minFreeDiskGB', (v) => v],
  ['preconditions.minSwapGB', 'swapMinMB', (v) => v * 1024],
];
// Machine keys that never come from a project (decision Q4): no branch ever had them there.
const MACHINE_ONLY_TOP = ['swapMinMB', 'maxDockerChains', 'coordinatorContextK'];

const expand = (p) => (typeof p === 'string' && p ? p.replace(/^~(?=$|\/)/, os.homedir()).replace(/\$\{HOME\}|\$HOME\b/g, os.homedir()) : p);

function typeOk(type, v) {
  if (type === 'string' || type === 'path') return typeof v === 'string';
  if (type === 'number') return typeof v === 'number' && Number.isFinite(v);
  if (type === 'boolean') return typeof v === 'boolean';
  if (type === 'string[]') return Array.isArray(v) && v.every((x) => typeof x === 'string');
  if (type === 'number[]') return Array.isArray(v) && v.every((x) => typeof x === 'number' && Number.isFinite(x));
  if (type === 'object') return v !== null && typeof v === 'object' && !Array.isArray(v);
  if (type === 'any') return true;
  return false;
}

// Applies one spec level: unknown keys and wrong types are errors; defaults fill the gaps.
function level(spec, src, where, errors) {
  const out = {};
  for (const k of Object.keys(src || {})) if (!(k in spec)) errors.push(`${where}${k}: unknown key`);
  for (const [k, [type, def]] of Object.entries(spec)) {
    const v = src ? src[k] : undefined;
    if (v === undefined) { out[k] = type === 'path' ? expand(def) : def; continue; }
    if (!typeOk(type, v)) { errors.push(`${where}${k}: expected ${type}`); out[k] = def; continue; }
    out[k] = type === 'path' ? expand(v) : v;
  }
  return out;
}

// The globs zsh cannot compile as patterns, as slots.zsh uses them (${~g} under extendedglob): there "bad pattern"
// aborts heavy.sh with exit 1 - a false red - so check refuses them. Each glob in its own subshell (the error ends only
// that one). No zsh on the machine: nothing to refuse here, slots.zsh cannot run there either.
function badZshPatterns(globs) {
  const r = spawnSync('zsh', ['-f', '-c', 'setopt extendedglob; for g in "$@"; do ( [[ x == ${~g} ]]; print -r -- ok ) 2>/dev/null || print -r -- bad; done', 'zsh', ...globs], { encoding: 'utf8' });
  if (r.error) return [];
  const verdicts = r.stdout.split('\n');
  return globs.filter((g, i) => verdicts[i] !== 'ok');
}

// Where the machine file is: {path, explicit} (explicit - named by CODIS_AGENTS_MACHINE, so a missing file is an error).
function machinePath(env = process.env) {
  if (env.CODIS_AGENTS_MACHINE) return { path: path.resolve(expand(env.CODIS_AGENTS_MACHINE)), explicit: true };
  const x = env.XDG_CONFIG_HOME;
  const base = x && path.isAbsolute(x) ? x : path.join(env.HOME || os.homedir(), '.config');
  return { path: path.join(base, 'codis-agents', 'machine.json'), explicit: false };
}

const absOrTilde = (v) => typeof v === 'string' && (path.isAbsolute(v) || /^~(\/|$)/.test(v));
// Reads and validates the machine file. Never throws: {path, explicit, exists, missing (explicit and absent), source,
// errors and notes (each naming the file), values (the defaults where the file is absent or wrong)}.
function loadMachine(env = process.env) {
  const { path: p, explicit } = machinePath(env);
  const m = { path: p, explicit, exists: false, missing: false, source: MACHINE_DEFAULTS_NOTE, errors: [], notes: [], values: null };
  let raw = {};
  try {
    const text = fs.readFileSync(p, 'utf8');
    m.exists = true;
    try { raw = JSON.parse(text); } catch (e) { m.errors.push(`${p}: ${e.message}`); raw = {}; }
  } catch (e) {
    if (explicit) { m.missing = e.code === 'ENOENT' || e.code === 'ENOTDIR'; m.errors.push(`${p}: ${m.missing ? 'no such machine file (named by CODIS_AGENTS_MACHINE)' : e.message}`); }
    else if (e.code === 'ENOENT' || e.code === 'ENOTDIR') m.notes.push(`note: no machine file at ${p}: ${MACHINE_DEFAULTS_NOTE}`);
    else m.errors.push(`${p}: ${e.message}`);
  }
  return judgeMachine(m, raw);
}

// Validates the parsed machine file raw into m (a loadMachine() record): fills m.errors, m.notes, m.values, m.source.
function judgeMachine(m, raw) {
  const p = m.path;
  const errs = [];
  if (m.exists && !m.errors.length && !typeOk('object', raw)) { errs.push('expected a JSON object'); raw = {}; }
  const v = level(MACHINE_SPEC, raw, '', errs);
  // Paths are checked as written: relative to what is unknown for a file shared by every project.
  const rawSlots = typeOk('object', raw.slots) ? raw.slots : {};
  for (const k of ['lockDir', 'legacyLock']) {
    const w = rawSlots[k];
    if (w !== undefined && typeof w === 'string' && !absOrTilde(w) && !(k === 'legacyLock' && w === '')) errs.push(`slots.${k}: an absolute path or one starting with ~, not ${JSON.stringify(w)}`);
  }
  v.slots = level(MACHINE_SLOT_SPEC, v.slots, 'slots.', errs);
  if (v.remote !== null) {
    v.remote = level(REMOTE_SPEC, v.remote, 'remote.', errs);
    remoteErrors(v.remote, errs);
    for (const k of ['key', 'knownHosts']) if (typeof v.remote[k] === 'string') v.remote[k] = expand(v.remote[k]);
  }
  for (const k of ['medium', 'heavy', 'total', 'jobsAlone', 'jobsShared']) {
    if (typeof v.slots[k] === 'number' && !(Number.isInteger(v.slots[k]) && v.slots[k] >= 1)) errs.push(`slots.${k}: expected a positive integer`);
  }
  const x = v.slots.extraHeavy;
  if (x === undefined || x === null) v.slots.extraHeavy = null;
  else if (x === false) v.slots.extraHeavy = false;
  else if (typeOk('object', x)) {
    const e = v.slots.extraHeavy = level(EXTRA_SPEC, x, 'slots.extraHeavy.', errs);
    if (typeof e.freePct === 'number' && !(e.freePct >= 0 && e.freePct <= 100)) errs.push('slots.extraHeavy.freePct: expected a number 0-100');
    if (typeof e.swapGrowMB === 'number' && !(e.swapGrowMB >= 0)) errs.push('slots.extraHeavy.swapGrowMB: expected a number >= 0');
    if (typeof e.windowS === 'number' && !(e.windowS > 0)) errs.push('slots.extraHeavy.windowS: expected a number > 0');
  } else { errs.push('slots.extraHeavy: expected false or an object {freePct, swapGrowMB, windowS}'); v.slots.extraHeavy = null; }
  if (typeof v.swapMinMB === 'number' && !(Number.isInteger(v.swapMinMB) && v.swapMinMB >= 0)) errs.push('swapMinMB: expected an integer >= 0 (MB; 0 switches the swap check off)');
  if (typeof v.minFreeDiskGB === 'number' && !(v.minFreeDiskGB >= 0)) errs.push('minFreeDiskGB: expected a number >= 0 (GB; 0 switches the disk check off)');
  for (const k of ['maxDockerChains', 'coordinatorContextK']) {
    if (typeof v[k] === 'number' && !(Number.isInteger(v[k]) && v[k] >= 1)) errs.push(`${k}: expected a positive integer`);
  }
  if (m.exists && !m.errors.length) {
    if (v.configVersion === undefined) m.notes.push(`note: ${p}: no configVersion - read as version ${MACHINE_VERSION}`);
    else if (!(Number.isInteger(v.configVersion) && v.configVersion >= 1)) errs.push('configVersion: expected a positive integer');
    else if (v.configVersion > MACHINE_VERSION) errs.push(`configVersion ${v.configVersion} is newer than this plugin reads (${MACHINE_VERSION}) - update the plugin`);
  }
  for (const e of errs) m.errors.push(`${p}: ${e}`);
  // A wrong value falls back to its default, so a caller that ignores errors (the hooks) still gets a whole object.
  const D = level(MACHINE_SPEC, {}, '', []); D.slots = level(MACHINE_SLOT_SPEC, {}, '', []); D.slots.extraHeavy = null;
  if (m.errors.length) m.values = D;
  else { m.values = v; if (m.exists && v.source) m.source = v.source; }
  return m;
}

const getPath = (o, k) => k.split('.').reduce((a, x) => (a == null ? undefined : a[x]), o);
const sameValue = (k, a, b) => (/lockDir|legacyLock/.test(k) && a && b ? path.resolve(a) === path.resolve(b) : a === b);
const show = (v) => (typeof v === 'string' ? JSON.stringify(v) : String(v));

// The placeholders each guard command template is filled with, by the place that fills it (p-noghost, case
// 2026-10-30: the part here filled only {wt} and {onlyArgs} of a guardSubsetCommand with {jobs}, the project's runner
// took "--concurrency {jobs}" literally, ran 0 of 10 guards and exited 0):
//   guardCommand, remoteRun.command - guards-all.sh sub() (here; on the runner its guardCommand); {skipArgs} - one
//     --skip <guard> per guard excluded by guardNeeds in a guard run of a codex role, '' otherwise (guardCommand only:
//     under the channel the run is always local, and a selection leaves the excluded guards out of {onlyArgs});
//   guardCommandLegacy, remoteRun.commandLegacy - the same, a fixed worker count (no {limitFile});
//   guardSubsetCommand, remoteRun.subsetCommand - guards-all.sh --select / --guards: {onlyArgs}, then sub();
//   remoteRun.localCommand - the part here (scripts/guards-remote.js): {wt} and {onlyArgs} only;
//   guardRerun.command - one guard alone (scripts/guards-result.js): {wt} and {name}.
// A token is {identifier} not right after $ (zsh ${VAR} is a parameter; {a,b} and {1..3} are brace expansions, not
// identifiers). The template is checked, never the filled string: a worktree path or a guard name may hold braces.
const FILLS = {
  guardCommand: ['wt', 'jobs', 'limitFile', 'skipArgs'],
  guardCommandLegacy: ['wt', 'jobs', 'skipArgs'],
  guardSubsetCommand: ['wt', 'jobs', 'limitFile', 'onlyArgs'],
  'remoteRun.command': ['wt', 'jobs', 'limitFile'],
  'remoteRun.commandLegacy': ['wt', 'jobs'],
  'remoteRun.subsetCommand': ['wt', 'jobs', 'limitFile', 'onlyArgs'],
  'remoteRun.localCommand': ['wt', 'onlyArgs'],
  'guardRerun.command': ['wt', 'name'],
};
const KNOWN_PLACEHOLDERS = [...new Set(Object.values(FILLS).flat())];
const placeholdersOf = (s) => [...new Set([...String(s).matchAll(/(?<!\$)\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((m) => m[1]))];
const braces = (l) => l.map((k) => `{${k}}`).join(', ');
// The errors of a template against the placeholders its place fills ([] when it is fine). label names the key in the
// message (with its default, e.g. "remoteRun.localCommand (default guardSubsetCommand)").
function placeholderErrors(label, template, fills) {
  if (typeof template !== 'string') return [];
  const got = placeholdersOf(template), out = [];
  const unknown = got.filter((k) => !KNOWN_PLACEHOLDERS.includes(k)), other = got.filter((k) => KNOWN_PLACEHOLDERS.includes(k) && !fills.includes(k));
  if (other.length) out.push(`${label}: ${braces(other)} ${other.length > 1 ? 'are' : 'is'} not filled in here (only ${braces(fills)})`);
  for (const k of unknown) out.push(`${label}: unknown placeholder {${k}} (this command is filled with ${braces(fills)} only; a brace group of the shell takes a blank, e.g. awk '{ print }')`);
  return out;
}

// opts: machine (a loadMachine() result), env (to load it from; default process.env), file (the project config, for
// the messages). Returns {config, errors, warnings}.
function resolve(raw, opts = {}) {
  const errors = [], warnings = [];
  if (!typeOk('object', raw)) return { config: null, errors: ['config: expected a JSON object'], warnings };
  const m = opts.machine || loadMachine(opts.env || process.env);
  const here = opts.file ? `the project config ${opts.file}` : 'the project config';
  // Machine-only keys in the project: an error always (Q4), named as such rather than "unknown key".
  const proj = Object.assign({}, raw);
  for (const k of MACHINE_ONLY_TOP) if (k in proj) { errors.push(`${k}: a machine setting - set it in the machine file ${m.path}, not in ${here}`); delete proj[k]; }
  if (typeOk('object', proj.slots) && 'extraHeavy' in proj.slots) {
    errors.push(`slots.extraHeavy: a machine setting - set it in the machine file ${m.path}, not in ${here}`);
    proj.slots = Object.assign({}, proj.slots); delete proj.slots.extraHeavy;
  }
  const c = level(SPEC, proj, '', errors);
  for (const k of REQUIRED) if (!c[k]) errors.push(`${k}: required`);
  c.slots = level(SLOT_SPEC, c.slots, 'slots.', errors);
  const kinds = c.slots.kinds || {};
  for (const [k, v] of Object.entries(kinds)) {
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(k)) errors.push(`slots.kinds.${k}: a kind is a plain name (a-z, 0-9, _ and -)`);
    if (v !== 'medium' && v !== 'heavy') errors.push(`slots.kinds.${k}: expected "medium" or "heavy", not ${JSON.stringify(v)}`);
    // the kinds of a guard run of the heavy channel (scripts/heavy-service.js GUARD_KINDS): the adapter runs guards-all.sh,
    // which takes a heavy slot of its own, so they are never a class of the project
    if (k === 'full' || k === 'select') errors.push(`slots.kinds.${k}: a reserved kind of the heavy channel (a guard run of a codex role), not a kind of the project`);
  }
  for (const k of ['medium', 'heavy', 'total', 'jobsAlone', 'jobsShared']) {
    if (!(Number.isInteger(c.slots[k]) && c.slots[k] >= 1)) errors.push(`slots.${k}: expected a positive integer`);
  }
  c.worktreeSetup = level(WT_SPEC, c.worktreeSetup, 'worktreeSetup.', errors);
  c.gitHooks = level(HOOKS_SPEC, c.gitHooks, 'gitHooks.', errors);
  c.preconditions = level(PRE_SPEC, c.preconditions, 'preconditions.', errors);
  if (c.featureIELimit !== null && !(c.featureIELimit > 0)) errors.push('featureIELimit: expected a positive number (or leave it out for 3 x medianTaskIE)');
  for (const k of Object.keys(PRE_SPEC)) if (!(c.preconditions[k] >= 0)) errors.push(`preconditions.${k}: expected a number >= 0`);
  // The machine values, and the older machine keys the project still sets (validated above, in the project's unit).
  errors.push(...m.errors); warnings.push(...m.notes);
  const mv = m.values;
  const merged = { slots: Object.assign({}, mv.slots), swapMinMB: mv.swapMinMB, minFreeDiskGB: mv.minFreeDiskGB };
  const given = MOVED.filter(([pk]) => getPath(proj, pk) !== undefined);
  if (m.exists && !m.errors.length) {
    for (const [pk, mk, conv] of given) {
      const pv = conv(getPath(c, pk)), want = getPath(mv, mk);
      if (sameValue(mk, pv, want)) warnings.push(`warning: ${pk}: a machine setting - the machine file ${m.path} sets the same value (${mk === pk ? '' : mk + ' '}${show(want)}); remove it from ${here} (move it to the machine file)`);
      else {
        const said = pk === 'preconditions.minSwapGB' ? `${getPath(c, pk)} GB (${pv} MB), the machine file sets swapMinMB ${want}` : `${show(pv)}, the machine file sets ${show(want)}`;
        errors.push(`${pk}: the project sets ${said} - two values of a machine setting (two queues or two ceilings); remove it from ${here} or change the machine file ${m.path}`);
      }
    }
  } else {
    for (const [pk, mk, conv] of given) {
      const pv = conv(getPath(c, pk));
      if (mk.startsWith('slots.')) merged.slots[mk.slice(6)] = pv; else merged[mk] = pv;
    }
    if (given.length && !m.errors.length) warnings.push(`warning: machine settings in ${here} (${given.map(([pk]) => pk).join(', ')}) and no machine file at ${m.path}: the project's values apply - run config.js migrate to see the move, with --write to make it`);
  }
  c.slots = Object.assign(merged.slots, { kinds });
  c.preconditions = { minFreeDiskGB: merged.minFreeDiskGB, swapMinMB: merged.swapMinMB };
  c.maxDockerChains = mv.maxDockerChains;
  c.coordinatorContextK = mv.coordinatorContextK;
  c.machine = { path: m.path, exists: m.exists, source: m.source };
  c.remote = mv.remote || null;
  const placeholderChecks = [];   // [key, template, label?]: checked against FILLS[key] at the end
  if (c.remoteRun) {
    const x = c.remoteRun = level(REMOTE_RUN_SPEC, c.remoteRun, 'remoteRun.', errors);
    // a key given here is checked against its own place; a default only where its place fills less than its source's
    if (x.command) placeholderChecks.push(['remoteRun.command', x.command]); else x.command = c.guardCommand;
    if (x.commandLegacy) placeholderChecks.push(['remoteRun.commandLegacy', x.commandLegacy]); else x.commandLegacy = c.guardCommandLegacy;
    if (x.subsetCommand) placeholderChecks.push(['remoteRun.subsetCommand', x.subsetCommand]);
    if (x.command && !x.command.includes('{wt}')) errors.push('remoteRun.command: must contain {wt} (the worktree directory)');
    // the selection on the runner (guards-all.sh --select): without the key the selection runs in a heavy slot here
    if (x.subsetCommand) {
      for (const k of ['wt', 'onlyArgs']) if (!x.subsetCommand.includes(`{${k}}`)) errors.push(`remoteRun.subsetCommand: must contain {${k}}`);
      if (!c.guardSubsetCommand) errors.push('remoteRun.subsetCommand: needs guardSubsetCommand (no selection step without it)');
    }
    if (!Array.isArray(x.deps)) { errors.push('remoteRun.deps: expected an array of {files, install, link}'); x.deps = []; }
    x.deps = x.deps.map((d, i) => {
      const w = `remoteRun.deps[${i}].`;
      if (!typeOk('object', d)) { errors.push(`remoteRun.deps[${i}]: expected an object {files, install, link}`); return { files: [], install: '', link: {} }; }
      const e = level(DEP_SPEC, d, w, errors);
      for (const k of Object.keys(DEP_SPEC)) if (e[k] === undefined) errors.push(`${w}${k}: required`);
      const files = e.files || [];
      if (e.files && (!files.length || files.some((f) => !relPath(f)) || new Set(files.map((f) => path.posix.basename(f))).size !== files.length)) {
        errors.push(`${w}files: one or more files relative to the worktree (no .., no quote), with distinct base names - not ${JSON.stringify(files)}`);
      }
      if (typeof e.install === 'string' && !e.install.trim()) errors.push(`${w}install: required`);
      const link = e.link || {};
      if (e.link && (!Object.keys(link).length || Object.entries(link).some(([k, v]) => !relPath(k) || !relPath(v, true)))) {
        errors.push(`${w}link: {"<path in the worktree>": "<path in the cache directory, \"\" for itself>"}, relative paths without .. - not ${JSON.stringify(link)}`);
      }
      return { files, install: e.install || '', link };
    });
    if (x.localPattern) {
      try { if (new RegExp(x.localPattern + '|').exec('').length < 2) errors.push('remoteRun.localPattern: needs a capture group (the list of guards)'); }
      catch (e) { errors.push('remoteRun.localPattern: bad regular expression'); }
      if (x.localCommand) placeholderChecks.push(['remoteRun.localCommand', x.localCommand]);
      else if (c.guardSubsetCommand) { x.localCommand = c.guardSubsetCommand; placeholderChecks.push(['remoteRun.localCommand', x.localCommand, 'remoteRun.localCommand (default guardSubsetCommand)']); }
      if (!x.localCommand) errors.push('remoteRun.localPattern: needs remoteRun.localCommand or guardSubsetCommand (the command that runs those guards here)');
      else for (const k of ['wt', 'onlyArgs']) if (!x.localCommand.includes(`{${k}}`)) errors.push(`remoteRun.localCommand: must contain {${k}}`);
    }
  }
  if (c.guardAdaptiveProbe) {
    c.guardAdaptiveProbe = level(PROBE_SPEC, c.guardAdaptiveProbe, 'guardAdaptiveProbe.', errors);
    if (!c.guardAdaptiveProbe.file || !c.guardAdaptiveProbe.contains) errors.push('guardAdaptiveProbe: file and contains are required');
    if (!c.guardCommandLegacy) errors.push('guardAdaptiveProbe: needs guardCommandLegacy (the command for worktrees where the probe fails)');
  }
  if (c.guardRerun) {
    const g = c.guardRerun = level(RERUN_SPEC, c.guardRerun, 'guardRerun.', errors);
    if (!g.command) errors.push('guardRerun.command: required');
    else {
      for (const k of ['wt', 'name']) if (!g.command.includes(`{${k}}`)) errors.push(`guardRerun.command: must contain {${k}}`);
      placeholderChecks.push(['guardRerun.command', g.command]);
    }
    if (!g.newRedPattern) errors.push('guardRerun.newRedPattern: required');
    else {
      try { if (new RegExp(g.newRedPattern + '|').exec('').length < 2) errors.push('guardRerun.newRedPattern: needs a capture group (the guard name)'); }
      catch (e) { errors.push('guardRerun.newRedPattern: bad regular expression'); }
    }
    if (g.tallyPattern) { try { new RegExp(g.tallyPattern); } catch (e) { errors.push('guardRerun.tallyPattern: bad regular expression'); } }
    if (!(Number.isInteger(g.maxReruns) && g.maxReruns >= 1)) errors.push('guardRerun.maxReruns: expected a positive integer');
    // uncountedIsRed (F3): a single rerun that exits 0 is green alone only when its tally counts it; that needs the group
    if (g.uncountedIsRed) {
      let group = false; // null: a bad regexp, named above
      try { group = !!g.tallyPattern && new RegExp(g.tallyPattern + '|').exec('').length > 1; } catch { group = null; }
      if (group === false) errors.push('guardRerun.uncountedIsRed: needs guardRerun.tallyPattern with a capture group (the count of the single rerun: group 1 = the selected guards it accounted for, e.g. "^TOTAL: .* (\\d+) total$")');
    }
  }
  // selected N - accounted for N (p-noghost, coordinator's decision 1 of 2026-10-31): a run given guards by --only (a
  // selection, the attribution of a train, the part here) is counted by group 1 of guardRerun.tallyPattern, so with
  // guardSubsetCommand or remoteRun.localPattern the key and its group are required - never a silent pass without it
  const counted = c.guardSubsetCommand ? 'guardSubsetCommand' : c.remoteRun && c.remoteRun.localPattern ? 'remoteRun.localPattern' : '';
  if (counted) {
    const tp = c.guardRerun && c.guardRerun.tallyPattern;
    let group = false; // null: a bad regexp, which is named above (review a, round 1: no second error for it)
    try { group = !!tp && new RegExp(tp + '|').exec('').length > 1; } catch { group = null; }
    const why = `with ${counted} a run given guards by --only is counted by it: group 1 = the number of selected guards the run accounted for (ran, or skipped by a flag), e.g. "^TOTAL: .* (\\d+) total$"`;
    if (!tp) errors.push(`guardRerun.tallyPattern: required ${why}`);
    else if (group === false) errors.push(`guardRerun.tallyPattern: needs a capture group ${why}`);
  }
  if (c.guardBaseline) {
    if (!c.guardRerun) errors.push('guardBaseline: needs guardRerun (the names of the reds come from the log by guardRerun.newRedPattern)');
    if (path.isAbsolute(c.guardBaseline) || /^~/.test(c.guardBaseline)) errors.push(`guardBaseline: a path relative to the worktree (the file is committed with the project), not ${c.guardBaseline}`);
  }
  if (c.guardExclusive) {
    const x = c.guardExclusive = level(EXCL_SPEC, c.guardExclusive, 'guardExclusive.', errors);
    if (x.glob === undefined) errors.push('guardExclusive.glob: required');
    else if (!x.glob.length) errors.push('guardExclusive.glob: expected at least one glob');
    // matched against the file name of a command argument (slots.zsh): a path segment can never match
    else if (x.glob.some((g) => !g || /[/\n]/.test(g))) {
      for (const g of x.glob) if (!g || /[/\n]/.test(g)) errors.push(`guardExclusive.glob: a glob of the file name, without "/": ${JSON.stringify(g)}`);
    } else for (const g of badZshPatterns(x.glob)) errors.push(`guardExclusive.glob: not a valid zsh pattern (slots.zsh matches it with extendedglob): ${JSON.stringify(g)}`);
    if (x.marker === undefined) errors.push('guardExclusive.marker: required');
    else if (!x.marker || /\s/.test(x.marker)) errors.push(`guardExclusive.marker: the line-comment marker, not empty and without blanks: ${JSON.stringify(x.marker)}`);
  } else c.guardExclusive = { glob: [...EXCL_DEFAULT.glob], marker: EXCL_DEFAULT.marker };
  if (c.guardNeeds) {
    const x = c.guardNeeds = level(NEEDS_SPEC, c.guardNeeds, 'guardNeeds.', errors);
    // the glob is that of guardFiles (scripts/stand.js matches: without "/" the file name at any depth, with "/" the path)
    if (x.glob === undefined) x.glob = c.guardFiles.slice();
    else if (!x.glob.length || x.glob.some((g) => !g || /\n/.test(g))) errors.push('guardNeeds.glob: expected at least one non-empty glob');
    const ms = x.marker === undefined ? null : [].concat(x.marker);
    if (!ms) errors.push('guardNeeds.marker: required');
    else if (!ms.length || ms.some((m) => typeof m !== 'string' || !m || /\s/.test(m))) errors.push(`guardNeeds.marker: a line-comment marker or a list of them, each not empty and without blanks: ${JSON.stringify(x.marker)}`);
    for (const k of ['guardCommand', 'guardCommandLegacy']) if (c[k] && !c[k].includes('{skipArgs}')) errors.push(`guardNeeds needs {skipArgs} in ${k}: the runner gets --skip <guard> for each guard a codex role cannot run (README, guardNeeds)`);
  }
  if (c.standingPush) {
    c.standingPush = level(STANDING_SPEC, c.standingPush, 'standingPush.', errors);
    if (!c.standingPush.branches.length || !c.standingPush.check.trim()) errors.push('standingPush: branches and check are required');
  }
  if (c.stand) {
    c.stand = level(STAND_SPEC, c.stand, 'stand.', errors);
    const s = c.stand;
    for (const k of STAND_REQUIRED) if (!(typeof s[k] === 'string' && s[k].trim())) errors.push(`stand.${k}: required`);
    // Docker Compose project names: lowercase letters, digits, dashes and underscores, starting with a letter or digit.
    if (s.project && !/^[a-z0-9][a-z0-9_-]*$/.test(s.project)) errors.push(`stand.project: not a compose project name (lowercase letters, digits, - and _): ${s.project}`);
    if (s.project && s.project === c.ownerStackReadOnly) errors.push(`stand.project: ${s.project} is the owner's stack (ownerStackReadOnly); the stand is reset and redeployed by roles`);
    if (s.codis) {
      s.codis = level(CODIS_STAND_SPEC, s.codis, 'stand.codis.', errors);
      for (const k of ['script', 'stateHome', 'docker']) {
        if (!path.isAbsolute(s.codis[k])) errors.push(`stand.codis.${k}: expected an absolute path`);
      }
      if (s.codis.dockerSocket && (!path.isAbsolute(s.codis.dockerSocket) || /[\x00-\x1f?#]/.test(s.codis.dockerSocket)))
        errors.push('stand.codis.dockerSocket: expected an absolute local Unix socket path');
      if (!s.codis.address) errors.push('stand.codis.address: required');
      if (!c.ownerStackReadOnly) errors.push('stand.codis requires ownerStackReadOnly');
    }
    if (s.deploy && !s.deploy.includes('{wt}')) errors.push('stand.deploy: must contain {wt} (the worktree to deploy)');
    if (!s.ports.every((p) => Number.isInteger(p) && p >= 1 && p <= 65535)) errors.push('stand.ports: expected port numbers 1-65535');
    if (s.memLimitMB !== null && !(s.memLimitMB > 0)) errors.push('stand.memLimitMB: expected a positive number (or leave it out)');
    if (s.cwd) {
      let st = null;
      try { st = fs.statSync(s.cwd); } catch { /* reported below */ }
      if (!path.isAbsolute(s.cwd)) errors.push(`stand.cwd: an absolute path or one starting with ~, not ${s.cwd}`);
      else if (!st) errors.push(`stand.cwd: the directory ${s.cwd} does not exist`);
      else if (!st.isDirectory()) errors.push(`stand.cwd: ${s.cwd} is not a directory`);
    }
  }
  const notes = c.roleNotes || {};
  for (const [k, v] of Object.entries(notes)) {
    if (!ROLES.includes(k)) errors.push(`roleNotes.${k}: unknown role (one of ${ROLES.join(', ')})`);
    else if (typeof v !== 'string') errors.push(`roleNotes.${k}: expected string`);
  }
  c.roleNotes = notes;
  const aliasErr = (where, v) => `${where}: ${JSON.stringify(v)} is not a model alias (one of ${MODEL_ALIASES.join(', ')})`;
  if (c.roleModel && !MODEL_ALIASES.includes(c.roleModel)) errors.push(aliasErr('roleModel', c.roleModel));
  const models = c.roleModels || {};
  for (const [k, v] of Object.entries(models)) {
    if (!MODEL_ROLES.includes(k)) errors.push(`roleModels.${k}: unknown role (one of ${MODEL_ROLES.join(', ')})`);
    else if (!MODEL_ALIASES.includes(v)) errors.push(aliasErr(`roleModels.${k}`, v));
  }
  c.roleModels = models;
  for (const [k, list] of [['testerWritable', c.testerWritable || []]]) {
    for (const re of list) { try { new RegExp(re); } catch (e) { errors.push(`${k}: bad regular expression ${re}`); } }
  }
  if (c.commitAuthor) {
    c.commitAuthor = level(AUTHOR_SPEC, c.commitAuthor, 'commitAuthor.', errors);
    // git refuses an identity with an angle bracket or a line break, and the commit-tree of the channel would fail late
    for (const k of Object.keys(AUTHOR_SPEC)) if (!c.commitAuthor[k].trim() || /[<>\n\0]/.test(c.commitAuthor[k])) errors.push(`commitAuthor.${k}: expected a non-empty string without <, > or a line break`);
  }
  for (const g of c.mergeOnlyFiles || []) if (!g || /\n/.test(g)) errors.push(`mergeOnlyFiles: an empty or multi-line glob: ${JSON.stringify(g)}`);
  try { new RegExp(c.protectedTagPattern); } catch (e) { errors.push('protectedTagPattern: bad regular expression'); }
  for (const k of ['guardCommand', 'guardCommandLegacy']) {
    if (c[k] && !c[k].includes('{wt}')) errors.push(`${k}: must contain {wt} (the worktree directory)`);
    // {jobs} is optional: a runner that sets its own workers is counted as the whole budget (scripts/guards-all.sh).
  }
  if (c.guardSubsetCommand && !c.guardSubsetCommand.includes('{onlyArgs}')) errors.push('guardSubsetCommand: must contain {onlyArgs} (one --only <guard> per selected guard)');
  // A subset command that drops both {jobs} and {limitFile} while its full command has either is counted as the whole budget (scripts/guards-all.sh):
  // its selections go one at a time. A note, not an error - an error refuses every slot of the project (slots.zsh).
  const wholeNote = (k, sub, fk, full) => {
    const fullHas = full ? ['jobs', 'limitFile'].filter((p) => full.includes(`{${p}}`)) : [];
    if (sub && fullHas.length && !sub.includes('{jobs}') && !sub.includes('{limitFile}')) warnings.push(`note: ${k} has no {jobs} (and no {limitFile}) while ${fk} has ${braces(fullHas)}: a selection is counted as the whole worker budget (slots.jobsAlone) and starts only when no other heavy job runs, so selections go one at a time; give it {jobs} and {limitFile} as ${fk} has`);
  };
  wholeNote('guardSubsetCommand', c.guardSubsetCommand, 'guardCommand', c.guardCommand);
  if (c.remoteRun) wholeNote('remoteRun.subsetCommand', c.remoteRun.subsetCommand, 'remoteRun.command', c.remoteRun.command);
  if (!c.guardFiles.length) errors.push('guardFiles: expected at least one glob');
  // every place knows what it fills: a placeholder it leaves in the command, or an unknown one, is an error
  const top = ['guardCommand', 'guardCommandLegacy', 'guardSubsetCommand'].filter((k) => c[k]).map((k) => [k, c[k]]);
  for (const [k, t, label] of top.concat(placeholderChecks)) errors.push(...placeholderErrors(label || k, t, FILLS[k]));
  return { config: c, errors, warnings, machineMissing: m.missing };
}

// The default branch of a git repository is where refs/remotes/origin/HEAD points: git clone sets it, git remote
// set-head origin --auto sets it again (git-clone(1), git-remote(1)). Only the remote "origin" is read - the name git
// clone gives; a project with another remote sets defaultBranch. No list of usual names: not derivable stays unknown.
function originHead(dir) {
  const r = TG.run(['-C', dir, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { encoding: 'utf8' });
  const s = r.status === 0 ? r.stdout.trim() : '';
  return s.startsWith('origin/') && s.length > 7 ? s.slice(7) : null;
}

// Fills defaultBranch, protectedBranches and defaultBranchUnknown (the reason with the fix, '' when known) of a
// resolved config from its explicit keys, else from the git repository dir.
function branches(c, dir) {
  // pre-push reads only explicit keys: the derived origin/HEAD is local and any wrapper can move it (pushBranches).
  c.branchesFromConfig = !!(c.defaultBranch || c.protectedBranches);
  const def = c.defaultBranch || (dir ? originHead(dir) : null);
  const why = def ? '' : `the default branch is unknown: no defaultBranch in the config and refs/remotes/origin/HEAD is not set in ${dir || '(no repository)'} - set defaultBranch (or protectedBranches) in the config, or let the owner run git remote set-head origin --auto (the session hook refuses it to agents)`;
  const prot = c.protectedBranches || (def ? [def] : null);
  return Object.assign(c, { defaultBranch: def || null, protectedBranches: prot, defaultBranchUnknown: why });
}

// The default branch of the remote a push goes to, as the remote itself names it: `git ls-remote --symref -- <url>
// HEAD` answers `ref: refs/heads/<name>\tHEAD` (git-ls-remote(1)); `--` keeps a URL that starts with a dash from
// being read as an option. Returns { branch } or { why } - unreachable, timed out, or no HEAD named (an empty
// repository). stdin is closed: the hook's own input is the ref list, never an answer for git; the timeout bounds a
// remote that does not answer. ls-remote is a fetch and follows url.<base>.insteadOf, while a push follows
// pushInsteadOf first (git-config(1) url.<base>.pushInsteadOf), so the URL git passes the hook (already rewritten for
// the push) may be rewritten again for the query, to another repository: `git ls-remote --get-url -- <url>` prints
// the address the query would go to (git-ls-remote(1)), and when it differs the answer would not be the pushed
// remote's - refused with the reason, not followed. A URL that is also the name of a configured remote (any key
// remote.<url>.*, from every config scope including git -c) makes ls-remote take that remote's settings - uploadpack,
// vcs - even without its url key, while --get-url prints the same URL (experiment, git 2.50); a push to the URL does
// not, so that is refused with the reason too. The name check runs before --get-url, and an empty URL is refused
// before both: git 2.43 fails --get-url for a remote with vcs and no url, and exits 0 with an empty answer for an
// empty URL, where git 2.50 does neither - the reason must not depend on the version. A failed query is reported by its first `fatal:` line (the last line
// is git's generic advice).
// A URL as the reasons print it: without the userinfo (user:password@), as git shows a URL in its own messages
// (transport_anonymize_url in git's transport.c): for <scheme>://<userinfo>@<host>/..., everything between :// and
// the last @ before the first / after it (an @ in the path is no userinfo); for the scp-like form <user>@<host>:<path>
// (not a local path: a colon before any slash), everything up to the @. git passes the hook the URL as written,
// credentials included, and the reasons go to stderr, transcripts and logs.
function anonUrl(url) {
  const s = /^[A-Za-z0-9+.-]+:\/\//.exec(url);
  if (s) {
    const rest = url.slice(s[0].length), slash = rest.indexOf('/');
    const at = (slash < 0 ? rest : rest.slice(0, slash)).lastIndexOf('@');
    return at < 0 ? url : s[0] + rest.slice(at + 1);
  }
  const colon = url.indexOf(':'), slash = url.indexOf('/'), at = url.indexOf('@');
  if (colon < 0 || (slash >= 0 && slash < colon) || at < 0 || url.indexOf(':', at) < 0) return url;
  return url.slice(at + 1);
}

function remoteHead(url, cwd, timeoutMs = 60000) {
  const opts = { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs };
  const errOf = (r) => {
    if (r.error) return r.error.message;
    const lines = (r.stderr || '').trim().split('\n');
    return lines.find((l) => l.startsWith('fatal:')) || lines.pop() || 'exit ' + r.status;
  };
  if (!url) return { why: 'the push URL is empty, so there is no remote to ask' };
  const shown = anonUrl(url);
  const l = spawnSync('git', ['config', '--name-only', '--list', '-z'], opts);
  if (l.error || l.status !== 0) return { why: `git config --list failed (${errOf(l)})` };
  const named = l.stdout.split('\0').find((k) => k.toLowerCase().startsWith('remote.') && k.slice(7, k.lastIndexOf('.')) === url);
  if (named) return { why: `${shown} is also the name of a configured remote (remote.${shown}${named.slice(7 + url.length)}): git ls-remote would take that remote's settings, so the answer may not come from the repository the push goes to - remove remote.${shown}.* or set defaultBranch (or protectedBranches)` };
  const g = spawnSync('git', ['ls-remote', '--get-url', '--', url], opts);
  if (g.error || g.status !== 0) return { why: `git ls-remote --get-url -- ${shown} failed (${errOf(g)})` };
  const target = g.stdout.trim();
  if (target !== url) return { why: `the git config rewrites ${shown} for a fetch to ${anonUrl(target)} (url.<base>.insteadOf), so the remote's answer would not come from the repository the push goes to - remove the rewrite or set defaultBranch (or protectedBranches)` };
  const r = spawnSync('git', ['ls-remote', '--symref', '--', url, 'HEAD'], opts);
  if (r.error || r.status !== 0) return { why: `git ls-remote --symref -- ${shown} HEAD failed (${errOf(r)})` };
  const m = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(r.stdout);
  return m ? { branch: m[1] } : { why: `git ls-remote --symref -- ${shown} HEAD names no branch (an empty repository?)` };
}

// The protected branches for a push to url (pre-push): the explicit keys of the config, else [the remote's default
// branch]; never the local refs/remotes/origin/HEAD. { protectedBranches, why } - null and the reason when unknown,
// and the hook then refuses every branch push (closed, not open; owner 2026-10-21: without the network - refusal).
function pushBranches(c, url, cwd) {
  if (c.branchesFromConfig) return { protectedBranches: c.protectedBranches, why: '' };
  const h = remoteHead(url, cwd);
  if (h.branch) return { protectedBranches: [h.branch], why: '' };
  return { protectedBranches: null, why: `the default branch is unknown: no defaultBranch or protectedBranches in the config and the remote does not name it - ${h.why}; set defaultBranch (or protectedBranches) in the config to push without the remote's answer` };
}

// The repository the branches are derived from: opts.branchDir (the hooks pass the repository that pushes), else
// repoDir - a relative repoDir is relative to the project root, the parent of .claude/.
function branchDirOf(c, file, opts) {
  if (opts && opts.branchDir) return opts.branchDir;
  if (!c.repoDir) return null;
  const base = path.basename(path.dirname(file)) === '.claude' ? path.dirname(path.dirname(file)) : process.cwd();
  return path.resolve(base, c.repoDir);
}

function gitMainRoot(dir) {
  const r = TG.run(['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  const common = r.stdout.trim();
  return path.basename(common) === '.git' ? path.dirname(common) : null;
}

function find(cwd = process.cwd(), env = process.env) {
  if (env.CODIS_AGENTS_CONFIG) return path.resolve(env.CODIS_AGENTS_CONFIG);
  if (env.CLAUDE_PROJECT_DIR) {
    const f = path.join(env.CLAUDE_PROJECT_DIR, FILE);
    if (fs.existsSync(f)) return f;
  }
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    const f = path.join(d, FILE);
    if (fs.existsSync(f)) return f;
    if (path.dirname(d) === d) break;
  }
  const main = gitMainRoot(cwd);
  if (main && fs.existsSync(path.join(main, FILE))) return path.join(main, FILE);
  return null;
}

// config.js migrate (ENV-6d): moves the older machine keys of a project config (MOVED) into the machine file. Without
// write it only shows the machine file it would write; with write it writes it (creating it and its directory, or
// adding to the existing one, whose own keys stay). It never edits the project config: it names the keys to remove
// there. Refused, with nothing written, where config.js check would see two values of a machine setting - the machine
// file sets another value, or sets none and its default differs (writing it would change that value for every other
// project on the machine) - and for a value a machine file cannot take. Returns {status, out, err} (lines).
function migrate(file, opts = {}) {
  const out = [], err = [];
  const refuse = (lines) => ({ status: 1, out: [], err: lines.concat([`nothing written; the project config ${file} is not changed`]) });
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return refuse([`${file}: ${e.message}`]); }
  if (!typeOk('object', raw)) return refuse([`${file}: expected a JSON object`]);
  const given = MOVED.filter(([pk]) => getPath(raw, pk) !== undefined);
  if (!given.length) { out.push(`no machine settings in the project config ${file}: nothing to move`); return { status: 0, out, err }; }
  const m = loadMachine(opts.env || process.env);
  const p = m.path;
  if (m.errors.length && !m.missing) return refuse(m.errors.concat([`fix the machine file ${p} first`]));
  const exists = m.exists;
  // The project's values in the machine's units, as a machine file of their own: validated as one.
  const setIn = (o, mk, v) => { if (mk.startsWith('slots.')) (o.slots = o.slots || {})[mk.slice(6)] = v; else o[mk] = v; };
  const fromProject = {};
  const problems = [];
  for (const [pk, mk, conv] of given) {
    const v = getPath(raw, pk), mv = conv(v);
    if (pk === 'preconditions.minSwapGB' && typeof v === 'number' && !Number.isInteger(mv)) problems.push(`${pk}: ${v} GB is ${mv} MB, not a whole number - set swapMinMB in the machine file ${p} by hand`);
    setIn(fromProject, mk, mv);
  }
  const probe = judgeMachine({ path: 'the project config', explicit: false, exists: true, missing: false, source: '', errors: [], notes: [], values: null }, fromProject);
  problems.push(...probe.errors.map((e) => `${e} - a machine file cannot take it`));
  if (problems.length) return refuse(problems);
  // Against the machine file: two values refuse; an equal value it already sets needs nothing; an equal default is added.
  let target = {};
  if (exists) { try { target = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return refuse([`${p}: ${e.message}`]); } }
  const added = [], two = [];
  for (const [pk, mk] of given) {
    const pv = getPath(fromProject, mk), want = getPath(m.values, mk);
    if (!exists) { added.push(pk); continue; }
    if (!sameValue(mk, typeof pv === 'string' ? expand(pv) : pv, want)) {
      two.push(`${pk}: the project sets ${show(pv)}${mk === pk ? '' : ` (${mk})`}, the machine file ${p} ${getPath(target, mk) === undefined ? `sets none (its default ${show(want)})` : `sets ${show(want)}`} - two values of a machine setting; change the machine file by hand if this machine should take the project's value, or remove it from the project config`);
    } else if (getPath(target, mk) === undefined) added.push(pk);
  }
  if (two.length) return refuse(two);
  const result = exists ? JSON.parse(JSON.stringify(target)) : { configVersion: MACHINE_VERSION, source: `moved by config.js migrate from the project config ${file}` };
  for (const pk of added) { const [, mk] = MOVED.find(([k]) => k === pk); setIn(result, mk, getPath(fromProject, mk)); }
  const text = JSON.stringify(result, null, 2) + '\n';
  const removeLine = `then remove from the project config ${file} (config.js migrate never edits it): ${given.map(([pk]) => pk).join(', ')}`;
  if (!added.length) out.push(`the machine file ${p} already sets every one of these values: nothing to write`);
  else if (!opts.write) out.push(`the machine file ${p} would be (config.js migrate --write writes it):`, text.trimEnd());
  else {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, p);
    out.push(`${exists ? 'added to' : 'wrote'} the machine file ${p}: ${added.join(', ')}`);
  }
  out.push(removeLine);
  return { status: 0, out, err };
}

function load(file, opts = {}) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { config: null, errors: [`${file}: ${e.message}`], warnings: [] }; }
  const r = resolve(raw, { env: opts.env, machine: opts.machine, file: path.resolve(file) });
  if (r.config) {
    Object.assign(r.config, { configPath: path.resolve(file), pluginRoot: PLUGIN_ROOT, scriptsDir: path.join(PLUGIN_ROOT, 'scripts') });
    branches(r.config, branchDirOf(r.config, path.resolve(file), opts));
  }
  return r;
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// The slot lines; c is a resolved project config (swap threshold in preconditions.swapMinMB), or the values of the
// machine file alone with {machine: {path, exists}} (config.js shell with no project; swapMinMB on the top level).
// SLOT_SWAP_MIN_MB is the machine file's swapMinMB, the floor env-check reads too, so the slots and the preconditions
// judge swap by one number; a value in the environment still wins (`:=`). _SLOT_SWAP_FROM names where the threshold
// came from for the refusal of slots.zsh; it is set only when the environment gives no threshold.
function shellLines(c) {
  const v = {
    SLOTS_DIR: c.slots.lockDir, SLOT_LEGACY_LOCK: c.slots.legacyLock, SLOT_MEDIUM_N: c.slots.medium, SLOT_HEAVY_N: c.slots.heavy,
    SLOT_TOTAL_MAX: c.slots.total, GUARDS_JOBS_ALONE: c.slots.jobsAlone, GUARDS_JOBS_SHARED: c.slots.jobsShared,
    SLOT_SWAP_MIN_MB: c.preconditions ? c.preconditions.swapMinMB : c.swapMinMB,
  };
  const mf = c.machine || {};
  const from = mf.exists ? `swapMinMB in the machine file ${mf.path}`
    : `the default${c.configPath ? `, or preconditions.minSwapGB of the project config ${c.configPath}` : ''}; no machine file at ${mf.path}`;
  if (c.guardExclusive) Object.assign(v, {
    GUARDS_EXCL_GLOB: c.guardExclusive.glob.join('\n'), GUARDS_EXCL_MARKER: c.guardExclusive.marker,
    CODIS_REPO_DIR: c.repoDir, CODIS_WORKTREE_ROOT: c.worktreeRoot, CODIS_SHARED_DIR: c.sharedDir,
  });
  // An empty value still has to win over the built-in default, hence `=` for empties instead of `:=`.
  return [`[[ -n \${SLOT_SWAP_MIN_MB-} ]] || _SLOT_SWAP_FROM=${q(from)}`]
    .concat(Object.entries(v).map(([k, x]) => (x === '' ? `[[ -v ${k} ]] || ${k}=''` : `: \${${k}:=${q(x)}}`))).join('\n');
}

module.exports = { find, load, resolve, placeholderErrors, FILLS, migrate, branches, anonUrl, remoteHead, pushBranches, shellLines, machinePath, loadMachine, MACHINE_SPEC, MACHINE_SLOT_SPEC, REMOTE_SPEC, REMOTE_RUN_SPEC, DEP_SPEC, EXTRA_SPEC, MACHINE_VERSION, SPEC, SLOT_SPEC, RERUN_SPEC, EXCL_SPEC, EXCL_DEFAULT, STAND_SPEC, STAND_REQUIRED, WT_SPEC, PROBE_SPEC, HOOKS_SPEC, STANDING_SPEC, PRE_SPEC, ROLES, MODEL_ALIASES, MODEL_ROLES, expand };

if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'migrate' && rest.some((a) => a.startsWith('--') && a !== '--write')) { console.error('usage: config.js migrate [file] [--write]'); process.exit(64); }
  if (cmd === 'smoke') process.exit(require('./config-smoke').smoke(rest));
  if (cmd === 'path' && rest[0] === '--from') {
    if (!rest[1]) { console.error('usage: config.js path --from <dir>'); process.exit(64); }
    const env = Object.assign({}, process.env); delete env.CLAUDE_PROJECT_DIR;
    const f = find(rest[1], env);
    if (!f) process.exit(1);
    console.log(f); process.exit(0);
  }
  const fileArg = cmd === 'get' ? rest[1] : cmd === 'migrate' ? rest.find((a) => a !== '--write') : rest[0];
  const file = fileArg ? path.resolve(fileArg) : find();
  if (!file && cmd === 'shell') {
    // A job outside any project (a scratchpad) still queues in the machine's slots.
    const m = loadMachine();
    if (m.errors.length) { for (const e of m.errors) console.error('codis-agents config: ' + e); process.exit(m.missing ? 78 : 1); }
    console.log(shellLines(Object.assign({}, m.values, { machine: { path: m.path, exists: m.exists } })));
    process.exit(0);
  }
  if (!file) { console.error(`codis-agents: no ${FILE} found (set CODIS_AGENTS_CONFIG or create it in the project root)`); process.exit(1); }
  if (cmd === 'path') { console.log(file); process.exit(0); }
  if (cmd === 'migrate') {
    const r = migrate(file, { write: rest.includes('--write') });
    for (const l of r.out) console.log(l);
    for (const l of r.err) console.error('codis-agents config: ' + l);
    process.exit(r.status);
  }
  const { config, errors, warnings, machineMissing } = load(file);
  if (cmd === 'check') {
    for (const e of errors) console.error('codis-agents config: ' + e);
    for (const w of warnings || []) console.error('codis-agents config: ' + w);
    // Not an error: the slots and the rest work; the hooks refuse every branch push and wt-setup.sh needs a base.
    if (config && !config.protectedBranches) console.error(`codis-agents config: note: ${config.defaultBranchUnknown}; until then the hooks refuse every branch push`);
    if (!errors.length) console.log(`ok ${file}`);
    process.exit(errors.length ? 1 : 0);
  }
  // CODIS_AGENTS_MACHINE names a file that is not there: a configuration error of the caller (78), not a bad value.
  if (errors.length) { for (const e of errors) console.error('codis-agents config: ' + e); process.exit(machineMissing ? 78 : 1); }
  if (cmd === 'json') console.log(JSON.stringify(config, null, 2));
  else if (cmd === 'shell') console.log(shellLines(config));
  else if (cmd === 'default-branch') {
    console.log(config.defaultBranch || config.defaultBranchUnknown);
    process.exit(config.defaultBranch ? 0 : 78);
  }
  else if (cmd === 'get') {
    const v = rest[0].split('.').reduce((o, k) => (o == null ? undefined : o[k]), config);
    if (v === undefined) process.exit(1);
    console.log(typeof v === 'object' ? JSON.stringify(v) : String(v));
  } else { console.error('usage: config.js path [--from <dir>]|check|json|shell|get <key>|default-branch|migrate [--write]'); process.exit(64); }
}

// For hooks: the project config when there is one (even with validation errors, defaults fill the gaps), else the
// defaults alone; the branches are derived from the repository at cwd (the one the hook runs for). Never throws.
module.exports.loadOrDefaults = function loadOrDefaults(cwd, env) {
  let f = null;
  try { f = find(cwd, env); } catch { /* not a git repo */ }
  if (f) { const r = load(f, { branchDir: cwd, env }); if (r.config) return r.config; }
  const errors = [];
  return branches(Object.assign(level(SPEC, {}, '', errors), {
    slots: level(SLOT_SPEC, {}, '', errors), worktreeSetup: level(WT_SPEC, {}, '', errors),
    gitHooks: level(HOOKS_SPEC, {}, '', errors), preconditions: level(PRE_SPEC, {}, '', errors), roleNotes: {}, roleModels: {}, configPath: null,
  }), cwd);
};
