'use strict';

require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { parseTasks, taskTable } = require('../scripts/chain-run');
const { createAgent } = require('../scripts/role-exec');
const { fixture, options, client, run } = require('./fixtures/stand-role');

async function until(fn) {
  for (let i = 0; i < 180; i++, await delay(20)) {
    const value = fn();
    if (value) return value;
  }
  assert.fail('fixture did not reach its barrier');
}

test('R3/R10 validates the shared stand card at the conductor input', () => {
  for (const standAcceptance of ['shared', { mode: 'other' }, { mode: 'shared', overlay: true }]) {
    assert.match(parseTasks(JSON.stringify([{ key: 'a', standAcceptance }])).error || '', /standAcceptance/);
  }
  assert.match(parseTasks('[{"key":"a","standAcceptance":{"mode":"shared"},"STAND_TASK":"/overlay"}]').error, /overlays/);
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
    const profile = plan.argv.find(arg => arg.startsWith('permissions.codis-stand-tester='));
    assert.ok(profile.includes(`filesystem={${JSON.stringify(f.file('task'))}="write",${JSON.stringify(box)}="write"}`));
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
  await f.agent({ launch })('Analyze.', options('analyst:example#1'));
  await f.agent({ launch })('Program.', options('prog:example#1'));
  await f.agent({ launch })('Review.', options('review:example#1'));
  await f.agent({ launch, task: { ...f.task, mode: 'light', stack: undefined } })('Light.', options('test:example#1'));
  await f.agent({ launch, task: { ...f.task, standAcceptance: undefined } })('Old.', options('test:example#1'));
  await f.agent({ launch, host: 'claude', commit: undefined })('Claude.', options('test:example#1'));
  assert.equal(launches, 6);
  assert.deepEqual(f.records.map(record => record.outcome), Array(6).fill('ok'));
});


test('R3/R3.a reports unavailable, stale and changed HEAD selections before launch', async t => {
  const f = fixture(t);
  let launches = 0;
  const launch = () => { launches++; };
  const last = () => f.records.at(-1).stand.selection;
  await f.agent({ task: { ...f.task, standBaseSha: undefined }, launch })('Test.', options('test:example#1'));
  assert.equal(last().reason, 'invalid-task-base');
  await f.agent({ launch })('Test.', { ...options('test:example#2'), standHead: f.base });
  assert.equal(last().reason, 'head-changed');
  f.config.stand.status = 'exit 9';
  f.save();
  await f.agent({ launch })('Test.', options('test:example#3'));
  assert.equal(last().reason, 'status exit 9');
  f.git('switch', '-qc', 'image', f.base);
  const stale = f.commit('Dockerfile', 'FROM scratch\n# stale image\n');
  f.git('switch', '-q', 'task');
  f.config.stand.status = 'true';
  f.config.stand.imageBase = `printf '%s\\n' ${stale}`;
  f.save();
  await f.agent({ launch })('Test.', options('test:example#4'));
  assert.equal(last().reason, 'image-stale');
  assert.equal(last().imageBase, stale);
  assert.equal(launches, 0);
});

test('R5/R7/R12 records a failed launch and failed removal separately, and removes a partial open', async t => {
  const f = fixture(t);
  const copy = fs.copyFileSync;
  const remove = fs.rmSync;
  const calls = () => fs.readdirSync(f.file('state')).filter(name => name.startsWith('stand-'));
  const launch = () => { throw new Error('fixture launcher failed'); };
  try {
    fs.copyFileSync = (src, dest, mode) => {
      if (dest.startsWith(f.file('state/stand-'))) {
        copy(src, dest, mode);
        throw new Error('fixture copy failed after publication');
      }
      return copy(src, dest, mode);
    };
    await f.agent({ launch })('Test.', options('test:example#1'));
  } finally { fs.copyFileSync = copy; }
  assert.equal(f.records[0].error, 'shared stand: channel-unavailable');
  assert.deepEqual(calls(), []);
  let removed = 0;
  try {
    fs.rmSync = (dir, opts) => {
      if (dir.startsWith(f.file('state/stand-'))) {
        removed++;
        throw new Error('fixture removal failed');
      }
      return remove(dir, opts);
    };
    await f.agent({ launch })('Test.', options('test:example#2'));
  } finally { fs.rmSync = remove; }
  assert.equal(removed, 1);
  assert.equal(calls().length, 1);
  assert.equal(f.records[1].outcome, 'environment');
  assert.deepEqual(f.records[1].stand.cleanup, { confirmed: false, reason: 'channel-removal-failed' });
  assert.equal(f.records[1].stand.primary.outcome, 'crashed');
  assert.ok(!JSON.stringify(f.records).includes(f.file('state/stand-')));
});

test('R5/R9 the launcher crash is published once after removal, with private diagnostics omitted', async t => {
  const f = fixture(t);
  const witness = f.file('launcher-witness');
  const marker = 'fixture-private-diagnostic';
  f.stub('codex', `
    cat >/dev/null
    printf '%s\\n' "$CODIS_STAND_BOX" > "${witness}"
    test -f "$CODIS_STAND_BOX/../project.json" || exit 9
    printf '%s %s\\n' "${marker}" "$CODIS_STAND_BOX" >&2
    exit 42
  `);
  const published = [];
  const logs = [];
  const cfg = f.agentConfig({
    onRecord(record) {
      const box = fs.readFileSync(witness, 'utf8').trim();
      const root = path.dirname(box);
      published.push({ record, box, root, exists: fs.existsSync(root) });
    },
    log: message => logs.push(message),
  });
  cfg.codex.bin = f.file('bin/codex');
  delete cfg.launch;
  assert.equal(await createAgent(cfg)('Test.', options('test:example#1')), null);
  assert.equal(published.length, 1);
  const [{ record, box, root, exists }] = published;
  assert.equal(exists, false, 'private channel still exists at publication');
  assert.equal(fs.existsSync(path.join(root, 'project.json')), false);
  assert.equal(record.outcome, 'crashed');
  assert.equal(record.error, 'tester crashed');
  assert.deepEqual(record.stand.primary, { outcome: 'crashed', rc: 42, verdict: null });
  assert.deepEqual(record.stand.cleanup, { confirmed: true, reason: null });
  const journal = fs.readFileSync(f.file('task/calls.jsonl'), 'utf8');
  assert.deepEqual(journal.trimEnd().split('\n').map(line => JSON.parse(line)), [record]);
  const prompt = fs.readFileSync(path.join(record.callDir, 'prompt.txt'), 'utf8');
  const diagnostics = fs.readFileSync(path.join(record.callDir, 'stderr.log'), 'utf8');
  assert.ok(diagnostics.includes(marker) && diagnostics.includes(box));
  for (const output of [journal, prompt, logs.join('\n')]) {
    for (const privateValue of [marker, box, root]) {
      assert.equal(output.includes(privateValue), false, 'private diagnostics reached a published output');
    }
  }
});

test('R3.b accepts one complete, successful selection record on the private stream', async t => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const { selectForRole } = require('../scripts/stand-channel-service');
  const f = fixture(t);
  const choice = { decision: 'shared-stand', reason: 'image-fresh', baseSha: f.base, headSha: f.head, imageBase: f.base };
  const line = JSON.stringify(choice) + '\n';
  const input = {
    runId: 'run', taskId: 'task', callId: 'call', baseSha: f.base, headSha: f.head, env: f.env,
    configPath: f.file('project.json'), channelRoot: f.file('state'), worktree: f.file('worktree'),
    writableRoots: [f.file('task'), f.file('tmp')],
  };
  for (const [data, rc, expected] of [
    [line, 0, choice], ['', 0], [line.slice(0, 13), 0], [line + line, 0],
    [line.replace('image-fresh', 'private-canary'), 0], [line.replace(f.head, f.base), 0],
    [line, 78],
  ]) {
    const result = await selectForRole(input, { spawn() {
      const child = new EventEmitter();
      const output = new PassThrough();
      child.stdio = [null, null, null, output];
      child.stdin = new PassThrough();
      output.once('end', () => setImmediate(() => child.emit('close', rc)));
      setImmediate(() => output.end(data));
      return child;
    } });
    if (expected) assert.deepEqual(result, expected);
    else assert.equal(result.reason, 'selection-transport');
  }
  assert.equal((await selectForRole(input, { spawn() { throw new Error('spawn'); } })).reason, 'selection-transport');
});

test('R4.a concurrent selectors completing in reverse order keep their own SHA and channel', { timeout: 12000 }, async t => {
  const first = fixture(t);
  const second = fixture(t);
  const secondHead = second.commit('app.js', '// second selector\n');
  assert.notEqual(first.head, secondHead);
  const entered = first.file('status-entered');
  const release = first.file('status-release');
  first.config.stand.status = `
    touch '${entered}'
    for i in {1..300}; do
      if [ -e '${release}' ]; then printf '%s\\n' first-probe-canary; exit 0; fi
      sleep 0.02
    done
    exit 9
  `;
  first.save();
  second.config.stand.status = 'echo second-probe-canary';
  second.save();
  const opened = [];
  function invoke(f, head, name) {
    const agent = f.agent({ launch: async ({ env }) => {
      const { CODIS_STAND_CALL: id, CODIS_STAND_BOX: box } = env;
      opened.push({ name, id, box });
      const reply = JSON.parse((await run(process.execPath, [client, 'status', 'overlap'], { env })).stdout);
      assert.equal(reply.callId, id);
      return { output: '{"ok":true}' };
    } });
    return agent('Test.', { ...options('test:example#1'), standHead: head });
  }
  const pending = invoke(first, first.head, 'first');
  let firstResult;
  try {
    await until(() => fs.existsSync(entered));
    assert.deepEqual(await invoke(second, secondHead, 'second'), { ok: true }, second.records[0]?.error);
    assert.deepEqual(opened.map(call => call.name), ['second']);
    assert.equal(first.records.length, 0);
  } finally {
    fs.writeFileSync(release, '');
    firstResult = await pending;
  }
  assert.deepEqual(firstResult, { ok: true }, first.records[0]?.error);
  assert.deepEqual(opened.map(call => call.name), ['second', 'first']);
  assert.notEqual(opened[0].id, opened[1].id);
  assert.notEqual(opened[0].box, opened[1].box);
  for (const [f, head, call] of [[first, first.head, opened[1]], [second, secondHead, opened[0]]]) {
    assert.equal(f.records.length, 1);
    const { stand } = f.records[0];
    assert.equal(stand.callId, call.id);
    assert.deepEqual(stand.selection, {
      decision: 'shared-stand', reason: 'image-fresh', baseSha: f.base, headSha: head, imageBase: f.base,
    });
    assert.equal(stand.cleanup.confirmed, true);
    assert.equal(fs.existsSync(path.dirname(call.box)), false);
    assert.doesNotMatch(JSON.stringify(f.records), /probe-canary/);
  }
});

test('R12.b a valid selection published after stop cannot open the channel', { timeout: 12000 }, async t => {
  const f = fixture(t);
  const source = `
    const { EventEmitter } = require('node:events');
    const { PassThrough } = require('node:stream');
    const service = require(${JSON.stringify(require.resolve('../scripts/stand-channel-service'))});
    const { createLaunches, openStandService } = service;
    let opens = 0;
    let launches = 0;
    let published = false;
    service.openStandService = (...args) => { opens++; return openStandService(...args); };
    service.createLaunches = () => {
      const resources = createLaunches();
      const spawn = resources.spawn;
      resources.spawn = (...args) => {
        const child = spawn(...args);
        if (args[3] !== 'selection') return child;
        // Hold the real selector's bytes and EOF at the adapter's transport boundary.
        const transport = new EventEmitter();
        const output = new PassThrough();
        transport.stdio = [null, null, null, output];
        transport.stdin = child.stdin;
        const chunks = [];
        child.stdio[3].on('data', chunk => chunks.push(chunk));
        child.once('close', rc => {
          const bytes = Buffer.concat(chunks);
          // The adapter registered its stop handler before this listener.
          process.once('SIGTERM', () => {
            published = true;
            output.once('end', () => transport.emit('close', rc));
            output.end(bytes);
          });
          process.send({ rc, selection: bytes.toString('utf8') });
        });
        return transport;
      };
      return resources;
    };
    const { createAgent } = require(${JSON.stringify(require.resolve('../scripts/role-exec'))});
    // Keep IPC live while the completed selector's result is parked.
    process.on('message', cfg => {
      cfg.onRecord = record => process.send({ record, opens, launches, published }, () => process.disconnect());
      cfg.launch = () => { launches++; return { output: '{"ok":true}' }; };
      createAgent(cfg)('Test.', ${JSON.stringify({ ...options('test:example#1'), standHead: f.head })});
    });
  `;
  const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const closed = once(child, 'close');
  const next = () => Promise.race([
    once(child, 'message').then(([message]) => message),
    closed.then(([rc, sig]) => assert.fail(`adapter closed before sending the barrier or record (rc ${rc}, signal ${sig})`)),
  ]);
  const ready = next();
  child.send(f.agentConfig());
  const { rc, selection } = await ready;
  assert.equal(rc, 0);
  assert.deepEqual(JSON.parse(selection), {
    decision: 'shared-stand', reason: 'image-fresh', baseSha: f.base, headSha: f.head, imageBase: f.base,
  });
  assert.equal(fs.existsSync(f.file('task/calls.jsonl')), false);
  const finished = next();
  assert.equal(child.kill('SIGTERM'), true);
  const { record, opens, launches, published } = await finished;
  assert.equal(published, true);
  assert.equal(opens, 0);
  assert.equal(launches, 0);
  assert.deepEqual(await closed, [143, null]);
  assert.equal(record.outcome, 'signalled');
  assert.equal(record.stand.selection, undefined);
  assert.deepEqual(record.stand.requested, { baseSha: f.base, headSha: f.head });
  assert.deepEqual(record.stand.cleanup, { confirmed: true, reason: null });
  assert.deepEqual(fs.readFileSync(f.file('task/calls.jsonl'), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line)), [record]);
  assert.deepEqual(fs.readdirSync(f.file('state')).filter(name => name.startsWith('stand-')), []);
});

test('R4/R6.a/G2 stop during Git, status and imageBase leaves an independent tester live', { timeout: 24000 }, async t => {
  const { readAnswer } = require('../scripts/stand-channel-req');
  const exec = require.resolve('../scripts/role-exec');
  function adapter(f, stopAt) {
    const source = `
      const {createAgent,stopAll}=require(${JSON.stringify(exec)});
      const {execFile}=require('node:child_process');
      process.once('message', cfg => {
        if (${JSON.stringify(stopAt || '')} === 'before-select') cfg.beforeLaunch = () => stopAll('SIGTERM');
        const opts = ${JSON.stringify(options('test:example#1'))};
        if (${JSON.stringify(stopAt || '')} === 'before-launch') opts.verifyHandoff = () => stopAll('SIGTERM');
        cfg.onRecord = record => process.send({record}, () => process.disconnect());
        cfg.launch = async plan => {
          process.send({channel: {
            callId: plan.env.CODIS_STAND_CALL, box: plan.env.CODIS_STAND_BOX, answers: plan.env.CODIS_STAND_ANSWERS
          }});
          await new Promise(resolve => process.once('message', resolve));
          const reply = await new Promise((resolve, reject) => execFile(process.execPath,
            [${JSON.stringify(client)}, 'status', 'survivor'], {env: plan.env},
            (e, out) => e ? reject(e) : resolve(JSON.parse(out))));
          process.send({reply});
          return {output:'{"ok":true}'};
        };
        createAgent(cfg)('Test.', opts);
      });
    `;
    const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const close = once(child, 'close');
    const messages = [];
    child.on('message', message => messages.push(message));
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); });
    child.send(f.agentConfig());
    return { child, messages, close };
  }
  const neighbor = fixture(t);
  const second = adapter(neighbor);
  const live = (await until(() => second.messages.find(m => m.channel))).channel;
  for (const phase of ['git', 'status', 'imageBase']) {
    const f = fixture(t);
    const pidFile = f.file('probe-pid');
    const hold = `printf '%s\\n' "$$" > '${pidFile}'; exec /bin/sleep 20`;
    if (phase === 'git') f.stub('git', `for arg do
      if [ "$arg" = --is-inside-work-tree ]; then ${hold}; fi
    done
    exec /usr/bin/git "$@"`);
    else f.config.stand[phase] = hold;
    f.save();
    const first = adapter(f);
    const pid = await until(() => fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, 'utf8')));
    first.child.kill('SIGTERM');
    first.child.kill('SIGTERM');
    assert.equal((await first.close)[0], 143, phase);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, phase);
    assert.equal(first.messages.some(m => m.channel), false);
    const record = first.messages.find(m => m.record).record;
    assert.equal(record.outcome, 'signalled');
    assert.equal(record.stand.cleanup.confirmed, true);
    assert.notEqual(record.stand.callId, live.callId);
    assert.equal(fs.readdirSync(f.file('state')).some(name => name.startsWith('stand-')), false);
    const reply = JSON.parse((await run(process.execPath, [client, 'status', phase], { env: {
      ...neighbor.env, CODIS_STAND_CALL: live.callId, CODIS_STAND_BOX: live.box, CODIS_STAND_ANSWERS: live.answers,
    } })).stdout);
    assert.equal(reply.callId, live.callId);
    assert.equal(readAnswer(live, { callId: record.stand.callId, requestId: phase, operation: 'status' }, reply.delivery), null);
  }
  for (const boundary of ['before-select', 'before-launch']) {
    const f = fixture(t);
    const first = adapter(f, boundary);
    assert.equal((await first.close)[0], 143, boundary);
    assert.equal(first.messages.some(m => m.channel), false);
    assert.equal(first.messages.find(m => m.record).record.outcome, 'signalled');
    assert.equal(fs.readdirSync(f.file('state')).some(name => name.startsWith('stand-')), false);
  }
  second.child.send('finish');
  assert.equal((await second.close)[0], 0);
  assert.equal(second.messages.find(m => m.reply).reply.callId, live.callId);
  assert.equal(fs.existsSync(path.dirname(live.box)), false);
});
