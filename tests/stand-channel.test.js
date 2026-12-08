'use strict';

require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { openStandService } = require('../scripts/stand-channel-service');
const { publish, readAnswer } = require('../scripts/stand-channel-req');

const generation = 'a'.repeat(32);
const msg = (operation, requestId, gen) => ({
  callId: 'call', requestId, operation, ...(gen ? { generation: gen } : {}),
});
const turn = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, overrides = {}, dependencies = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stand-channel-')));
  const worktree = path.join(root, 'worktree');
  const configPath = path.join(root, 'project.json');
  fs.mkdirSync(worktree);
  fs.writeFileSync(configPath, '{}');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const requests = [];
  let finishReset;
  const adapter = {
    request(input) {
      requests.push(input);
      if (input.operation === 'reset') return new Promise(resolve => { finishReset = resolve; });
      return { rc: 0, phase: input.operation === 'wait' ? 'waiting' : 'holding', generation };
    },
    close: async () => ({ rc: 0, phase: 'released', cleanup: 0 }),
  };
  const options = {
    engine: 'codex', role: 'tester', runId: 'run', taskId: 'task', callId: 'call',
    selection: { decision: 'shared-stand' }, worktree, configPath, channelRoot: root,
    baseSha: generation + 'a'.repeat(8), headSha: generation + 'a'.repeat(8),
    writableRoots: [worktree], env: {},
    ...overrides,
  };
  const service = openStandService(options, {
    openCall: () => adapter, admission: async () => true, ...dependencies,
  });
  t.after(() => service.close({ stop: true }));
  function stage(input) { return publish(service, input); }
  async function send(input) {
    const attempt = stage(input);
    service.scan();
    await turn();
    return readAnswer(service, input, attempt);
  }
  return { root, service, requests, send, stage, finish: value => finishReset(value) };
}

test('CH01–04 validate the trusted call and the complete request before dispatch', async t => {
  const { requests, send } = fixture(t);
  for (const bad of [
    { ...msg('take', 'other'), callId: 'other' },
    msg('deploy', 'deploy'),
    ...['command', 'path', 'env', 'selection', 'config'].map(field => ({ ...msg('take', field), [field]: 'canary' })),
    { ...msg('take', 'invalid'), generation },
  ]) assert.equal((await send(bad)).rc, 64);
  assert.deepEqual(requests, []);
  assert.equal((await send(msg('take', 'take'))).rc, 0);
  assert.equal(requests.length, 1);
});

test('CH02 refused selections and context do not create an adapter', t => {
  for (const override of [
    ...['skip', 'unavailable', 'own-stack-required'].map(decision => ({ selection: { decision } })),
    { role: 'programmer' }, { engine: 'claude' }, { configPath: undefined }, { runId: '' },
  ]) {
    const { service } = fixture(t, override, { openCall: () => assert.fail('started refused call') });
    assert.equal(service.rc, 77);
  }
});

test('CH05/09/10/11 M1 immutable deliveries reserve the first accepted signature', async t => {
  const { service, requests, stage, send } = fixture(t);
  const original = msg('take', 'same');
  const conflict = msg('status', 'same');
  const a = stage(original);
  const b = stage(original);
  const c = stage(conflict);
  assert.equal(new Set([a, b, c]).size, 3);
  assert.deepEqual(requests, []);
  service.scan();
  await turn();
  const answers = [readAnswer(service, original, a), readAnswer(service, original, b), readAnswer(service, conflict, c)];
  const accepted = answers[0].rc === 0;
  assert.equal(answers[1].rc, accepted ? 0 : 64);
  assert.equal(answers[2].rc, accepted ? 64 : 0);
  assert.equal(requests.length, 1);
  assert.equal((await send(accepted ? original : conflict)).rc, 0);
  assert.equal(requests.length, 1);
});

test('CH06/07 complete files only, exact byte cap, no alternate file types or parent links', async t => {
  const { service, root, requests } = fixture(t);
  const { box } = service;
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  const foreign = path.join(outside, 'linked.json');
  fs.writeFileSync(foreign, JSON.stringify(msg('take', 'linked')));
  fs.symlinkSync(outside, path.join(box, 'f'.repeat(32)));
  for (const [index, [id, bytes]] of [
    ['exact', 4096], ['large', 4097], ['different', 50], ['broken', 1], ['hard', 0], ['sym', 0], ['tmp', 0],
  ].entries()) {
    const dir = path.join(box, index.toString(16).padStart(32, '0'));
    fs.mkdirSync(dir);
    const file = path.join(dir, id + '.json');
    if (id === 'hard') fs.linkSync(foreign, file);
    else if (id === 'sym') fs.symlinkSync(foreign, file);
    else if (id === 'tmp') fs.writeFileSync(file + '.tmp', JSON.stringify(msg('take', id)));
    else if (id === 'broken') fs.writeFileSync(file, '{');
    else fs.writeFileSync(file, JSON.stringify(msg('take', id === 'different' ? 'x' : id)).padEnd(bytes));
  }
  service.scan();
  await turn();
  assert.deepEqual(requests, [msg('take', 'exact')]);
  assert.equal(fs.readFileSync(foreign, 'utf8'), JSON.stringify(msg('take', 'linked')));
});

test('CH08/09/19/23 M2 remember a refused ID across recovery and failed response publication', async t => {
  let allowed = false;
  const { service, requests, stage, send } = fixture(t, {}, { admission: async () => allowed });
  const denied = msg('take', 'denied');
  const attempt = stage(denied);
  const publication = path.join(service.answers, attempt + '.json');
  fs.mkdirSync(publication);
  service.scan();
  await turn();
  assert.equal(readAnswer(service, denied, attempt), null);
  fs.rmdirSync(publication);
  allowed = true;
  assert.equal((await send(denied)).rc, 77);
  assert.equal((await send(msg('status', 'denied'))).rc, 64);
  assert.deepEqual(requests, []);
  assert.equal((await send(msg('take', 'fresh'))).rc, 0);
});

test('CH13/19/24 status during blocked admission, busy reset and no late spawn after stop', async t => {
  let unblock;
  const { service, requests, stage, send } = fixture(t, {}, {
    admission: operation => operation === 'take' || new Promise(resolve => { unblock = resolve; }),
  });
  await send(msg('take', 'take'));
  const reset = msg('reset', 'reset', generation);
  stage(reset);
  service.scan();
  await turn();
  assert.equal((await send(msg('status', 'status'))).rc, 0);
  assert.equal((await send(msg('reset', 'busy', generation))).rc, 75);
  const stopped = service.close({ stop: true });
  unblock(true);
  await stopped;
  assert.deepEqual(requests.map(r => r.operation), ['take', 'status']);
});

test('CH20/21 replies bind delivery, call and signature and hide adapter details', async t => {
  const { service, send } = fixture(t, {}, { openCall: () => ({
    request: () => ({ rc: 0, phase: 'holding', generation, output: 'canary', error: 'canary' }),
    close: async () => ({ rc: 0 }),
  }) });
  const input = msg('status', 'status');
  const answer = await send(input);
  assert.equal(JSON.stringify(answer).includes('canary'), false);
  assert.equal(readAnswer(service, { ...input, callId: 'another' }, answer.delivery), null);
  assert.equal(readAnswer(service, msg('take', 'status'), answer.delivery), null);
});
