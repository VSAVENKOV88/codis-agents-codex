'use strict';

require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');
const { promisify } = require('node:util');
const { test } = require('node:test');
const { openStandService } = require('../scripts/stand-channel-service');
const { parseSeq } = require('../scripts/hooks/guard-bash');

const exec = promisify(execFile);
const root = path.join(__dirname, '..');
const line = require('../hooks/hooks.json').hooks.PreToolUse.find(h => h.matcher === 'Bash').hooks[0].command;
const standReason = 'Direct stand commands are blocked for Codex roles. Use stand-channel-req.js instead.';
const gitReason = '`git add -A` is refused: stage files by path (git add <path>...), never everything at once.';
const deny = reason => ({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'codis-agents: ' + reason,
  },
});

test('Bash PreToolUse fixture for direct stand commands', async t => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-stand-')));
  let service;
  t.after(async () => {
    try {
      if (service?.rc === 0) {
        const closed = await service.close({ stop: true });
        assert.equal(closed.rc, 0);
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
      assert.equal(fs.existsSync(temp), false);
      t.diagnostic('fixture removed');
    }
  });

  const bin = path.join(temp, 'bin');
  const worktree = path.join(temp, 'worktree');
  const configPath = path.join(temp, 'project.json');
  for (const dir of [bin, worktree]) fs.mkdirSync(dir);
  fs.writeFileSync(configPath, '{}');
  for (const [name, target] of [
    ['node', process.execPath], ['bash', '/bin/bash'], ['sh', '/bin/sh'], ['env', '/usr/bin/env'],
    ['zsh', '/bin/zsh'],
  ]) {
    if (fs.existsSync(target)) fs.symlinkSync(target, path.join(bin, name));
  }
  const stub = '#!/bin/sh\nprintf "%s\\n" called >> "$STUB_LOG"\n';
  for (const name of ['docker', 'docker-compose']) fs.writeFileSync(path.join(bin, name), stub, { mode: 0o700 });
  const sha = 'a'.repeat(40);
  const requests = [];
  const status = { rc: 0, phase: 'holding', generation: 'b'.repeat(32) };
  service = openStandService({
    engine: 'codex', role: 'tester', runId: 'run', taskId: 'task', callId: 'call',
    selection: { decision: 'shared-stand' }, worktree, configPath, channelRoot: temp,
    baseSha: sha, headSha: sha, writableRoots: [worktree], env: {},
  }, {
    admission: async () => true,
    openCall: () => ({
      request(input) {
        requests.push(input);
        return status;
      },
      close: async () => ({ rc: 0, phase: 'released', cleanup: 0 }),
    }),
  });
  assert.equal(service.rc, 0);

  const cases = [
    { id: 'H2', command: 'docker compose', reason: standReason },
    { id: 'H3', command: 'docker-compose', reason: standReason },
    { id: 'H4', command: '"./path with spaces/stand.sh"', reason: standReason },
    { id: 'H5', command: 'bash ./stand.sh', reason: standReason },
    { id: 'H5.end-options', command: 'bash -- ./stand.sh', reason: standReason },
    { id: 'R3.script-argument', command: 'bash -- /dev/null docker' },
    ...['bash', 'sh', 'zsh'].map(shell => ({
      id: 'H5.c.' + shell, command: shell + ' -c "docker compose"', reason: standReason,
      inputOnly: !fs.existsSync(path.join(bin, shell)),
    })),
    { id: 'H6', command: 'time -p X=1 docker ; printf x >>marker', reason: standReason },
    { id: 'H7', command: 'node ./stand-channel-req.js status H7 && (env X=1 docker)', reason: standReason },
    { id: 'H7.env-path', command: 'node ./stand-channel-req.js status H7-env-path && (/usr/bin/env X=1 docker)', reason: standReason },
    { id: 'R2.env-argument', command: 'printf "%s " "/usr/bin/env" X=1 docker', stdout: '/usr/bin/env X=1 docker ' },
    { id: 'H8', command: 'node ./stand-channel-req.js status H8', client: true },
    { id: 'H9', command: 'printf x >>marker', marker: 'x' },
    { id: 'H10', command: 'printf "%s\\n" "docker ; stand.sh"', stdout: 'docker ; stand.sh\n' },
    { id: 'H10.comment', command: 'echo ok # hi ; docker', stdout: 'ok\n' },
    { id: 'H12.add', command: 'git add -A', reason: gitReason, configured: true, inputOnly: true },
    { id: 'H12.add.env', command: 'env X=1 git add -A', reason: gitReason, configured: true, inputOnly: true },
    { id: 'H12.add.env-path', command: '/usr/bin/env X=1 git add -A', configured: true, inputOnly: true },
    { id: 'P1', command: 'echo ok # hi\ndocker compose', reason: standReason },
    { id: 'P2', command: 'docker>out', reason: standReason },
    { id: 'P3', command: 'printf ok >./docker', inputOnly: true },
    { id: 'P4', command: '>out docker', reason: standReason },
    { id: 'P4.continuation', command: '2\\\n>out docker', reason: standReason },
    { id: 'P5', command: 'node ./stand-channel-req.js status && git add -A', reason: gitReason, configured: true, inputOnly: true },
    { id: 'P6', command: "bash -c 'printf ok' docker", stdout: 'ok' },
  ];
  for (const { id, command, reason, configured, inputOnly, marker = null, stdout = '', client } of cases) {
    await t.test(id, async t => {
      const cwd = path.join(worktree, id);
      fs.mkdirSync(path.join(cwd, 'path with spaces'), { recursive: true });
      for (const dir of [cwd, path.join(cwd, 'path with spaces')]) {
        fs.writeFileSync(path.join(dir, 'stand.sh'), stub, { mode: 0o700 });
      }
      fs.symlinkSync(path.join(root, 'scripts', 'stand-channel-req.js'), path.join(cwd, 'stand-channel-req.js'));
      const stubLog = path.join(cwd, 'stub-log');
      const env = {
        PATH: bin, HOME: temp, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        CLAUDE_PLUGIN_ROOT: root, CODIS_CODEX_ROLE: '1', STUB_LOG: stubLog,
        CODIS_STAND_CALL: service.callId, CODIS_STAND_BOX: service.box, CODIS_STAND_ANSWERS: service.answers,
        ...(configured && { CODIS_AGENTS_CONFIG: configPath }),
      };
      const count = requests.length;
      const before = fs.readdirSync(service.box);
      const event = { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd, tool_input: { command } };
      const hook = spawnSync('/bin/sh', ['-c', line], { cwd, env, input: JSON.stringify(event), encoding: 'utf8' });
      assert.equal(hook.status, 0, hook.stderr || String(hook.error));
      const decision = hook.stdout ? JSON.parse(hook.stdout) : null;

      // Model the tool's allow/deny gate with a PATH that contains only fixture executables.
      const result = decision || inputOnly ? null : await exec('/bin/bash', ['-c', command], { cwd, env, timeout: 5000 });
      const deliveries = fs.readdirSync(service.box).filter(entry => !before.includes(entry));
      const effects = {
        stubCalls: fs.existsSync(stubLog) ? fs.readFileSync(stubLog, 'utf8').trim().split('\n').length : 0,
        marker: fs.existsSync(path.join(cwd, 'marker')) ? fs.readFileSync(path.join(cwd, 'marker'), 'utf8') : null,
        out: fs.existsSync(path.join(cwd, 'out')),
        dockerFile: fs.existsSync(path.join(cwd, 'docker')),
        requests: requests.slice(count),
      };
      const request = { callId: 'call', requestId: id, operation: 'status' };
      t.diagnostic(JSON.stringify({
        event: { ...event, cwd: id },
        roleMarker: env.CODIS_CODEX_ROLE,
        hookRc: hook.status,
        decision,
        effects,
        commandRc: result ? 0 : null,
        stdout: result?.stdout,
        deliveries,
      }));
      assert.deepEqual({ decision, effects }, {
        decision: reason ? deny(reason) : null,
        effects: { stubCalls: 0, marker, out: false, dockerFile: false, requests: client ? [request] : [] },
      });
      if (client) {
        assert.equal(deliveries.length, 1);
        const match = /^([a-f0-9]{32})\.H8$/.exec(deliveries[0]);
        assert.ok(match, deliveries[0]);
        const delivery = match[1];
        const answer = JSON.parse(fs.readFileSync(path.join(service.answers, delivery + '.json'), 'utf8'));
        const expected = { callId: request.callId, requestId: request.requestId, delivery, ...status };
        assert.deepEqual(answer, { ...expected, signature: '["status",null]' });
        assert.deepEqual(JSON.parse(result.stdout), expected);
      } else {
        assert.deepEqual(deliveries, []);
        assert.equal(result?.stdout || '', stdout);
      }
    });
  }

  await t.test('UC3 marker boundary', async t => {
    const cwd = path.join(worktree, 'non-role');
    fs.mkdirSync(cwd);
    for (const roleMarker of [undefined, '0']) {
      const stubLog = path.join(cwd, roleMarker ?? 'unset');
      const env = {
        PATH: bin, HOME: temp, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        CLAUDE_PLUGIN_ROOT: root, STUB_LOG: stubLog,
      };
      if (roleMarker !== undefined) env.CODIS_CODEX_ROLE = roleMarker;
      const command = 'docker compose';
      const event = { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd, tool_input: { command } };
      const hook = spawnSync('/bin/sh', ['-c', line], { cwd, env, input: JSON.stringify(event), encoding: 'utf8' });
      assert.equal(hook.status, 0, hook.stderr || String(hook.error));
      assert.equal(hook.stdout, '', 'unexpected denial for marker ' + (roleMarker ?? 'unset'));
      await exec('/bin/bash', ['-c', command], { cwd, env, timeout: 5000 });
      assert.equal(fs.readFileSync(stubLog, 'utf8'), 'called\n');
      t.diagnostic(JSON.stringify({ roleMarker: roleMarker ?? null, hookRc: hook.status, stubCalls: 1 }));
    }
  });
});

test('Stand parsing preserves quoting and Bash escapes around redirections', () => {
  const words = command => parseSeq(command, { stand: true }).map(entry => entry.words);
  assert.deepEqual(words('"2"\\\n>out docker'), [['2', 'docker']]);
  assert.deepEqual(words('\\2\\\n>out docker'), [['2', 'docker']]);
  assert.deepEqual(words('printf "%s" "a\\qb\\\nc"'), [['printf', '%s', 'a\\qbc']]);
});
