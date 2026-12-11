'use strict';

require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createAgent } = require('../scripts/role-exec');
const { client, fixture, options, run } = require('./fixtures/stand-role');
const { install } = require('./fixtures/codex-home');
const { lockDir, ownerFile } = require('../scripts/train-lock');

const receiver = require.resolve('./fixtures/role-exec/stand-marker-receiver');
const adapter = require.resolve('../scripts/role-exec');
const standKeys = ['CODIS_STAND_CALL', 'CODIS_STAND_BOX', 'CODIS_STAND_ANSWERS'];
const heavyKeys = ['CODIS_HEAVY_BOX', 'CODIS_HEAVY_ANSWERS'];
const marker = 'CODIS_CODEX_ROLE';

test('4.2a diagnostic receiver through the role adapter', async t => {
  const f = fixture(t);
  const root = f.file('');
  t.after(() => {
    assert.equal(fs.existsSync(root), false, 'fixture cleanup');
    t.diagnostic('fixture cleanup: confirmed');
  });
  const worktree = f.file('worktree');
  const taskDir = f.file('task');
  const env = Object.freeze({ ...f.env, DIAGNOSTIC_DIR: root });
  const marked = Object.freeze({ ...env, [marker]: '1' });
  const coordinatorContext = Object.fromEntries(
    Object.entries(env).filter(([key]) => !standKeys.includes(key) && key !== 'STAND_TASK'));
  const liveRoleContext = () => Object.fromEntries([marker, ...standKeys, 'STAND_TASK']
    .filter(key => key in process.env).map(key => [key, process.env[key]]));
  const parentMarker = process.env[marker];
  const ordinaryTask = { ...f.task, standAcceptance: undefined };
  f.stub('diagnostic-cli', 'exec "' + process.execPath + '" "' + receiver + '" "$@"');
  const bin = f.file('bin/diagnostic-cli');
  const stubLog = f.file('stub.log');
  f.stub('docker', 'printf "%s\\n" stub >> "' + stubLog + '"');
  const stubCount = () => fs.existsSync(stubLog) ? fs.readFileSync(stubLog, 'utf8').trim().split('\n').length : 0;
  install(f.file('codex'));
  fs.writeFileSync(f.file('codex/fake-hooks.json'), JSON.stringify({ trust: 'trusted' }));

  const hookConfig = f.file('worktree/.claude/codis-agents.json');
  fs.mkdirSync(path.dirname(hookConfig));
  fs.writeFileSync(hookConfig, JSON.stringify({ repoDir: worktree, worktreeRoot: root, sharedDir: root, protectedBranches: ['main'] }));
  fs.mkdirSync(lockDir(root), { recursive: true });
  fs.writeFileSync(ownerFile(lockDir(root)), JSON.stringify({ pid: process.pid, host: os.hostname(), base: 'task' }));

  function agent(overrides) {
    const cfg = f.agentConfig({ env, preconditionsByConductor: true, ceilingMs: 12000, ...overrides });
    delete cfg.launch;
    cfg.codex.bin = bin;
    cfg.claude = { bin };
    return createAgent(cfg);
  }

  function input(id, fields = {}) {
    fs.writeFileSync(f.file(id + '.input'), JSON.stringify({ command: 'docker', cwd: worktree, ...fields }));
  }

  function readOutput(id) {
    const record = JSON.parse(fs.readFileSync(f.file(id + '.result'), 'utf8'));
    assert.deepEqual(record.event, { name: 'PreToolUse', tool: 'Bash', inputKeys: ['command'] });
    assert.equal(record.hookRc, 0);
    return record;
  }

  function output(id, extra) {
    const record = readOutput(id);
    const { event, marker, cwdMatches, hookRc, decision, channelKeys, heavyKeys, network, stubRc, client } = record;
    t.diagnostic(JSON.stringify({
      id, event, marker, cwdMatches, hookRc, hookDecision: decision?.permissionDecision ?? null,
      channelKeys, heavyKeys, network, stubRc, stubCount: stubCount(), ...extra,
      ...(client && { client: {
        rc: client.rc, phase: client.phase, requestMatches: client.requestMatches, callMatches: client.callMatches,
      } }),
    }));
    return record;
  }

  async function launchRole(id, kind, { shared, host = 'codex', inputEnv = env, fields, agentType } = {}) {
    input(id, fields);
    const channels = host === 'codex' ? {
      commit: f.agentConfig().commit,
      heavy: { config: f.file('project.json'), kinds: {} },
    } : { commit: undefined };
    const call = agent({ host, env: inputEnv, task: shared ? f.task : ordinaryTask, ...channels });
    const answer = await call('Observe ' + id + '.', { ...options(kind + ':example#' + id), ...(agentType && { agentType }) });
    assert.deepEqual(answer, { ok: true }, f.records.find(record => record.label.endsWith('#' + id))?.error);
  }

  async function role(id, kind, settings) {
    await launchRole(id, kind, settings);
    return output(id);
  }

  async function coordinator(id, fields) {
    input(id, fields);
    await run(process.execPath, [receiver, 'coordinate', id], { cwd: worktree, env: { ...coordinatorContext, ...liveRoleContext() } });
    return output(id);
  }

  function checkMarked(record, keys, network) {
    assert.deepEqual(record.heavyKeys, network.length ? heavyKeys : [], 'unexpected heavy channel keys at receiver');
    assert.equal(record.marker, '1', 'role marker missing at receiver');
    assert.deepEqual(record.channelKeys, keys);
    assert.deepEqual(record.network, network);
  }

  function checkReply(record) {
    assert.equal(record.client.rc, 0);
    assert.equal(record.client.requestMatches, true);
    assert.equal(record.client.callMatches, true);
    assert.match(record.client.delivery, /^[a-f0-9]{32}$/);
  }

  for (const kind of ['pre', 'analyst', 'usecases', 'review', 'sec', 'prog', 'test', 'shared']) {
    await t.test('H1.' + kind, async () => {
      const writableRole = ['prog', 'test', 'shared'].includes(kind);
      const eventCwd = writableRole || kind === 'review' ? worktree : taskDir;
      const record = await role(kind, kind === 'shared' ? 'test' : kind, {
        shared: kind === 'shared', fields: { cwd: eventCwd },
        agentType: kind === 'usecases' ? 'codis-agents:analyst' : undefined,
      });
      assert.equal(record.cwdMatches, kind !== 'review');
      checkMarked(record, kind === 'shared' ? standKeys : [], writableRole ? [kind !== 'prog'] : []);
    });
  }

  await t.test('H8.closed', async () => {
    const record = await role('closed', 'test', { fields: { command: `node "${client}" status`, requestId: 'closed' } });
    assert.equal(record.decision, null);
    assert.deepEqual(record.channelKeys, []);
    assert.deepEqual([record.client.rc, record.client.phase], [77, 'closed']);
  });

  await t.test('H11', async () => {
    const record = await coordinator('coordinator', { runStub: true });
    assert.equal(record.marker, null);
    assert.deepEqual(record.channelKeys, [], 'initial coordinator inherited a stand channel');
    assert.equal(record.stubRc, 0);
    assert.equal(stubCount(), 1);
    const result = await run(process.execPath, [adapter, 'check', '--host', 'codex', '--bin', bin, '--home', f.file('codex'), '--cwd', worktree], { env: marked });
    assert.equal(JSON.parse(result.stdout).version, '0.174.0');
    const trace = fs.readFileSync(f.file('check.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(trace.map(entry => entry.mode), ['--version', 'login', 'app-server', 'debug']);
    assert.ok(trace.every(entry => entry.marker === null), 'check passed the marker to its CLI');
    assert.equal(marked[marker], '1');
    t.diagnostic(JSON.stringify({ id: 'H11.check', rc: 0, cliTrace: trace }));
  });

  await t.test('H12', async () => {
    input('nested', { runStub: true });
    await launchRole('nested-parent', 'test', { shared: true, fields: { nested: 'nested' } });
    const { nested } = readOutput('nested-parent');
    const record = output('nested', { adapterInput: nested, parentUnchanged: true });
    assert.equal(nested.marker, '1', 'nested adapter did not inherit the Codex role marker');
    assert.deepEqual(nested.channelKeys, standKeys, 'nested adapter did not inherit the live stand channel');
    assert.equal(record.stubRc, 0);
    assert.equal(stubCount(), 2);
    assert.equal(record.marker, null);
    assert.deepEqual(record.channelKeys, [], 'nested Claude inherited a stand channel');
  });

  await t.test('H12.push', async () => {
    const record = await coordinator('push', { command: 'git push origin main' });
    assert.equal(record.decision?.permissionDecision, 'deny');
    assert.match(record.decision.permissionDecisionReason, /main is protected/);
  });

  await t.test('H12.train', async () => {
    const record = await role('train', 'review', { host: 'claude', inputEnv: marked, fields: { command: 'git branch -f task HEAD' } });
    assert.equal(record.decision?.permissionDecision, 'deny');
    assert.match(record.decision.permissionDecisionReason, /holds the train lock/);
  });

  await t.test('H13', async () => {
    const [a, b] = await Promise.all(['first', 'second'].map((id, i, peers) =>
      role(id, 'test', { shared: true, fields: { requestId: id, peer: peers[1 - i] } })));
    checkReply(a);
    checkReply(b);
    assert.notEqual(a.client.delivery, b.client.delivery, 'the roles received the same delivery');
    for (const key of standKeys) {
      assert.ok(a.channel[key] !== b.channel[key], 'shared roles received the same ' + key);
    }
    checkMarked(a, standKeys, [true]);
    checkMarked(b, standKeys, [true]);
    assert.equal(env[marker], undefined);
    assert.equal(process.env[marker], parentMarker);
  });

  await t.test('H14', async () => {
    const after = await coordinator('after-close', { runStub: true });
    assert.equal(after.marker, null);
    assert.deepEqual(after.channelKeys, [], 'next coordinator inherited a closed stand channel');
    assert.equal(after.stubRc, 0);
    assert.equal(stubCount(), 3);
    assert.equal(env[marker], undefined);
    assert.equal(process.env[marker], parentMarker);
    assert.equal(fs.readdirSync(f.file('state')).some(name => name.startsWith('stand-')), false);
  });
});
