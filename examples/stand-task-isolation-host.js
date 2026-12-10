'use strict';
// Owner-installed profile for the CoDis stand-task branch.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');
const [task, head, wt, gitModule] = process.argv.slice(1);
const git = require(gitModule);
const repo = fs.readFileSync('stand-ticket.repo', 'utf8').trim();
const common = cwd => fs.realpathSync(git.out(['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim());
const readGit = (...args) => git.out(['-C', wt, ...args], { encoding: 'utf8' }).trim();
if (process.argv.length !== 5 || task !== 'stand-task' || !path.isAbsolute(repo) || common(wt) !== common(repo) ||
    !/^[a-f0-9]{40}$/.test(head) || readGit('rev-parse', 'HEAD') !== head ||
    readGit('symbolic-ref', '--short', 'HEAD') !== 'codex/stand-task') throw Error('Unexpected stand task or revision');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stand-task-host-')));
let verdict = 'environment';
let log = '';
try {
  if (readGit('ls-tree', '-rz', head).split('\0').some(row => row && !/^100(644|755) blob /.test(row))) throw Error('Unsupported archive entry');
  const input = git.out(['-C', wt, 'archive', '--format=tar', head], { maxBuffer: 64 * 1024 * 1024 });
  execFileSync('/usr/bin/tar', ['-xf', '-', '-C', tmp], { input });
  const bin = fs.mkdtempSync(path.join(tmp, '.stubs-'));
  for (const name of ['docker', 'docker-compose', 'podman', 'ssh', 'nc', 'curl', 'wget'])
    fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 77\n', { mode: 0o700 });
  const codex = fs.readFileSync('stand-task-codex.bin', 'utf8').trim();
  if (!path.isAbsolute(codex)) throw Error('Expected absolute host Codex path');
  fs.accessSync(codex, fs.constants.X_OK);
  const quotedCodex = "'" + codex.replaceAll("'", "'\\''") + "'";
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\n[ "$1" = sandbox ] || exit 77\nexec ' + quotedCodex + ' "$@"\n', { mode: 0o700 });
  const result = spawnSync(process.execPath, ['--test', 'tests/stand-role-sandbox.test.js'], {
    cwd: tmp, encoding: 'utf8', timeout: 90000, maxBuffer: 1024 * 1024,
    env: { HOME: tmp, TMPDIR: tmp, PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
      LANG: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  log = [result.stdout, result.stderr, result.error?.message].filter(Boolean).join('\n');
  if (result.status === 0 && /^# tests 1$/m.test(log) && /^# pass 1$/m.test(log) && /^# skipped 0$/m.test(log)) verdict = 'green';
  else if (result.status === 1 && /^# fail 1$/m.test(log) && !/sandbox_apply: Operation not permitted/.test(log)) verdict = 'red';
} catch (error) {
  log += '\n' + error.message;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(JSON.stringify({ task, head, verdict, log: log.trim() || 'Missing host test result' }));
