'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { VERIFIED_CODEX_VERSIONS, codexVersion } = require('./commit-service');
const source = 'https://github.com/VSAVENKOV88/codis-agents-codex.git';
const ref = 'main';
const version = require('../package.json').version;

function setup() {
  const apply = process.argv[2] === '--install';
  if (process.argv.length !== (apply ? 3 : 2)) throw Error('Usage: node scripts/codex-setup.js [--install]');
  if (Number(process.versions.node.split('.')[0]) < 18) throw Error('Node.js 18+ required');
  const homes = ['.codex-codis-coord', '.codex-codis'].map(name => path.join(os.homedir(), name));
  const git = args => require('./trusted-git').out(args, { encoding: 'utf8',
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))) }).trim();
  const run = (args, home, capture = false) => execFileSync('codex', args, {
    env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit'
  });
  for (const home of homes) {
    console.log('New Codex profile:', home);
    try {
      const st = fs.lstatSync(home);
      if (!st.isDirectory() || fs.readdirSync(home).length) throw Error('Existing profile or link at ' + home + '. Follow README / First steps on Codex for manual setup or updates.');
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  console.log(git(['--version']));
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'codis-cli-'));
  let cli;
  try { cli = run(['--version'], probe, true).trim(); }
  finally { fs.rmSync(probe, { recursive: true, force: true }); }
  console.log(cli, source, ref);
  if (!VERIFIED_CODEX_VERSIONS.includes(codexVersion(cli))) throw Error('Supported Codex CLI versions: ' + VERIFIED_CODEX_VERSIONS.join(', '));
  if (!apply) return console.log('Run again with --install to create both profiles and install the plugin.');
  let previous;
  for (const home of homes) {
    if (!fs.existsSync(home)) fs.mkdirSync(home, { mode: 0o700 });
    if (!fs.lstatSync(home).isDirectory() || fs.readdirSync(home).length) throw Error('Profile changed: ' + home);
    run(['plugin', 'marketplace', 'add', source, '--ref', ref], home);
    run(['plugin', 'add', 'codis-agents@codis-agents'], home);
    const root = path.join(home, 'plugins/cache/codis-agents/codis-agents', version);
    const sha = git(['-C', root, 'rev-parse', 'HEAD']);
    if (!/^[0-9a-f]{40}$/.test(sha) || (previous && previous !== sha)) throw Error('Profile revisions differ. Check both installations before starting.');
    previous = sha;
  }
  console.log('Installed', version, previous);
  console.log('From your project, sign in and review the plugin hooks in each profile. Start with the roles profile, then exit it to open the coordinator.');
  for (const home of ['~/.codex-codis', '~/.codex-codis-coord']) {
    console.log('CODEX_HOME=' + home + ' codex login');
    console.log('CODEX_HOME=' + home + ' codex');
  }
  console.log('Ask the coordinator: Set up agents for my project. Project rules and review enrollment still need your confirmation.');
}
try { setup(); } catch (e) { console.error(e.message); process.exitCode = 1; }
