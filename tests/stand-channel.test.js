'use strict';

require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { execFileSync } = require('node:child_process');
const { openStandService, createLaunches } = require('../scripts/stand-channel-service');
const { publish, readAnswer, request } = require('../scripts/stand-channel-req');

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
    ...(typeof overrides === 'function' ? overrides({ root, worktree, configPath }) : overrides),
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
    return readAnswer(service, input, attempt) || JSON.parse(
      fs.readFileSync(path.join(service.answers, attempt + '.json'), 'utf8'),
    );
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

test('CH02 refused selections and context retain their reason without creating an adapter', async t => {
  for (const [override, reason] of [
    ...[
      ['skip', 'docker-not-needed'], ['unavailable', 'image-stale'], ['unavailable', 'head-changed'],
      ['own-stack-required', 'task-image-changed'], ['skip', undefined],
    ].map(([decision, reason]) => [{ selection: { decision, reason } }, reason ?? decision]),
    [{ selection: undefined }, 'missing-selection'],
    ...[{ role: 'programmer' }, { engine: 'claude' }, { configPath: undefined }, { runId: '' }]
      .map(override => [override, 'invalid-context']),
  ]) {
    await t.test(reason === 'invalid-context' ? 'invalid ' + Object.keys(override)[0] : reason, async t => {
      let adapterCalls = 0;
      const { root, service } = fixture(t, override, { openCall: () => { adapterCalls++; } });
      const expected = { rc: 77, phase: 'denied', reason };
      const { close, ...outcome } = service;
      assert.equal(adapterCalls, 0);
      assert.equal(fs.existsSync(path.join(root, 'stand-run.task.call')), false);
      assert.deepEqual(outcome, expected);
      assert.deepEqual(await close(), expected);
    });
  }
});

for (const protectedPath of ['channel', 'config']) {
  test(`CH08 rejects a protected ${protectedPath} path under a role write root before copying`, async t => {
    let adapterCalls = 0;
    let callRoot;
    const { service } = fixture(t, ({ root, worktree, configPath }) => {
      const writable = path.join(root, 'writable');
      fs.mkdirSync(writable);
      const channelRoot = protectedPath === 'channel' ? writable : root;
      const source = protectedPath === 'config' ? path.join(writable, 'project.json') : configPath;
      if (source !== configPath) fs.renameSync(configPath, source);
      callRoot = path.join(channelRoot, 'stand-run.task.call');
      return { channelRoot, configPath: source, writableRoots: [worktree, writable] };
    }, { openCall: () => { adapterCalls++; } });
    assert.equal(fs.existsSync(callRoot), false);
    assert.equal(adapterCalls, 0);
    assert.deepEqual(await service.close(), { rc: 77, phase: 'denied', reason: 'role-writable-path' });
  });
}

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
  fs.symlinkSync(outside, path.join(box, 'f'.repeat(32) + '.linked'));
  for (const [index, [id, bytes]] of [
    ['exact', 4096], ['large', 4097], ['different', 50], ['broken', 1], ['hard', 0], ['sym', 0], ['fifo', 0], ['tmp', 0],
  ].entries()) {
    const dir = path.join(box, index.toString(16).padStart(32, '0') + '.' + id);
    fs.mkdirSync(dir);
    const file = path.join(dir, id + '.json');
    if (id === 'hard') fs.linkSync(foreign, file);
    else if (id === 'sym') fs.symlinkSync(foreign, file);
    else if (id === 'fifo') execFileSync('mkfifo', [file]);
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
  const fresh = msg('take', 'fresh');
  const freshAttempt = stage(fresh);
  const freshAnswer = path.join(service.answers, freshAttempt + '.json');
  fs.mkdirSync(freshAnswer);
  service.scan();
  await turn();
  assert.deepEqual(requests, [fresh]);
  assert.equal(readAnswer(service, fresh, freshAttempt), null);
  fs.rmdirSync(freshAnswer);
  assert.equal((await send(fresh)).rc, 0);
  assert.deepEqual(requests, [fresh]);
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

test('CH07 M3 reject a delivery directory replaced between its check and open', async t => {
  const { root, service, requests } = fixture(t);
  const input = msg('take', 'victim');
  const attempt = publish(service, input);
  const dir = path.join(service.box, attempt + '.' + input.requestId);
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  const file = path.join(outside, 'victim.json');
  fs.writeFileSync(file, JSON.stringify(input) + ' ');
  const inode = fs.statSync(file).ino;
  const open = fs.openSync;
  const read = fs.readSync;
  let swapped = false;
  let foreignRead = false;
  fs.openSync = function (name, ...args) {
    if (!swapped && (name === dir || name === path.join(dir, 'victim.json'))) {
      swapped = true;
      fs.renameSync(dir, dir + '.saved');
      fs.symlinkSync(outside, dir);
    }
    return open(name, ...args);
  };
  fs.readSync = function (fd, ...args) {
    if (fs.fstatSync(fd).ino === inode) foreignRead = true;
    return read(fd, ...args);
  };
  try { service.scan(); } finally {
    fs.openSync = open;
    fs.readSync = read;
  }
  await turn();
  assert.equal(swapped, true);
  assert.equal(foreignRead, false);
  assert.deepEqual(requests, []);
});

test('CH22/24 CLI return codes, bounded client wait and retrieval with the original ID', async t => {
  const { service, requests, send, finish } = fixture(t);
  const cli = require.resolve('../scripts/stand-channel-req');
  for (const [args, expected] of [[['status'], 77], [['deploy', 'id'], 64]]) {
    let output;
    try {
      output = execFileSync(process.execPath, [cli, ...args], {
        env: expected === 77 ? {} : {
          CODIS_STAND_CALL: service.callId, CODIS_STAND_BOX: service.box, CODIS_STAND_ANSWERS: service.answers,
        },
      });
    } catch (error) {
      assert.equal(error.status, expected);
      output = error.stdout;
    }
    assert.equal(JSON.parse(String(output)).rc, expected);
  }

  let elapsed = 0;
  const input = msg('reset', 'reset', generation);
  const pending = await request(service, input, {
    now: () => elapsed,
    sleep: async ms => { service.scan(); await turn(); elapsed += ms; },
  });
  assert.equal(elapsed, 30_000);
  assert.deepEqual(pending, { callId: 'call', requestId: 'reset', rc: 75, phase: 'pending' });
  assert.deepEqual(requests, [input]);
  finish({ rc: 9, phase: 'holding' });
  await turn();
  assert.equal((await send(input)).rc, 9);
  assert.deepEqual(requests, [input]);
  await service.close();
  assert.equal((await request(service, input)).phase, 'closed');
});

function ticketFixture(t, { deferHolderExit = false, denyResetInterrupt = false, admission, ...dependencies } = {}) {
  const children = [];
  const signals = [];
  const attempts = [];
  let pid = 100;
  const launches = createLaunches({
    kill(group, signal) {
      const child = children.find(child => -child.pid === group);
      if (!child || child.exited) throw Object.assign(new Error(), { code: 'ESRCH' });
      if (signal === 'SIGKILL') {
        signals.push(child.operation);
        if (denyResetInterrupt && child.operation === 'reset') {
          throw Object.assign(new Error(), { code: 'EPERM' });
        }
        if (!deferHolderExit || child.operation !== 'take') child.finish(null, 'SIGKILL');
      }
    },
    start(file, args) {
      const child = new EventEmitter();
      child.pid = ++pid;
      child.operation = args[2];
      child.stdout = new PassThrough();
      child.stdio = [null, child.stdout, null, new PassThrough()];
      child.finish = (rc, signal) => {
        child.exited = true;
        child.emit('close', rc, signal);
      };
      child.kill = () => child.finish(null, 'SIGTERM');
      child.unref = () => {};
      children.push(child);
      return child;
    },
    ...dependencies,
  });
  const spawn = launches.spawn;
  launches.spawn = (file, args, options, operation) => {
    attempts.push(operation);
    return spawn(file, args, options, operation);
  };
  const result = fixture(t, {}, {
    launches, openCall: require('../scripts/stand-ticket').openCall,
    ...(admission && { admission }),
  });
  const latest = op => children.filter(child => child.operation === op).at(-1);
  return { ...result, attempts, signals, latest };
}

test('CH11/12/14 waiting replay is frozen at the wait slice and cancel stops only waiting', async t => {
  const { service, attempts, latest, stage, send } = ticketFixture(t);
  const take = await send(msg('take', 'take'));
  assert.equal(take.phase, 'waiting');
  const input = msg('wait', 'wait', take.generation);
  const delivery = stage(input);
  let expire;
  const timer = global.setTimeout;
  global.setTimeout = (callback, ms, ...args) => {
    if (ms === 25_000) {
      expire = () => callback(...args);
      return undefined;
    }
    return timer(callback, ms, ...args);
  };
  try {
    service.scan();
    await turn();
  } finally { global.setTimeout = timer; }
  assert.equal(readAnswer(service, input, delivery), null);
  expire();
  await turn();
  const waiting = readAnswer(service, input, delivery);
  assert.equal(waiting.phase, 'waiting');
  latest('take').stdio[3].end('1.001\n');
  await turn();
  assert.equal((await send(input)).phase, 'waiting');
  assert.equal((await send(msg('wait', 'fresh', take.generation))).phase, 'holding');
  assert.equal((await send(msg('cancel', 'too-late', take.generation))).rc, 77);
  assert.deepEqual(attempts, ['take']);
});

test('CH20 late release of a known generation in the same call leaves its successor holding', async t => {
  const { service, latest, stage, send, attempts } = ticketFixture(t);
  const first = await send(msg('take', 'first'));
  latest('take').stdio[3].end('1.001\n');
  await turn();
  const release = msg('release', 'release-first', first.generation);
  const delivery = stage(release);
  service.scan();
  await turn();
  latest('release').stdout.write('stand fixture: released ticket\n');
  latest('release').finish(0);
  latest('take').finish(0);
  await turn();
  assert.equal(readAnswer(service, release, delivery)?.phase, 'released');

  const second = await send(msg('take', 'second'));
  assert.notEqual(first.generation, second.generation);
  const successor = latest('take');
  successor.stdio[3].end('2.001\n');
  await turn();
  const stale = msg('release', 'stale-release', first.generation);
  const replay = stage(stale);
  service.scan();
  await turn();
  assert.deepEqual(attempts, ['take', 'release', 'take']);
  const old = readAnswer(service, stale, replay);
  assert.equal(old?.rc, 0);
  assert.equal(old?.generation, first.generation);
  assert.equal(old?.phase, 'released');
  const current = await send(msg('wait', 'current', second.generation));
  assert.equal(current.phase, 'holding');
  assert.equal(current.generation, second.generation);
  assert.equal(current.cleanup, undefined);
  assert.equal(successor.exited, undefined);
});

test('CH20 busy release waits for the cleanup result even after the holder exits', async t => {
  let admitReset;
  const resetGate = new Promise(resolve => { admitReset = resolve; });
  const { service, latest, stage, send, attempts } = ticketFixture(t, {
    admission: operation => operation === 'reset' ? resetGate : true,
  });
  const { generation: gen } = await send(msg('take', 'take'));
  latest('take').stdio[3].end('1.001\n');
  await turn();

  const release = msg('release', 'first-release', gen);
  const releaseDelivery = stage(release);
  service.scan();
  await turn();
  latest('take').finish(0);
  await turn();
  assert.equal(readAnswer(service, release, releaseDelivery), null);

  const busy = msg('release', 'busy-release', gen);
  const reset = msg('reset', 'blocked-reset', gen);
  const resetDelivery = stage(reset);
  service.scan();
  await turn();
  try {
    const { delivery, ...reply } = await send(busy);
    assert.match(delivery, /^[a-f0-9]{32}$/);
    assert.deepEqual(reply, { callId: 'call', requestId: 'busy-release', rc: 75 });
    assert.deepEqual(attempts, ['take', 'release']);

    latest('release').stdout.write('stand: reset failed at release fixture\n');
    latest('release').finish(11);
    await turn();
    const outcome = readAnswer(service, release, releaseDelivery);
    assert.equal(outcome.rc, 11);
    assert.equal(outcome.cleanup, 11);
    const saved = await send(msg('release', 'completed-release', gen));
    assert.equal(saved.rc, 0);
    assert.equal(saved.generation, gen);
    assert.equal(saved.phase, 'released');
    assert.equal(saved.cleanup, 11);
    assert.equal(saved.clean, false);
  } finally {
    admitReset(true);
    await turn();
  }
  assert.equal(readAnswer(service, reset, resetDelivery).rc, 77);
  assert.equal((await send(busy)).rc, 75);
  assert.deepEqual(attempts, ['take', 'release']);
});

test('CH16/18/20/26 ordinary close waits for the holder after release and preserves both codes', async t => {
  const { service, latest, stage, send } = ticketFixture(t);
  const take = await send(msg('take', 'take'));
  latest('take').stdio[3].end('1.001\n');
  await turn();
  stage(msg('reset', 'reset', take.generation));
  service.scan();
  await turn();
  latest('reset').finish(9);
  await turn();
  let finished = false;
  const closing = service.close().then(result => { finished = true; return result; });
  latest('release').stdout.write('stand: reset failed at release fixture\n');
  latest('release').finish(11);
  await turn();
  assert.equal(finished, false);
  latest('take').finish(0);
  const result = await closing;
  assert.equal(result.rc, 11);
  assert.equal(result.operationRc, 9);
  assert.equal(result.cleanup, 11);
});

test('CH18 a failed release preserves the prior operation code without claiming cleanup', async t => {
  const { service, latest, stage, send } = ticketFixture(t);
  const take = await send(msg('take', 'take'));
  latest('take').stdio[3].end('1.001\n');
  await turn();
  stage(msg('reset', 'reset', take.generation));
  service.scan();
  await turn();
  latest('reset').finish(9);
  await turn();
  const release = msg('release', 'release', take.generation);
  const delivery = stage(release);
  service.scan();
  await turn();
  latest('release').finish(11);
  await turn();
  const outcome = readAnswer(service, release, delivery);
  assert.equal(outcome.rc, 11);
  assert.equal(outcome.cleanup, 'unconfirmed');
  assert.equal(outcome.operationRc, 9);
});

test('CH25 G2 stop over close signals commands first before advancing the deadline', async t => {
  let wake;
  const { service, latest, stage, send, signals, attempts } = ticketFixture(t, {
    deferHolderExit: true,
    now: () => 0,
    sleep: () => new Promise(resolve => { wake = resolve; }),
  });
  const take = await send(msg('take', 'take'));
  latest('take').stdio[3].end('1.001\n');
  await turn();
  stage(msg('reset', 'reset', take.generation));
  stage(msg('status', 'status'));
  service.scan();
  await turn();
  const closing = service.close();
  const stopped = service.close({ stop: true });
  let attemptedRelease;
  try {
    assert.deepEqual(new Set(signals.slice(0, -1)), new Set(['reset', 'status']));
    assert.equal(signals.at(-1), 'take');
    assert.equal(service.close({ stop: true }), stopped);
    await turn();
    attemptedRelease = attempts.includes('release');
  } finally {
    for (const operation of ['reset', 'status', 'take']) {
      const child = latest(operation);
      if (!child.exited) child.finish(null, 'SIGKILL');
    }
    wake?.();
  }
  assert.equal((await stopped).cleanup, 'unconfirmed');
  assert.equal((await closing).cleanup, 'unconfirmed');
  assert.equal(attemptedRelease, false);
});

test('CH18/25 stop timeout measures one 30 second window and keeps the primary code', async t => {
  let elapsed = 0;
  let wake;
  const { service, latest, stage, send } = ticketFixture(t, {
    now: () => elapsed,
    sleep: ms => new Promise(resolve => { wake = () => { elapsed += ms; resolve(); }; }),
    kill: () => { throw Object.assign(new Error(), { code: 'EPERM' }); },
  });
  const take = await send(msg('take', 'take'));
  latest('take').stdio[3].end('1.001\n');
  await turn();
  stage(msg('reset', 'reset', take.generation));
  service.scan();
  await turn();
  latest('reset').finish(9);
  await turn();
  const stopping = service.close({ stop: true });
  while (elapsed < 30_000) {
    wake();
    await turn();
    assert.equal(service.close({ stop: true }), stopping);
  }
  const result = await stopping;
  assert.equal(elapsed, 30_000);
  assert.equal(result.rc, 75);
  assert.equal(result.operationRc, 9);
  assert.equal(result.cleanup, 'unconfirmed');
});

test('CH14 cancellation before readiness wins over notification already in transit', async t => {
  const { service, latest, stage, send } = ticketFixture(t);
  const take = await send(msg('take', 'take'));
  const child = latest('take');
  child.kill = () => child.stdio[3].end('1.001\n');
  const cancel = msg('cancel', 'cancel', take.generation);
  const delivery = stage(cancel);
  service.scan();
  await turn();
  child.finish(143);
  await turn();
  const result = readAnswer(service, cancel, delivery);
  assert.equal(result.phase, 'cancelled');
  assert.equal(result.rc, 143);
  assert.equal(result.cleanup, 'unconfirmed');
});

test('CH15 a revoked holder interrupts the active reset without a cleanliness claim', async t => {
  const { service, latest, stage, send, signals } = ticketFixture(t);
  const take = await send(msg('take', 'take'));
  latest('take').stdio[3].end('1.001\n');
  await turn();
  const reset = msg('reset', 'reset', take.generation);
  const delivery = stage(reset);
  service.scan();
  await turn();
  latest('take').finish(0);
  await turn();
  const outcome = readAnswer(service, reset, delivery);
  assert.equal(outcome.phase, 'revoked');
  assert.equal(outcome.rc, 77);
  assert.equal(outcome.cleanup, 'unconfirmed');
  assert.deepEqual(signals, ['reset']);
});

test('CH13/24 joining a pending release and retrying a timed-out delivery launch only one release', async t => {
  const { service, latest, stage, send, attempts } = ticketFixture(t);
  const { generation: gen } = await send(msg('take', 'take'));
  latest('take').stdio[3].end('1.001\n');
  await turn();

  const first = msg('release', 'first-release', gen);
  let elapsed = 0;
  assert.deepEqual(await request(service, first, {
    now: () => elapsed,
    sleep: async ms => { service.scan(); await turn(); elapsed += ms; },
  }), { callId: 'call', requestId: first.requestId, rc: 75, phase: 'pending' });
  assert.equal(elapsed, 30_000);
  const retry = stage(first);
  const second = msg('release', 'second-release', gen);
  const joined = stage(second);
  const status = msg('status', 'during-release');
  const observation = stage(status);
  service.scan();
  await turn();
  latest('status').finish(0);
  await turn();
  assert.equal(readAnswer(service, status, observation)?.phase, 'releasing');
  assert.equal(readAnswer(service, first, retry), null);
  assert.equal(readAnswer(service, second, joined), null);
  assert.deepEqual(attempts, ['take', 'release', 'status']);

  latest('release').stdout.write('stand fixture: released ticket\n');
  latest('release').finish(0);
  latest('take').finish(0);
  await turn();
  for (const [input, delivery] of [[first, retry], [second, joined]]) {
    const result = readAnswer(service, input, delivery);
    assert.equal(result?.phase, 'released');
    assert.equal(result?.cleanup, 0);
    assert.equal(result?.rc, 0);
  }
});

test('CH18 ordinary close after holder revocation preserves an already returned reset error', async t => {
  const { service, latest, stage, send } = ticketFixture(t);
  const { generation: gen } = await send(msg('take', 'take'));
  latest('take').stdio[3].end('1.001\n');
  await turn();
  const reset = msg('reset', 'failed-reset', gen);
  const delivery = stage(reset);
  service.scan();
  await turn();
  latest('reset').finish(9);
  await turn();
  assert.equal(readAnswer(service, reset, delivery)?.rc, 9);

  latest('take').finish(0);
  await turn();
  const outcome = await service.close();
  assert.equal(outcome.phase, 'revoked');
  assert.equal(outcome.rc, 77);
  assert.equal(outcome.cleanup, 'unconfirmed');
  assert.equal(outcome.operationRc, 9, 'the completed reset error must survive holder revocation');
});

test('CH18 ordinary close preserves a reset error when the holder exits during close', async t => {
  const { service, latest, stage, send, attempts } = ticketFixture(t);
  const { generation: gen } = await send(msg('take', 'take'));
  const holder = latest('take');
  holder.stdio[3].end('1.001\n');
  await turn();
  const reset = msg('reset', 'failed-reset', gen);
  const delivery = stage(reset);
  service.scan();
  await turn();

  const closing = service.close();
  await turn();
  assert.equal(readAnswer(service, reset, delivery), null);
  latest('reset').finish(9);
  holder.finish(0);
  await turn();

  assert.deepEqual(attempts, ['take', 'reset']);
  assert.equal(readAnswer(service, reset, delivery)?.rc, 9);
  const outcome = await closing;
  assert.equal(outcome.phase, 'revoked');
  assert.equal(outcome.rc, 77);
  assert.equal(outcome.cleanup, 'unconfirmed');
  assert.equal(outcome.operationRc, 9);
});

test('CH18 ordinary close after revocation retains the result of a reset still in flight', async t => {
  const { service, latest, stage, send, attempts, signals } = ticketFixture(t, { denyResetInterrupt: true });
  const { generation: gen } = await send(msg('take', 'take'));
  const holder = latest('take');
  holder.stdio[3].end('1.001\n');
  await turn();
  const reset = msg('reset', 'pending-reset', gen);
  const resetDelivery = stage(reset);
  service.scan();
  await turn();
  const child = latest('reset');
  holder.finish(0);
  await turn();

  let closing;
  try {
    const status = msg('status', 'revoked');
    const statusDelivery = stage(status);
    service.scan();
    await turn();
    latest('status').finish(0);
    await turn();
    assert.equal(readAnswer(service, status, statusDelivery)?.phase, 'revoked');
    assert.deepEqual(signals, ['reset']);
    closing = service.close();
    await turn();
    assert.equal(readAnswer(service, reset, resetDelivery), null);
  } finally {
    child.finish(9);
  }
  assert.deepEqual(await closing, { phase: 'revoked', generation: gen, rc: 77, clean: false,
    cleanup: 'unconfirmed', operationRc: 9 });
  assert.deepEqual(attempts, ['take', 'reset', 'status']);
});

for (const phase of ['waiting', 'issuing']) {
  test(`CH17 stop during ${phase} interrupts concurrent status commands and ignores late readiness`, async t => {
    const { service, latest, stage, send, signals, attempts } = ticketFixture(t);
    const { generation: gen } = await send(msg('take', 'take'));
    const holder = latest('take');
    if (phase === 'issuing') {
      const sample = msg('status', 'issuing-sample');
      const delivery = stage(sample);
      service.scan();
      await turn();
      latest('status').stdout.write(`owner ${holder.pid}\n`);
      latest('status').finish(0);
      await turn();
      assert.equal(readAnswer(service, sample, delivery)?.phase, phase);
    }

    for (const id of ['observe-1', 'observe-2']) stage(msg('status', id));
    const wait = msg('wait', 'wait', gen);
    const delivery = stage(wait);
    service.scan();
    await turn();
    assert.equal(readAnswer(service, wait, delivery), null);
    holder.stdio[3].write('1.001\n');
    const stopped = service.close({ stop: true });
    assert.deepEqual(signals, ['status', 'status', 'take']);
    holder.stdio[3].emit('end');
    const outcome = await stopped;
    await turn();
    assert.equal(outcome.phase, phase);
    assert.equal(outcome.cleanup, 'unconfirmed');
    assert.equal(readAnswer(service, wait, delivery)?.phase, 'closed');
    assert.equal(attempts.at(-1), 'status');
  });
}

test('CH19/M2 a lost reset refusal survives restored admission and a conflicting delivery', async t => {
  let headMatches = false;
  const { service, requests, stage, send, finish } = fixture(t, {}, { admission: () => headMatches });
  const stale = msg('reset', 'stale-reset', generation);
  const delivery = stage(stale);
  const answer = path.join(service.answers, delivery + '.json');
  fs.mkdirSync(answer);
  service.scan();
  await turn();
  assert.equal(readAnswer(service, stale, delivery), null);
  fs.rmdirSync(answer);

  headMatches = true;
  assert.equal((await send(stale)).rc, 77);
  assert.equal((await send(msg('reset', stale.requestId, 'b'.repeat(32)))).rc, 64);
  assert.deepEqual(requests, []);
  const fresh = msg('reset', 'fresh-reset', generation);
  const freshDelivery = stage(fresh);
  service.scan();
  await turn();
  assert.deepEqual(requests, [fresh]);
  finish({ rc: 0, phase: 'holding' });
  await turn();
  assert.equal(readAnswer(service, fresh, freshDelivery)?.rc, 0);
});
