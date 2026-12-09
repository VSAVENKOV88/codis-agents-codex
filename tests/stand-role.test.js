'use strict';

require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { parseTasks, taskTable } = require('../scripts/chain-run');
const { fixture, options, client, run } = require('./fixtures/stand-role');

test('R3/R10 validates the shared stand card at the conductor input', () => {
  for (const standAcceptance of ['shared', { mode: 'other' }, { mode: 'shared', overlay: true }]) {
    assert.match(parseTasks(JSON.stringify([{ key: 'a', standAcceptance }])).error || '', /standAcceptance/);
  }
  const task = { key: 'a', standAcceptance: { mode: 'shared' }, standBaseSha: '1'.repeat(40) };
  assert.deepEqual(taskTable({ tasks: parseTasks(JSON.stringify([task])).tasks }).a.standAcceptance, task.standAcceptance);
  assert.equal(taskTable({ tasks: [task] }).a.standBaseSha, task.standBaseSha);
});

test('R1/R5/R8/R9/R13 a fresh full tester gets the installed client and the next HEAD is selected against the same base', async t => {
  const f = fixture(t);
  let privateRoot;
  let callId;
  let launches = 0;
  const agent = f.agent({ launch: async plan => {
    launches++;
    const { CODIS_STAND_BOX: box, CODIS_STAND_ANSWERS: answers, CODIS_STAND_CALL: id } = plan.env;
    assert.ok(box && answers && id && id !== 'stale-call');
    assert.equal(plan.env.STAND_TASK, undefined);
    assert.ok(plan.stdin.includes(client));
    assert.ok(!plan.stdin.includes(box));
    const rootsFlag = plan.argv.find(arg => arg.startsWith('sandbox_workspace_write.writable_roots='));
    assert.deepEqual(JSON.parse(rootsFlag.split('=')[1]), [f.file('task'), box]);
    privateRoot = path.dirname(box);
    callId = id;
    const reply = await run(process.execPath, [client, 'status', 'first'], { env: plan.env });
    assert.equal(JSON.parse(reply.stdout).callId, id);
    assert.equal(fs.existsSync(path.join(privateRoot, 'project.json')), true);
    return { output: '{"ok":true}' };
  } });
  assert.deepEqual(await agent('Test.', options('test:example#1')), { ok: true }, f.records.at(-1)?.error);
  assert.equal(fs.existsSync(privateRoot), false);
  assert.equal(f.records[0].stand.callId, callId);
  assert.equal(f.records[0].stand.selection.headSha, f.head);
  assert.equal(f.records[0].stand.cleanup.confirmed, true);
  const next = f.commit('Dockerfile', 'FROM scratch\n# changed\n');
  await agent('Test again.', options('test:example#2'));
  assert.equal(launches, 1);
  assert.equal(f.records[1].outcome, 'environment');
  assert.equal(f.records[1].stand.selection.reason, 'task-image-changed');
  assert.equal(f.records[1].stand.selection.baseSha, f.base);
  assert.equal(f.records[1].stand.selection.headSha, next);
  assert.notEqual(f.records[1].stand.callId, callId);
  const record = JSON.stringify(f.records);
  for (const secret of [privateRoot, 'project-secret-canary', 'project-output-canary', 'stale-answers'])
    assert.ok(!record.includes(secret));
});

test('R3/G1 a divergent base with identical image files is refused before a probe or channel opening', async t => {
  const f = fixture(t);
  f.git('switch', '-qc', 'divergent', f.base);
  const unrelated = f.commit('other.js', '// different branch\n');
  f.git('switch', '-q', 'task');
  const probe = f.file('probe');
  f.config.stand.status = `touch '${probe}'`;
  f.save();
  let launched = false;
  const agent = f.agent({ task: { ...f.task, standBaseSha: unrelated }, launch: () => { launched = true; } });
  await agent('Test.', options('test:example#1'));
  assert.equal(launched, false);
  assert.equal(fs.existsSync(probe), false);
  assert.equal(f.records[0].stand.selection.reason, 'base-not-ancestor');
  assert.equal(f.records[0].stand.selection.baseSha, unrelated);
  assert.equal(f.records[0].stand.selection.headSha, f.head);
  assert.equal(fs.readdirSync(f.file('state')).some(name => name.startsWith('stand-')), false);
});

test('R2/R8 strips inherited addresses from old, light, Claude and other role launches', async t => {
  const f = fixture(t);
  let launches = 0;
  const launch = plan => {
    launches++;
    for (const name of ['CODIS_STAND_CALL', 'CODIS_STAND_BOX', 'CODIS_STAND_ANSWERS', 'STAND_TASK'])
      assert.equal(plan.env[name], undefined, name);
    return { output: plan.host === 'codex' ? '{"ok":true}' : { ok: true } };
  };
  await f.agent({ launch })('Review.', options('review:example#1'));
  await f.agent({ launch, task: { ...f.task, light: true } })('Light.', options('test:example#1'));
  await f.agent({ launch, task: { ...f.task, standAcceptance: undefined } })('Old.', options('test:example#1'));
  await f.agent({ launch, host: 'claude', commit: undefined })('Claude.', options('test:example#1'));
  assert.equal(launches, 4);
  assert.deepEqual(f.records.map(record => record.outcome), Array(4).fill('ok'));
});

