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
const standCli = require.resolve('../scripts/stand.sh');
const slotCli = require.resolve('../scripts/slot-hold.sh');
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
  if (process.env.CODIS_TEST_REAL_PS !== '1') {
    try { process.kill(pid, 0); return 'alive'; } catch (e) {
      if (e.code === 'ESRCH') return '';
      throw e;
    }
  }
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
  const store = path.join(root, 'receipts', 'project');
  const otherStore = path.join(root, 'other');
  const field = name => path.join(root, name);
  for (const dir of [worktree, bin, store, otherStore]) fs.mkdirSync(dir, { recursive: true });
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
      up: 'false', down: 'false', deploy: 'echo {wt} >> ' + quote(field('cli-effects')),
      reset: 'echo reset >> ' + quote(field('resets')) + '; test ! -f ' + quote(field('fail-reset')),
    },
  };
  const prepare = () => put(configPath, JSON.stringify(config));
  prepare();
  const mediumSlots = (medium) => put(machine, JSON.stringify({ configVersion: 1, slots: { lockDir, medium } }));
  mediumSlots(1);
  put(field('image'), baseSha + '\n');
  const stub = (name, text) => fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + text + '\n', { mode: 0o700 });
  stub('sysctl', "echo 'total = 30000,00M  used = 1000,00M  free = 20000,00M (encrypted)'");
  stub('memory_pressure', "echo 'System-wide memory free percentage: 20%'");
  stub('vm_stat', "printf 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\\nSwapouts: 0.\\n'");
  stub('df', "printf 'Filesystem 1M-blocks Used Available Capacity Mounted\\n/dev/test 100000 99679 321 100%% /\\n'");
  stub('cat', `
    if [ "$#" = 0 ] && [ -f ${quote(field('watch-marker'))} ]; then
      : > ${quote(field('reading-context'))}
    fi
    exec /bin/cat "$@"`);
  stub('git', `
  for arg do
    if [ "$arg" = fetch ] || [ "$arg" = --is-inside-work-tree ]; then
      if [ -f ${quote(root)}/gate-"$arg" ]; then
        printf '%s\\n' "$$" > ${quote(field('git-pid'))}
        while [ -f ${quote(root)}/gate-"$arg" ]; do sleep 0.05; done
      fi
    fi
  done
  exec /usr/bin/git "$@"`);
  const receiptGate = field('receipt-gate.js');
  put(receiptGate, String.raw`
    const fs = require('node:fs');
    const path = require('node:path');
    const root = ${JSON.stringify(root)};
    const open = fs.openSync;
    const descriptors = new Map();
    // On Darwin, emulate only procfs descriptor paths to exercise Linux's component walk.
    const emulateProc = process.platform === 'darwin' && fs.existsSync(path.join(root, 'linux-receipt'));
    if (emulateProc) Object.defineProperty(process, 'platform', { value: 'linux' });
    fs.openSync = function (file, ...args) {
      if (emulateProc && typeof file === 'string') {
        const proc = /^\/proc\/self\/fd\/(\d+)\/(.+)$/.exec(file);
        if (proc) file = path.join(descriptors.get(Number(proc[1])), proc[2]);
      }
      if (typeof file === 'string' && path.basename(file) === 'receipt.json') {
        fs.writeFileSync(path.join(root, 'read-proof-pid'), String(process.pid));
        while (fs.existsSync(path.join(root, 'gate-proof'))) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        }
      }
      const fd = open.call(this, file, ...args);
      if (emulateProc && typeof args[0] === 'number' && (args[0] & fs.constants.O_DIRECTORY)) {
        descriptors.set(fd, fs.realpathSync.native(file));
      }
      return fd;
    };
  `);
  stub('node', `
    if [ "${'${1##*/}'}" = stand-deploy.js ] && [ "$2" = effect ]; then
      exec ${quote(process.execPath)} --require ${quote(receiptGate)} "$@"
    fi
    exec ${quote(process.execPath)} "$@"`);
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
        const name = mode === 'store' ? 'other/receipt.json' : 'receipts/project/receipt.json';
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
  const heldExits = [];
  const blockers = [];
  let closingFixtures = false;
  function track(child) {
    child.closed = new Promise(resolve => child.once('close', resolve));
    spawned.push(child);
    return child;
  }
  t.after(async () => {
    closingFixtures = true;
    for (const flush of heldExits) flush();
    for (const child of blockers) if (!child.stdin.writableEnded) child.stdin.end();
    await Promise.all(services.map(service => service.close({ stop: true })));
    await Promise.all(blockers.map(child => child.closed));
    for (const child of spawned) {
      if (child.exitCode === null && child.signalCode === null) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      }
    }
    await Promise.all(spawned.map(child => child.closed));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const commands = [];
  const signals = [];
  const cliEnv = { ...env, CODIS_AGENTS_CONFIG: configPath, SLOT_OS: 'darwin', SLOT_POLL: '0.1' };
  function shellStart(args, stdio = 'ignore') {
    return track(spawn('/bin/zsh', ['-f', ...args], { detached: true, cwd: worktree, env: cliEnv, stdio }));
  }
  async function blockSlot() {
    const child = shellStart([slotCli, 'medium'], ['pipe', 'pipe', 'ignore']);
    blockers.push(child);
    let output = '';
    child.stdout.setEncoding('utf8').on('data', data => { output += data; });
    await until(() => /^acquired /m.test(output));
    return { child, release: () => { child.stdin.end('release\n'); return child.closed; } };
  }
  async function service(callId = 'owner', deployAdapter = trusted, { deferTakeExit, delayMarker, ...dependency } = {}) {
    const launches = createLaunches({
      kill(pid, signal) {
        if (signal !== 0) signals.push({ pid, signal, callId });
        return process.kill(pid, signal);
      },
      start(file, args, opts) {
        const launchOpts = { ...opts, env: { ...opts.env, SLOT_OS: 'darwin', SLOT_POLL: '0.1' } };
        let child;
        if (delayMarker && args[2] === 'deploy-pinned') {
          const diagnostics = field('worker-stderr');
          const stderr = fs.openSync(diagnostics, 'w');
          try {
            child = track(spawn(file, args, { ...launchOpts, stdio: ['pipe', 'pipe', stderr] }));
          } finally {
            fs.closeSync(stderr);
          }
          // Make the shell reach its input pipe or reject the missing slot marker before this spawn returns.
          const deadline = Date.now() + 5000;
          const pause = new Int32Array(new SharedArrayBuffer(4));
          while (!exists(field('reading-context')) && !read(diagnostics).includes('has no exec marker')) {
            assert.ok(Date.now() < deadline, 'worker did not reach the slot marker barrier');
            Atomics.wait(pause, 0, 0, 10);
          }
        } else {
          child = track(spawn(file, args, launchOpts));
        }
        commands.push({ args, pid: child.pid, callId, child });
        if (deferTakeExit && args[2] === 'take') {
          // Leave the cached generation live in the service while a real successor takes the host lock.
          const emit = child.emit.bind(child);
          child.emit = (event, ...values) => {
            if (event !== 'close' || closingFixtures) return emit(event, ...values);
            heldExits.push(() => emit(event, ...values));
            return true;
          };
        }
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
  const shell = args => shellStart(args).closed;
  const effects = () => exists(field('effects')) ? read(field('effects')).trim().split('\n').map(JSON.parse) : [];
  const queued = () => fs.readdirSync(path.join(lockDir, 'queue')).some(name => {
    if (!/^\d+$/.test(name)) return false;
    try { return /^medium /m.test(read(path.join(lockDir, 'queue', name))); } catch (e) {
      if (e.code === 'ENOENT') return false;
      throw e;
    }
  });
  const copies = owner => fs.readdirSync(path.dirname(owner.instance.box))
    .filter(name => name.startsWith('deploy-'))
    .map(name => path.join(path.dirname(owner.instance.box), name, 'repo'));
  return {
    root, worktree, config, prepare, trusted, field, git, baseSha, headSha,
    service, shell, shellStart, blockSlot, effects, commands, signals, lockDir, queued, copies, mediumSlots,
    flushExits: () => { for (const flush of heldExits.splice(0)) flush(); },
  };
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

test('D01 waits for marker publication before entering the medium slot', { timeout: 15_000 }, async t => {
  const f = fixture(t);
  put(f.field('watch-marker'));
  const owner = await f.service('owner', undefined, { delayMarker: true });
  const generation = await owner.take();
  const result = await owner.send('deploy', 'with-marker', generation);
  assert.equal(result.rc, 0);
  assert.equal(result.commit, f.headSha);
  assert.equal(f.effects().length, 1);
});

test('D09/12/14 and G1–G2 verify the configured project receipt independently of command and release codes', { timeout: 2 * 24_000 }, async t => {
  const f = fixture(t);
  const owner = await f.service();
  const generation = await owner.take();
  await t.test('D09/14 receipt validation and command outcome', { timeout: 24_000 }, async () => {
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
  });
  await t.test('D12 release and close preserve the operation result on reset failure', { timeout: 24_000 }, async () => {
    for (const [commandRc, close] of [[11, false], [0, true], [0, false], [11, true]]) {
      const callId = commandRc === 11 && !close ? 'owner' : 'owner-' + commandRc + '-' + close;
      const call = callId === 'owner' ? owner : await f.service(callId);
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
      assert.equal(result.phase, 'released');
      const holder = f.commands.find(command => command.args[2] === 'take' && command.callId === callId);
      await holder.child.closed;
      assert.equal(ps(holder.pid), '');
      fs.unlinkSync(f.field('fail-reset'));
    }
  });
});

test('D14 the receipt directory must remain the one bound at service startup', { timeout: 15_000 }, async t => {
  const f = fixture(t);
  const owner = await f.service();
  const generation = await owner.take();
  const directory = path.dirname(f.trusted.receipt);
  fs.renameSync(directory, f.field('original-project'));
  fs.mkdirSync(directory);

  const result = await owner.cli('deploy', 'replaced-directory', generation);
  assert.equal(f.effects().length, 1);
  assert.equal(JSON.parse(read(f.trusted.receipt)).commit, f.headSha);
  assert.equal(result.rc, 75);
  assert.equal(result.cleanup, 'unconfirmed');
  assert.equal(result.operationRc, 0);
  assert.equal(result.commit, undefined);
  assert.equal(result.address, undefined);
});

test('D14/G1 Linux receipt verification rejects a symlink in an ancestor of the bound directory', { timeout: 15_000 }, async t => {
  const f = fixture(t);
  put(f.field('linux-receipt'));
  const owner = await f.service();
  const generation = await owner.take();
  assert.equal((await owner.cli('deploy', 'first', generation)).rc, 0);

  const directory = path.dirname(f.trusted.receipt);
  const original = fs.statSync(directory, { bigint: true });
  const ancestor = path.dirname(directory);
  const moved = f.field('moved-receipts');
  fs.renameSync(ancestor, moved);
  fs.symlinkSync(moved, ancestor);

  const result = await owner.cli('deploy', 'linked-ancestor', generation);
  assert.equal(f.effects().length, 2);
  assert.equal(fs.statSync(directory, { bigint: true }).ino, original.ino);
  assert.equal(JSON.parse(read(f.trusted.receipt)).wt, f.effects()[1].wt);
  assert.equal(result.rc, 75);
  assert.equal(result.cleanup, 'unconfirmed');
  assert.equal(result.operationRc, 0);
  assert.equal(result.commit, undefined);
  assert.equal(result.address, undefined);
});

test('D04/D12 a refused deploy has no command code from an earlier request on the same ticket', { timeout: 18_000 }, async t => {
  for (const code of [0, 11]) {
    await t.test(String(code), async t => {
      const f = fixture(t);
      const owner = await f.service();
      const generation = await owner.take();
      put(f.field('code'), String(code));
      const first = await owner.cli('deploy', 'first', generation);
      assert.equal(first.rc, code);
      assert.equal(first.operationRc, code);
      f.git('update-ref', 'HEAD', f.baseSha);

      const denied = await owner.cli('deploy', 'denied', generation);
      assert.equal(denied.rc, 77);
      assert.equal(Object.hasOwn(denied, 'operationRc'), false);
      assert.equal(f.effects().length, 1);
      const released = await owner.cli('release', 'release', generation);
      assert.equal(released.rc, 0);
      assert.equal(released.operationRc, code);
    });
  }
});

test('D04/05/14 reject a changed HEAD or stale, unknown, down or unchecked images before any effect', { timeout: 20_000 }, async t => {
  const f = fixture(t);
  for (const [mode, adapter] of [
    ['checked', undefined], ['no-adapter', null],
    ['foreign-adapter', { ...f.trusted, project: 'another-project' }], ['unchecked', undefined],
  ]) {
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
      put(f.field('image'), f.baseSha + '\n');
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
  assert.equal(await f.shell([standCli, 'reset', '--wt', f.worktree]), 75);
  assert.equal(await f.shell([standCli, 'release', '--force', '--wt', f.worktree]), 75);
  f.git('reset', '--hard', f.baseSha);
  fs.unlinkSync(f.field('before-read'));
  await until(() => exists(f.field('read')));
  f.git('reset', '--hard', f.headSha);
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

test('D07 ordinary CLI deploy shares the pinned deploy operation lock with two medium slots', { timeout: 18_000 }, async t => {
  const f = fixture(t);
  f.mediumSlots(2);
  const owner = await f.service();
  const generation = await owner.take();
  put(f.field('after-read'));
  const deploy = owner.send('deploy', 'pinned', generation);
  await until(() => exists(f.field('read')));
  const command = [standCli, 'deploy', '--wt', f.worktree];
  try {
    assert.equal(await f.shell(command), 75);
    assert.equal(exists(f.field('cli-effects')), false);
    assert.equal(f.effects().length, 1);
  } finally {
    fs.unlinkSync(f.field('after-read'));
  }
  assert.equal((await deploy).rc, 0);
  assert.equal(await f.shell(command), 0);
  assert.equal(read(f.field('cli-effects')), f.worktree + '\n');
});

function startCliEffect(f, exitCode) {
  const project = f.field('cli-project.js');
  const journal = f.field('cli-effects');
  const gate = f.field('cli-gate');
  const signalFile = f.field('cli-signal');
  put(gate);
  put(project, `
    const fs = require('node:fs');
    const [journal, gate, signalFile, wt, exitCode] = process.argv.slice(2);
    let rc = Number(exitCode);
    process.on('SIGTERM', () => {
      rc = 143;
      fs.writeFileSync(signalFile, 'SIGTERM');
    });
    fs.appendFileSync(journal, JSON.stringify({ pid: process.pid, cwd: process.cwd(), wt }) + '\\n');
    const timer = setInterval(() => {
      if (fs.existsSync(gate)) return;
      clearInterval(timer);
      process.exitCode = rc;
    }, 20);
  `);
  f.config.stand.deploy = [process.execPath, project, journal, gate, signalFile, '{wt}', String(exitCode)]
    .map(quote).join(' ');
  f.config.stand.deploy = 'exec ' + f.config.stand.deploy;
  f.prepare();
  const command = [standCli, 'deploy', '--wt', f.worktree];
  const child = f.shellStart(command);
  const effects = () => read(journal).trim().split('\n').map(JSON.parse);
  const release = () => fs.rmSync(gate, { force: true });
  return { child, command, effects, gate, journal, release, signalFile };
}

test('D07/D15 CLI exec first returns final busy to every competing entry point', { timeout: 35_000 }, async t => {
  for (const exitCode of [0, 11]) {
    await t.test('project exit ' + exitCode, async t => {
      const f = fixture(t);
      f.mediumSlots(2);
      const owner = await f.service();
      const generation = await owner.take();
      const resets = read(f.field('resets'));
      const cli = startCliEffect(f, exitCode);
      try {
        const [effect] = await until(() => exists(cli.journal) && cli.effects());
        const pgid = ps(effect.pid, 'pgid');
        assert.ok(pgid, 'CLI project is alive at the exec barrier');
        t.diagnostic(`CLI project at exec barrier: PID ${effect.pid}, PGID ${pgid}`);
        assert.deepEqual({ cwd: effect.cwd, wt: effect.wt }, { cwd: f.worktree, wt: f.worktree });
        const busy = new Map();
        for (const op of ['deploy', 'reset', 'release']) {
          const id = 'cli-busy-' + op;
          const result = await owner.send(op, id, generation, {}, { timeout: 2500 });
          assert.equal(result.rc, 75, 'CLI effect blocks channel ' + op);
          assert.notEqual(result.phase, 'pending', 'channel ' + op + ' returned final busy');
          assert.equal(result.commit, undefined);
          assert.equal(result.address, undefined);
          busy.set(op, result);
        }
        assert.equal(await f.shell(cli.command), 75, 'CLI effect blocks another CLI deploy');
        assert.equal(await f.shell([standCli, 'reset', '--wt', f.worktree]), 75);
        assert.equal(await f.shell([standCli, 'release', '--force', '--wt', f.worktree]), 75);
        const status = await owner.send('status', 'during-cli');
        assert.equal(status.phase, 'holding');
        assert.equal(status.generation, generation);
        assert.ok(exists(cli.gate) && ps(effect.pid));
        assert.deepEqual(cli.effects(), [effect]);
        assert.deepEqual(f.effects(), []);
        assert.equal(read(f.field('resets')), resets);

        cli.release();
        assert.equal(await cli.child.closed, exitCode);
        assert.equal(ps(effect.pid), '');
        for (const [op, result] of busy) {
          const replay = await owner.send(op, result.requestId, generation);
          assert.deepEqual(replay, { ...result, delivery: replay.delivery });
        }
        const after = await owner.send('status', 'after-cli');
        assert.equal(after.phase, 'holding');
        assert.equal(after.generation, generation);
        assert.deepEqual(cli.effects(), [effect]);
        assert.deepEqual(f.effects(), []);
        assert.equal(read(f.field('resets')), resets);
        const next = await owner.send('deploy', 'fresh-after-cli', generation);
        assert.equal(next.rc, 0);
        assert.equal(next.commit, f.headSha);
        assert.equal(next.address, f.trusted.address);
        assert.equal(f.effects().length, 1);
      } finally {
        cli.release();
        await cli.child.closed;
      }
    });
  }
});

test('D07 G1 CLI termination keeps the lock until the signalled project exits', { timeout: 18_000 }, async t => {
  const f = fixture(t);
  f.mediumSlots(2);
  const owner = await f.service();
  const generation = await owner.take();
  const cli = startCliEffect(f, 0);
  try {
    const [{ pid }] = await until(() => exists(cli.journal) && cli.effects());
    const pgid = ps(pid, 'pgid');
    assert.ok(pgid);
    assert.ok(cli.child.kill('SIGTERM'));
    await until(() => exists(cli.signalFile));
    assert.equal(read(cli.signalFile), 'SIGTERM');
    assert.ok(ps(pid), 'the project is still draining after SIGTERM');
    const busy = await owner.send('deploy', 'during-cli-term', generation, {}, { timeout: 2500 });
    const effectsDuringTerm = f.effects();

    cli.release();
    const rc = await cli.child.closed;
    t.diagnostic(`CLI project PID ${pid}, PGID ${pgid} received SIGTERM, CLI exit ${rc}`);
    assert.equal(rc, 143);
    assert.equal(ps(pid), '');
    if (process.env.CODIS_TEST_REAL_PS === '1') assert.equal(ps(Number(pgid)), '');
    assert.equal(busy.rc, 75);
    assert.notEqual(busy.phase, 'pending');
    assert.deepEqual(effectsDuringTerm, []);
    const replay = await owner.send('deploy', 'during-cli-term', generation);
    assert.deepEqual(replay, { ...busy, delivery: replay.delivery });
    assert.deepEqual(f.effects(), []);
    assert.equal((await owner.send('deploy', 'fresh-after-term', generation)).rc, 0);
    assert.equal(f.effects().length, 1);
  } finally {
    cli.release();
    await cli.child.closed;
  }
});

test('D07/G3 the real channel stays responsive during admission in either direction', { timeout: 20_000 }, async t => {
  const f = fixture(t);
  const owner = await f.service();
  const generation = await owner.take();
  const gate = f.field('gate---is-inside-work-tree');
  const pidFile = f.field('git-pid');

  for (const [first, second] of [['reset', 'deploy'], ['deploy', 'reset']]) {
    put(gate);
    const pending = owner.send(first, 'first-' + first, generation);
    const gitPid = await until(() => exists(pidFile) && Number(read(pidFile)));
    assert.ok(ps(gitPid));
    try {
      for (const op of [second, 'release']) {
        const reply = await owner.send(op, 'busy-' + first + '-' + op, generation, {}, { timeout: 500 });
        assert.equal(reply.rc, 75, first + ' blocks ' + op);
        assert.equal(reply.phase, undefined, first + ' returns busy before a client timeout');
      }
      assert.equal((await owner.send('status', 'during-' + first)).phase, 'holding');
      assert.deepEqual(f.effects(), []);
      assert.equal(Number(read(pidFile)), gitPid);
    } finally {
      fs.rmSync(gate, { force: true });
    }
    assert.equal((await pending).rc, 0);
    fs.unlinkSync(pidFile);
  }
  assert.equal(f.effects().length, 1);
});

test('D02/07/12 and CH20 busy deploy and release answers follow ticket state', { timeout: 35_000 }, async t => {
  const f = fixture(t);
  const owner = await f.service();
  const foreign = '7'.repeat(32);
  const gate = f.field('gate---is-inside-work-tree');
  const pidFile = f.field('git-pid');
  const resets = f.field('resets');
  const withoutDelivery = ({ delivery, ...reply }) => {
    assert.match(delivery, /^[a-f0-9]{32}$/);
    return reply;
  };
  const releaseCommands = () => f.commands.filter(({ args }) => args[2] === 'release').length;
  const savedRelease = generation => ({ rc: 0, generation, phase: 'released', cleanup: 0, clean: false });

  async function checkBusyReleases(barrier, attempts) {
    const releases = releaseCommands();
    for (const [label, generation, result] of attempts) {
      const requestId = barrier + '-release-' + label;
      const reply = await owner.send('release', requestId, generation, {}, { timeout: 500 });
      assert.deepEqual(withoutDelivery(reply), { callId: 'owner', requestId, ...result }, requestId);
      assert.equal((await owner.send('release', requestId, '8'.repeat(32))).rc, 64);
    }
    assert.equal(releaseCommands(), releases);
    t.diagnostic(barrier + ': release replies ' + attempts.map(([label, , result]) => label + '=' + result.rc).join(', '));
    return async () => {
      await Promise.all(attempts.map(async ([label, generation, result]) => {
        const requestId = barrier + '-release-' + label;
        const reply = await owner.cli('release', requestId, generation);
        assert.deepEqual(withoutDelivery(reply), { callId: 'owner', requestId, ...result }, requestId);
      }));
      assert.equal(releaseCommands(), releases);
    };
  }

  async function duringReset(phase, token, attempts, resetRc, resetCount, releases = []) {
    const before = read(resets);
    const effects = f.effects();
    put(gate);
    const reset = owner.send('reset', 'reset-' + phase, token);
    try {
      const gitPid = await until(() => exists(pidFile) && Number(read(pidFile)));
      const replies = new Map();
      assert.ok(ps(gitPid));
      for (const [label, generation, rc] of attempts) {
        const requestId = phase + '-' + label;
        const reply = withoutDelivery(await owner.send('deploy', requestId, generation, {}, { timeout: 500 }));
        assert.deepEqual(reply, { callId: 'owner', requestId, rc }, requestId);
        replies.set(requestId, reply);
      }
      const [label, original] = attempts[0];
      const conflict = original === token ? foreign : token;
      assert.equal((await owner.send('deploy', phase + '-' + label, conflict)).rc, 64);
      assert.deepEqual(await owner.send('deploy', phase + '-malformed', '1234'), { rc: 64 });
      assert.equal((await owner.send('reset', phase + '-busy-reset', token)).rc, 75);
      const replayReleases = await checkBusyReleases(phase, [['unknown', foreign, { rc: 75 }], ...releases]);
      const status = await owner.send('status', phase + '-status');
      assert.equal(status.phase, phase === 'replacement' ? 'holding' : phase);
      assert.equal(status.generation, token);
      assert.deepEqual(f.effects(), effects);
      assert.equal(read(resets), before);
      assert.equal(Number(read(pidFile)), gitPid);
      t.diagnostic(phase + ': reset admission PID ' + gitPid + ', deploy replies ' + [...replies.values()].map(reply => reply.rc).join('/'));
      fs.unlinkSync(gate);
      assert.equal((await reset).rc, resetRc);
      fs.unlinkSync(pidFile);
      for (const [label, generation] of attempts) {
        const requestId = phase + '-' + label;
        assert.deepEqual(withoutDelivery(await owner.cli('deploy', requestId, generation)), replies.get(requestId));
      }
      await replayReleases();
      assert.equal(read(resets), before + 'reset\n'.repeat(resetCount));
      assert.deepEqual(f.effects(), effects);
    } finally {
      fs.rmSync(gate, { force: true });
      await reset;
    }
  }

  const current = await owner.take();
  await duringReset('holding', current, [['foreign', foreign, 77], ['current', current, 75]], 0, 1);
  const original = withoutDelivery(await owner.send('release', 'release-current', current));
  assert.deepEqual(original, { callId: 'owner', requestId: 'release-current', ...savedRelease(current), operationRc: 0 });
  const completed = ['completed', current, savedRelease(current)];
  await duringReset('released', current, [['completed', current, 77]], 77, 0, [completed]);

  const neighbour = await f.service('neighbour');
  const neighbourToken = await neighbour.take();
  const waiting = await owner.send('take', 'take-next');
  assert.equal(waiting.phase, 'waiting');
  const next = waiting.generation;
  const waitingRelease = ['waiting', next, { rc: 75 }];
  await duringReset('waiting', next, [['current', next, 77]], 77, 0, [waitingRelease]);
  assert.equal((await neighbour.send('status', 'still-holding')).generation, neighbourToken);
  assert.equal((await neighbour.send('release', 'release-neighbour', neighbourToken)).rc, 0);
  assert.equal((await owner.send('wait', 'wait-next', next)).phase, 'holding');
  assert.deepEqual(withoutDelivery(await owner.cli('deploy', 'waiting-current', next)), {
    callId: 'owner', requestId: 'waiting-current', rc: 77,
  });
  const busyCurrent = ['current', next, { rc: 75 }];
  const releases = releaseCommands();
  assert.deepEqual(withoutDelivery(await owner.cli('release', 'waiting-release-waiting', next)), {
    callId: 'owner', requestId: 'waiting-release-waiting', rc: 75,
  });
  assert.equal(releaseCommands(), releases);
  await duringReset('replacement', next, [['completed', current, 77], ['current', next, 75]], 0, 1, [completed, busyCurrent]);

  const deployGate = f.field('after-read');
  const beforeDeploy = read(resets);
  put(deployGate);
  const deploy = owner.send('deploy', 'fresh-after-reset', next);
  try {
    await until(() => exists(f.field('read')));
    const effects = f.effects();
    assert.equal(effects.length, 1);
    assert.ok(ps(effects[0].pid));
    t.diagnostic('deploy project at barrier: PID ' + effects[0].pid);
    const replay = await checkBusyReleases('deploy', [completed, busyCurrent, ['unknown', foreign, { rc: 75 }]]);
    const status = await owner.send('status', 'during-deploy');
    assert.equal(status.generation, next);
    assert.equal(status.phase, 'holding');
    assert.deepEqual(f.effects(), effects);
    assert.equal(read(resets), beforeDeploy);
    fs.unlinkSync(deployGate);
    assert.equal((await deploy).rc, 0);
    await replay();
    assert.deepEqual(f.effects(), effects);
    assert.equal(read(resets), beforeDeploy);
    assert.equal(releaseCommands(), releases);
    const successorStatus = await owner.send('status', 'after-deploy');
    assert.equal(successorStatus.generation, next);
    assert.equal(successorStatus.phase, 'holding');
    assert.equal(successorStatus.clean, false);
  } finally {
    fs.rmSync(deployGate, { force: true });
    await deploy;
  }
  const holder = f.commands.filter(({ args, callId }) => callId === 'owner' && args[2] === 'take').at(-1).child;
  assert.equal(await f.shell([standCli, 'release', '--force', '--wt', f.worktree]), 0);
  await holder.closed;
  assert.equal(ps(holder.pid), '');
  const replaced = await owner.send('status', 'after-revoke');
  assert.equal(replaced.phase, 'revoked');
  const successor = await neighbour.take('-successor');
  await duringReset('revoked', next, [['current', next, 77]], 77, 0);
  assert.equal((await neighbour.send('status', 'successor-still-holding')).generation, successor);
});

test('D03/04 recheck the original owner and HEAD when medium becomes available', { timeout: 22_000 }, async t => {
  for (const change of ['owner', 'head']) {
    await t.test(change, async t => {
      const f = fixture(t);
      const owner = await f.service('owner', undefined, { deferTakeExit: change === 'owner' });
      const generation = await owner.take();
      const blocker = await f.blockSlot();
      const deploy = owner.send('deploy', 'queued', generation);
      await until(f.queued);
      assert.ok(ps(blocker.child.pid));
      assert.deepEqual(f.effects(), []);
      let neighbour;
      if (change === 'owner') {
        assert.equal(await f.shell([standCli, 'release', '--force', '--wt', f.worktree]), 0);
        neighbour = await f.service('neighbour');
        await neighbour.take();
      } else {
        f.git('update-ref', 'HEAD', f.baseSha);
      }
      await blocker.release();
      assert.equal((await deploy).rc, 77);
      assert.ok(f.commands.some(({ args }) => args[2] === 'deploy-pinned'));
      assert.deepEqual(f.effects(), []);
      if (neighbour) {
        assert.equal((await neighbour.send('status', 'still-holding')).phase, 'holding');
        f.flushExits();
      }
    });
  }
});

test('D10/15 fail after a persistent HEAD change or holder loss during the effect', { timeout: 20_000 }, async t => {
  for (const change of ['head', 'holder']) {
    await t.test(change, async t => {
      const f = fixture(t);
      const owner = await f.service();
      const generation = await owner.take();
      put(f.field('after-read'));
      const deploy = owner.send('deploy', 'in-flight', generation);
      const [{ pid, wt }] = await until(() => f.effects().length && f.effects());
      await until(() => exists(f.field('read')));
      if (change === 'head') {
        f.git('update-ref', 'HEAD', f.baseSha);
        fs.unlinkSync(f.field('after-read'));
      } else {
        const holder = f.commands.find(({ args }) => args[2] === 'take');
        assert.ok(ps(holder.pid));
        process.kill(holder.pid, 'SIGKILL');
        await holder.child.closed;
      }
      const result = await deploy;
      assert.equal(result.rc, 77);
      assert.equal(result.commit, undefined);
      assert.equal(result.address, undefined);
      if (change === 'head') assert.equal(result.operationRc, 0);
      else assert.equal(result.cleanup, 'unconfirmed');
      await until(() => !exists(wt) && !ps(pid));
      assert.equal((await owner.send('deploy', 'in-flight', generation)).rc, 77);
      if (change === 'holder') assert.equal((await owner.send('deploy', 'after-loss', generation)).rc, 77);
      assert.equal(f.effects().length, 1);
    });
  }
});

test('D11/16 stop the call during queueing, copy, admission, effect and receipt verification', { timeout: 24_000 }, async t => {
  for (const phase of ['queue', 'fetch', '--is-inside-work-tree', 'effect', 'proof']) {
    await t.test(phase, async t => {
      const f = fixture(t);
      const owner = await f.service();
      const generation = await owner.take();
      const list = f.git('worktree', 'list', '--porcelain');
      const neighbour = f.shellStart(['-c', 'exec sleep 120']);
      const neighbourCopy = f.field('neighbour-copy');
      fs.mkdirSync(neighbourCopy);
      put(path.join(neighbourCopy, 'sentinel'), 'neighbour');
      let blocker;
      if (phase === 'queue') blocker = await f.blockSlot();
      else if (phase === 'effect') put(f.field('after-read'));
      else put(f.field('gate-' + phase));
      const input = owner.input('deploy', 'stop', generation);
      const delivery = publish(owner.instance, input);
      owner.instance.scan();
      let descendant;
      if (phase === 'queue') await until(f.queued);
      else if (phase === 'effect') descendant = await until(() => f.effects()[0]?.pid);
      else {
        const barrier = f.field(phase === 'proof' ? 'read-proof-pid' : 'git-pid');
        descendant = await until(() => exists(barrier) && Number(read(barrier)));
      }

      const copies = f.copies(owner);
      if (phase === 'queue') {
        assert.deepEqual(copies, []);
      } else {
        assert.equal(copies.length, 1);
        assert.equal(exists(path.join(copies[0], '.git')), true);
        const worker = f.commands.find(({ args }) => args[2] === 'deploy-pinned');
        assert.ok(ps(descendant));
        if (process.env.CODIS_TEST_REAL_PS === '1') assert.equal(Number(ps(descendant, 'pgid')), worker.pid);
      }
      const began = Date.now();
      const closing = owner.close({ stop: true });
      const slot = f.commands.find(({ args }) => args.at(-1) === 'medium');
      const holder = f.commands.find(({ args }) => args[2] === 'take');
      const worker = f.commands.find(({ args }) => args[2] === 'deploy-pinned');
      assert.deepEqual(f.signals.map(({ pid, signal }) => [pid, signal]), [
        [-slot.pid, 'SIGTERM'],
        ...(worker ? [[-worker.pid, 'SIGKILL']] : []),
        [-holder.pid, 'SIGKILL'],
      ]);
      const stopped = await closing;
      assert.equal(stopped.rc, 77);
      assert.equal(stopped.cleanup, 'unconfirmed');
      assert.ok(Date.now() - began < 30_000);
      assert.equal(readAnswer(owner.instance, input, delivery)?.phase, 'closed');
      for (const { child, pid } of f.commands) {
        await child.closed;
        assert.equal(ps(pid), '');
      }
      if (descendant) await until(() => !ps(descendant));
      assert.deepEqual(f.copies(owner), []);
      assert.equal(read(path.join(neighbourCopy, 'sentinel')), 'neighbour');
      assert.ok(ps(neighbour.pid));
      assert.equal(f.git('worktree', 'list', '--porcelain'), list);
      if (blocker) {
        assert.ok(ps(blocker.child.pid));
        await blocker.release();
        assert.equal(f.queued(), false);
      }
      assert.equal(f.effects().length, ['effect', 'proof'].includes(phase) ? 1 : 0);
    });
  }
});
