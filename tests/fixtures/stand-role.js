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

module.exports = { fixture, options, client, run };
