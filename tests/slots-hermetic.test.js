#!/usr/bin/env node
'use strict';
// Every test that runs the slot scripts is hermetic against the machine and the environment it runs in:
//  1. it neutralises every knob scripts/slots.zsh takes from the environment (unset/delete or its own value), so a
//     value set outside (SLOT_SWAP_MIN_MB=0 on Linux, an outer heavy.sh that exported its lock and counts) does not
//     change what the test checks;
//  2. it puts a fake machine in front of PATH (sysctl, memory_pressure, vm_stat, df), so the slot it waits for does not
//     depend on the memory and swap of the real box (Linux has no sysctl vm.swapusage: "swap: capacity 0 MB");
//  3. it pins the source of the readings, SLOT_OS (darwin: the fake tools above; linux: a fake /proc in SLOT_PROC under
//     its temporary directory). slots.zsh picks the source from $OSTYPE by default, so a test that leaves SLOT_OS alone
//     reads the real /proc of a Linux box behind its fake macOS tools.
// Why: with the "lockf not found" skips gone the slot tests run on Linux, and three of them read the box instead of
// their own fixture (stand deploy waited on real swap; slots-check case 4 took the swap threshold from outside).
const fs = require('fs');
const path = require('path');
const { ok, done } = require('./lib');

const ROOT = path.join(__dirname, '..');
const SLOTS = fs.readFileSync(path.join(ROOT, 'scripts', 'slots.zsh'), 'utf8');
// Knobs: names slots.zsh defaults (": ${X:=...}", "[[ -v X ]] || X=") or reads with a fallback ("${X:-...}", "${X:+...}").
const knobs = new Set();
for (const re of [/^: \$\{([A-Z][A-Z0-9_]*):=/gm, /\[\[ -v ([A-Z][A-Z0-9_]*) \]\] \|\|/g, /\$\{([A-Z][A-Z0-9_]*):[-+]/g]) {
  for (const m of SLOTS.matchAll(re)) if (/^(SLOTS?|GUARDS)_/.test(m[1])) knobs.add(m[1]);
}
// Knobs the patterns above cannot find: SLOT_EXEC_NOTE is read by scripts/slot-group.pl (perl $ENV{...}) and
// CODIS_SLOT_HELD and GUARDS_EXCLUSIVE_HELD are tested with [[ -n ... ]]; the pauses are named too, so that a change of their form keeps them here.
for (const k of ['SLOT_KILL_GRACE', 'SLOT_EMPTY_WAIT', 'SLOT_EXEC_NOTE', 'CODIS_SLOT_HELD', 'GUARDS_EXCLUSIVE_HELD']) knobs.add(k);
ok('knobs found in slots.zsh (swap threshold, extra-slot thresholds, counts, locks)', ['SLOT_SWAP_MIN_MB', 'SLOT_THIRD_FREE_PCT', 'SLOT_THIRD_SWAP_GROW_MB', 'SLOT_MEDIUM_N', 'GUARDS_EXCLUSIVE_LOCK', 'SLOTS_DIR', 'SLOT_OS', 'SLOT_PROC'].every((k) => knobs.has(k)), [...knobs].join(' '));

// The tests that run heavy.sh / medium.sh / guards-all.sh / stand.sh or source slots.zsh.
const SLOT_TESTS = ['stand-stale.test.js', 'train-stand-stale.test.js', 'p-wait-cells.test.js', 'train-attr-sections.test.js', 'slots-check.test.sh', 'slots-linux.test.sh', 'slots-linux-edges.test.sh', 'slots-fifo.test.sh', 'slots-journal.test.sh', 'slots-locks.test.sh', 'stand.test.js', 'stand-ticket-process.test.js', 'stand-channel-process.test.js', 'stand-config.test.js', 'stand-cwd-edges.test.js', 'guards-result.test.js', 'guards-remote.test.js', 'fixtures/guards-remote-tester/checks-run.js', 'known-red.test.js', 'known-red-edges.test.js', 'quarantine.test.js', 'quarantine-remote.test.js', 'quarantine-remote-tester.test.js', 'quarantine-attach.test.js', 'p-train-a2.test.js', 'p-train-a2-tester.test.js', 'train-attribution.test.js', 'train-attribution-tester.test.js', 'fixtures/slots-u1a/checks.zsh', 'runner-neutral.test.sh', 'runner-neutral-edges.test.sh', 'runner-neutral-globs.test.sh', 'guards-all-config.test.js', 'slots-select.test.sh', 'runq-a.test.js', 'slots-select-tester.test.sh', 'runq-a-tester.test.js', 'noghost-a.test.js', 'noghost-a-tester.test.js', 'noghost-b.test.js', 'noghost-b-tester.test.js', 'slots-priority.test.sh', 'slots-priority-tester.test.sh', 'train-priority.test.js', 'p-tester-select-tester.test.js', 'slots-runner-share.test.sh', 'slots-runner-share-tester.test.sh', 'runner-share-remote-tester.test.js', 'slots-swap-machine.test.sh', 'slots-exec.test.sh', 'slots-exec-tester-cases.sh', 'slots-rc.test.sh', 'train-exec-note-tester-cases.js', 'heavy-channel.test.js', 'heavy-channel-sandbox.test.js', 'heavy-channel-tester-cases.js', 'slots-excl-held.test.sh', 'heavy-guards.test.js', 'heavy-guards-sandbox.test.js', 'heavy-guards-tester-cases.js', 'heavy-guards-needs.test.js', 'heavy-guards-needs-tester-cases.js', 'trusted-git.test.js', 'codex-train.test.js', 'codex-train-tester-cases.js', 'conductor-full-run-tester-cases.js'];
const runsSlots = /\$H\/(heavy|medium|guards-all|stand|slot-hold)\.sh|source[^\n]*slots\.zsh|['"](heavy|medium|guards-all|stand|slot-hold)\.sh['"]/;
// Tests that run the slot scripts only inside a check of a commit under codex sandbox: the environment of a check is
// built from a white list (scripts/commit-service.js, cell EV-01), so no knob from outside reaches slots.zsh, and the
// slot scripts refuse there with code 77 before any reading of the machine (the slot directory is not a write root).
const CHECK_ONLY = ['commit-checks.test.js'];
for (const f of CHECK_ONLY) {
  const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
  ok(`${f}: runs the slot scripts only inside a check (opens the commit service, expects the refusal rc 77)`,
    /openCommitService/.test(src) && /rc 77/.test(src) && !/source[^\n]*slots\.zsh|\$H\//.test(src));
}
const others = fs.readdirSync(__dirname).filter((f) => /\.test\.(js|sh)$/.test(f) && f !== path.basename(__filename) && !SLOT_TESTS.includes(f) && !CHECK_ONLY.includes(f))
  .filter((f) => runsSlots.test(fs.readFileSync(path.join(__dirname, f), 'utf8')));
ok('every test that runs the slot scripts is in the list', others.length === 0, others.join(' '));

const neutral = (src, k) => new RegExp(`^\\s*unset\\b[^\\n]*\\b${k}\\b`, 'm').test(src)             // zsh: unset ... K
  || new RegExp(`^\\s*(export\\s+)?(\\w+=\\S*\\s+)*${k}=`, 'm').test(src)                        // zsh: [export] ... K=v
  || new RegExp(`['"]${k}['"]`).test(src) || new RegExp(`\\b${k}\\s*:`).test(src);                // js: delete list / env key
for (const f of SLOT_TESTS) {
  const p = path.join(__dirname, f);
  if (!fs.existsSync(p)) { ok(`${f}: exists`, false); continue; }
  let src = fs.readFileSync(p, 'utf8');
  if (src.includes("require('./stand-stale-fixture')")) src += fs.readFileSync(path.join(__dirname, 'stand-stale-fixture.js'), 'utf8');
  const loose = [...knobs].filter((k) => !neutral(src, k));
  // The channel fixture checks the entire set of slot variables at the child launch boundary.
  const checksCleanLaunch = f === 'stand-channel-process.test.js' &&
    /Object\.keys\(opts\.env\)\.filter/.test(src) && /assert\.deepEqual\(inheritedSlotKnobs, \[\]\)/.test(src);
  ok(`${f}: neutralises every environment knob of slots.zsh`, checksCleanLaunch || loose.length === 0, 'not set or unset: ' + loose.join(' '));
  const tools = ['sysctl', 'memory_pressure', 'vm_stat', 'df'].filter((t) => !new RegExp(`\\$T/bin/${t}\\b|\\(\\s*'${t}'\\s*,`).test(src));
  const fakePath = /export PATH=\$T\/bin:\$PATH|\bPATH: *\w+ *\+ *path\.delimiter *\+ *(?:process\.env\.PATH|\[[^\n]+\]\.join\(path\.delimiter\))/.test(src);
  ok(`${f}: fake machine (sysctl, memory_pressure, vm_stat, df) in front of PATH`,
    tools.length === 0 && fakePath, 'missing: ' + tools.join(' '));
  // 4. the machine file: slots.zsh takes the swap threshold (and the slot counts) from it, so a test started directly,
  // not through tests/run.js (whose tests/lib.js gives an empty XDG_CONFIG_HOME), must not read the real one of the box
  // (a runner's swapMinMB 3000 turns the default-threshold cases red). A .js test requires tests/lib.js; a zsh test
  // names its own machine file, or an empty XDG_CONFIG_HOME of its own and no CODIS_AGENTS_MACHINE.
  const machine = /\.js$/.test(f)
    ? /require\((['"])(\.\/|\.\.\/\.\.\/)lib\1\)/.test(src)
    : /^\s*export\s+(?:\w+=\S*\s+)*CODIS_AGENTS_MACHINE=\$T\//m.test(src)
      || (/^\s*(?:mkdir[^\n]*;\s*)?export\s+(?:\w+=\S*\s+)*XDG_CONFIG_HOME=\$T\//m.test(src) && /^\s*(?:[^\n]*;\s*)?unset\b[^\n]*\bCODIS_AGENTS_MACHINE\b/m.test(src));
  ok(`${f}: never reads the machine file of the box (its own machine file, or an empty XDG_CONFIG_HOME and no CODIS_AGENTS_MACHINE)`, machine);
  const os = src.match(/(?:^\s*export\s+(?:\w+=\S*\s+)*SLOT_OS=|\bSLOT_OS:\s*['"])(\w+)/m);
  ok(`${f}: pins the source of the readings (SLOT_OS darwin or linux)`, !!os && ['darwin', 'linux'].includes(os[1]), os ? 'SLOT_OS=' + os[1] : 'SLOT_OS not set');
  if (os && os[1] === 'linux') ok(`${f}: SLOT_OS=linux reads a fake /proc under its temporary directory`, /^\s*export\s+(?:\w+=\S*\s+)*SLOT_PROC=\$T\//m.test(src));
}
done();
