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
    const [op, wt, projectFlag, project, holderFlag, holder, taskFlag, task] = process.argv.slice(2);
    if (op !== 'deploy' || projectFlag !== '--project' || holderFlag !== '--holder' ||
        (task && taskFlag !== '--task') || process.env.STAND_TASK || process.env.SECRET_CANARY) process.exit(63);
    const commit = cp.execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8' }).trim();
    const settings = task && JSON.parse(fs.readFileSync(task, 'utf8'));
    const ca = settings?.ca && fs.readFileSync(settings.ca, 'utf8');
    const fake = settings?.fakes?.example;
    const body = fake && fs.readFileSync(path.join(fake.dir, 'fake.js'), 'utf8');
    fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ wt, holder, task, settings, ca, body }) + '\\n');
    fs.writeFileSync(path.join(process.env.STAND_HOME, project, 'state.json'),
      JSON.stringify({ status: 'ok', commit, wt, holder, extra: 'x'.repeat(5000) }));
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
  } } };
  fs.writeFileSync(declaration, JSON.stringify(settings));
  f.save();
  let launched = false;
  const agent = f.agent({ task: { ...f.task, STAND_TASK: 'input/overlay.json' }, async launch(plan) {
    launched = true;
    fs.writeFileSync(declaration, '{}');
    fs.writeFileSync(ca, 'changed-ca');
    fs.writeFileSync(path.join(fake, 'fake.js'), 'changed-fake');
    const request = async (...argv) => JSON.parse((await run(process.execPath, [client, ...argv], { env: plan.env })).stdout);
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
    assert.equal((await request('release', 'release', generation)).rc, 0);
    assert.ok(!fs.existsSync(two.settings.fakes.example.dir));
    return { output: '{"ok":true}' };
  } });
  assert.deepEqual(await agent('Test.', options('test:example#1')), { ok: true }, f.records.at(-1)?.error);
  assert.equal(launched, true);
});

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
