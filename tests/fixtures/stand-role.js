'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { taskTable } = require('../../scripts/chain-run');
const { createAgent } = require('../../scripts/role-exec');

const run = promisify(execFile);
const plugin = path.resolve(__dirname, '../..');
const client = path.join(plugin, 'scripts', 'stand-channel-req.js');
const catalog = require('./role-exec/codex-models.json');
const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };
const options = label => ({ label, schema, agentType: 'general-purpose' });

function fixture(t, { conductor = false } = {}) {
  const temp = fs.realpathSync(os.tmpdir());
  // A role can write /tmp even when it receives a separate TMPDIR.
  const site = conductor || temp === fs.realpathSync('/tmp') ? path.dirname(__dirname) : temp;
  const root = fs.mkdtempSync(path.join(site, '.stand-role-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const file = name => path.join(root, name);
  for (const dir of ['worktree', 'task', 'state', 'home', 'tmp', 'codex', 'bin']) fs.mkdirSync(file(dir));
  const env = {
    PATH: [file('bin'), path.dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter),
    HOME: file('home'), TMPDIR: file('tmp'), CODIS_AGENTS_MACHINE: file('machine.json'),
    CODIS_STAND_CALL: 'stale-call', CODIS_STAND_BOX: '/stale-box', CODIS_STAND_ANSWERS: '/stale-answers',
    STAND_TASK: '/unused-overlay', SECRET_CANARY: 'project-secret-canary',
  };
  fs.writeFileSync(env.CODIS_AGENTS_MACHINE, JSON.stringify({ configVersion: 1, slots: { lockDir: file('locks') } }));
  const stub = (name, body) => fs.writeFileSync(file('bin/' + name), '#!/bin/sh\n' + body + '\n', { mode: 0o700 });
  const git = (...args) => execFileSync('/usr/bin/git', ['-C', file('worktree'), '-c', 'user.name=Test',
    '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8', env }).trim();
  const commit = (name, value) => {
    fs.writeFileSync(path.join(file('worktree'), name), value);
    git('add', '--', name);
    git('commit', '-qm', name);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-qb', 'task');
  const base = commit('Dockerfile', 'FROM scratch\n');
  const head = commit('app.js', '// fixture\n');
  const config = {
    repoDir: file('worktree'), worktreeRoot: root, sharedDir: root, defaultBranch: 'task',
    stand: {
      project: 'role-fixture', ports: [], imageFiles: ['Dockerfile'],
      imageBase: `printf '%s\\n' ${base}`,
      status: `test -z "$SECRET_CANARY" && printf '%s\\n' project-output-canary`,
      up: 'false', down: 'false', reset: 'true', deploy: 'false {wt}',
    },
  };
  const save = () => {
    const filePath = file('project.json');
    const resolved = require('../../scripts/config').resolve(config, { file: filePath, env });
    assert.deepEqual(resolved.errors, []);
    fs.writeFileSync(filePath, JSON.stringify(config));
  };
  save();
  const task = { key: 'example', dir: file('task'), wt: file('worktree'), branch: 'task',
    standAcceptance: { mode: 'shared' }, standBaseSha: base, stack: 'local' };
  const records = [];
  function agentConfig({ task: card = task, launch, ...overrides } = {}) {
    return {
      host: 'codex', pluginRoot: plugin, callsDir: file('state'), log: () => {}, env,
      tasks: taskTable({ config, tasks: [card] }), codex: { home: file('codex'), catalog },
      commit: { stateDir: file('state'), git: '/usr/bin/git' },
      stand: { configPath: file('project.json'), channelRoot: file('state'), runId: 'fixture' },
      onRecord: record => records.push(record),
      launch: launch || (() => ({ output: '{"ok":true}' })), ...overrides,
    };
  }
  return { file, env, base, head, config, save, task, records, stub, agentConfig, agent: overrides => createAgent(agentConfig(overrides)), commit, git };
}

function project(t, options) {
  const f = fixture(t, options);
  const stateHome = f.file('project-state');
  const store = path.join(stateHome, f.config.stand.project);
  const script = f.file('project-cli.js');
  const calls = f.file('project-calls');
  const resets = f.file('project-resets');
  const mount = f.file('project-mount');
  const taskOverlay = path.join(store, 'task-compose.yml');
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(script, `
    const fs = require('node:fs');
    const cp = require('node:child_process');
    const path = require('node:path');
    if (process.argv[2] === 'reset') {
      if (process.argv[3] !== '--project' || process.argv[4] !== ${JSON.stringify(f.config.stand.project)}) process.exit(63);
      fs.appendFileSync(${JSON.stringify(resets)}, 'reset\\n');
      if (fs.existsSync(${JSON.stringify(f.file('fail-reset'))})) process.exit(31);
      fs.rmSync(${JSON.stringify(mount)}, { force: true });
      fs.rmSync(${JSON.stringify(taskOverlay)}, { force: true });
      if (fs.existsSync(${JSON.stringify(f.file('fail-reset-up'))})) process.exit(32);
      process.exit(0);
    }
    const [op, wt, projectFlag, project, holderFlag, holder, taskFlag, task] = process.argv.slice(2);
    if (op !== 'deploy' || projectFlag !== '--project' || holderFlag !== '--holder' ||
        (task && taskFlag !== '--task') || process.env.STAND_TASK || process.env.SECRET_CANARY) process.exit(63);
    const commit = cp.execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8' }).trim();
    const settings = task && JSON.parse(fs.readFileSync(task, 'utf8'));
    const ca = settings?.ca && fs.readFileSync(settings.ca, 'utf8');
    const overlayFile = ${JSON.stringify(taskOverlay)};
    const active = !task && fs.existsSync(overlayFile) && JSON.parse(fs.readFileSync(overlayFile, 'utf8'));
    const source = settings?.fakes?.example?.dir || active?.services?.example?.volumes?.[0]?.source;
    const fake = source && { dir: source };
    const body = fake && fs.readFileSync(path.join(fake.dir, 'fake.js'), 'utf8');
    fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ wt, holder, task, settings, ca, body, dockerHost: process.env.DOCKER_HOST }) + '\\n');
    if (task) {
      if (fake) fs.writeFileSync(overlayFile, JSON.stringify({
        'x-stand-task': { file: task },
        services: { example: { volumes: [{ type: 'bind', source, target: '/fake' }] } },
      }));
      else fs.rmSync(overlayFile, { force: true });
      if (fs.existsSync(${JSON.stringify(f.file('fail-up'))})) process.exit(32);
    }
    if (task) fs.writeFileSync(${JSON.stringify(mount)}, task);
    const overlay = ${JSON.stringify(f.file('active-overlay'))};
    if (task && !Object.keys(settings).length) fs.unlinkSync(overlay);
    const actualHolder = fs.existsSync(${JSON.stringify(f.file('stale-receipt'))}) ? 'old-holder' : holder;
    fs.writeFileSync(path.join(process.env.STAND_HOME, project, 'state.json'),
      JSON.stringify({ status: 'ok', commit, wt, holder: actualHolder, extra: 'x'.repeat(5000) }));
  `);
  const docker = f.file('bin/docker');
  const labels = ['server', 'builder'].map((name, i) => ({ Id: (i + 1).toString().repeat(64), Mounts: [], Config: { Labels: {
    'com.docker.compose.project': f.config.stand.project, 'com.docker.compose.service': name,
    'codis.stand.project': f.config.stand.project, 'codis.stand.base': f.base,
  } } }));
  f.stub('docker', `case "$1" in
    info) echo engine-a ;;
    ps) printf '%s\\n' ${labels.map(object => object.Id).join(' ')} ;;
    inspect) printf '%s\\n' '${JSON.stringify(labels)}' ;;
    *) exit 61 ;;
  esac`);
  f.stub('sysctl', "echo 'total = 30000,00M  used = 1000,00M  free = 20000,00M (encrypted)'");
  f.stub('memory_pressure', "echo 'System-wide memory free percentage: 20%'");
  f.stub('vm_stat', "printf 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\\nSwapouts: 0.\\n'");
  f.stub('df', "printf 'Filesystem 1M-blocks Used Available Capacity Mounted\\n/dev/test 100000 99679 321 100%% /\\n'");
  f.config.ownerStackReadOnly = 'owner';
  f.config.stand.cwd = f.file('bin');
  f.config.stand.codis = { script, stateHome, docker, address: 'http://127.0.0.1:8080/' };
  delete f.config.stand.imageBase;
  return { ...f, calls, resets, mount, stateHome, resourceStore: path.join(stateHome, '.codis-agents', f.config.stand.project) };
}

function requester(plan) {
  return async (...argv) => {
    const result = await run(process.execPath, [client, ...argv], { env: plan.env }).catch(error => {
      if (!error.stdout) throw error;
      return error;
    });
    return JSON.parse(result.stdout);
  };
}

module.exports = { fixture, options, client, run, project, requester };
