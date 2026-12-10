#!/usr/bin/env node
'use strict';
// The project side of the shared stand (scripts/stand.sh holds the ticket): reads the section "stand" of the project
// config, fills the placeholders of its commands and tells whether a task's commits touch the stand's image files.
// The plugin knows nothing about what the commands do; they are the project's.
//
// usage: stand.js check                     -> exit 0 when the config validates and has a stand section, else the
//                                              error text on stderr and exit 78
//        stand.js cmd <up|deploy|reset|status|down> [--wt <dir>]
//                                           -> the command with {project} {port} {ports} {repo} {wt} filled in
//                                              (each value shell-quoted); deploy needs --wt
//        stand.js freshness [--target <ref-or-sha> | --wt <dir>] [--gate]
//                                           -> read-only snapshot; gate exits 69 on stale/unknown/down
//        stand.js get <key>                 -> one value of the section (arrays space-separated); get cwd gives
//                                              stand.cwd, or repoDir when it is not set
//        stand.js image-diff --base <ref> [--wt <dir>]
//                                           -> files changed by the commits of the worktree since <ref>
//                                              (git diff --no-renames <ref>...HEAD: committed work only) that match
//                                              stand.imageFiles; exit 0 none (the stand fits), 1 some (the task builds
//                                              its own stack), 2 the diff could not be taken
// A glob of imageFiles without "/" matches the file name at any depth; with "/" it matches the path from the
// repository root; * and ? stay within one path segment, ** crosses segments.
const path = require('path');
const { spawnSync } = require('child_process');
const TG = require('./trusted-git');
const cfg = require('./config');
const { inspectBase, dockerEnvironment } = require('./stand-codis');

const CMDS = ['up', 'deploy', 'reset', 'status', 'down'];
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function loadStand(env = process.env) {
  const f = cfg.find(process.cwd(), env);
  if (!f) return { error: 'no project config (.claude/codis-agents.json) found' };
  const { config, errors } = cfg.load(f);
  if (errors.length) return { error: `the project config ${f} does not validate:\n` + errors.map((e) => 'codis-agents config: ' + e).join('\n') };
  if (!config.stand) return { error: `no stand section in the project config ${f}: the project has no shared stand` };
  return { config, stand: config.stand };
}

function fill(cmd, config, wt) {
  const s = config.stand;
  const v = { project: s.project, port: s.ports.length ? String(s.ports[0]) : '', ports: s.ports.join(' '), repo: config.repoDir, wt };
  return cmd.replace(/\{(project|port|ports|repo|wt)\}/g, (m, k) => (k === 'ports' ? s.ports.map(String).map(q).join(' ') : v[k] === undefined ? m : q(v[k])));
}

// Glob -> RegExp by the rule above.
function globRe(g, literalPaths = false) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') { re += '.*'; i++; if (g[i + 1] === '/') { re = re.slice(0, -2) + '(?:.*/)?'; i++; } }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, literalPaths ? 's' : '');
}
const matches = (globs, file, literalPaths = false) =>
  globs.some(g => globRe(g, literalPaths).test(g.includes('/') ? file : path.posix.basename(file)));
const fullSha = /^[a-fA-F0-9]{40}$/;
const failed = r => r.error || r.status !== 0;
const gitIn = (cwd, env) => args =>
  TG.run(['-C', cwd, ...args], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });

function imageChanges(git, revisions, globs, pinned) {
  // With rename detection off, either side can match imageFiles. NUL preserves raw path boundaries.
  // Pinned comparisons also count gitlink changes regardless of local submodule settings.
  const submodules = pinned ? ['--ignore-submodules=none'] : [];
  const diff = git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', ...submodules, '--name-only', '-z', ...revisions, '--']);
  if (failed(diff)) return null;
  return diff.stdout.split('\0').filter(f => f && matches(globs, f, pinned));
}

// Freshness is a snapshot of two committed trees, never a comparison of commit identities or merge bases.
// The selector supplies its verified target and Git context so both comparisons use the same worktree.
function freshness(config, { target, wt, env = process.env, pinned, origin } = {}) {
  const stand = config.stand;
  if (!stand) return null;
  const result = { project: stand.project, target: wt ? 'HEAD' : target || null, targetSha: null, imageBase: null, files: [] };
  const state = (name, reason) => Object.assign(result, { state: name, ...(reason ? { reason } : {}) });
  if (!wt && !target && !pinned) return state('unchecked', 'target not specified');
  if (!stand.codis && !stand.imageBase) return state('unchecked', 'imageBase not configured');
  if (!stand.imageFiles.length) return state('unchecked', 'no image files configured');
  const git = pinned ? pinned.git : gitIn(wt || config.repoDir, env);
  if (pinned) {
    result.targetSha = pinned.baseSha;
  } else {
    const ref = git(['rev-parse', '--verify', '--end-of-options', `${wt ? 'HEAD' : target}^{commit}`]);
    if (failed(ref) || !/^[a-f0-9]{40}\n?$/.test(ref.stdout || '')) return state('unknown', 'cannot resolve target commit');
    result.targetSha = ref.stdout.trim();
  }
  const run = command => spawnSync('zsh', ['-c', fill(command, config, wt)], {
    cwd: stand.cwd || config.repoDir, env: { ...(stand.codis ? dockerEnvironment(stand.codis, env) : env), CODIS_AGENTS_CONFIG: config.configPath || env.CODIS_AGENTS_CONFIG }, encoding: 'utf8',
  });
  const up = run(stand.status);
  if (failed(up)) return state('down', `status exit ${up.error || up.status === null ? 'unavailable' : up.status}`);
  const probe = stand.codis ? inspectBase(stand, { cwd: stand.cwd || config.repoDir, env, origin }) : run(stand.imageBase);
  if (failed(probe)) return state('unknown', `imageBase exit ${probe.error || probe.status === null ? 'unavailable' : probe.status}`);
  if (!/^[a-fA-F0-9]{40}\n?$/.test(probe.stdout || '')) return state('unknown', 'imageBase must return one full commit SHA');
  const imageBase = probe.stdout.trim().toLowerCase();
  if (!pinned) result.imageBase = imageBase;
  const base = git(['cat-file', '-t', imageBase]);
  if (failed(base) || base.stdout.trim() !== 'commit') return state('unknown', 'imageBase commit unavailable');
  result.imageBase = imageBase;
  const files = imageChanges(git, [imageBase, result.targetSha], stand.imageFiles, Boolean(pinned));
  if (files === null) return state('unknown', 'cannot compare image trees');
  result.files = files;
  return state(result.files.length ? 'stale' : 'fresh');
}

// Internal Codex preflight. The caller supplies the launch-time validation result and trusted environment.
// The decision carries evidence for the caller. A stack declaration only determines whether a stack can be requested.
function selectStand({ needsDocker, launchConfig, stackDeclared, worktree, baseSha, headSha, captureHead, env = process.env, origin }) {
  const evidence = { baseSha: null, headSha: null, imageBase: null, taskFiles: null, freshnessFiles: null };
  const decide = (decision, reason) => ({ decision, reason, coordinator: decision === 'unavailable', ...evidence });
  const refuse = reason => decide('unavailable', reason);
  if (!needsDocker) return decide('skip', 'docker-not-needed');
  const { config, errors } = launchConfig || {};
  if (!config || !Array.isArray(errors) || errors.length ||
      typeof config.repoDir !== 'string' || !path.isAbsolute(config.repoDir)) {
    return refuse('invalid-launch-config');
  }
  const stand = config.stand;
  if (stand && (!Array.isArray(stand.imageFiles) || typeof stand.status !== 'string' || !Array.isArray(stand.ports))) {
    return refuse('invalid-launch-config');
  }
  if (typeof worktree !== 'string' || !path.isAbsolute(worktree)) return refuse('invalid-worktree');

  // Git must read the task's actual objects even when the caller's environment points elsewhere.
  const probeEnv = Object.fromEntries(Object.entries(env).filter(([k]) =>
    !k.startsWith('GIT_') && k !== 'CODIS_AGENTS_CONFIG' && k !== 'CLAUDE_PROJECT_DIR'));
  const git = gitIn(worktree, { ...probeEnv, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1' });
  const root = git(['rev-parse', '--is-inside-work-tree', '--show-prefix']);
  if (failed(root) || root.stdout !== 'true\n\n') return refuse('invalid-worktree');
  const exactCommit = sha => {
    if (typeof sha !== 'string' || !fullSha.test(sha)) return null;
    const normalized = sha.toLowerCase();
    const object = git(['cat-file', '-t', normalized]);
    return !failed(object) && object.stdout.trim() === 'commit' ? normalized : null;
  };
  evidence.baseSha = exactCommit(baseSha);
  if (!evidence.baseSha) return refuse('invalid-task-base');
  if (captureHead && headSha === undefined) {
    const current = git(['rev-parse', '--verify', 'HEAD^{commit}']);
    if (failed(current)) return refuse('head-read-failed');
    headSha = current.stdout.trim();
  }
  evidence.headSha = exactCommit(headSha);
  if (!evidence.headSha) return refuse('invalid-task-head');

  const checkHead = () => {
    const head = git(['rev-parse', '--verify', 'HEAD^{commit}']);
    if (failed(head) || !/^[a-f0-9]{40}\n$/.test(head.stdout || '')) return refuse('head-read-failed');
    const observedHead = head.stdout.trim();
    if (observedHead !== evidence.headSha) return { ...refuse('head-changed'), observedHead };
    return null;
  };
  const initialFailure = checkHead();
  if (initialFailure) return initialFailure;

  const ancestry = git(['merge-base', '--is-ancestor', evidence.baseSha, evidence.headSha]);
  if (failed(ancestry)) return refuse(ancestry.status === 1 ? 'base-not-ancestor' : 'ancestry-check-failed');

  const ownStack = reason => stackDeclared === true
    ? decide('own-stack-required', reason)
    : refuse('stack-not-declared');
  function choose() {
    if (!stand) return ownStack('no-shared-stand');
    evidence.taskFiles = imageChanges(git, [`${evidence.baseSha}...${evidence.headSha}`], stand.imageFiles, true);
    if (evidence.taskFiles === null) return refuse('task-diff-failed');
    if (evidence.taskFiles.length) return ownStack('task-image-changed');

    const r = freshness(config, { pinned: { git, baseSha: evidence.baseSha }, env: probeEnv, origin });
    evidence.imageBase = r.imageBase;
    if (r.state !== 'fresh' && r.state !== 'stale') return refuse(r.reason);
    evidence.freshnessFiles = r.files;
    return r.state === 'fresh' ? decide('shared-stand', 'image-fresh') : refuse('image-stale');
  }
  const selection = choose();
  return checkHead() || selection;
}

function freshnessText(r) {
  const target = !r.target ? '' : /^[a-fA-F0-9]{40}$/.test(r.target)
    ? `; target SHA ${r.targetSha || r.target}` : `; target ref ${r.target} @ ${r.targetSha || 'unresolved'}`;
  return `stand ${r.state}: ${r.project}${r.reason ? ': ' + r.reason : ''}${r.imageBase ? '; base ' + r.imageBase : ''}${target}${r.files.length ? '; files ' + r.files.map(f => JSON.stringify(f)).join(', ') : ''}`;
}

module.exports = { loadStand, fill, q, globRe, matches, CMDS, freshness, freshnessText, selectStand };

if (require.main === module) {
  const a = process.argv.slice(2);
  const opt = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const die = (msg, code) => { console.error(msg); process.exit(code); };
  const L = loadStand();
  if (L.error) die('stand: refused - ' + L.error, 78);
  const { config, stand } = L;
  const cmd = a[0];
  if (cmd === 'check') {
    if (a.includes('--report-codis') && stand.codis) console.log('codis');
    process.exit(0);
  }
  if (cmd === 'freshness') {
    const r = freshness(config, { target: opt('--target'), wt: opt('--wt') });
    console.log(freshnessText(r));
    process.exit(a.includes('--gate') && ['stale', 'unknown', 'down'].includes(r.state) ? 69 : 0);
  } else if (cmd === 'cmd') {
    const name = a[1], wt = opt('--wt');
    if (!CMDS.includes(name)) die(`usage: stand.js cmd <${CMDS.join('|')}> [--wt <dir>]`, 64);
    if (name === 'deploy' && !wt) die('stand.js cmd deploy: --wt <dir> is required', 64);
    console.log(fill(stand[name], config, wt));
  } else if (cmd === 'get') {
    const v = a[1] === 'cwd' ? stand.cwd || config.repoDir : stand[a[1]];
    if (v === undefined) process.exit(1);
    console.log(Array.isArray(v) ? v.join(' ') : v === null ? '' : String(v));
  } else if (cmd === 'image-diff') {
    const base = opt('--base'), wt = path.resolve(opt('--wt') || process.cwd());
    if (!base) die('usage: stand.js image-diff --base <ref> [--wt <dir>]', 64);
    const top = TG.run(['-C', wt, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
    if (top.status !== 0) die(`stand image-diff: ${wt} is not a git worktree: ${top.stderr.trim()}`, 2);
    const d = TG.run(['-C', top.stdout.trim(), 'diff', '--no-renames', '--name-only', `${base}...HEAD`], { encoding: 'utf8' });
    if (d.status !== 0) die(`stand image-diff: cannot diff ${base}...HEAD in ${wt}: ${d.stderr.trim()}`, 2);
    const files = d.stdout.split('\n').filter(Boolean);
    const hit = files.filter((f) => matches(stand.imageFiles, f));
    if (!hit.length) { console.log(`stand ${stand.project}: no image files changed since ${base} (${files.length} files changed) - the stand fits`); process.exit(0); }
    console.log(`stand ${stand.project}: the task changes files of the stand's image since ${base} - it builds its own stack:\n` + hit.map((f) => '  ' + f).join('\n'));
    process.exit(1);
  } else die('usage: stand.js check | cmd <name> [--wt <dir>] | get <key> | image-diff --base <ref> [--wt <dir>]', 64);
}
