'use strict';
const { ok, done } = require('./lib');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'codis-install-'));
const coord = path.join(temp, '.codex-codis-coord'), roles = path.join(temp, '.codex-codis');
const log = path.join(temp, 'calls');
const run = (args = [], extra = {}) => spawnSync(process.execPath, [path.resolve(__dirname, '../scripts/codex-setup.js'), ...args],
  { encoding: 'utf8', env: { ...process.env, HOME: temp, CODEX_HOME: path.join(temp, '.codex'), PATH: temp + ':' + process.env.PATH, ...extra } });
const fake = (name, text) => fs.writeFileSync(path.join(temp, name), '#!/bin/sh\n' + text, { mode: 0o755 });
try {
  fake('codex', `if [ "$1" = --version ]; then echo codex-cli "\${CLI_VERSION:-0.174.0}"; exit 0; fi
echo "$CODEX_HOME $*" >> "$HOME/calls"
if [ "$FAIL_INSTALL" = yes ]; then exit 1; fi
`);
  fake('git', 'echo 1111111111111111111111111111111111111111');
  ok('preview leaves both profiles absent', run().status === 0 && !fs.existsSync(coord) && !fs.existsSync(roles));
  ok('unsupported CLI stops before installation', run(['--install'], { CLI_VERSION: '0.1.0' }).status !== 0 && !fs.existsSync(coord));
  ok('the bundled alpha is not stable', run(['--install'], { CLI_VERSION: '0.174.0-alpha.17' }).status !== 0 && !fs.existsSync(coord));
  fs.symlinkSync(temp, roles);
  ok('a link in the second profile stops both installs', run(['--install']).status !== 0 && !fs.existsSync(coord));
  fs.unlinkSync(roles);
  fs.mkdirSync(roles);
  fs.writeFileSync(path.join(roles, 'config.toml'), 'keep');
  ok('existing profile is preserved', run(['--install']).status !== 0 && !fs.existsSync(coord) && fs.readFileSync(path.join(roles, 'config.toml'), 'utf8') === 'keep');
  fs.unlinkSync(path.join(roles, 'config.toml'));
  ok('installation stops on CLI error', run(['--install'], { FAIL_INSTALL: 'yes' }).status !== 0 && fs.existsSync(log) && fs.readFileSync(log, 'utf8').trim().split('\n').length === 1);
  fs.writeFileSync(log, '');
  const result = run(['--install']);
  ok('both installations use the stable Codex branch', result.status === 0 && fs.readFileSync(log, 'utf8') === [coord, roles].map(h =>
    h + ' plugin marketplace add https://github.com/VSAVENKOV88/codis-agents-codex.git --ref main\n' +
    h + ' plugin add codis-agents@codis-agents\n').join(''), result.stderr);
  ok('personal home untouched', !fs.existsSync(path.join(temp, '.codex')));
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
done();
