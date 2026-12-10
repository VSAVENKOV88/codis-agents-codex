'use strict';

require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { project, options, requester, run } = require('./fixtures/stand-role');
const { q } = require('../scripts/stand');

test('T3/T4/T7 deploy uses pinned resources, a readable full project state, and a fresh copy after reset', { timeout: 24000 }, async t => {
  const f = project(t);
  const declaration = f.file('task/input/overlay.json');
  const ca = f.file('task/ca.pem');
  const fake = f.file('worktree/fake');
  fs.mkdirSync(path.dirname(declaration));
  fs.mkdirSync(fake);
  fs.writeFileSync(ca, 'original-ca');
  fs.writeFileSync(path.join(fake, 'fake.js'), 'original-fake');
  const settings = { ca, fakes: { example: {
    dir: fake, run: ['node', '/fake/fake.js'], aliases: ['fixture.test'], ports: ['12345:80'], user: '1000',
    env: { 'fixture-mode': 'enabled' },
  } } };
  fs.writeFileSync(declaration, JSON.stringify(settings));
  f.save();
  let launched = false;
  const agent = f.agent({ task: { ...f.task, STAND_TASK: 'input/overlay.json' }, async launch(plan) {
    launched = true;
    fs.writeFileSync(declaration, '{}');
    fs.writeFileSync(ca, 'changed-ca');
    fs.writeFileSync(path.join(fake, 'fake.js'), 'changed-fake');
    const request = requester(plan);
    const take = await request('take', 'take');
    const { generation } = take;
    assert.equal((await request('wait', 'wait', generation)).phase, 'holding');
    const first = await request('deploy', 'first', generation);
    assert.equal(first.commit, f.head);
    assert.equal(first.address, f.config.stand.codis.address);
    const read = () => fs.readFileSync(f.calls, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const [one] = read();
    assert.equal(one.ca, 'original-ca');
    assert.equal(one.body, 'original-fake');
    assert.deepEqual(one.settings.fakes.example, { ...settings.fakes.example, dir: one.settings.fakes.example.dir });
    assert.ok(fs.existsSync(one.settings.fakes.example.dir));
    assert.ok(!JSON.stringify(first).includes(one.holder));
    assert.ok(!JSON.stringify(first).includes(one.task));
    assert.equal((await request('reset', 'reset', generation)).rc, 0);
    assert.ok(!fs.existsSync(one.settings.fakes.example.dir));
    assert.equal((await request('deploy', 'first', generation)).commit, f.head);
    assert.equal((await request('deploy', 'second', generation)).commit, f.head);
    const records = read();
    assert.equal(records.length, 2);
    const two = records[1];
    assert.equal(two.ca, 'original-ca');
    assert.equal(two.body, 'original-fake');
    assert.notEqual(two.task, one.task);
    fs.writeFileSync(f.file('stale-receipt'), '');
    const stale = await request('deploy', 'stale', generation);
    assert.equal(stale.rc, 75);
    assert.equal(stale.operationRc, 0);
    assert.equal(stale.cleanup, 'unconfirmed');
    assert.equal(stale.commit, undefined);
    assert.equal(stale.address, undefined);
    assert.equal((await request('release', 'release', generation)).rc, 0);
    assert.ok(!fs.existsSync(two.settings.fakes.example.dir));
    return { output: '{"ok":true}' };
  } });
  assert.deepEqual(await agent('Test.', options('test:example#1')), { ok: true }, f.records.at(-1)?.error);
  assert.equal(launched, true);
});

for (const explicit of [false, true]) {
  test(`T8 ${explicit ? 'empty declaration clears' : 'absent declaration retains'} an active project overlay`,
    { timeout: 17000 }, async t => {
      const f = project(t);
      f.save();
      const card = { ...f.task };
      if (explicit) {
        card.STAND_TASK = 'empty.json';
        fs.writeFileSync(f.file('task/empty.json'), '{}');
      }
      const agent = f.agent({ task: card, async launch(plan) {
        const request = requester(plan);
        const { generation } = await request('take', 'take');
        assert.equal((await request('wait', 'wait', generation)).phase, 'holding');
        const overlay = f.file('active-overlay');
        fs.writeFileSync(overlay, 'existing fake');
        assert.equal((await request('deploy', 'deploy', generation)).commit, f.head);
        const received = JSON.parse(fs.readFileSync(f.calls, 'utf8'));
        assert.equal(Boolean(received.task), explicit);
        assert.equal(fs.existsSync(overlay), !explicit);
        assert.equal((await request('release', 'release', generation)).rc, 0);
        return { output: '{"ok":true}' };
      } });
      assert.deepEqual(await agent('Test.', options('test:example#1')), { ok: true }, f.records.at(-1)?.error);
    });
}

test('T3 refuses escaping, linked and relative nested resources before the initial project probe', async t => {
  const f = project(t);
  const witness = f.file('probe');
  f.config.stand.status = `touch '${witness}'`;
  f.save();
  fs.writeFileSync(f.file('outside.json'), '{}');
  fs.writeFileSync(f.file('task/nested-ca.json'), '{"ca":"ca.pem"}');
  fs.writeFileSync(f.file('task/nested-fake.json'), '{"fakes":{"fake":{"dir":"fake","run":["true"]}}}');
  fs.symlinkSync(f.file('outside.json'), f.file('task/linked.json'));
  for (const STAND_TASK of ['../outside.json', 'linked.json', 'nested-ca.json', 'nested-fake.json']) {
    await f.agent({ task: { ...f.task, STAND_TASK }, launch: () => assert.fail('tester launched') })('Test.', options('test:example#1'));
    assert.equal(f.records.at(-1).outcome, 'environment');
    assert.match(f.records.at(-1).stand.selection.reason, /^stand-task-/);
    assert.equal(fs.existsSync(witness), false);
  }
});

test('T2 accepts a 64 KiB declaration and rejects the next byte before probing', async t => {
  const f = project(t);
  const witness = f.file('probe');
  f.config.stand.status = `touch '${witness}'`;
  f.save();
  for (const [limit, pass] of [[65535, true], [65536, true], [65537, false]]) {
    const STAND_TASK = `task-${limit}.json`;
    fs.writeFileSync(f.file('task/' + STAND_TASK), '{}'.padEnd(limit));
    let launched = false;
    await f.agent({ task: { ...f.task, STAND_TASK }, launch: () => {
      launched = true;
      return { output: '{"ok":true}' };
    } })('Test.', options('test:example#1'));
    assert.equal(launched, pass, JSON.stringify(f.records.at(-1)));
    assert.equal(fs.existsSync(witness), pass);
    if (pass) fs.unlinkSync(witness);
    else assert.equal(f.records.at(-1).stand.selection.reason, 'stand-task-input-limit');
  }
});

test('T3.c/T7.c recovery leaves all 16 sets until a confirmed reset and reserves one new copy', async t => {
  const f = project(t);
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const helper = path.resolve(__dirname, '../scripts/stand-task.py');
  const root = path.join(f.stateHome, '.codis-agents', f.config.stand.project);
  const origin = fixtureOrigin(f);
  const overlay = path.join(f.stateHome, f.config.stand.project, 'task-compose.yml');
  const sets = () => fs.readdirSync(path.join(root, 'sets'));
  const commands = (op, ctx, ...rest) => ['-I', helper, op, JSON.stringify(ctx), ...rest.map(JSON.stringify)];
  async function invoke(op, ctx, ...args) {
    const reply = await run('python3', commands(op, ctx, ...args)).catch(error => {
      if (!error.stdout) throw error;
      return error;
    });
    return JSON.parse(reply.stdout);
  }
  async function lease(ctx) {
    const child = spawn('python3', commands('lease', ctx));
    const closed = once(child, 'close');
    t.after(() => child.kill());
    const [data] = await once(child.stdout, 'data');
    return { reply: JSON.parse(data.toString().split('\n')[0]), stop: async () => {
      child.stdin.end();
      await closed;
    } };
  }
  function context(task, call, file = task) {
    const input = f.file('task/' + file + '.json');
    fs.writeFileSync(input, JSON.stringify({ env: { EXAMPLE: file } }));
    return { root, task, call, input, roots: [f.file('task')], origin, overlay };
  }
  for (let i = 0; i < 15; i++) {
    const ctx = context(i.toString(16).padStart(64, '0'), 'pin' + i);
    const pin = await lease(ctx);
    assert.deepEqual(pin.reply, { result: null });
    await pin.stop();
  }
  assert.equal(sets().length, 15);
  const old = context('0'.repeat(64), 'old');
  const active = await lease(old);
  const { result: mounted } = await invoke('expose', old, { ticket: 'ticket', holder: 'holder' });
  assert.equal(fs.existsSync(mounted), true);
  await active.stop();
  assert.equal(sets().length, 16);
  const unrelated = context('f'.repeat(64), 'unrelated', 'new-declaration');
  const refused = await lease(unrelated);
  assert.equal(refused.reply.reason, 'stand-task-project-limit');
  await refused.stop();
  assert.equal(sets().length, 16);

  const again = context('0'.repeat(64), 'again');
  fs.writeFileSync(again.input, 'changed and invalid');
  const recovery = await lease(again);
  assert.deepEqual(recovery.reply, { result: null });
  assert.equal(sets().length, 16);
  await invoke('resetting', again);
  assert.equal(fs.existsSync(mounted), true);
  assert.equal(sets().length, 16);
  await invoke('reset', again, { origin, sources: [] });
  assert.equal(fs.existsSync(mounted), false);
  assert.equal(sets().length, 15);
  assert.deepEqual(await invoke('issue', again), { result: null });
  assert.equal(sets().length, 16);
  const { result: redeployed } = await invoke('expose', again, { ticket: 'new', holder: 'new' });
  assert.equal(JSON.parse(fs.readFileSync(redeployed, 'utf8')).env.EXAMPLE, '0'.repeat(64));
  await recovery.stop();
});

test('G3 rejects incomplete, ambiguous or foreign image-base evidence', async t => {
  const { inspectBase } = require('../scripts/stand-codis');
  const f = project(t);
  const { stand } = f.config;
  const labels = (service, overrides) => ({
    'com.docker.compose.project': stand.project, 'com.docker.compose.service': service,
    'codis.stand.project': stand.project, 'codis.stand.base': f.base, ...overrides,
  });
  const fixtures = [
    [labels('server'), labels('builder')],
    [labels('server')],
    [labels('server'), labels('server'), labels('builder')],
    [labels('server'), labels('builder', { 'com.docker.compose.project': 'different' })],
    [labels('server'), labels('builder', { 'codis.stand.project': 'different' })],
    [labels('server'), labels('builder', { 'codis.stand.base': undefined })],
    [labels('server'), labels('builder', { 'codis.stand.base': f.base.slice(0, 7) })],
    [labels('server'), labels('builder', { 'codis.stand.base': f.head })],
  ];
  for (const [index, fixture] of fixtures.entries()) {
    const rows = fixture.map((Labels, i) => ({ Id: (i + 1).toString().repeat(64), Config: { Labels } }));
    f.stub('docker', `case "$1" in
      ps) printf '%s\\n' ${rows.map(row => row.Id).join(' ')} ;;
      inspect) printf '%s\\n' '${JSON.stringify(rows)}' ;;
      *) exit 61 ;;
    esac`);
    const value = inspectBase(stand, { env: f.env, cwd: f.file('bin') });
    assert.equal(value.status, index === 0 ? 0 : 69, JSON.stringify(rows));
    if (index === 0) assert.equal(value.stdout, f.base + '\n');
  }
});

test('T2/T3 CA limit and nested fake links are checked before probing', { timeout: 25000 }, async t => {
  const f = project(t);
  const witness = f.file('probe');
  const ca = f.file('worktree/ca.pem');
  const fake = f.file('task/fake');
  fs.mkdirSync(fake);
  f.config.stand.status = `touch '${witness}'`;
  f.save();

  for (const [label, size, linked, expected] of [
    ['ca-below', 1048575, false, null],
    ['ca-equal', 1048576, false, null],
    ['ca-over', 1048577, false, 'stand-task-input-limit'],
    ['nested-link', 1, true, 'stand-task-invalid-input'],
  ]) {
    fs.writeFileSync(ca, Buffer.alloc(size, 65));
    if (linked) fs.symlinkSync(ca, path.join(fake, 'entry'));
    const STAND_TASK = label + '.json';
    fs.writeFileSync(f.file('task/' + STAND_TASK), JSON.stringify({
      ca, fakes: { fixture: { dir: fake, run: ['true'] } },
    }));
    let launched = false;
    await f.agent({ task: { ...f.task, STAND_TASK }, launch: () => {
      launched = true;
      return { output: '{"ok":true}' };
    } })('Test.', options('test:example#1'));
    assert.equal(launched, !expected, label + ': role launched');
    assert.equal(fs.existsSync(witness), !expected, label + ': project probed');
    if (expected) assert.equal(f.records.at(-1).stand.selection.reason, expected, label);
    else fs.unlinkSync(witness);
  }
});

test('T7.a a failed binding publication does not pin the failed declaration for a new process',
  { timeout: 15000 }, async () => {
    await run('python3', ['-I', path.join(__dirname, 'fixtures/stand-task-binding.py'),
      path.resolve(__dirname, '../scripts/stand-task.py')]);
  });

test('T7.a both CoDis take paths check recovery before project reset without a declaration', { timeout: 18000 }, async t => {
  const f = project(t);
  configureOrdinaryReset(f);
  f.save();
  const task = 'a'.repeat(64);
  const input = seedInput(f);
  await withTaskLease(f, task, input, async () => {});
  const bindings = path.join(f.resourceStore, 'bindings');
  const binding = path.join(bindings, task);
  const pending = binding + '.pending';
  const candidate = JSON.parse(fs.readFileSync(binding, 'utf8'));
  const recovery = JSON.stringify({ previous: candidate, candidate });

  for (const bytes of [
    'unreadable',
    JSON.stringify({ previous: candidate, candidate: { ...candidate, version: '0'.repeat(32) } }),
  ]) {
    fs.writeFileSync(pending, bytes);
    await assert.rejects(run('zsh', [path.resolve(__dirname, '../scripts/stand.sh'), 'take'], {
      env: { ...f.env, CODIS_AGENTS_CONFIG: f.file('project.json') },
      cwd: f.file('worktree'),
    }), error => {
      assert.equal(fs.existsSync(f.resets), false, 'ordinary CLI ran project reset before checking the binding');
      assert.equal(error.code, 77);
      return true;
    });
    assert.equal(fs.readFileSync(pending, 'utf8'), bytes);
    let refused;
    await f.agent({ async launch(plan) {
      const request = requester(plan);
      const { generation } = await request('take', 'take');
      refused = await request('wait', 'wait', generation);
      return { output: '{"ok":true}' };
    } })('Test.', options('test:example#1'));
    assert.equal(fs.existsSync(f.resets), false, 'project reset ran before checking the binding');
    assert.equal(refused?.rc, 77);
    assert.equal(fs.readFileSync(pending, 'utf8'), bytes);
  }

  fs.writeFileSync(pending, recovery);
  let holding;
  const agent = f.agent({ async launch(plan) {
    const request = requester(plan);
    const { generation } = await request('take', 'take');
    holding = await request('wait', 'wait', generation);
    return { output: '{"ok":true}' };
  } });
  assert.deepEqual(await agent('Test.', options('test:example#1')), { ok: true }, f.records.at(-1)?.error);
  assert.equal(holding?.phase, 'holding');
  assert.equal(fs.readFileSync(f.resets, 'utf8'), 'reset\nreset\n');
  assert.equal(fs.existsSync(pending), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(binding, 'utf8')), candidate);
});

function seedInput(f) {
  const input = f.file('task/reset-fixture.json');
  fs.writeFileSync(input, '{"env":{"EXAMPLE":"fixture"}}');
  return input;
}

function configureOrdinaryReset(f) {
  f.config.stand.status = 'true';
  f.config.stand.reset = [
    JSON.stringify(process.execPath), JSON.stringify(f.config.stand.codis.script), 'reset --project {project}',
  ].join(' ');
}

function fixtureOrigin(f) {
  let endpoint = path.join(fs.realpathSync.native('/var/run'), 'docker.sock');
  if (fs.existsSync(endpoint)) endpoint = fs.realpathSync.native(endpoint);
  return { version: 1, endpoint, engine: 'engine-a', project: f.config.stand.project };
}

async function withTaskLease(f, task, input, use, { legacy = false } = {}) {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const context = { root: f.resourceStore, task, call: 'fixture-' + task, input, roots: [f.file('task')],
    origin: fixtureOrigin(f) };
  const helper = path.resolve(__dirname, '../scripts/stand-task.py');
  const args = op => ['-I', helper, op, JSON.stringify(context)];
  const lease = spawn('python3', args('lease'));
  const close = once(lease, 'close');
  try {
    const [data] = await once(lease.stdout, 'data');
    assert.deepEqual(JSON.parse(data.toString()), { result: null });
    await use(async () => {
      const result = JSON.parse((await run('python3', [
        ...args('expose'), JSON.stringify({ ticket: 'previous-ticket', holder: 'previous-holder' }),
      ])).stdout).result;
      if (legacy) {
        const file = path.join(path.dirname(result), 'record');
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        delete record.origin;
        fs.writeFileSync(file, JSON.stringify(record));
      }
      return result;
    });
  } finally {
    lease.kill('SIGKILL');
    await close;
  }
}

function ordinaryResetCLI(f) {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const readline = require('node:readline');
  const script = path.resolve(__dirname, '../scripts/stand.sh');
  const opts = { env: { ...f.env, CODIS_AGENTS_CONFIG: f.file('project.json') }, cwd: f.file('worktree') };
  const origin = fixtureOrigin(f);
  configureOrdinaryReset(f);
  installEngineFixture(f, origin.endpoint);
  const deployed = f.file('ordinary-deploys');
  f.config.stand.deploy = 'git -C {wt} rev-parse HEAD > ' + JSON.stringify(deployed);
  f.save();

  const holders = [];
  async function take() {
    const child = spawn('zsh', [script, 'take'], opts);
    const closed = once(child, 'close');
    holders.push({ child, closed });
    const lines = readline.createInterface({ input: child.stdout });
    try {
      for await (const line of lines)
        if (line.includes('ticket taken by')) return 0;
      return (await closed)[0];
    } finally {
      lines.close();
    }
  }

  async function stopHolder() {
    const { child, closed } = holders.pop();
    child.kill('SIGTERM');
    await closed;
  }

  async function close() {
    while (holders.length) await stopHolder();
  }

  return { cli: action => run('zsh', [script, action], opts), take, stopHolder, close, origin, deployed };
}

for (const operation of ['take', 'reset', 'release']) {
  test(`T7.c ordinary CLI ${operation} collects sources after an equivalent literal reset`, { timeout: 24000 }, async t => {
    const f = project(t);
    const { cli, take, stopHolder, close, deployed } = ordinaryResetCLI(f);
    try {
      assert.equal(await take(), 0);
      const input = seedResetFake(f);
      const old = 'b'.repeat(64);
      const adjacent = 'c'.repeat(64);
      let mounted;
      await withTaskLease(f, old, input, async expose => { mounted = await expose(); });
      fs.writeFileSync(f.mount, mounted);
      const overlay = path.join(f.stateHome, f.config.stand.project, 'task-compose.yml');
      fs.writeFileSync(overlay, '{}');
      await withTaskLease(f, adjacent, input, async () => {
        const sets = path.join(f.resourceStore, 'sets');
        const charged = fs.readdirSync(sets).sort();
        const neighbor = fs.readdirSync(sets).map(name => path.join(sets, name))
          .find(dir => {
            const record = JSON.parse(fs.readFileSync(path.join(dir, 'record'), 'utf8'));
            return record.kind === 'pending' && record.call === 'fixture-' + adjacent;
          });
        assert.ok(neighbor, 'live neighboring issue');
        fs.writeFileSync(f.file('fail-reset-up'), '');
        await assert.rejects(cli('reset'), { code: 32 });
        assert.equal(fs.existsSync(f.mount), false, 'late failure comes after detaching the source');
        assert.equal(fs.existsSync(overlay), false, 'late failure comes after removing the overlay');
        assert.ok(fs.existsSync(mounted), 'failed reset must retain source');
        const record = path.join(path.dirname(mounted), 'record');
        assert.equal(JSON.parse(fs.readFileSync(record, 'utf8')).kind, 'resetting');
        await assert.rejects(cli('deploy'), { code: 77 });
        assert.equal(fs.existsSync(deployed), false);
        fs.unlinkSync(f.file('fail-reset-up'));

        const script = path.basename(f.config.stand.codis.script);
        f.config.stand.reset = `node  \t.././${script} reset --project {project}`;
        f.save();
        const resets = fs.readFileSync(f.resets, 'utf8');
        if (operation === 'take') {
          await stopHolder();
          assert.equal(await take(), 0);
        } else {
          await cli(operation);
        }
        assert.equal(fs.readFileSync(f.resets, 'utf8'), resets + 'reset\n');
        assert.equal(fs.existsSync(mounted), false, 'confirmed reset must retire source');
        assert.equal(fs.existsSync(record), false, 'confirmed reset must retire the charged set');
        assert.ok(fs.existsSync(neighbor), 'live neighboring issue must survive');
        const released = path.basename(path.dirname(mounted));
        assert.deepEqual(fs.readdirSync(sets).sort(), charged.filter(name => name !== released),
          'only the freed set leaves the budget');
        assert.ok(fs.existsSync(path.join(f.resourceStore, 'bindings', old)), 'pinned version must survive');
        if (operation === 'release') assert.equal(await take(), 0);
        await cli('deploy');
        assert.equal(fs.readFileSync(deployed, 'utf8').trim(), f.head);
      });
    } finally {
      await close();
    }
  });

  for (const scenario of ['masked failure on A', 'successful B concurrent with independent A',
    'successful B after a late failure on A']) {
    test(`T7.c ordinary CLI ${operation} retains the reset source after ${scenario}`, { timeout: 24000 }, async t => {
      const f = project(t);
      const { cli, take, stopHolder, close, origin, deployed } = ordinaryResetCLI(f);
      try {
        assert.equal(await take(), 0);
        const input = seedResetFake(f);
        let task;
        await withTaskLease(f, 'c'.repeat(64), input, async expose => { task = await expose(); });
        const record = path.join(path.dirname(task), 'record');
        const sets = path.join(f.resourceStore, 'sets');
        const before = fs.readdirSync(sets).sort();
        const { fakes } = JSON.parse(fs.readFileSync(task, 'utf8'));
        fs.writeFileSync(f.mount, task);
        const pinnedReset = f.config.stand.reset;
        const projectReset = endpoint => 'DOCKER_HOST=' + JSON.stringify('unix://' + endpoint) + ' ' + pinnedReset;
        const foreignCalls = f.file('foreign-resets');
        const failure = f.file('fail-reset-up');
        const masked = scenario === 'masked failure on A';
        const alreadyDetached = scenario === 'successful B after a late failure on A';
        if (masked) {
          fs.writeFileSync(failure, '');
          f.config.stand.reset = projectReset(origin.endpoint) + '; test "$?" -eq 32';
        } else if (alreadyDetached) {
          const overlay = path.join(f.stateHome, f.config.stand.project, 'task-compose.yml');
          fs.writeFileSync(overlay, '{}');
          fs.writeFileSync(failure, '');
          await assert.rejects(cli('reset'), { code: 32 });
          fs.unlinkSync(failure);
          assert.equal(fs.existsSync(f.mount), false, 'late failure detached the source on A');
          assert.equal(fs.existsSync(overlay), false, 'late failure removed the overlay on A');
          await assert.rejects(cli('deploy'), { code: 77 });
          assert.equal(fs.existsSync(deployed), false);
          f.config.stand.reset = 'DOCKER_HOST=' + JSON.stringify('unix://' + f.file('engine-b.sock')) + ' docker test-reset';
        } else {
          f.config.stand.reset = projectReset(f.file('engine-b.sock')) + ' & other=$!; ' +
            projectReset(origin.endpoint) + ' && wait "$other"';
        }
        f.save();
        const resets = fs.readFileSync(f.resets, 'utf8');
        if (operation === 'take') {
          await stopHolder();
          assert.equal(await take(), 0);
        } else {
          await cli(operation);
        }
        if (alreadyDetached) {
          assert.equal(fs.readFileSync(f.resets, 'utf8'), resets, 'B must not run a project reset on A');
          assert.equal(fs.readFileSync(foreignCalls, 'utf8'), 'engine-b 0\n');
        } else {
          assert.equal(fs.readFileSync(f.resets, 'utf8'), resets + 'reset\n'.repeat(masked ? 1 : 2));
        }
        const retained = () => {
          assert.equal(fs.existsSync(f.mount), false);
          assert.equal(JSON.parse(fs.readFileSync(record, 'utf8')).kind, 'resetting');
          assert.equal(fs.readFileSync(path.join(fakes.example.dir, 'fake.js'), 'utf8'), 'retained fake');
          assert.deepEqual(fs.readdirSync(sets).sort(), before, 'all charged sets still exist');
        };
        retained();
        if (operation === 'release') {
          assert.equal(await take(), 0);
          retained();
        }
        await assert.rejects(cli('deploy'), { code: 77 });
        assert.equal(fs.existsSync(deployed), false);
        if (alreadyDetached) {
          f.config.stand.reset = pinnedReset;
          f.save();
          await cli('reset');
          assert.equal(fs.existsSync(record), false, 'confirmed recovery on A must retire the retained set');
          await cli('deploy');
          assert.equal(fs.readFileSync(deployed, 'utf8').trim(), f.head);
        }
      } finally {
        await close();
      }
    });
  }
}

function observeReset(f, script) {
  const journal = f.file('reset-journal');
  const source = fs.readFileSync(script, 'utf8');
  fs.writeFileSync(script, `
    if (process.argv[2] === 'reset') {
      const fs = require('node:fs');
      fs.appendFileSync(${JSON.stringify(journal)}, JSON.stringify({
        argv: process.argv.slice(2), cwd: process.cwd(), script: __filename,
        marker: fs.existsSync('cwd-marker') ? fs.readFileSync('cwd-marker', 'utf8') : null,
        dockerHost: process.env.DOCKER_HOST ?? null, ambient: process.env.STAND_TASK ?? null,
      }) + '\\n');
    }
  ` + source);
  return () => fs.existsSync(journal)
    ? fs.readFileSync(journal, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line))
    : [];
}

const throughFile = () => 'node cwd-marker/../tools/stand.js reset --project {project}';

for (const [label, command, expected = 'direct', rc = 0, operation = 'reset'] of [
  ['absolute script and Node', ({ script }) => `${q(process.execPath)} ${q(script)} reset --project {project}`],
  ['repoDir fallback', ({ script }) => `node ${q(script)} reset --project {project}`],
  ['relative path with ./ and ASCII padding', () => ' \tnode  tools/./stand.js\treset --project {project}\t '],
  ['leading dot path', () => 'node ./tools/stand.js reset --project {project}'],
  ['double-quoted path with space and operator', () => 'node "quoted ; tools/stand.js" reset --project {project}'],
  ['single-quoted path with an apostrophe', () => `node ${q("owner's tools/stand.js")} "reset" --project {project}`],
  ['trailing NBSP', ({ project }) => `node tools/stand.js reset --project ${project}\u00a0`, 'shell', 63],
  ['leading LF', () => '\nnode tools/stand.js reset --project {project}', 'shell'],
  ['trailing LF', () => 'node tools/stand.js reset --project {project}\n', 'shell'],
  ['extra argument', () => 'node tools/stand.js reset --project {project} extra', 'shell'],
  ['empty argument', () => 'node tools/stand.js reset --project {project} ""', 'shell'],
  ['other project', () => 'node tools/stand.js reset --project other', 'shell', 63],
  ['variable and redirection', () => 'cli=tools/stand.js; node "$cli" reset --project {project} > cwd-redirect', 'shell'],
  ['same basename in another directory', () => 'node other/stand.js reset --project {project}', 'shell'],
  ['symlink then parent', () => 'node linked/../tools/stand.js reset --project {project}', 'shell'],
  ['missing component', () => 'node missing/stand.js reset --project {project}', 'missing', 1],
  ['non-directory component', throughFile, 'shell'],
  ['non-directory component with project failure', throughFile, 'shell', 32],
  ['non-directory component on next take', throughFile, 'shell', 0, 'take'],
  ['non-directory component on release', throughFile, 'shell', 0, 'release'],
  ['other Node path', ({ otherNode }) => `${q(otherNode)} tools/stand.js reset --project {project}`, 'shell'],
]) {
  test(`T7.c reset form: ${label}`, { timeout: 24000 }, async t => {
    const f = project(t);
    const { cli, take, stopHolder, close, origin, deployed } = ordinaryResetCLI(f);
    const cwd = label === 'repoDir fallback' ? f.config.repoDir : f.file('project cwd');
    fs.mkdirSync(cwd, { recursive: true });
    if (label === 'repoDir fallback') delete f.config.stand.cwd;
    else f.config.stand.cwd = cwd;
    fs.writeFileSync(path.join(cwd, 'cwd-marker'), 'configured directory');
    const directory = label.startsWith('double-quoted') ? 'quoted ; tools'
      : label.startsWith('single-quoted') ? "owner's tools" : 'tools';
    const script = path.join(cwd, directory, 'stand.js');
    fs.mkdirSync(path.dirname(script));
    fs.renameSync(f.config.stand.codis.script, script);
    f.config.stand.codis.script = script;
    const observed = observeReset(f, script);
    configureOrdinaryReset(f);
    const otherScript = path.join(cwd, 'other', 'stand.js');
    if (label === 'same basename in another directory') {
      fs.mkdirSync(path.dirname(otherScript));
      fs.copyFileSync(script, otherScript);
    }
    if (label === 'symlink then parent') fs.symlinkSync(f.file('bin'), path.join(cwd, 'linked'));
    const otherNode = f.file('bin/other-node');
    if (label === 'other Node path') fs.symlinkSync(process.execPath, otherNode);
    f.save();
    try {
      assert.equal(await take(), 0);
      let task;
      await withTaskLease(f, 'c'.repeat(64), seedResetFake(f), async expose => { task = await expose(); });
      const record = path.join(path.dirname(task), 'record');
      const sets = path.join(f.resourceStore, 'sets');
      const before = fs.readdirSync(sets).sort();
      const overlay = path.join(f.stateHome, f.config.stand.project, 'task-compose.yml');
      fs.writeFileSync(overlay, '{}');
      fs.writeFileSync(f.mount, task);
      fs.writeFileSync(f.file('fail-reset-up'), '');
      await assert.rejects(cli('reset'), { code: 32 });
      fs.unlinkSync(f.file('fail-reset-up'));
      assert.equal(fs.existsSync(f.mount), false);
      assert.equal(fs.existsSync(overlay), false);
      assert.equal(observed().length, 2, 'take and late failure each call the project once');

      const project = f.config.stand.project;
      f.config.stand.reset = command({ script, project, otherNode });
      f.save();
      if (label.startsWith('non-directory component')) {
        assert.throws(() => fs.statSync(cwd + '/cwd-marker/../tools/stand.js'), { code: 'ENOTDIR' });
        if (rc) fs.writeFileSync(f.file('fail-reset-up'), '');
      }
      if (operation === 'take') {
        await stopHolder();
        assert.equal(await take(), 0);
      } else if (rc) {
        await assert.rejects(cli(operation), { code: rc });
      } else {
        await cli(operation);
      }
      const calls = observed();
      if (expected !== 'direct') {
        assert.deepEqual(fs.readdirSync(sets).sort(), before, 'unconfirmed reset must preserve every charged set');
        if (operation === 'release') {
          assert.equal(await take(), 0);
          assert.deepEqual(fs.readdirSync(sets).sort(), before, 'the next holder still accounts for every set');
        }
        const { fakes } = JSON.parse(fs.readFileSync(task, 'utf8'));
        assert.equal(fs.readFileSync(path.join(fakes.example.dir, 'fake.js'), 'utf8'), 'retained fake');
        assert.equal(JSON.parse(fs.readFileSync(record, 'utf8')).kind, 'resetting');
        await assert.rejects(cli('deploy'), { code: 77 });
        assert.equal(fs.existsSync(deployed), false);
      }
      assert.equal(calls.length, expected === 'missing' ? 2 : 3);
      if (expected !== 'missing') {
        const call = calls[2];
        assert.equal(call.cwd, fs.realpathSync.native(cwd), 'cwd of the spawned project');
        assert.equal(call.marker, 'configured directory', 'relative file read by project');
        assert.equal(call.script, label === 'same basename in another directory' ? otherScript : script);
        const projectArg = label === 'trailing NBSP' ? project + '\u00a0' : label === 'other project' ? 'other' : project;
        const extras = label === 'extra argument' ? ['extra'] : label === 'empty argument' ? [''] : [];
        assert.deepEqual(call.argv, ['reset', '--project', projectArg, ...extras]);
        assert.equal(call.dockerHost, expected === 'direct' ? 'unix://' + origin.endpoint : null);
        assert.equal(call.ambient, expected === 'direct' ? null : f.env.STAND_TASK);
      }
      if (label === 'variable and redirection') assert.ok(fs.existsSync(path.join(cwd, 'cwd-redirect')));
      if (expected === 'direct') {
        assert.equal(fs.existsSync(record), false);
        assert.equal(fs.existsSync(task), false);
        assert.equal(fs.readdirSync(sets).length, before.length - 1);
        await cli('deploy');
        assert.equal(fs.readFileSync(deployed, 'utf8').trim(), f.head);
      }
    } finally {
      await close();
    }
  });
}

for (const codis of [true, false]) {
  test(`T7.c reset form: legacy shell ${codis ? 'without a store' : 'without CoDis'}`, async t => {
    const f = project(t);
    const { take, close } = ordinaryResetCLI(f);
    const script = f.config.stand.codis.script;
    const observed = observeReset(f, script);
    if (!codis) delete f.config.stand.codis;
    f.save();
    try {
      assert.equal(await take(), 0);
      assert.equal(fs.existsSync(f.resourceStore), false);
      assert.equal(observed().length, 1);
      assert.equal(observed()[0].cwd, f.config.stand.cwd);
      assert.equal(observed()[0].ambient, f.env.STAND_TASK);
    } finally {
      await close();
    }
  });
}

for (const explicit of [true, false]) {
  test(`review recovery blocks a new deploy ${explicit ? 'with' : 'without'} STAND_TASK on its live ticket`,
    { timeout: 24000 }, async t => {
      const f = project(t);
      const input = seedInput(f);
      const card = { ...f.task, ...(explicit ? { STAND_TASK: path.basename(input) } : {}) };
      f.config.stand.status = 'true';
      f.config.stand.deploy = "printf '%s\\n' {wt} >> " + JSON.stringify(f.file('ordinary-deploys'));
      f.save();
      const agent = reviewAgent(f, t, { task: card, async launch(plan) {
        const request = requester(plan);
        const { generation } = await request('take', 'take');
        assert.equal((await request('wait', 'wait', generation)).phase, 'holding');
        assert.equal((await request('deploy', 'first', generation)).commit, f.head);
        const ordinaryDeploy = () => run('zsh', [path.resolve(__dirname, '../scripts/stand.sh'), 'deploy'], {
          env: { ...f.env, CODIS_AGENTS_CONFIG: f.file('project.json') }, cwd: f.file('worktree'),
        });
        const ordinaryCalls = f.file('ordinary-deploys');
        if (!explicit) {
          assert.equal(fs.existsSync(f.resourceStore), false);
          await ordinaryDeploy();
          assert.equal(fs.existsSync(f.resourceStore), false);
          assert.equal(fs.readFileSync(ordinaryCalls, 'utf8').trim(), f.file('worktree'));
        }
        await withTaskLease(f, 'c'.repeat(64), input, async () => {});
        const pending = path.join(f.resourceStore, 'bindings', 'c'.repeat(64) + '.pending');
        const resets = fs.readFileSync(f.resets, 'utf8');
        try {
          fs.writeFileSync(pending, 'unreadable');
          assert.equal((await request('reset', 'reset', generation)).rc, 77);
          assert.equal(fs.readFileSync(f.resets, 'utf8'), resets);
          assert.equal((await request('deploy', 'first', generation)).commit, f.head);
          assert.equal((await request('deploy', 'new', generation)).rc, 77);
          assert.equal(fs.readFileSync(f.calls, 'utf8').trim().split('\n').length, 1);
          await assert.rejects(ordinaryDeploy(), { code: 77 });
          if (explicit) assert.equal(fs.existsSync(ordinaryCalls), false);
          else assert.equal(fs.readFileSync(ordinaryCalls, 'utf8').trim(), f.file('worktree'));
        } finally {
          fs.unlinkSync(pending);
        }
        assert.equal((await request('deploy', 'recovered', generation)).commit, f.head);
        return { output: '{"ok":true}' };
      } });
      assert.deepEqual(await agent('Test.', options('test:example#1')), { ok: true }, f.records.at(-1)?.error);
    });
}

function configureResetControls(f) {
  configureOrdinaryReset(f);
  f.config.stand.deploy = [
    'env -u STAND_TASK -u SECRET_CANARY', JSON.stringify(process.execPath),
    JSON.stringify(f.config.stand.codis.script), 'deploy {wt} --project {project} --holder ordinary',
  ].join(' ');
  f.config.stand.up = f.config.stand.deploy.replace('{wt}', JSON.stringify(f.file('worktree')));
  const endpoint = fixtureOrigin(f).endpoint;
  const rows = installEngineFixture(f, endpoint);
  const cli = action => run('zsh', [path.resolve(__dirname, '../scripts/stand.sh'), action], {
    env: { ...f.env, DOCKER_CONTEXT: 'foreign', CODIS_AGENTS_CONFIG: f.file('project.json') }, cwd: f.file('worktree'),
  });
  const calls = () => fs.readFileSync(f.calls, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const overlay = path.join(f.stateHome, f.config.stand.project, 'task-compose.yml');
  const foreignReset = async () => {
    const original = f.config.stand.reset;
    f.config.stand.reset = 'DOCKER_HOST=unix://' + JSON.stringify(f.file('engine-b.sock')) + ' docker test-reset';
    f.save();
    try {
      await cli('reset');
    } finally {
      f.config.stand.reset = original;
      f.save();
    }
  };
  return { calls, cli, endpoint, foreignReset, overlay, rows };
}

function seedResetFake(f) {
  const input = seedInput(f);
  const fake = f.file('task/fake');
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, 'fake.js'), 'retained fake');
  fs.writeFileSync(input, JSON.stringify({ fakes: { example: { dir: fake, run: ['fake.js'] } } }));
  return input;
}

for (const stage of ['down', 'up']) {
  test(`T6/T7 failed reset A during ${stage} blocks direct deploy through an intervening successful reset B`,
    { timeout: 35000 }, async t => {
      const f = project(t);
      const input = seedResetFake(f);
      const { calls, cli, endpoint, foreignReset, overlay, rows } = configureResetControls(f);
      f.save();
      const agent = reviewAgent(f, t, { task: { ...f.task, STAND_TASK: path.basename(input) }, async launch(plan) {
        const request = requester(plan);
        const { generation } = await request('take', 'take');
        assert.equal((await request('wait', 'wait', generation)).phase, 'holding');
        assert.equal((await request('deploy', 'first', generation)).commit, f.head);
        const [{ task, settings, body }] = calls();
        assert.equal(body, 'retained fake');
        const record = path.join(path.dirname(task), 'record');
        const originalOverlay = fs.readFileSync(overlay, 'utf8');
        const failure = f.file(stage === 'down' ? 'fail-reset' : 'fail-reset-up');
        const resetsBefore = fs.readFileSync(f.resets, 'utf8');
        fs.writeFileSync(failure, '');
        assert.equal((await request('reset', 'failed', generation)).rc, stage === 'down' ? 31 : 32);
        assert.equal(fs.readFileSync(f.resets, 'utf8'), resetsBefore + 'reset\n');
        assert.equal((await request('wait', 'still-held', generation)).phase, 'holding');
        const retained = () => {
          assert.ok(fs.existsSync(record));
          assert.ok(fs.existsSync(settings.fakes.example.dir));
          if (stage === 'down') {
            assert.equal(fs.readFileSync(overlay, 'utf8'), originalOverlay);
            assert.equal(fs.readFileSync(f.mount, 'utf8'), task);
          } else {
            assert.equal(fs.existsSync(overlay), false);
            assert.equal(fs.existsSync(f.mount), false);
          }
        };
        retained();
        if (stage === 'down') {
          fs.writeFileSync(f.file('inspect-override'), JSON.stringify([
            { ...rows[0], Mounts: [{ Type: 'bind', Source: settings.fakes.example.dir }] }, rows[1],
          ]));
        }
        assert.equal((await request('deploy', 'channel-blocked', generation)).rc, 77);
        await assert.rejects(cli('deploy'), { code: 77 }, 'direct deploy after failed reset A');
        assert.equal(calls().length, 1);
        await foreignReset();
        assert.equal(fs.readFileSync(f.file('foreign-resets'), 'utf8'), 'engine-b 0\n');
        assert.equal(fs.readFileSync(f.resets, 'utf8'), resetsBefore + 'reset\n');
        retained();
        await assert.rejects(cli('deploy'), { code: 77 }, 'direct deploy after successful reset B');
        assert.equal(calls().length, 1);
        fs.rmSync(f.file('inspect-override'), { force: true });
        fs.unlinkSync(failure);
        assert.equal((await request('reset', 'recovered', generation)).rc, 0);
        assert.equal(fs.existsSync(record), false);
        assert.equal(fs.existsSync(settings.fakes.example.dir), false);
        await cli('deploy');
        assert.equal(calls().length, 2);
        assert.equal(calls()[1].holder, 'ordinary');
        assert.equal(calls()[1].dockerHost, 'unix://' + endpoint);
        assert.equal(calls()[1].task, undefined);
        assert.equal((await request('release', 'release', generation)).rc, 0);
        return { output: '{"ok":true}' };
      } });
      assert.deepEqual(await agent('Test.', options('test:example#1')), { ok: true }, f.records.at(-1)?.error);
    });
}

test('T6/T7 direct CoDis deploy can read a retained overlay after successful foreign reset',
  { timeout: 35000 }, async t => {
    const f = project(t);
    const input = seedResetFake(f);
    const { calls, cli, endpoint, foreignReset, overlay, rows } = configureResetControls(f);
    f.save();
    let legacy;
    await withTaskLease(f, 'c'.repeat(64), input, async expose => { legacy = await expose(); }, { legacy: true });
    const legacyRecord = fs.readFileSync(path.join(path.dirname(legacy), 'record'));
    const agent = reviewAgent(f, t, { task: { ...f.task, STAND_TASK: path.basename(input) }, async launch(plan) {
      const request = requester(plan);
      const { generation } = await request('take', 'take');
      assert.equal((await request('wait', 'wait', generation)).phase, 'holding');
      fs.writeFileSync(f.file('fail-up'), '');
      assert.equal((await request('deploy', 'deploy', generation)).rc, 32);
      const { task } = JSON.parse(fs.readFileSync(f.calls, 'utf8'));
      const record = path.join(path.dirname(task), 'record');
      assert.deepEqual(JSON.parse(fs.readFileSync(record, 'utf8')).origin, fixtureOrigin(f));
      fs.writeFileSync(f.file('engine-id'), 'engine-b\n');
      assert.equal((await request('deploy', 'different-engine', generation)).rc, 77);
      assert.equal(fs.readFileSync(f.calls, 'utf8').trim().split('\n').length, 1);
      fs.unlinkSync(f.file('engine-id'));
      const originalOverlay = fs.readFileSync(overlay, 'utf8');
      await foreignReset();
      assert.equal(fs.readFileSync(f.file('foreign-resets'), 'utf8'), 'engine-b 0\n');
      assert.equal(fs.readFileSync(overlay, 'utf8'), originalOverlay);
      assert.ok(fs.existsSync(task), 'successful foreign reset cannot retire a source referenced by the overlay');
      assert.ok(fs.existsSync(record));
      fs.writeFileSync(f.file('engine-id'), 'engine-b\n');
      await assert.rejects(cli('up'), { code: 77 });
      await assert.rejects(cli('deploy'), { code: 77 });
      assert.equal(calls().length, 1);
      assert.ok(fs.existsSync(task));
      fs.unlinkSync(f.file('engine-id'));
      assert.equal((await request('deploy', 'same-generation', generation)).rc, 77);
      assert.equal(calls().length, 1);
      const changedOverlay = JSON.parse(originalOverlay);
      changedOverlay.services.example.command = ['different-fake.js'];
      fs.writeFileSync(overlay, JSON.stringify(changedOverlay));
      await assert.rejects(cli('deploy'), { code: 77 }, 'changed overlay must not inherit direct permission');
      assert.equal(calls().length, 1);
      fs.writeFileSync(overlay, originalOverlay);
      await cli('deploy');
      assert.equal(calls().length, 2);
      assert.equal(calls()[1].holder, 'ordinary');
      assert.equal(calls()[1].body, 'retained fake');
      assert.equal(calls()[1].dockerHost, 'unix://' + endpoint);
      assert.equal(calls()[1].task, undefined);
      const reset = () => cli('reset');

      const originalReset = f.config.stand.reset;
      f.config.stand.reset = `touch ${JSON.stringify(f.file('interrupted-reset'))}; kill -KILL $$`;
      f.save();
      try {
        await assert.rejects(reset(), { code: 137 });
      } finally {
        f.config.stand.reset = originalReset;
        f.save();
      }
      assert.ok(fs.existsSync(f.file('interrupted-reset')));
      assert.equal(fs.readFileSync(overlay, 'utf8'), originalOverlay);
      assert.ok(fs.existsSync(task));
      await assert.rejects(cli('deploy'), { code: 77 }, 'interrupted reset must withdraw direct permission');
      await foreignReset();
      await assert.rejects(cli('deploy'), { code: 77 }, 'later foreign success must not restore withdrawn permission');
      assert.equal(calls().length, 2);

      fs.unlinkSync(overlay);
      fs.writeFileSync(f.file('engine-id'), 'engine-b\n');
      await reset();
      assert.ok(fs.existsSync(task), 'empty mounts on the replacement engine cannot prove release');
      fs.unlinkSync(f.file('engine-id'));
      const override = f.file('inspect-override');
      // The listed, stopped container may have a bind of the entire parent directory.
      const outsider = '3'.repeat(64);
      fs.writeFileSync(f.file('stopped-container'), outsider + '\n');
      fs.writeFileSync(override, JSON.stringify([
        ...rows, { Id: outsider, State: { Running: false }, Mounts: [{ Type: 'bind', Source: f.resourceStore }] },
      ]));
      await reset();
      assert.ok(fs.existsSync(task), 'a stopped container still holds a bind');
      const { fakes } = JSON.parse(fs.readFileSync(task, 'utf8'));
      fs.writeFileSync(override, JSON.stringify([
        ...rows, { Id: outsider, State: { Running: false }, Mounts: [{ Type: 'bind', Source: fakes.example.dir }] },
      ]));
      await reset();
      assert.ok(fs.existsSync(task), 'a bind of a nested fake source retains the whole set');
      fs.writeFileSync(override, JSON.stringify([rows[1]]));
      await reset();
      assert.ok(fs.existsSync(task), 'partial inspect cannot prove release');
      fs.unlinkSync(override);
      fs.unlinkSync(f.file('stopped-container'));
      assert.equal((await request('reset', 'cleanup-on-a', generation)).rc, 0);
      assert.equal(fs.existsSync(task), false, 'no overlay or bind on the original engine');
      assert.ok(fs.existsSync(legacy));
      assert.deepEqual(fs.readFileSync(path.join(path.dirname(legacy), 'record')), legacyRecord);
      return { output: '{"ok":true}' };
    } });
    assert.deepEqual(await agent('Test.', options('test:example#1')), { ok: true }, f.records.at(-1)?.error);
  });

test('Closure G2 uses the same local endpoint for image-base admission and actual CoDis deploy',
  { timeout: 24000 }, async t => {
    const f = project(t);
    const foreign = f.commit('Dockerfile', 'FROM foreign\n');
    f.git('reset', '--hard', f.head);
    const endpoint = fixtureOrigin(f).endpoint;
    installEngineFixture(f, endpoint, foreign);
    f.save();
    const result = await reviewAgent(f, t, { async launch(plan) {
      const request = requester(plan);
      const { generation } = await request('take', 'take');
      assert.equal((await request('wait', 'wait', generation)).phase, 'holding');
      assert.equal((await request('deploy', 'deploy', generation)).commit, f.head);
      return { output: '{"ok":true}' };
    } })('Test.', options('test:example#1'));
    assert.deepEqual(result, { ok: true }, f.records.at(-1)?.error);
    const targets = fs.readFileSync(f.file('docker-targets'), 'utf8').trim().split('\n');
    assert.ok(targets.length > 1);
    assert.ok(targets.every(target => target === 'unix://' + endpoint), targets.join(' '));
    assert.equal(JSON.parse(fs.readFileSync(f.calls, 'utf8')).dockerHost, 'unix://' + endpoint);

    installEngineFixture(f, endpoint, f.base, foreign);
    let launched = false;
    await f.agent({ async launch() { launched = true; return { output: '{"ok":true}' }; } })(
      'Test.', options('test:example#1'));
    assert.equal(launched, false);
    assert.equal(f.records.at(-1).stand.selection.reason, 'image-stale');
    fs.writeFileSync(f.file('engine-id'), 'ambiguous\nengine\n');
    await f.agent({ async launch() { launched = true; return { output: '{"ok":true}' }; } })(
      'Test.', options('test:example#1'));
    assert.equal(launched, false);
    assert.equal(f.records.at(-1).stand.selection.reason, 'stand-codis-invalid');
    assert.equal(fs.readFileSync(f.calls, 'utf8').trim().split('\n').length, 1);
  });

function installEngineFixture(f, endpoint, foreign = f.base, primary = f.base) {
  const labels = ['server', 'builder'].map((service, i) => ({ Id: (i + 1).toString().repeat(64), Mounts: [], Config: { Labels: {
    'com.docker.compose.project': f.config.stand.project, 'com.docker.compose.service': service,
    'codis.stand.project': f.config.stand.project, 'codis.stand.base': f.base,
  } } }));
  f.stub('docker', `
    printf '%s\\n' "${'$'}{DOCKER_HOST:-default}" >> '${f.file('docker-targets')}'
    case "$1" in
      test-reset)
        test "$DOCKER_HOST" = 'unix://${f.file('engine-b.sock')}' || exit 62
        printf 'engine-b 0\n' >> '${f.file('foreign-resets')}' ;;
      info) if [ -f '${f.file('engine-id')}' ]; then cat '${f.file('engine-id')}'; else echo engine-a; fi ;;
      ps)
        printf '%s\\n' ${labels.map(row => row.Id).join(' ')}
        case " $* " in
          *" --filter "*) ;;
          *" -a "*) if [ -f '${f.file('stopped-container')}' ]; then cat '${f.file('stopped-container')}'; fi ;;
        esac ;;
      inspect)
        if [ -f '${f.file('inspect-override')}' ]; then
          node -e 'const rows = JSON.parse(require("node:fs").readFileSync(process.argv[1]));
            console.log(JSON.stringify(rows.filter(row => process.argv.slice(2).includes(row.Id))));' \
            '${f.file('inspect-override')}' "$@"
        elif [ -f '${f.mount}' ]; then
          node -e 'const fs = require("node:fs"); const rows = JSON.parse(process.argv[1]);
            rows[0].Mounts = [{ Type: "bind", Source: fs.readFileSync(process.argv[2], "utf8") }];
            console.log(JSON.stringify(rows));' '${JSON.stringify(labels)}' '${f.mount}'
        elif [ "$DOCKER_HOST" = 'unix://${endpoint}' ] && [ -z "$DOCKER_CONTEXT" ]; then
          printf '%s\\n' '${JSON.stringify(labels).replaceAll(f.base, primary)}'
        else
          printf '%s\\n' '${JSON.stringify(labels).replaceAll(f.base, foreign)}'
        fi ;;
      *) exit 61 ;;
    esac`);
  return labels;
}

test('Closure G3 rejects a full store with an unreleasable legacy source before project commands', async t => {
  const f = project(t);
  const input = seedInput(f);
  const task = require('node:crypto').createHash('sha256').update('example\0' + f.file('task')).digest('hex');
  // Fill the store with fourteen independent versions and the legacy task's two placements.
  for (let i = 0; i < 14; i++)
    await withTaskLease(f, i.toString(16).padStart(64, '0'), input, async () => {});
  await withTaskLease(f, task, input, async expose => {
    assert.ok(fs.existsSync(await expose()));
  }, { legacy: true });
  const sets = path.join(f.resourceStore, 'sets');
  assert.equal(fs.readdirSync(sets).length, 16);
  const before = fs.readdirSync(sets).sort();
  const status = f.file('status-called');
  f.config.stand.status = `touch '${status}'`;
  f.save();
  let launched = false;
  await f.agent({ task: { ...f.task, STAND_TASK: path.basename(input) }, async launch() {
    launched = true;
    return { output: '{"ok":true}' };
  } })('Test.', options('test:example#1'));
  assert.equal(fs.existsSync(status), false, 'legacy sets cannot be deducted from the projected reserve');
  assert.equal(launched, false);
  assert.equal(f.records.at(-1).stand.selection.reason, 'stand-task-project-limit');
  assert.deepEqual(fs.readdirSync(sets).sort(), before);
  assert.equal(fs.existsSync(f.resets), false);
  assert.equal(fs.existsSync(f.calls), false);
});

function reviewAgent(f, t, { launch, ...options }) {
  return f.agent({ ...options, async launch(plan) {
    try {
      return await launch(plan);
    } catch (error) {
      t.diagnostic(error.stack);
      throw error;
    }
  } });
}
