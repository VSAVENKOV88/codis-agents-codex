'use strict';
// guards:needs process-list — independently checks the medium slot and process groups.
require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { openStandService, createLaunches } = require('../scripts/stand-channel-service');
const { request, publish, readAnswer } = require('../scripts/stand-channel-req');

const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const put = (name, value = '') => fs.writeFileSync(name, value);
const read = file => fs.readFileSync(file, 'utf8');
const exists = fs.existsSync;
async function until(check) {
  for (let i = 0; i < 400; i++, await delay(20)) {
    const value = check();
    if (value) return value;
  }
  assert.fail('process did not reach the barrier');
}
function ps(pid, field = 'stat') {
  try {
    return execFileSync('/bin/ps', ['-o', field + '=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (e) {
    if (e.status === 1) return '';
    throw e;
  }
}

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stand-deploy-')));
  const worktree = path.join(root, 'repo');
  const bin = path.join(root, 'bin');
  const lockDir = path.join(root, 'slots');
  const configPath = path.join(root, 'project.json');
  const machine = path.join(root, 'machine.json');
  const store = path.join(root, 'project');
  const otherStore = path.join(root, 'other');
  const checkout = path.join(root, 'checkout');
  const field = name => path.join(root, name);
  for (const dir of [worktree, bin, store, otherStore]) fs.mkdirSync(dir);
  const env = {
    PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter),
    HOME: root, TMPDIR: root, CODIS_AGENTS_MACHINE: machine,
  };
  const git = (...args) => execFileSync('/usr/bin/git', [
    '-C', worktree, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', ...args,
  ], { encoding: 'utf8', env }).trim();
  git('init', '-q');
  put(path.join(worktree, 'content'), 'base');
  git('add', 'content');
  git('commit', '-qm', 'base');
  const baseSha = git('rev-parse', 'HEAD');
  put(path.join(worktree, 'content'), 'pinned');
  git('commit', '-qam', 'pinned');
  const headSha = git('rev-parse', 'HEAD');
  const config = {
    repoDir: worktree, sharedDir: root, worktreeRoot: root, defaultBranch: 'main', slots: { lockDir },
    stand: {
      project: 'deploy-fixture', ports: [], memLimitMB: 256, imageFiles: ['Dockerfile'],
      imageBase: 'cat ' + quote(field('image')),
      status: 'test ! -f ' + quote(field('down')),
      up: 'false', down: 'false', deploy: 'false # {wt}',
      reset: 'echo reset >> ' + quote(field('resets')) + '; test ! -f ' + quote(field('fail-reset')),
    },
  };
  const prepare = () => put(configPath, JSON.stringify(config));
  prepare();
  put(machine, JSON.stringify({ configVersion: 1, slots: { lockDir, medium: 1 } }));
  put(field('image'), baseSha + '\n');
  const stub = (name, text) => fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + text + '\n', { mode: 0o700 });
  stub('sysctl', "echo 'total = 30000,00M  used = 1000,00M  free = 20000,00M (encrypted)'");
  stub('memory_pressure', "echo 'System-wide memory free percentage: 20%'");
  stub('vm_stat', "printf 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\\nSwapouts: 0.\\n'");
  stub('df', "printf 'Filesystem 1M-blocks Used Available Capacity Mounted\\n/dev/test 100000 99679 321 100%% /\\n'");
  stub('git', `
  case " $* " in
    *" fetch "*|*" rev-parse --is-inside-work-tree "*)
      if [ -f ${quote(field('git-gate'))} ]; then
        printf '%s\\n' "$$" > ${quote(field('git-pid'))}
        while [ -f ${quote(field('git-gate'))} ]; do sleep 0.05; done
      fi ;;
  esac
  exec /usr/bin/git "$@"`);
  const project = field('deploy-project.js');
  put(project, `
    const fs = require('node:fs');
    const path = require('node:path');
    const {execFileSync} = require('node:child_process');
    const [root, wt, holder] = process.argv.slice(2);
    const file = name => path.join(root, name);
    const put = (name, value) => fs.writeFileSync(file(name), value);
    const read = name => fs.readFileSync(file(name), 'utf8');
    const has = name => fs.existsSync(file(name));
    const gate = async name => {
      while (has(name)) await new Promise(resolve => setTimeout(resolve, 20));
    };
    (async () => {
      fs.appendFileSync(file('effects'), JSON.stringify({wt, pid: process.pid}) + '\\n');
      await gate('before-read');
      const commit = execFileSync('/usr/bin/git', ['-C', wt, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
      put('read', JSON.stringify({commit, content: fs.readFileSync(path.join(wt, 'content'), 'utf8')}));
      await gate('after-read');
      const proof = {status: 'ok', commit, wt, holder};
      const mode = has('mode') && read('mode');
      if (mode === 'status') proof.status = 'failed';
      if (mode === 'commit') proof.commit = 'e'.repeat(40);
      if (mode === 'prefix') proof.commit = commit.slice(0, 12);
      if (mode === 'holder') proof.holder = 'old-holder';
      if (mode === 'wt') proof.wt = root;
      if (mode !== 'old') {
        const name = mode === 'store' ? 'other/receipt.json' : 'project/receipt.json';
        if (mode === 'link') {
          put('other/receipt.json', JSON.stringify(proof));
          fs.symlinkSync(file('other/receipt.json'), file(name));
        } else {
          put(name, mode === 'broken' ? '{"status":' : JSON.stringify(proof));
        }
      }
      console.log('private project output', wt, holder);
      process.exitCode = has('code') ? Number(read('code')) : 0;
    })().catch(() => { process.exitCode = 4; });
  `);

  const trusted = {
    project: config.stand.project, command: [process.execPath, project, root],
    receipt: path.join(store, 'receipt.json'), address: 'http://127.0.0.1:8080/',
  };
  const services = [];
  const spawned = [];
  function track(child) {
    spawned.push(child);
    return child;
  }
  t.after(async () => {
    await Promise.all(services.map(service => service.close({ stop: true })));
    for (const child of spawned) {
      if (child.exitCode === null && child.signalCode === null) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const commands = [];
  async function service(callId = 'owner', deployAdapter = trusted, dependency = {}) {
    const launches = createLaunches({
      start(file, args, opts) {
        const child = track(spawn(file, args, { ...opts, env: { ...opts.env, SLOT_OS: 'darwin' } }));
        commands.push({ args, pid: child.pid, callId });
        return child;
      },
    });
    const instance = openStandService({
      engine: 'codex', role: 'tester', runId: 'run', taskId: 'task', callId,
      selection: { decision: 'shared-stand' }, worktree, configPath, channelRoot: root,
      baseSha, headSha, writableRoots: [worktree], env,
      ...(deployAdapter === null ? {} : { deployAdapter }),
    }, { launches, ...dependency });
    assert.equal(instance.rc, 0);
    services.push(instance);
    const input = (operation, requestId, generation) => ({
      callId, operation, requestId, ...(generation === undefined ? {} : { generation }),
    });
    const clientEnv = {
      ...env, CODIS_STAND_CALL: callId, CODIS_STAND_BOX: instance.box, CODIS_STAND_ANSWERS: instance.answers,
    };
    async function cli(operation, id, generation) {
      const child = spawn(process.execPath, [
        require.resolve('../scripts/stand-channel-req'), operation, id, ...(generation === undefined ? [] : [generation]),
      ], { env: clientEnv, stdio: ['ignore', 'pipe', 'ignore'] });
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
      const [code] = await once(child, 'close');
      const result = JSON.parse(stdout);
      assert.equal(code, result.rc);
      return result;
    }
    function send(operation, id, generation, extra, opts) {
      return request(instance, { ...input(operation, id, generation), ...extra }, {
        sleep: async () => { instance.scan(); await delay(10); }, ...opts,
      });
    }
    async function take(id = '') {
      const ticket = await send('take', 'take' + id);
      assert.equal(ticket.rc, 0);
      const ready = await send('wait', 'wait' + id, ticket.generation);
      assert.equal(ready.phase, 'holding');
      return ready.generation;
    }
    return { instance, input, cli, send, take, close: opts => instance.close(opts) };
  }
  async function shell(args) {
    const child = track(spawn('/bin/zsh', ['-f', ...args], {
      detached: true, cwd: worktree, env: { ...env, CODIS_AGENTS_CONFIG: configPath, SLOT_OS: 'darwin' }, stdio: ['ignore', 'ignore', 'ignore'],
    }));
    return (await once(child, 'close'))[0];
  }
  const effects = () => exists(field('effects')) ? read(field('effects')).trim().split('\n').map(JSON.parse) : [];
  return { root, worktree, checkout, config, prepare, trusted, field, git, baseSha, headSha, service, shell, effects, commands, lockDir };
}

test('D01/02/08/12 and G3 deploy only the current ordinary ticket, publish proof, and require reset for clean', { timeout: 18_000 }, async t => {
  const f = fixture(t);
  const owner = await f.service();
  const foreign = '7'.repeat(32);
  assert.equal((await owner.cli('deploy', 'no-ticket', foreign)).rc, 77);
  assert.equal((await owner.cli('deploy', 'no-generation')).rc, 64);
  assert.equal((await owner.cli('deploy', 'malformed', '1234')).rc, 64);
  assert.equal((await owner.cli('not-an-operation', 'unknown')).rc, 64);
  const generation = await owner.take();
  assert.equal((await owner.cli('deploy', 'foreign', foreign)).rc, 77);
  for (const field of ['command', 'path', 'config', 'sha', 'env']) {
    const input = { ...owner.input('deploy', field, generation), [field]: 'canary' };
    const delivery = publish(owner.instance, input);
    owner.instance.scan();
    assert.equal(JSON.parse(read(path.join(owner.instance.answers, delivery + '.json'))).rc, 64);
  }
  assert.deepEqual(f.effects(), []);
  const answer = await owner.cli('deploy', 'allowed', generation);
  assert.equal(answer.rc, 0);
  assert.equal(answer.commit, f.headSha);
  assert.equal(answer.address, f.trusted.address);
  assert.equal(answer.operationRc, 0);
  assert.equal(f.effects().length, 1);
  assert.equal(exists(f.effects()[0].wt), false);
  assert.equal((await owner.send('status', 'dirty')).clean, false);
  assert.equal((await owner.send('reset', 'reset', generation)).clean, true);
});

test('D09/12/14 and G1–G2 verify the configured project receipt independently of command and release codes', { timeout: 24_000 }, async t => {
  const f = fixture(t);
  const owner = await f.service();
  const generation = await owner.take();
  assert.equal((await owner.send('deploy', 'seed', generation)).rc, 0);
  for (const mode of ['store', 'status', 'commit', 'prefix', 'holder', 'wt', 'link', 'broken', 'old']) {
    fs.rmSync(f.trusted.receipt, { force: true });
    if (mode === 'old') {
      put(f.trusted.receipt, JSON.stringify({ status: 'ok', commit: f.headSha, holder: 'old', wt: f.effects()[0].wt }));
    }
    put(f.field('mode'), mode);
    const result = await owner.cli('deploy', mode, generation);
    assert.equal(result.rc, 75, mode);
    assert.equal(result.cleanup, 'unconfirmed', mode);
    assert.equal(result.operationRc, 0, mode);
    assert.equal(result.clean, false, mode);
    assert.equal(result.commit, undefined, mode);
    assert.equal(result.address, undefined, mode);
  }
  assert.equal(f.effects().length, 10);
  put(f.field('mode'), '');
  put(f.field('code'), '11');
  const failed = await owner.cli('deploy', 'failed', generation);
  assert.equal(failed.rc, 11);
  assert.equal(failed.operationRc, 11);
  assert.equal(failed.commit, undefined);
  assert.equal(failed.address, undefined);
  for (const [commandRc, close] of [[11, false], [0, true], [0, false], [11, true]]) {
    const call = commandRc === 11 && !close ? owner : await f.service('owner-' + commandRc + '-' + close);
    const token = call === owner ? generation : await call.take();
    if (call !== owner) {
      put(f.field('mode'), 'broken');
      put(f.field('code'), String(commandRc));
      assert.equal((await call.send('deploy', 'error', token)).operationRc, commandRc);
    }
    put(f.field('fail-reset'));
    const result = close ? await call.close() : await call.send('release', 'release', token);
    assert.equal(result.rc, 1);
    assert.equal(result.cleanup, 1);
    assert.equal(result.operationRc, commandRc);
    assert.equal(result.clean, false);
    fs.unlinkSync(f.field('fail-reset'));
  }
});

test('D04/05/14 reject a changed HEAD or stale, unknown, down or unchecked images before any effect', { timeout: 20_000 }, async t => {
  const f = fixture(t);
  for (const [mode, adapter] of [['checked', undefined], ['no-adapter', null], ['unchecked', undefined]]) {
    if (mode === 'unchecked') {
      delete f.config.stand.imageBase;
      f.prepare();
    }
    const owner = await f.service(mode, adapter, { admission: () => true });
    const generation = await owner.take();
    if (mode === 'checked') {
      f.git('update-ref', 'HEAD', f.baseSha);
      assert.equal((await owner.send('deploy', 'moved', generation)).rc, 77);
      f.git('update-ref', 'HEAD', f.headSha);
      put(f.field('unknown-image'), '');
      put(f.field('image'), 'unparseable\n');
      assert.equal((await owner.send('deploy', 'unknown', generation)).rc, 77);
      put(f.field('image'), f.baseSha + '\n');
      put(f.field('down'));
      assert.equal((await owner.send('deploy', 'down', generation)).rc, 77);
      fs.unlinkSync(f.field('down'));
      f.git('switch', '-qc', 'stale');
      put(path.join(f.worktree, 'Dockerfile'), 'stale');
      f.git('add', 'Dockerfile');
      f.git('commit', '-qm', 'stale image');
      put(f.field('image'), f.git('rev-parse', 'HEAD') + '\n');
      f.git('reset', '--hard', f.headSha);
      assert.equal((await owner.send('deploy', 'stale', generation)).rc, 77);
    } else {
      assert.equal((await owner.send('deploy', mode, generation)).rc, 77);
    }
    assert.deepEqual(f.effects(), []);
    assert.equal((await owner.close()).rc, 0);
  }
});

test('D06/07/13/15 a pending ID executes once while the pinned copy survives source HEAD changes', { timeout: 22_000 }, async t => {
  const f = fixture(t);
  const owner = await f.service();
  const generation = await owner.take();
  const list = f.git('worktree', 'list', '--porcelain');
  put(f.field('before-read'));
  put(f.field('after-read'));
  const input = owner.input('deploy', 'one', generation);
  const delivery = publish(owner.instance, input);
  owner.instance.scan();
  const [{ pid, wt }] = await until(() => f.effects().length && f.effects());
  assert.ok(ps(pid, 'pgid'));
  assert.ok(fs.readdirSync(f.lockDir).some(name => /^medium\..*\.exec\./.test(name)));
  const pending = await owner.send('deploy', 'one', generation, {}, { timeout: 10 });
  assert.equal(pending.phase, 'pending');
  assert.equal((await owner.send('status', 'one')).rc, 64);
  for (const op of ['deploy', 'reset', 'release']) assert.equal((await owner.send(op, 'busy-' + op, generation)).rc, 75);
  assert.equal((await owner.send('status', 'responsive')).phase, 'holding');
  const sh = path.resolve(__dirname, '../scripts/stand.sh');
  assert.equal(await f.shell([sh, 'reset', '--wt', f.worktree]), 75);
  assert.equal(await f.shell([sh, 'release', '--force', '--wt', f.worktree]), 75);
  f.git('update-ref', 'HEAD', f.baseSha);
  fs.unlinkSync(f.field('before-read'));
  await until(() => exists(f.field('read')));
  f.git('update-ref', 'HEAD', f.headSha);
  fs.unlinkSync(f.field('after-read'));
  assert.deepEqual(JSON.parse(read(f.field('read'))), { commit: f.headSha, content: 'pinned' });
  assert.equal(f.git('worktree', 'list', '--porcelain'), list);
  const result = await owner.send('deploy', 'one', generation);
  assert.equal(result.rc, 0);
  const first = readAnswer(owner.instance, input, delivery);
  assert.deepEqual({ ...first, delivery: result.delivery }, result);
  assert.equal(f.effects().length, 1);
  assert.equal(exists(wt), false);
});
