// codis-host-cases: A1,D,D.issuing,E,E1,A.freshness,I.release
'use strict';
// Optional owner-installed profile for the stand ticket task. Only use on trusted
// branches. The tests execute repository code with host access in a private copy.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const [task, head, wt, gitModule] = process.argv.slice(1);
const git = require(gitModule);
const repo = fs.readFileSync('stand-ticket.repo', 'utf8').trim();
const common = cwd => fs.realpathSync(git.out(['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim());
if (task !== 'stand-ticket' || !path.isAbsolute(repo) || common(wt) !== common(repo)) throw Error('unexpected project or task');
if (!/^[0-9a-f]{40}$/.test(head) ||
    git.out(['-C', wt, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim() !== head ||
    git.out(['-C', wt, 'symbolic-ref', '--short', 'HEAD'], {encoding:'utf8'}).trim() !== 'codex/stand-ticket')
  throw Error('unexpected revision or branch');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'stand-profile-'));
const log = [], cases = [];
const controls = new Map([
  ["A1", ["^A/A1:", 1, "zsh -c \"$c\" 3>&-", "zsh -c \"$c\""]],
  ["D", ["^D: .* (waiting|holding) child", 2, "(( G_STOP )) || [[ -n $ST_PARENT && $sysparams[ppid] != $ST_PARENT ]]", "(( G_STOP ))"]],
  ["D.issuing", ["^D: .* issuing child", 1, "_st_cmd reset; rc=$?\n  _st_stopped && _st_signal", "_st_cmd reset; rc=$?\n  _st_stopped && { _st_cmd reset; _st_signal; }"]],
  ["E", ["^E/F1:", 2, "if [[ -n $ST_PID && ( $W_PID != $ST_PID || $W_TACQ != $ST_ACQUIRED ) ]]; then", "if false; then"]],
  ["E1", ["^E1:", 2, "(( confirmed )) || { _st_busy; return; }", "(( confirmed )) || { _st_busy; return; }\n  _st_unlink_registration \"$REL\""]],
  ["A.freshness", ["^A/F: changed", 1, "node \"$H/stand.js\" freshness --gate --wt \"$wt\" || _st_end refused $?", "true"]],
  ["I.release", ["^I: release recovers", 1, "for entry in \"${tickets[@]}\"; do", "for entry in; do"]],
]);
const requested = JSON.parse(process.argv[5] || '[]');
if (!Array.isArray(requested) || new Set(requested).size !== requested.length ||
    requested.some(id => !controls.has(id))) throw Error('unsupported controls');
let verdict = 'green';
function check(name, args, expected = 0, matches = () => true) {
  const p = spawnSync(process.execPath, args, { cwd: root, timeout: 210000, encoding: 'utf8', maxBuffer: 1024 * 1024,
    env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, LANG: 'C', NODE_TEST_CONTEXT: undefined } });
  if (p.error || p.signal) throw p.error || Error('interrupted: ' + name);
  console.error(name, p.status);
  log.push(name + ' exit ' + p.status, p.stdout, p.stderr);
  const ok = p.status === expected && matches(p.stdout);
  if (!ok) verdict = 'red';
  return ok;
}
const processTest = 'tests/stand-ticket-process.test.js';
try {
  const tree = git.out(['-C', wt, 'ls-tree', '-rz', head, '--', 'scripts', 'tests'], { encoding: 'utf8' });
  if (tree.split('\0').some(row => row && !/^100(644|755) blob /.test(row))) throw Error('unsupported archive entry');
  const input = git.out(['-C', wt, 'archive', '--format=tar', head, 'scripts', 'tests'], { maxBuffer: 64 * 1024 * 1024 });
  execFileSync('/usr/bin/tar', ['-x', '-C', root], { input });
  for (const file of ['tests/stand-ticket.test.js', processTest])
    check(file, ['--test', file], 0, s => /# pass [1-9]/.test(s) && /# fail 0/.test(s));
  check('legacy', ['tests/stand.test.js'], 0, s => /[1-9]\d* passed, 0 failed/.test(s));
  // Use only fixed edits in the disposable archive, never commands from the tester.
  for (const id of requested) {
    const [pattern, count, before, after] = controls.get(id);
    const file = path.join(root, 'scripts', id === 'I.release' ? 'stand-registration.zsh' : 'stand.sh');
    const original = fs.readFileSync(file, 'utf8');
    if (original.split(before).length !== 2) throw Error('control no longer matches: ' + id);
    const args = ['--test', '--test-name-pattern=' + pattern, processTest];
    const totals = (s, failed) => {
      const lines = s.split('\n');
      return lines.includes('# tests ' + count) && lines.includes('# fail ' + failed) &&
        lines.includes('# pass ' + (count - failed));
    };
    let failed;
    try {
      fs.writeFileSync(file, original.replace(before, () => after));
      failed = check(id + ' mutant', args, 1, s => totals(s, count) &&
        (s.match(/failureType: 'testCodeFailure'/g) || []).length === count);
    } finally { fs.writeFileSync(file, original); }
    const restored = check(id + ' restored', args, 0, s => totals(s, 0));
    if (failed && restored) cases.push({ id, mutant: 'red', restored: 'green' });
  }
} catch (e) { verdict = 'environment'; log.push(e.message); }
finally { fs.rmSync(root, { recursive: true, force: true }); }
console.log(JSON.stringify({ task, head, verdict, cases, log: log.join('\n') }));
