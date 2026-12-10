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
const { fixture, options, client, run, project, requester } = require('./fixtures/stand-role');

async function until(fn) {
  for (let i = 0; i < 180; i++, await delay(20)) {
    const value = fn();
    if (value) return value;
  }
  assert.fail('fixture did not reach its barrier');
}

test('R3 validates the shared stand card at the conductor input', () => {
  for (const standAcceptance of ['shared', { mode: 'other' }, { mode: 'shared', overlay: true }]) {
    assert.match(parseTasks(JSON.stringify([{ key: 'a', standAcceptance }])).error || '', /standAcceptance/);
  }
  const task = { key: 'a', standAcceptance: { mode: 'shared' }, standBaseSha: '1'.repeat(40) };
  assert.deepEqual(taskTable({ tasks: parseTasks(JSON.stringify([task])).tasks }).a.standAcceptance, task.standAcceptance);
  assert.equal(taskTable({ tasks: [task] }).a.standBaseSha, task.standBaseSha);
});

test('T1 accepts a trusted STAND_TASK path only with full shared stand opt-in', async t => {
  const f = fixture(t);
  const tasksFile = f.file('tasks.json');
  const missingConfig = f.file('missing-config.json');
  const legacy = { key: 'a', dir: f.file('task'), wt: f.file('worktree'), branch: 'task' };
  for (const [name, card, reason, exit] of [
    ['shared opt-in', { ...legacy, standAcceptance: { mode: 'shared' }, STAND_TASK: 'overlays/task.json' }, null, 65],
    ['without opt-in', { ...legacy, STAND_TASK: '/overlay' }, /STAND_TASK/, 64],
    ['light mode', { ...legacy, mode: 'light', standAcceptance: { mode: 'shared' }, STAND_TASK: '/overlay' }, /STAND_TASK/, 64],
    ['invalid type', { ...legacy, standAcceptance: { mode: 'shared' }, STAND_TASK: true }, /STAND_TASK/, 64],
    ['empty path', { ...legacy, standAcceptance: { mode: 'shared' }, STAND_TASK: ' ' }, /STAND_TASK/, 64],
    ['legacy card', legacy, null, 65],
  ]) {
    await t.test(name, async () => {
      const input = JSON.stringify([card]);
      fs.writeFileSync(tasksFile, input);
      const args = ['start', '--host', 'codex', '--tasks', tasksFile, '--config', missingConfig];
      await assert.rejects(run(process.execPath, [require.resolve('../scripts/chain-run'), ...args], { env: f.env }), error => {
        assert.equal(error.code, exit, error.stderr);
        assert.equal(error.stdout, '');
        if (reason) assert.match(error.stderr, reason);
        else assert.ok(error.stderr.includes(missingConfig), error.stderr);
        return true;
      });
      if (reason) assert.match(parseTasks(input).error || '', reason);
      else {
        const parsed = parseTasks(input);
        assert.deepEqual(parsed, { tasks: [card] });
        assert.equal(taskTable(parsed).a.STAND_TASK, card.STAND_TASK);
      }
    });
  }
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

function privateCalls(f) {
  return fs.readdirSync(f.file('state')).filter(name => name.startsWith('stand-'))
    .map(name => f.file('state/' + name));
}

function requests(plan) {
  return async (...args) => {
    const reply = await run(process.execPath, [client, ...args], { env: plan.env })
      .catch(error => { if (!error.stdout) throw error; return error; });
    return JSON.parse(reply.stdout);
  };
}

function markConfig(f, name) {
  const marker = f.file(name);
  f.config.stand.status = `printf 'status %s\\n' "$CODIS_AGENTS_CONFIG" >> '${marker}'`;
  f.config.stand.reset = `printf 'reset %s\\n' "$CODIS_AGENTS_CONFIG" >> '${marker}'`;
  f.config.stand.imageBase = `printf 'image %s\\n' "$CODIS_AGENTS_CONFIG" >> '${marker}'; printf '%s\\n' ${f.base}`;
  f.save();
  return marker;
}

test('R1.b selection and ticket operations consume the same private configuration', { timeout: 24000 }, async t => {
  const f = fixture(t);
  const a = markConfig(f, 'config-A');
  const receipt = f.file('receipt.json');
  const hook = f.file('deploy-hook.js');
  fs.writeFileSync(hook, `
    const [receipt, wt, holder] = process.argv.slice(2);
    require('node:fs').writeFileSync(receipt, JSON.stringify({ status: 'ok', commit: '${f.head}', wt, holder }));
  `);
  f.stub('sysctl', "echo 'total = 30000,00M  used = 1000,00M  free = 20000,00M (encrypted)'");
  f.stub('memory_pressure', "echo 'System-wide memory free percentage: 20%'");
  f.stub('vm_stat', "printf 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\\nSwapouts: 0.\\n'");
  f.stub('df', "printf 'Filesystem 1M-blocks Used Available Capacity Mounted\\n/dev/test 100000 99679 321 100%% /\\n'");
  let b, snapshot, failure;
  const agent = f.agent({
    stand: { ...f.agentConfig().stand, deployAdapter: {
      project: f.config.stand.project, command: [process.execPath, hook, receipt],
      receipt, address: 'http://127.0.0.1:8080/',
    } },
    standTransition(at) { if (at === 'before-open') b = markConfig(f, 'config-B'); },
    async launch(plan) {
      snapshot = path.join(path.dirname(plan.env.CODIS_STAND_BOX), 'project.json');
      const request = requests(plan);
      try {
        assert.equal((await request('status', 'status')).rc, 0);
        const { generation } = await request('take', 'take');
        assert.match(generation || '', /^[a-f0-9]{32}$/);
        assert.equal((await request('wait', 'wait', generation)).phase, 'holding');
        try {
          assert.equal((await request('reset', 'reset', generation)).rc, 0);
          const deploy = await request('deploy', 'deploy', generation);
          assert.equal(deploy.commit, f.head, JSON.stringify(deploy));
        } finally {
          assert.equal((await request('release', 'release', generation)).cleanup, 0);
        }
      } catch (error) { failure = error; }
      return { output: '{"ok":true}' };
    },
  });
  assert.deepEqual(await agent('Test.', options('test:example#1')), { ok: true });
  assert.equal(fs.existsSync(b), false, 'operations reached the replacement config');
  if (failure) throw failure;
  const lines = fs.readFileSync(a, 'utf8').trim().split('\n');
  assert.ok(lines.every(line => line.endsWith(' ' + snapshot)), lines.join('\n'));
  assert.ok(lines.filter(line => line.startsWith('image ')).length >= 4, 'missing repeated admission');
  assert.ok(lines.filter(line => line.startsWith('reset ')).length >= 3, 'missing ticket reset or release');
  assert.deepEqual(privateCalls(f), []);
});

test('R8.b a new call snapshots B while the live first call keeps A', { timeout: 12000 }, async t => {
  const f = fixture(t);
  const a = markConfig(f, 'config-A');
  let b;
  let firstBox, secondBox, second;
  const ready = Promise.withResolvers();
  const exit = Promise.withResolvers();
  t.after(() => exit.resolve());
  const first = f.agent({
    standTransition(at) { if (at === 'before-open') b = markConfig(f, 'config-B'); },
    async launch(plan) {
      firstBox = plan.env.CODIS_STAND_BOX;
      second = f.agent({ async launch(next) {
        secondBox = next.env.CODIS_STAND_BOX;
        await requests(next)('status', 'second');
        ready.resolve();
        await exit.promise;
        return { output: '{"ok":true}' };
      } })('Test B.', options('test:example#2'));
      await Promise.race([ready.promise, second]);
      await requests(plan)('status', 'first');
      return { output: '{"ok":true}' };
    },
  });
  try {
    assert.deepEqual(await first('Test A.', options('test:example#1')), { ok: true });
    assert.ok(firstBox && secondBox && firstBox !== secondBox);
    assert.deepEqual(privateCalls(f), [path.dirname(secondBox)]);
    assert.ok(fs.readFileSync(a, 'utf8').includes('status ' + path.join(path.dirname(firstBox), 'project.json')));
    assert.ok(!fs.readFileSync(b, 'utf8').includes(path.dirname(firstBox)));
    assert.ok(fs.readFileSync(b, 'utf8').includes(path.dirname(secondBox)));
  } finally { exit.resolve(); await second; }
  assert.deepEqual(privateCalls(f), []);
});

test('R3.c removes the private snapshot after refusal or transport failure and reports a removal failure', async t => {
  const f = fixture(t);
  const copy = fs.copyFileSync;
  const rm = fs.rmSync;
  const copies = [];
  let launches = 0;
  let failRemoval = false;
  const agent = f.agent({ launch: () => { launches++; } });
  try {
    fs.copyFileSync = (src, dest, mode) => {
      copy(src, dest, mode);
      if (dest.startsWith(f.file('state/stand-'))) copies.push(dest);
    };
    fs.rmSync = (dir, opts) => {
      if (failRemoval && dir.startsWith(f.file('state/stand-'))) throw new Error('fixture removal failed');
      return rm(dir, opts);
    };
    for (const [index, reason] of ['status exit 9', 'selection-transport', 'status exit 9'].entries()) {
      f.config.stand.status = 'exit 9';
      f.save();
      if (index === 1) fs.writeFileSync(f.file('project.json'), '{');
      failRemoval = index === 2;
      assert.equal(await agent('Test.', options('test:example#' + index)), null);
      const record = f.records.at(-1);
      assert.equal(record.stand.selection.reason, reason);
      assert.equal(copies.length, index + 1, 'selection did not own a snapshot');
      assert.deepEqual(record.stand.cleanup, { confirmed: !failRemoval, reason: failRemoval ? 'channel-removal-failed' : null });
      assert.equal(fs.existsSync(copies.at(-1)), failRemoval);
    }
  } finally { fs.copyFileSync = copy; fs.rmSync = rm; }
  assert.equal(launches, 0);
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
  const { prepareStandSnapshot, selectForRole } = require('../scripts/stand-channel-service');
  const f = fixture(t);
  const choice = { decision: 'shared-stand', reason: 'image-fresh', baseSha: f.base, headSha: f.head, imageBase: f.base };
  const line = JSON.stringify(choice) + '\n';
  const input = {
    runId: 'run', taskId: 'task', callId: 'call', baseSha: f.base, headSha: f.head, env: f.env,
    configPath: f.file('project.json'), channelRoot: f.file('state'), worktree: f.file('worktree'),
    writableRoots: [f.file('task'), f.file('tmp')],
  };
  const prepared = prepareStandSnapshot(input);
  assert.ok(prepared.snapshot);
  t.after(() => prepared.dispose());
  for (const [data, rc, expected] of [
    [line, 0, choice], ['', 0], [line.slice(0, 13), 0], [line + line, 0],
    ...[
      ['skip', 'docker-not-needed'],
      ['own-stack-required', 'task-image-changed'],
      ['unavailable', 'head-changed'],
    ].map(([decision, reason]) => {
      const record = { decision, reason, baseSha: null, headSha: null, imageBase: null };
      return [JSON.stringify(record) + '\n', 0, record];
    }),
    [line.replace('image-fresh', 'private-canary'), 0], [line.replace(f.head, f.base), 0],
    [line, 78],
  ]) {
    const result = await selectForRole(input, prepared, { spawn() {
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
  assert.equal((await selectForRole(input, prepared, { spawn() { throw new Error('spawn'); } })).reason, 'selection-transport');
});

test('R3.b malformed selection frames are refused before opening the channel', async t => {
  const f = fixture(t);
  const choice = { decision: 'shared-stand', reason: 'image-fresh', baseSha: f.base, headSha: f.head, imageBase: f.base };
  const source = `
    const { spawn } = require('node:child_process');
    const service = require(${JSON.stringify(require.resolve('../scripts/stand-channel-service'))});
    const { createLaunches, openStandService } = service;
    const [cfg, line] = process.argv.slice(1).map(JSON.parse);
    let opens = 0;
    let launches = 0;
    service.openStandService = (...args) => { opens++; return openStandService(...args); };
    service.createLaunches = () => createLaunches({
      start(bin, args, opts) {
        if (args[1] !== '--select') return spawn(bin, args, opts);
        return spawn(bin, ['-e',
          'const fs = require("node:fs"); fs.readFileSync(0); fs.writeFileSync(3, process.argv[1]);',
          line], opts);
      },
    });
    cfg.onRecord = record => console.log(JSON.stringify({ record, opens, launches }));
    cfg.launch = () => { launches++; return { output: '{"ok":true}' }; };
    require(${JSON.stringify(require.resolve('../scripts/role-exec'))}).createAgent(cfg)('Test.',
      ${JSON.stringify({ ...options('test:example#1'), standHead: f.head })});
  `;
  for (const [name, fields] of [
    ['valid shared decision', {}],
    ['array decision', { decision: ['shared-stand'] }],
    ['object decision', { decision: { value: 'shared-stand' } }],
    ['array reason', { reason: ['image-fresh'] }],
    ['object reason', { reason: { value: 'image-fresh' } }],
    ['unknown decision', { decision: 'unknown' }],
    ['reason for another decision', { reason: 'docker-not-needed' }],
  ]) {
    await t.test(name, async () => {
      const frame = JSON.stringify({ ...choice, ...fields }) + '\n';
      const cfg = JSON.stringify(f.agentConfig());
      const { stdout } = await run(process.execPath, ['-e', source, cfg, JSON.stringify(frame)], { timeout: 5000 });
      const { record, opens, launches } = JSON.parse(stdout);
      if (!Object.keys(fields).length) {
        assert.equal(opens, 1);
        assert.equal(launches, 1);
        assert.deepEqual(record.stand.selection, choice);
        return;
      }
      assert.equal(opens, 0);
      assert.equal(launches, 0);
      assert.equal(record.outcome, 'environment');
      assert.deepEqual(record.stand.selection, {
        decision: 'unavailable', reason: 'selection-transport', baseSha: null, headSha: null, imageBase: null,
      });
    });
  }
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
      const service = require(${JSON.stringify(require.resolve('../scripts/stand-channel-service'))});
      const activity = { snapshots: 0, selections: 0, openings: 0 };
      for (const [method, counter] of [
        ['prepareStandSnapshot', 'snapshots'], ['selectForRole', 'selections'], ['openStandService', 'openings'],
      ]) {
        const perform = service[method];
        service[method] = (...args) => {
          activity[counter]++;
          return perform(...args);
        };
      }
      const {createAgent,stopAll}=require(${JSON.stringify(exec)});
      const {execFile}=require('node:child_process');
      process.once('message', cfg => {
        if (${JSON.stringify(stopAt || '')} === 'before-select') cfg.beforeLaunch = () => stopAll('SIGTERM');
        const opts = ${JSON.stringify(options('test:example#1'))};
        if (${JSON.stringify(stopAt || '')} === 'before-launch') opts.verifyHandoff = () => stopAll('SIGTERM');
        cfg.onRecord = record => process.send({record, activity}, () => process.disconnect());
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
    // On assertion failure, the custom launcher can still be waiting for its IPC message.
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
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
    const { record, activity } = first.messages.find(m => m.record);
    assert.equal(record.outcome, 'signalled');
    if (boundary === 'before-select') {
      assert.deepEqual(activity, { snapshots: 0, selections: 0, openings: 0 },
        'stop before selection must not start snapshot preparation, selection, or opening');
    }
    assert.equal(fs.readdirSync(f.file('state')).some(name => name.startsWith('stand-')), false);
  }
  second.child.send('finish');
  assert.equal((await second.close)[0], 0);
  assert.equal(second.messages.find(m => m.reply).reply.callId, live.callId);
  assert.equal(fs.existsSync(path.dirname(live.box)), false);
});

test('R9 preserves the Codex refusal code while keeping the diagnostic private', async t => {
  const f = fixture(t);
  const marker = 'private-refusal-detail';
  f.stub('codex', `
    cat >/dev/null
    printf '%s\\n' '{"type":"turn.failed","error":{"message":"This content was flagged for possible cybersecurity risk. ${marker}"}}'
    exit 1
  `);
  const cfg = f.agentConfig();
  cfg.codex.bin = f.file('bin/codex');
  delete cfg.launch;
  await createAgent(cfg)('Test.', options('test:example#1'));
  const [rec] = f.records;
  const recovery = require('../scripts/codex-recovery');
  assert.equal(recovery.cyberRefusal(rec), true);
  assert.equal(recovery.interruption({ status: 'stopped', adapter: [rec] }).kind, 'cybersecurity-risk');
  assert.ok(!JSON.stringify(rec).includes(marker));
  assert.ok(fs.readFileSync(path.join(rec.callDir, 'events.jsonl'), 'utf8').includes(marker));
});

async function throughConductor(f, launch, extra = {}) {
  const CR = require('../scripts/chain-run');
  const home = f.file('codex');
  require('./fixtures/codex-home').install(home);
  fs.writeFileSync(path.join(home, 'codis-agents-models.json'), JSON.stringify(require('./fixtures/role-exec/codex-models.json')));
  fs.writeFileSync(path.join(home, 'fake-hooks.json'), JSON.stringify({ trust: 'trusted' }));
  fs.mkdirSync(f.file('runs'), { recursive: true });
  const task = { ...f.task, title: 'Stand role', base: 'task', kind: 'tail', noAnalysis: 'fixture', accept: 'Check the stand' };
  const parsed = CR.parseTasks(JSON.stringify([task]));
  assert.ifError(parsed.error);
  const journal = [], checks = [];
  const writer = require('../scripts/chain-journal').openJournal(f.file('runs'), 'fixture', 'example');
  const neighbor = extra.beforeFinish && require('../scripts/chain-journal').openJournal(f.file('runs'), 'fixture', 'neighbor');
  const steps = CR.makeSteps({ runId: 'fixture', table: CR.taskTable({ tasks: parsed.tasks }),
    journals: { example: { state: writer.state, append(row) { writer.append(row); journal.push(row); } },
      ...(neighbor ? { neighbor } : {}) }, note: () => {} });
  const saved = Object.fromEntries(Object.keys(f.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, f.env);
  let result;
  try { result = await CR.runScript({
    host: 'codex', runId: 'fixture', steps, callsDir: f.file('state'), profile: extra.profile,
    onTaskEnd: (key, result) => steps.finish(key, result),
    adapter: { codexHome: home, bin: path.join(__dirname, 'fixtures/chain-run/bin/codex'), hostChecks: extra.hostChecks },
    args: { owner: 'Fixture', tasks: parsed.tasks, config: {
      ...f.config, configPath: f.file('project.json'), scriptsDir: path.resolve(__dirname, '../scripts'),
      guardSubsetCommand: 'true', innerSelect: false, testerWritable: ['^tests/'],
    } },
    launch: async plan => {
      const role = plan.label.split(':')[0];
      if (role === 'pre') return { output: '{"ok":true,"problems":[],"blockingQuestions":[]}' };
      if (role === 'prog') return { output: JSON.stringify({ status: 'ready', changedFiles: [], commits: [], head: f.git('rev-parse', 'HEAD'),
        mutations: '', fullRun: '', acceptance: null, questions: [], summary: '' }) };
      assert.equal(role, 'test');
      if (extra.launchTester) return extra.launchTester(plan);
      return { output: JSON.stringify(await launch(plan)) };
    },
    exec: async step => {
      checks.push(step);
      if (step.kind === 'env') return { value: { ok: true, problems: [], notes: [] } };
      if (step.kind === 'post') {
        // Use the real diff check, with a stub for leftovers so this guard needs no process listing.
        const end = step.argv.indexOf('--allow');
        const diff = JSON.parse((await run(process.execPath, [
          path.resolve(__dirname, '../scripts/role-diff-check.js'),
          ...step.argv.slice(2, end + 2),
        ]).catch(e => { if (!e.stdout) throw e; return e; })).stdout);
        extra.afterPost?.(diff);
        return { value: { ok: diff.ok, diff, left: { ok: true, found: [], removed: [], remaining: [] } } };
      }
      if (step.kind === 'hostcheck') return { value: await CR.execStep(step) };
      assert.equal(step.kind, 'left');
      extra.beforeFinish?.(steps, writer.state, neighbor);
      return { value: { ok: true, found: [], removed: [], remaining: [] } };
    },
  }); } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.ifError(result.threw);
  const row = result.results[0];
  const statusDir = f.file('runs/fixture');
  fs.mkdirSync(statusDir, { recursive: true });
  fs.writeFileSync(path.join(statusDir, 'request.json'), JSON.stringify({ args: { tasks: parsed.tasks } }));
  fs.writeFileSync(path.join(statusDir, 'results.json'), JSON.stringify({ runId: 'fixture', exitCode: 3, results: [row] }));
  const status = JSON.parse((await run(process.execPath, [require.resolve('../scripts/chain-run'), 'status', statusDir])).stdout);
  assert.equal(status.state, 'finished');
  return { row, journal, checks, status };
}

test('R1/R3/R9/R13 the conductor pins both selections and publishes only safe tester results', async t => {
  const f = fixture(t, { conductor: true });
  const marker = 'private-raw-answer';
  let box, secondHead, prompt;
  const { row, journal, status } = await throughConductor(f, plan => {
    box = plan.env.CODIS_STAND_BOX;
    prompt = plan.stdin;
    const head = f.git('rev-parse', 'HEAD');
    return { verdict: 'red', head, summary: marker + ' ' + box };
  }, { afterPost: () => { secondHead ??= f.commit('Dockerfile', 'FROM scratch\n# changed\n'); } });
  const [testResult, retry] = journal.filter(r => r.type === 'result' && r.stand);
  assert.ok(testResult, JSON.stringify(row));
  assert.deepEqual(testResult.stand.requested, { baseSha: f.base, headSha: f.head });
  assert.deepEqual(retry?.stand.requested, { baseSha: f.base, headSha: secondHead });
  assert.equal(retry.stand.selection.reason, 'task-image-changed');
  assert.equal(retry.stand.selection.headSha, secondHead);
  assert.ok(box);
  assert.ok(prompt.includes(client));
  assert.ok(!prompt.includes('stand.sh take'));
  assert.ok(!JSON.stringify({ journal, status }).includes(marker));
  assert.ok(!JSON.stringify({ journal, status }).includes(box));
});

test('T8 the conductor carries the declaration through the client to a confirmed CoDis deploy', { timeout: 23000 }, async t => {
  for (const declared of [true, false]) {
    const f = project(t, { conductor: true });
    const ca = f.file('task/ca.pem');
    const fake = f.file('task/fake');
    const declaration = f.file('task/overlay.json');
    fs.mkdirSync(fake);
    fs.writeFileSync(ca, 'private-ca-bytes');
    fs.writeFileSync(path.join(fake, 'fake.js'), 'private-fake-bytes');
    fs.writeFileSync(declaration, JSON.stringify({ ca, fakes: { example: { dir: fake, run: ['true'] } } }));
    if (declared) f.task.STAND_TASK = 'overlay.json';
    f.env.STAND_TASK = declaration;
    f.save();
    let box, deployed, observed;
    const { journal, row, status } = await throughConductor(f, async plan => {
      box = plan.env.CODIS_STAND_BOX;
      fs.writeFileSync(ca, 'changed-ca');
      fs.writeFileSync(path.join(fake, 'fake.js'), 'changed-fake');
      const request = requester(plan);
      const { generation } = await request('take', 'take');
      assert.equal((await request('wait', 'wait', generation)).phase, 'holding');
      deployed = await request('deploy', 'deploy', generation);
      assert.equal(deployed.rc, 0);
      assert.equal(deployed.commit, f.head);
      assert.equal(deployed.address, f.config.stand.codis.address);
      observed = JSON.parse(fs.readFileSync(f.calls, 'utf8'));
      return { verdict: 'environment', head: f.head, summary: 'fixture stops after deploy' };
    });
    const tester = journal.find(r => r.type === 'result' && r.stand);
    assert.ok(tester?.stand.cleanup.confirmed, JSON.stringify(row));
    assert.equal(tester.stand.primary.verdict, 'environment');
    assert.ok(observed, JSON.stringify(row));
    assert.equal(Boolean(observed.task), declared, 'task path must come from the conductor card');
    assert.equal(observed.ca, declared ? 'private-ca-bytes' : undefined);
    assert.equal(observed.body, declared ? 'private-fake-bytes' : undefined);
    if (declared) {
      assert.ok(observed.task.startsWith(f.resourceStore + path.sep));
      assert.equal(fs.existsSync(observed.task), false);
    }
    assert.equal(fs.existsSync(path.dirname(box)), false);
    assert.equal(fs.existsSync(f.mount), false);
    const publicOutput = JSON.stringify({ deployed, journal, status });
    for (const secret of [declaration, f.resourceStore, 'private-ca-bytes', 'private-fake-bytes'])
      assert.ok(!publicOutput.includes(secret));
  }
});

test('R13 the legacy Codex prompt keeps the conditional own-stack instructions', async t => {
  const f = fixture(t, { conductor: true });
  delete f.task.standAcceptance;
  let prompt;
  await throughConductor(f, plan => {
    prompt = plan.stdin;
    return { verdict: 'environment', head: f.head, summary: 'fixture' };
  });
  assert.ok(prompt?.includes('Only when the stand does not fit, your own stack: docker compose -p local'));
  assert.ok(prompt.includes('stand.sh take'));
  assert.ok(!prompt.includes(client));
});

test('R7/G1 an unconfirmed channel cleanup still checks the launched tester against its original HEAD', async t => {
  const f = fixture(t, { conductor: true });
  const rm = fs.rmSync;
  fs.rmSync = (dir, opts) => {
    if (dir.startsWith(f.file('runs/stand-'))) throw Error('fixture cleanup failure');
    return rm(dir, opts);
  };
  let output;
  try {
    output = await throughConductor(f, () => {
      fs.appendFileSync(f.file('worktree/app.js'), '// tester changed product\n');
      return { verdict: 'green', head: f.head, summary: 'fixture' };
    });
  } finally { fs.rmSync = rm; }
  assertUnconfirmedPostCheck(f, output);
});

function assertUnconfirmedPostCheck(f, output, primary = { outcome: 'ok', verdict: 'green' }) {
  const { row, journal, checks } = output;
  const tester = journal.find(r => r.type === 'result' && r.stand);
  assert.equal(tester?.stand.cleanup.confirmed, false, JSON.stringify(row));
  assert.equal(tester.stand.primary.outcome, primary.outcome);
  assert.equal(tester.stand.primary.verdict, primary.verdict);
  const post = checks.find(step => step.kind === 'post');
  assert.ok(post, JSON.stringify(row));
  assert.equal(post.argv[post.argv.indexOf('--since') + 1], f.head);
  assert.match(row.why, /app\.js/);
  assert.equal(row.confirmedHead, undefined);
  const testerEnd = journal.findIndex(r => r.type === 'result' && r.stand);
  const postIntent = journal.findIndex(r => r.stepKind === 'post');
  const postId = journal[postIntent].stepId;
  assert.ok(testerEnd < postIntent);
  assert.ok(journal.findIndex(r => r.type === 'result' && r.stepId === postId) > postIntent);
  assert.ok(journal.findIndex(r => r.type === 'end') > journal.findLastIndex(r => r.type === 'result'));
  assert.ok(!journal.some(r => r.stepKind === 'review'));
}

test('R12.b delivered stop after acceptance and before open or go closes the call', { timeout: 12000 }, async t => {
  for (const boundary of ['before-open', 'before-go']) {
    const f = fixture(t);
    const witness = f.file('cli-started');
    f.stub('codex', `touch "${witness}"; cat >/dev/null`);
    const source = `
      const cp = require('node:child_process');
      const spawn = cp.spawn;
      let go = 0;
      cp.spawn = (bin, argv, opts) => {
        const child = spawn(bin, argv, opts);
        if (bin === '/bin/sh' && argv[2] === 'gate') {
          const end = child.stdin.end.bind(child.stdin);
          child.stdin.end = (bytes, ...args) => {
            if (typeof bytes === 'string' && bytes.startsWith('go\\n')) go++;
            return end(bytes, ...args);
          };
        }
        return child;
      };
      if (${JSON.stringify(boundary)} === 'before-open') {
        const service = require(${JSON.stringify(require.resolve('../scripts/stand-channel-service'))});
        const open = service.openStandService;
        service.openStandService = (...args) => {
          process.send({ opened: true });
          return open(...args);
        };
      }
      const { createAgent } = require(${JSON.stringify(require.resolve('../scripts/role-exec'))});
      process.on('message', cfg => {
        delete cfg.launch;
        cfg.standTransition = (at, selection) => {
          if (at !== ${JSON.stringify(boundary)}) return;
          return new Promise(resolve => {
            process.once('SIGTERM', () => { process.send({ acknowledged: true }); resolve(); });
            process.send({ at, selection });
          });
        };
        cfg.onRecord = record => process.send({ record, go }, () => process.disconnect());
        createAgent(cfg)('Test.', ${JSON.stringify({ ...options('test:example#1'), standHead: f.head })});
      });
    `;
    const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
    const close = once(child, 'close');
    const messages = [];
    child.on('message', msg => messages.push(msg));
    const cfg = f.agentConfig();
    cfg.codex.bin = f.file('bin/codex');
    child.send(cfg);
    const first = await once(child, 'message').then(([msg]) => msg);
    assert.equal(first.at, boundary, JSON.stringify(first.record));
    assert.equal(first.selection.headSha, f.head);
    const roots = () => fs.readdirSync(f.file('state')).filter(name => name.startsWith('stand-'));
    assert.equal(roots().length, 1);
    const root = f.file('state/' + roots()[0]);
    assert.deepEqual(fs.readFileSync(path.join(root, 'project.json')), fs.readFileSync(f.file('project.json')));
    for (const name of ['requests', 'answers'])
      assert.equal(fs.existsSync(path.join(root, name)), boundary === 'before-go');
    assert.equal(fs.existsSync(witness), false);
    const lateOpen = new Promise(resolve => {
      child.on('message', msg => { if (msg.opened) resolve('channel opened after accepting stop'); });
    });
    child.kill('SIGTERM');
    assert.deepEqual(await Promise.race([close, lateOpen]), [143, null]);
    assert.ok(messages.some(msg => msg.acknowledged));
    assert.equal(fs.existsSync(witness), false);
    assert.deepEqual(roots(), []);
    const finals = messages.filter(msg => msg.record);
    assert.equal(finals.length, 1);
    assert.equal(finals[0].go, 0, 'parent sent go after accepting stop');
    const [{ record }] = finals;
    assert.equal(record.outcome, 'signalled');
    assert.deepEqual(record.stand.cleanup, { confirmed: true, reason: null });
    assert.equal(Boolean(record.stand.release), boundary === 'before-go');
  }
});

const stopCases = [
  'R6.b clean stop preserves the conductor stop fields',
  'R7.b failed cleanup and forbidden edits preserve the conductor stop fields',
  'R6.c finished status preserves pending stop fields for this task',
];
for (const [mode, name] of stopCases.entries()) {
  test(name, { timeout: 14000 }, async t => {
    const witness = process.env.STAND_ROLE_STOP_CHILD;
    if (!witness) {
      const parent = fixture(t);
      const pidFile = parent.file('tester-started');
      const { NODE_TEST_CONTEXT, ...env } = process.env;
      const child = spawn(process.execPath, ['--test', '--test-name-pattern', name, __filename], {
        env: { ...env, STAND_ROLE_STOP_CHILD: pidFile }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
      let log = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk; });
      const close = once(child, 'close');
      const pid = await until(() => {
        assert.equal(child.exitCode, null, log);
        return fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, 'utf8'));
      });
      process.kill(pid, 'SIGTERM');
      const [rc, sig] = await close;
      assert.deepEqual([rc, sig], [0, null], log);
      assert.match(log, /stop-checked/);
      return;
    }
    const f = fixture(t, { conductor: true });
    const CR = require('../scripts/chain-run');
    const signal = once(process, 'SIGTERM');
    process.once('SIGTERM', () => CR.beginStop('SIGTERM'));
    const rm = fs.rmSync;
    if (mode === 1) fs.rmSync = (dir, opts) => {
      if (dir.startsWith(f.file('runs/stand-'))) throw Error('fixture cleanup failure');
      return rm(dir, opts);
    };
    f.stub('tester', `
      cat >/dev/null
      ${mode === 1 ? "echo '// tester changed product' >> app.js" : ''}
      printf '%s\\n' "$PPID" > '${witness}'
      exec /bin/sleep 20
    `);
    const { spawnRole } = require('../scripts/role-exec');
    const privateMarker = 'fixture-private-stop-marker';
    let output, pending, open;
    try {
      output = await throughConductor(f, null, {
        launchTester: mode === 2 ? async plan => {
          fs.writeFileSync(witness, String(process.pid));
          await signal;
          return { output: JSON.stringify({ verdict: 'environment', head: f.head,
            environment: privateMarker + plan.env.CODIS_STAND_BOX, summary: privateMarker }) };
        } : plan => spawnRole({ ...plan, bin: f.file('bin/tester') }, { ceilingMs: 12000, graceMs: 100 }),
        beforeFinish: mode === 2 ? (steps, state, neighbor) => {
          // A wait and its pending verdict are supplied at the journal boundary before end clears them.
          const waitLabel = 'train:example#open';
          const waitId = 'fixture-wait';
          open = [{ stepId: steps.begin('example', { label: waitLabel, kind: 'exec', effect: 'reuse', waitId }),
            label: waitLabel, waitId }];
          steps.abandon('example', open[0]);
          const label = 'train:example#fixture';
          const stepId = steps.begin('example', { label, kind: 'exec', effect: 'reuse' });
          steps.end('example', stepId, { outcome: 'ok', value: { verdict: 'safe-pending' } });
          steps.abandon('neighbor', { stepId: 'neighbor:1', label: 'train:neighbor#open', waitId: 'other' });
          steps.finish('neighbor', { status: 'done' });
          assert.equal(neighbor.state.ended.status, 'done');
          assert.equal(state.unaccounted[0].stepId, stepId);
          pending = [{ stepId, label, outcome: 'ok', value: '{"verdict":"safe-pending"}' }];
          f.commit('next.js', '// advances the actual HEAD after the post-check fixture');
        } : undefined,
      });
    } finally { fs.rmSync = rm; }
    const { row, journal, checks, status } = output;
    if (mode === 1) assertUnconfirmedPostCheck(f, output, { outcome: 'signalled', verdict: null });
    else assert.equal(row.why, 'signalled: SIGTERM');
    const end = journal.find(r => r.type === 'end');
    assert.ok(journal.indexOf(end) > journal.findIndex(r => r.type === 'intent' && r.stepKind === 'post'));
    const post = checks.filter(step => step.kind === 'post' && step.afterStandTester);
    assert.ok(post.length);
    assert.ok(post.every(step => step.argv[step.argv.indexOf('--since') + 1] === f.head));
    assert.equal(row.signal, 'SIGTERM');
    const tester = journal.find(r => r.type === 'result' && r.stand);
    assert.equal(tester.stand.signal, 'SIGTERM');
    if (!pending) {
      const intent = journal.find(r => r.type === 'intent' && r.stepId === tester.stepId);
      pending = [{ stepId: tester.stepId, label: intent.label, outcome: tester.outcome, value: 'null' }];
    }
    for (const result of [row, status.results[0]]) {
      assert.equal(result.head, end.head);
      assert.equal(result.head, f.head);
      assert.deepEqual(result.counts, end.counts);
      assert.deepEqual(result.open, open || []);
      assert.deepEqual(result.untaken, pending);
    }
    if (mode === 2) {
      assert.notEqual(f.git('rev-parse', 'HEAD'), row.head);
      assert.ok(!JSON.stringify(status).includes(privateMarker));
      assert.ok(!JSON.stringify(status).includes(f.file('runs/stand-')));
    }
    process.exitCode = 0;
    t.diagnostic('stop-checked');
  });
}

test('Closure G2 a private host case triggers a same-HEAD tester with a fresh channel', async t => {
  const f = fixture(t, { conductor: true });
  const profile = f.file('state');
  fs.mkdirSync(path.join(profile, 'host-checks'));
  fs.writeFileSync(path.join(profile, 'host-checks/fixture.js'), `// codis-host-cases: R11
    const [task, head,,, batch] = process.argv.slice(1);
    const cases = JSON.parse(batch || '[]').map(id => ({ id, mutant: 'red', restored: 'green' }));
    console.log(JSON.stringify({ task, head, cases, verdict: 'green', log: 'fixture host evidence' }));
  `);
  const hostChecks = require('../scripts/codex-chain-options').profiles(profile, { example: 'fixture' }, [f.task]);
  const privateValues = ['private-host-result-canary', 'HOST_MUTATIONS:'];
  const ids = [], checked = [];
  let old;
  const { readAnswer } = require('../scripts/stand-channel-req');
  const { row, status, journal, checks } = await throughConductor(f, async plan => {
    const { CODIS_STAND_CALL: callId, CODIS_STAND_BOX: box, CODIS_STAND_ANSWERS: answers } = plan.env;
    ids.push(callId);
    privateValues.push(box, answers);
    const request = async (...args) => {
      const result = await run(process.execPath, [client, ...args], { env: plan.env })
        .catch(e => { if (!e.stdout) throw e; return e; });
      return JSON.parse(result.stdout);
    };
    const reply = await request('status', 'same');
    if (!old) {
      const ticket = await request('take', 'first-ticket');
      assert.match(ticket.generation || '', /^[a-f0-9]{32}$/, JSON.stringify(ticket));
      old = { box, reply, ticket, bytes: fs.readFileSync(path.join(answers, reply.delivery + '.json')) };
      const held = await request('wait', 'first-wait', ticket.generation);
      assert.equal(held.phase, 'holding', JSON.stringify(held));
      const released = await request('release', 'first-release', ticket.generation);
      assert.equal(released.cleanup, 0, JSON.stringify(released));
      return { verdict: 'environment', head: f.head, summary: privateValues[0],
        environment: 'HOST_MUTATIONS: R11\n' + answers };
    }
    const { delivery } = old.reply;
    fs.writeFileSync(path.join(answers, delivery + '.json'), old.bytes);
    checked.push(!fs.existsSync(old.box), reply.callId === callId,
      readAnswer({ answers }, { callId, requestId: 'same', operation: 'status' }, delivery) === null);
    checked.push((await request('wait', 'old-ticket', old.ticket.generation)).rc === 77);
    return { verdict: 'environment', head: f.head, summary: box, environment: privateValues[0] };
  }, { profile, hostChecks });
  assert.equal(ids.length, 2, JSON.stringify(row));
  assert.notEqual(ids[0], ids[1]);
  assert.deepEqual(checked, [true, true, true, true]);
  assert.deepEqual(checks.filter(step => step.kind === 'hostcheck').map(step => step.argv[5]), [f.head, f.head]);
  assert.equal(checks.filter(step => step.kind === 'hostcheck')[1].argv.at(-1), '["R11"]');
  assert.equal(row.environment, 'tester-reported-environment');
  const testerResults = journal.filter(r => r.type === 'result' && r.stand);
  assert.deepEqual(testerResults.map(r => [r.stand.requested.headSha, r.stand.callId]), ids.map(id => [f.head, id]));
  for (const value of privateValues) {
    assert.ok(!JSON.stringify(testerResults).includes(value), 'tester step contains private data');
    assert.ok(!JSON.stringify(status).includes(value), 'finished status contains private data');
  }
});

test('R6 addresses stop to the adapter during a live probe and during its normal close', { timeout: 16000 }, async t => {
  const { publish } = require('../scripts/stand-channel-req');
  for (const phase of ['request', 'close']) {
    const f = fixture(t);
    const channelFile = f.file('cli-channel');
    const probe = f.file('active-probe');
    const quit = f.file('cli-quit');
    f.config.stand.status = `
      if test -f '${channelFile}'; then
        printf '%s\\n' "$$" > '${probe}'
        exec /bin/sleep 20
      fi
      true
    `;
    f.save();
    f.stub('codex', `
      cat >/dev/null
      while [ "$1" != -o ]; do shift; done
      printf '%s\\n' '{"ok":true}' > "$2"
      printf '%s\\n%s\\n%s\\n' "$CODIS_STAND_CALL" "$CODIS_STAND_BOX" "$CODIS_STAND_ANSWERS" > '${channelFile}'
      while [ ! -f '${quit}' ]; do sleep 0.02; done
      printf '%s\\n' '{"type":"turn.completed"}'
    `);
    const src = `
      const service = require(${JSON.stringify(require.resolve('../scripts/stand-channel-service'))});
      const { openStandService } = service;
      service.openStandService = (...args) => {
        const channel = openStandService(...args);
        const { close } = channel;
        channel.close = opts => {
          process.send({ close: opts?.stop ? 'stop' : 'normal' });
          return close(opts);
        };
        return channel;
      };
      const { createAgent } = require(${JSON.stringify(require.resolve('../scripts/role-exec'))});
      process.on('message', cfg => {
        cfg.killGraceMs = 100;
        delete cfg.launch;
        cfg.onRecord = record => process.send({ record }, () => process.disconnect());
        createAgent(cfg)('Test.', ${JSON.stringify(options('test:example#1'))});
      });
    `;
    const child = spawn(process.execPath, ['-e', src], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
    const close = once(child, 'close');
    const messages = [];
    child.on('message', msg => messages.push(msg));
    const cfg = f.agentConfig();
    cfg.codex.bin = f.file('bin/codex');
    child.send(cfg);
    const [callId, box, answers] = await until(() => {
      const fields = fs.existsSync(channelFile) && fs.readFileSync(channelFile, 'utf8').trim().split('\n');
      return fields?.length === 3 && fields;
    });
    publish({ box }, { callId, requestId: 'live', operation: 'take' });
    const pid = await until(() => fs.existsSync(probe) && Number(fs.readFileSync(probe, 'utf8')));
    try {
      if (phase === 'close') {
        fs.writeFileSync(quit, '');
        await until(() => messages.find(msg => msg.close === 'normal'));
      }
      assert.equal(child.kill('SIGTERM'), true);
      await until(() => messages.find(msg => msg.close === 'stop'));
      child.kill('SIGTERM');
      assert.deepEqual(await close, [143, null]);
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      const records = messages.filter(msg => msg.record).map(msg => msg.record);
      assert.equal(records.length, 1);
      const [record] = records;
      assert.equal(record.stand.signal, 'SIGTERM');
      assert.equal(record.stand.primary.outcome, phase === 'close' ? 'ok' : 'signalled');
      assert.deepEqual(record.stand.cleanup, { confirmed: true, reason: null });
      assert.equal(fs.existsSync(answers), false);
      assert.equal(messages.filter(msg => msg.close === 'stop').length, 1);
    } finally {
      try { process.kill(pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
    }
  }
});
