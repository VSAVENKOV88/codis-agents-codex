'use strict';
// guards:needs process-list — independently checks the stand channel's process groups.
require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { createLaunches } = require('../scripts/stand-channel-service');
const { publish, readAnswer } = require('../scripts/stand-channel-req');
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";

function signalable(pid) {
  try { process.kill(pid, 0); return true; } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}
const sampleWithPs = process.env.CODIS_TEST_REAL_PS === '1';
function sample(pid, field) {
  try {
    return execFileSync('/bin/ps', ['-o', field + '=', '-p', String(pid)], { encoding: 'utf8' }).trim();
  } catch (error) {
    if (error.status === 1) return '';
    throw error;
  }
}
function exists(pid) {
  if (!sampleWithPs) return signalable(pid);
  const status = sample(pid, 'stat');
  return Boolean(status) && !status.startsWith('Z');
}
function assertGroup(pid, group) {
  if (sampleWithPs) assert.equal(Number(sample(pid, 'pgid')), group);
  assert.equal(signalable(-group), true);
}
async function until(check) {
  for (let i = 0; i < 500; i++, await delay(20)) {
    const value = check();
    if (value) return value;
  }
  assert.fail('process did not reach the barrier');
}

test('CH17/25/26 G2 signal the live command group before the holder, synchronously', { timeout: 34_000 }, async t => {
  const signals = [];
  const launches = createLaunches({
    kill(pid, signal) {
      if (signal === 'SIGKILL') signals.push(pid);
      return process.kill(pid, signal);
    },
  });
  const descendant = 'setInterval(() => {}, 1000)';
  const code = [
    'const { spawn } = require("node:child_process");',
    'const child = spawn(process.execPath, ["-e", ' + JSON.stringify(descendant) + '], { stdio: "inherit" });',
    'console.log(child.pid);',
    'child.unref();',
  ].join('\n');
  const holder = launches.spawn(process.execPath, ['-e', descendant], { stdio: 'ignore' }, 'take');
  const command = launches.spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'pipe'] }, 'reset');
  const neighbour = spawn(process.execPath, ['-e', descendant], { stdio: 'ignore', detached: true });
  const holderClosed = once(holder, 'close');
  const commandClosed = once(command, 'close');
  t.after(() => {
    for (const pid of [holder.pid, command.pid, neighbour.pid]) {
      try { process.kill(-pid, 'SIGKILL'); } catch {}
    }
  });
  const [[line]] = await Promise.all([once(command.stdout, 'data'), once(command, 'exit')]);
  const nested = Number(String(line).trim());
  assert.equal(exists(nested), true);
  assertGroup(nested, command.pid);
  assert.equal(exists(command.pid), false);
  const stopping = launches.stop();
  assert.deepEqual(signals, [-command.pid, -holder.pid]);
  assert.throws(() => launches.spawn(process.execPath, ['-e', descendant], {}, 'status'));
  assert.equal(launches.stop(), stopping);
  const [clean] = await Promise.all([stopping, holderClosed, commandClosed]);
  assert.equal(clean, true);
  await until(() => !exists(nested) && !exists(holder.pid));
  assert.equal(signalable(-command.pid), false);
  assert.equal(signalable(-holder.pid), false);
  assert.equal(exists(neighbour.pid), true);
});

function fixture(t, { stubHolder = false, revokeHolder = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stand-channel-process-')));
  const worktree = path.join(root, 'repo');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(worktree);
  fs.mkdirSync(bin);
  const children = new Set();
  const groups = new Set();
  t.after(() => {
    for (const { pid } of records()) if (pid > 0) groups.add(pid);
    for (const pid of groups) {
      try { process.kill(-pid, 'SIGKILL'); } catch {}
    }
    for (const child of children) child.kill('SIGKILL');
    fs.rmSync(root, { recursive: true, force: true });
  });
  const git = (...args) => execFileSync('/usr/bin/git', [
    '-C', worktree, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', ...args,
  ], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('commit', '--allow-empty', '-qm', 'fixture');
  const headSha = git('rev-parse', 'HEAD');
  const configPath = path.join(root, 'project.json');
  const machine = path.join(root, 'machine.json');
  const lockDir = path.join(root, 'slots');
  const gate = path.join(root, 'gate');
  const gitPid = path.join(root, 'git-pid');
  const events = path.join(root, 'events');
  const nestedPid = path.join(root, 'nested-pid');
  const trace = path.join(root, 'trace');
  const put = (name, code) => fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + code + '\n', { mode: 0o700 });
  put('git', `if [ -f ${quote(gate)} ]; then
  echo $$ > ${quote(gitPid)}
  while [ -f ${quote(gate)} ]; do sleep 0.1; done
fi
exec /usr/bin/git "$@"`);
  put('sysctl', "echo 'total = 30000,00M  used = 1000,00M  free = 20000,00M (encrypted)'");
  put('memory_pressure', "echo 'System-wide memory free percentage: 20%'");
  put('vm_stat', "printf 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\\nSwapouts: 0.\\n'");
  put('df', "printf 'Filesystem 1M-blocks Used Available Capacity Mounted\\n/dev/test 100000 99679 321 100%% /\\n'");
  const env = {
    PATH: bin + path.delimiter + [path.dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter),
    HOME: root, TMPDIR: root, CODIS_AGENTS_MACHINE: machine,
  };
  fs.writeFileSync(machine, JSON.stringify({ configVersion: 1, slots: { lockDir } }));
  fs.writeFileSync(configPath, JSON.stringify({
    repoDir: worktree, sharedDir: root, worktreeRoot: root, defaultBranch: 'main', slots: { lockDir },
    stand: {
      project: 'channel-fixture', ports: [], memLimitMB: 256, imageFiles: ['Dockerfile'],
      imageBase: 'printf "%s\\n" ' + headSha, status: 'true', up: 'false', down: 'false',
      deploy: 'false # {wt}', reset: 'printf "reset\\n" >> ' + quote(events),
    },
  }));

  let servicePath = require.resolve('../scripts/stand-channel-service');
  if (stubHolder) {
    const scripts = path.join(root, 'scripts');
    fs.cpSync(path.dirname(servicePath), scripts, { recursive: true });
    servicePath = path.join(scripts, path.basename(servicePath));
    const revocableHolder = [
      'const fs = require("node:fs");',
      'process.on("SIGUSR1", () => process.exit(0));',
      'fs.writeSync(3, "1.001\\n");',
      'fs.closeSync(3);',
      'setInterval(() => {}, 1000);',
    ].join('\n');
    fs.writeFileSync(path.join(scripts, 'stand.sh'), `
printf '%s\\n' "$1" >> ${quote(events)}
case $1 in
  ${revokeHolder ? `take) exec ${quote(process.execPath)} -e ${quote(revocableHolder)} ;;
  reset) exit 9 ;;` : ''}
  take) printf '1.001\\n' >&3; exec 3>&-; exec sleep 120 ;;
  reset|release) if [ -f ${quote(root + '/hold-')}"$1" ]; then sleep 120 & echo $! > ${quote(nestedPid)}; wait; fi ;;
  *) exit 0 ;;
esac
`);
  }

  async function service(callId) {
    const launchEnv = { ...env };
    launchEnv.SLOT_OS = 'host-slot-os';
    const options = {
      engine: 'codex', role: 'tester', runId: 'run', taskId: 'task', callId,
      selection: { decision: 'shared-stand' }, worktree, configPath, channelRoot: root,
      baseSha: headSha, headSha, writableRoots: [worktree], env: launchEnv,
    };
    const source = `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const cp = require('node:child_process');
      const { openStandService, createLaunches } = require(process.argv[1]);
      const [options, trace] = JSON.parse(process.argv[2]);
      const launches = createLaunches({
        start(file, args, opts) {
          // Check the channel's filtered environment before pinning the fixture's machine readings.
          const inheritedSlotKnobs = Object.keys(opts.env).filter(key => /^(SLOTS?_|GUARDS_|CODIS_SLOT_HELD$)/.test(key));
          assert.deepEqual(inheritedSlotKnobs, []);
          if (file === '/bin/zsh') opts = { ...opts, env: { ...opts.env, SLOT_OS: 'darwin' } };
          const child = cp.spawn(file, args, opts);
          fs.appendFileSync(trace, JSON.stringify({ callId: options.callId, args, pid: child.pid }) + '\\n');
          return child;
        },
        kill(pid, signal) {
          if (signal === 'SIGKILL') fs.appendFileSync(trace, JSON.stringify({ callId: options.callId, signal, pid }) + '\\n');
          return process.kill(pid, signal);
        },
      });
      const service = openStandService(options, { launches });
      process.send({ rc: service.rc, callId: service.callId, box: service.box, answers: service.answers });
      process.on('message', async type => {
        if (type === 'scan') return service.scan();
        const closing = service.close({ stop: type === 'stop' });
        if (type === 'begin-close') process.send({ closing: true });
        const result = await closing;
        if (process.connected) process.send(result, () => process.connected && process.disconnect());
      });
    `;
    const child = spawn(process.execPath, ['-e', source, servicePath, JSON.stringify([options, trace])], {
      env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    children.add(child);
    const exited = once(child, 'close');
    const [context] = await once(child, 'message');
    assert.equal(context.rc, 0);
    async function cli(operation, id, generation) {
      const proc = spawn(process.execPath, [require.resolve('../scripts/stand-channel-req'), operation, id, ...(generation ? [generation] : [])], {
        env: {
          ...env, CODIS_STAND_CALL: callId, CODIS_STAND_BOX: context.box, CODIS_STAND_ANSWERS: context.answers,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.add(proc);
      let stdout = '';
      proc.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
      const [rc] = await once(proc, 'close');
      children.delete(proc);
      const response = JSON.parse(stdout);
      assert.equal(rc, response.rc);
      return response;
    }
    async function close(type = 'close') {
      const result = once(child, 'message');
      child.send(type);
      const [[answer], [code]] = await Promise.all([result, exited]);
      assert.equal(code, 0);
      children.delete(child);
      return answer;
    }
    return { context, child, cli, close };
  }
  function records() {
    if (!fs.existsSync(trace)) return [];
    return fs.readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  }
  function launches(callId, op) {
    return records().filter(rec => {
      if (rec.pid > 0) groups.add(rec.pid);
      return rec.callId === callId && (rec.args?.[2] === op || rec.args?.at(-1) === op);
    });
  }
  return { root, worktree, configPath, git, headSha, gate, gitPid, events, nestedPid, service, records, launches };
}

test('CH17/19 G1 Git stopped at its barrier leaves status responsive and stop drains only this call', { timeout: 39_000 }, async t => {
  const f = fixture(t, { stubHolder: true });
  const first = await f.service('owner');
  const neighbour = await f.service('neighbour');
  f.git('commit', '--allow-empty', '-qm', 'moved');
  assert.equal((await first.cli('take', 'stale-take')).rc, 77);
  f.git('update-ref', 'HEAD', f.headSha);
  assert.equal((await first.cli('take', 'stale-take')).rc, 77);
  const firstTake = await first.cli('take', 'take');
  const neighbourTake = await neighbour.cli('take', 'take');
  assert.equal((await first.cli('wait', 'wait', firstTake.generation)).phase, 'holding');
  assert.equal((await neighbour.cli('wait', 'wait', neighbourTake.generation)).phase, 'holding');
  const [{ pid: holder }] = f.launches('owner', 'take');
  const [{ pid: other }] = f.launches('neighbour', 'take');
  f.git('commit', '--allow-empty', '-qm', 'moved during holding');
  assert.equal((await first.cli('reset', 'stale-reset', firstTake.generation)).rc, 77);
  f.git('update-ref', 'HEAD', f.headSha);
  assert.equal((await first.cli('reset', 'stale-reset', firstTake.generation)).rc, 77);
  assert.equal((await first.cli('status', 'stale-reset')).rc, 64);
  assert.deepEqual(f.launches('owner', 'reset'), []);
  fs.writeFileSync(f.gate, '');
  const input = {
    callId: 'owner', operation: 'reset', requestId: 'reset', generation: firstTake.generation,
  };
  const delivery = publish(first.context, input);
  first.child.send('scan');
  const gitPid = await until(() => fs.existsSync(f.gitPid) && Number(fs.readFileSync(f.gitPid, 'utf8')));
  const helper = f.launches('owner', '--admission').at(-1).pid;
  assert.equal(exists(gitPid), true);
  assertGroup(gitPid, helper);
  assertGroup(holder, holder);
  assertGroup(other, other);
  assert.equal((await first.cli('status', 'during')).phase, 'holding');
  const at = Date.now();
  const result = await first.close('stop');
  assert.ok(Date.now() - at < 30_000);
  assert.equal(result.cleanup, 'unconfirmed');
  assert.equal(result.rc, 77);
  assert.equal(fs.existsSync(f.gate), true);
  for (const pid of [gitPid, helper, holder, first.child.pid]) assert.equal(exists(pid), false);
  for (const group of [helper, holder]) assert.equal(signalable(-group), false);
  assert.equal(exists(other), true);
  const signals = f.records().filter(rec => rec.signal).map(rec => rec.pid);
  assert.deepEqual(signals, [-helper, -holder]);
  assert.deepEqual(f.launches('owner', 'reset'), []);
  assert.equal(readAnswer(first.context, input, delivery)?.phase, 'closed');
  t.diagnostic(`Git ${gitPid} in group ${helper}, holder group ${holder} and service ${first.child.pid} exited in ${Date.now() - at} ms, with EOF. Neighbour ${other} survived.`);
  await neighbour.close('stop');
});

test('CH04/12/20 the ordinary queue uses trusted commands and a late release leaves the successor holding', { timeout: 24_000 }, async t => {
  const f = fixture(t);
  const projectConfig = JSON.parse(fs.readFileSync(f.configPath, 'utf8'));
  const canary = path.join(f.worktree, 'untrusted-reset');
  projectConfig.stand.reset = 'touch ' + quote(canary);
  fs.mkdirSync(path.join(f.worktree, '.claude'));
  fs.writeFileSync(path.join(f.worktree, '.claude', 'codis-agents.json'), JSON.stringify(projectConfig));

  const first = await f.service('first');
  const second = await f.service('second');
  const a = await first.cli('take', 'take');
  assert.equal((await first.cli('wait', 'wait', a.generation)).phase, 'holding');
  assert.equal(fs.existsSync(canary), false);
  assert.equal(fs.readFileSync(f.events, 'utf8'), 'reset\n');
  const b = await second.cli('take', 'take');
  assert.equal(b.phase, 'waiting');
  const [{ pid: firstPid }] = f.launches('first', 'take');
  const [{ pid: secondPid }] = f.launches('second', 'take');
  assert.notEqual(firstPid, secondPid);
  const waiting = await second.cli('status', 'waiting');
  assert.equal(waiting.phase, 'waiting');
  assert.equal((await first.close()).cleanup, 0);
  assert.equal((await second.cli('wait', 'wait', b.generation)).phase, 'holding');
  assert.notEqual(a.generation, b.generation);
  assert.deepEqual(
    await second.cli('status', 'waiting').then(({ delivery, ...answer }) => answer),
    Object.fromEntries(Object.entries(waiting).filter(([key]) => key !== 'delivery')),
  );
  const stale = await second.cli('release', 'stale-release', a.generation);
  assert.deepEqual(f.launches('second', 'release'), []);
  assert.equal(stale.rc, 0);
  assert.equal(stale.cleanup, undefined);
  const successor = await second.cli('status', 'after-stale-release');
  assert.equal(successor.phase, 'holding');
  assert.equal(successor.generation, b.generation);
  assert.equal(exists(secondPid), true);
  assert.equal((await second.close()).cleanup, 0);
  assert.equal(exists(firstPid), false);
  assert.equal(exists(secondPid), false);
  assert.equal(f.launches('second', 'take').length, 1);
  assert.equal(f.launches('second', 'release').length, 1);
  assert.equal(fs.existsSync(canary), false);
  assert.equal(fs.readFileSync(f.events, 'utf8').trim().split('\n').length, 4);
});

test('CH18 ordinary close preserves a reset error reported before the holder was revoked', { timeout: 24_000 }, async t => {
  const f = fixture(t, { stubHolder: true, revokeHolder: true });
  const owner = await f.service('owner');
  const { generation } = await owner.cli('take', 'take');
  assert.equal((await owner.cli('wait', 'wait', generation)).phase, 'holding');
  const [{ pid: holder }] = f.launches('owner', 'take');
  assert.equal((await owner.cli('reset', 'reset', generation)).rc, 9);

  process.kill(holder, 'SIGUSR1');
  await until(() => !exists(holder));
  assert.equal((await owner.cli('status', 'revoked')).phase, 'revoked');
  const result = await owner.close();
  assert.equal(result.phase, 'revoked');
  assert.equal(result.rc, 77);
  assert.equal(result.cleanup, 'unconfirmed');
  assert.equal(result.operationRc, 9);
  assert.deepEqual(f.launches('owner', 'release'), []);
});

test('CH25 stop interrupts an ordinary close waiting for a reset with a descendant', { timeout: 39_000 }, async t => {
  const f = fixture(t, { stubHolder: true });
  const a = await f.service('owner');
  const take = await a.cli('take', 'take');
  assert.equal((await a.cli('wait', 'wait', take.generation)).phase, 'holding');
  const [{ pid: holder }] = f.launches('owner', 'take');
  fs.writeFileSync(path.join(f.root, 'hold-reset'), '');
  publish(a.context, {
    callId: 'owner', requestId: 'reset', operation: 'reset', generation: take.generation,
  });
  const nested = await until(() => fs.existsSync(f.nestedPid) && Number(fs.readFileSync(f.nestedPid, 'utf8')));
  const [{ pid: reset }] = f.launches('owner', 'reset');
  const began = once(a.child, 'message');
  a.child.send('begin-close');
  assert.deepEqual((await began)[0], { closing: true });
  assert.equal(exists(nested), true);
  assertGroup(nested, reset);
  assertGroup(holder, holder);
  const at = Date.now();
  assert.equal((await a.close('stop')).cleanup, 'unconfirmed');
  assert.ok(Date.now() - at < 30_000);
  for (const pid of [nested, reset, holder, a.child.pid]) assert.equal(exists(pid), false);
  for (const group of [reset, holder]) assert.equal(signalable(-group), false);
  assert.deepEqual(f.records().filter(rec => rec.signal).map(rec => rec.pid), [-reset, -holder]);
  assert.deepEqual(f.launches('owner', 'release'), []);
  t.diagnostic(`Reset group ${reset} including child ${nested}, then holder group ${holder} interrupted. Service ${a.child.pid} exited in ${Date.now() - at} ms, with EOF.`);
});

test('CH25 stop interrupts an ordinary close already waiting for release', { timeout: 39_000 }, async t => {
  const f = fixture(t, { stubHolder: true });
  const owner = await f.service('owner');
  const ticket = await owner.cli('take', 'take');
  assert.equal((await owner.cli('wait', 'wait', ticket.generation)).phase, 'holding');
  const [{ pid: holder }] = f.launches('owner', 'take');
  fs.writeFileSync(path.join(f.root, 'hold-release'), '');
  const began = once(owner.child, 'message');
  owner.child.send('begin-close');
  assert.deepEqual((await began)[0], { closing: true });
  const nested = await until(() => fs.existsSync(f.nestedPid) && Number(fs.readFileSync(f.nestedPid, 'utf8')));
  const [{ pid: release }] = f.launches('owner', 'release');
  assertGroup(nested, release);
  assertGroup(holder, holder);

  const at = Date.now();
  const result = await owner.close('stop');
  assert.equal(result.rc, 77);
  assert.equal(result.cleanup, 'unconfirmed');
  assert.ok(Date.now() - at < 30_000);
  for (const pid of [nested, release, holder, owner.child.pid]) assert.equal(exists(pid), false);
  for (const group of [release, holder]) assert.equal(signalable(-group), false);
  assert.deepEqual(f.records().filter(rec => rec.signal).map(rec => rec.pid), [-release, -holder]);
  assert.equal(f.launches('owner', 'release').length, 1);
  t.diagnostic(`Release group ${release} including child ${nested}, then holder group ${holder} interrupted. Service ${owner.child.pid} exited in ${Date.now() - at} ms, with EOF.`);
});
