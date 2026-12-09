'use strict';

require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { fixture, options, client, run } = require('./fixtures/stand-role');

function project(t) {
  const f = fixture(t);
  const stateHome = f.file('project-state');
  const store = path.join(stateHome, f.config.stand.project);
  const script = f.file('project-cli.js');
  const calls = f.file('project-calls');
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(script, `
    const fs = require('node:fs');
    const cp = require('node:child_process');
    const path = require('node:path');
    if (process.argv[2] === 'reset') {
      if (process.argv[3] !== '--project' || process.argv[4] !== ${JSON.stringify(f.config.stand.project)}) process.exit(63);
      process.exit(0);
    }
    const [op, wt, projectFlag, project, holderFlag, holder, taskFlag, task] = process.argv.slice(2);
    if (op !== 'deploy' || projectFlag !== '--project' || holderFlag !== '--holder' ||
        (task && taskFlag !== '--task') || process.env.STAND_TASK || process.env.SECRET_CANARY) process.exit(63);
    const commit = cp.execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8' }).trim();
    const settings = task && JSON.parse(fs.readFileSync(task, 'utf8'));
    const ca = settings?.ca && fs.readFileSync(settings.ca, 'utf8');
    const fake = settings?.fakes?.example;
    const body = fake && fs.readFileSync(path.join(fake.dir, 'fake.js'), 'utf8');
    fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ wt, holder, task, settings, ca, body }) + '\\n');
    const overlay = ${JSON.stringify(f.file('active-overlay'))};
    if (task && !Object.keys(settings).length) fs.unlinkSync(overlay);
    const actualHolder = fs.existsSync(${JSON.stringify(f.file('stale-receipt'))}) ? 'old-holder' : holder;
    fs.writeFileSync(path.join(process.env.STAND_HOME, project, 'state.json'),
      JSON.stringify({ status: 'ok', commit, wt, holder: actualHolder, extra: 'x'.repeat(5000) }));
  `);
  const docker = f.file('bin/docker');
  const labels = ['server', 'builder'].map((name, i) => ({ Id: (i + 1).toString().repeat(64), Config: { Labels: {
    'com.docker.compose.project': f.config.stand.project, 'com.docker.compose.service': name,
    'codis.stand.project': f.config.stand.project, 'codis.stand.base': f.base,
  } } }));
  f.stub('docker', `case "$1" in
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
  return { ...f, calls, stateHome };
}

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

function requester(plan) {
  return async (...argv) => {
    const result = await run(process.execPath, [client, ...argv], { env: plan.env }).catch(error => {
      if (!error.stdout) throw error;
      return error;
    });
    return JSON.parse(result.stdout);
  };
}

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
    return { root, task, call, input, roots: [f.file('task')] };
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
  await invoke('reset', again);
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
