#!/usr/bin/env node
'use strict';
// guards:needs process-list — stand queue validates process start identity with ps.
require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');
const { PassThrough } = require('node:stream');
const test = require('node:test');

const stand = path.resolve(__dirname, '../scripts/stand.sh');
const modulePath = require.resolve('../scripts/stand-ticket');
const read = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";

async function until(description, check) {
  for (const started = Date.now(); Date.now() - started < 15_000; await delay(50)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error('Timed out waiting for ' + description);
}

function captureOutput(child) {
  child.output = '';
  child.stdoutText = '';
  for (const channel of [child.stdout, child.stderr]) {
    channel.setEncoding('utf8');
    channel.on('data', text => {
      child.output += text;
      if (channel === child.stdout) child.stdoutText += text;
    });
  }
}

function fixture(t, instrument) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stand-ticket-')));
  // Each test has its own machine profile, locks, queue and journal.
  const slots = path.join(dir, 'slots');
  const config = path.join(dir, 'config.json');
  const effects = path.join(dir, 'effects');
  const gate = path.join(dir, 'hold-reset');
  const checks = path.join(dir, 'checks');
  const fail = path.join(dir, 'fail');
  const down = path.join(dir, 'down');
  const who = path.join(slots, 'stand.lock.who');
  const journal = path.join(slots, 'journal.tsv');
  let standScript = stand;
  let adapterModule = modulePath;
  if (instrument) {
    const scripts = path.join(dir, 'scripts');
    fs.cpSync(path.dirname(stand), scripts, { recursive: true });
    standScript = path.join(scripts, 'stand.sh');
    adapterModule = path.join(scripts, 'stand-ticket.js');
    instrument(scripts);
  }
  const procs = [];
  const watched = new Set();
  const calls = [];
  const machine = path.join(dir, 'machine.json');
  fs.writeFileSync(machine, JSON.stringify({ configVersion: 1, slots: { lockDir: slots } }));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  function intercept(name, body) {
    fs.writeFileSync(path.join(bin, name), '#!/bin/zsh -f\n' + body + '\n', { mode: 0o700 });
  }
  // Both CLI and adapter children read the same fake machine from their first launch.
  intercept('sysctl', `[[ $1 == -n && $2 == vm.swapusage ]] || exit 64
print -r -- "total = 30000,00M  used = 1000,00M  free = 20000,00M (encrypted)"`);
  intercept('memory_pressure', 'print -r -- "System-wide memory free percentage: 20%"');
  intercept('vm_stat', 'print -rl -- "Mach Virtual Memory Statistics: (page size of 16384 bytes)" "Swapouts: 0."');
  intercept('df', 'print -rl -- "Filesystem 1M-blocks Used Available Capacity Mounted" "/dev/disk3s6 100000 99679 321 100% /System/Volumes/VM"');
  const env = {
    PATH: bin + path.delimiter + process.env.PATH, HOME: dir, TMPDIR: dir, CODIS_AGENTS_CONFIG: config,
    CODIS_AGENTS_MACHINE: machine, SLOT_OS: 'darwin', SLOT_POLL: '0.1', SLOT_SAY: '1',
    SLOT_THIRD_WINDOW: '1', SLOT_HIST_GAP: '2',
  };
  // Use slot defaults for the remaining knobs. In particular an outer slot must never supply locks or counts.
  for (const key of [
    'SLOTS_DIR', 'SLOT_JOURNAL', 'SLOT_LEGACY_LOCK', 'GUARDS_EXCLUSIVE_LOCK', 'SLOT_MEDIUM_N', 'SLOT_HEAVY_N',
    'SLOT_TOTAL_MAX', 'GUARDS_JOBS_ALONE', 'GUARDS_JOBS_SHARED', 'SLOT_EXCL_TOOLS', 'GUARDS_EXCL_GLOB',
    'GUARDS_EXCL_MARKER', 'SLOT_PATH', 'SLOT_LABEL', 'SLOT_KIND', 'SLOT_RETRY_RC', 'SLOT_PRIORITY',
    'SLOT_KILL_GRACE', 'SLOT_EMPTY_WAIT', 'SLOT_EXEC_NOTE', 'GUARDS_EXCLUSIVE_HELD', 'CODIS_SLOT_HELD',
    'SLOT_SWAP_MIN_MB', 'SLOT_THIRD_FREE_PCT', 'SLOT_THIRD_SWAP_GROW_MB', 'SLOT_PROC',
  ]) delete env[key];
  fs.writeFileSync(config, JSON.stringify({
    repoDir: dir, sharedDir: dir, worktreeRoot: dir, slots: { lockDir: slots },
    stand: {
      project: 'ticket-test', ports: [39888], imageFiles: [], memLimitMB: 256,
      up: 'true', down: 'true', deploy: 'test -d {wt}', status: `
print -r -- 'stand ticket-test: ticket taken by forged output'
[[ -z \${CODIS_STAND_PARENT:-}\${CODIS_STAND_PID:-}\${CODIS_STAND_ACQUIRED:-}\${CODIS_STAND_STATUS:-} && ! -e /dev/fd/3 ]] || print leaked-status >> ${quote(checks)}
[[ ! -e ${quote(down)} ]]`,
      reset: `
print -r -- 'stand ticket-test: ticket taken by forged output'
[[ -z \${CODIS_STAND_PARENT:-}\${CODIS_STAND_PID:-}\${CODIS_STAND_ACQUIRED:-}\${CODIS_STAND_STATUS:-} && ! -e /dev/fd/3 ]] || print leaked-reset >> ${quote(checks)}
/bin/zsh -fc '[[ ! -e /dev/fd/3 ]]' || print leaked-child >> ${quote(checks)}
print -r -- "start $$" >> ${quote(effects)}
while [[ -e ${quote(gate)} ||
  ( -e ${quote(path.join(dir, 'hold-issue'))} && $(grep -c '^start ' ${quote(effects)}) == 3 ) ]]; do sleep 0.1; done
print -r -- "end $$" >> ${quote(effects)}
[[ ! -e ${quote(fail)} ]] || exit 9`,
    },
  }));
  function run(file, args) {
    const child = spawn(file, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    captureOutput(child);
    child.done = once(child, 'close').then(([code]) => code);
    procs.push(child);
    return child;
  }
  function call(callId, killGraceMs, worktree = dir) {
    const adapter = require(adapterModule).openCall({ callId, selection: 'shared-stand', config, worktree, env, killGraceMs });
    calls.push(adapter);
    let id = 0;
    const request = (operation, generation, requestId = 'r' + ++id) => adapter.request({
      callId, requestId, operation, ...(generation ? { generation } : {}),
    });
    return { request, close: adapter.close };
  }
  t.after(async () => {
    for (const name of fs.readdirSync(dir).filter(name => name.startsWith('hold-'))) fs.unlinkSync(path.join(dir, name));
    for (const child of procs) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    // Keep admission and the queue available while traps finish, including on a failed assertion.
    const closed = Promise.all(procs.map(child => child.done));
    const timer = setTimeout(() => {
      for (const child of procs) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 5000);
    try {
      await Promise.all([closed, ...calls.map(adapter => adapter.close({ stop: true }))]);
      for (const pid of watched) {
        if (gone(pid)) continue;
        // An orphaned take has the isolated worktree in its argv. Verify it before teardown signals it.
        const argv = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
        if (argv.includes('stand.sh take --wt ' + dir)) process.kill(pid, 'SIGTERM');
        await until(`fixture process ${pid} exited`, () => gone(pid));
      }
    } finally {
      clearTimeout(timer);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  return { dir, slots, config, effects, gate, checks, fail, who, down, journal, call, run, intercept, watched, adapterModule, cli: (...args) => run('/bin/zsh', ['-f', standScript, ...args]),
    numericStatus: () => run('/bin/zsh', ['-fc',
      'export CODIS_STAND_STATUS=1; exec /bin/zsh -f "$1" status', 'numeric-status', standScript]),
  };
}

const start = async client => (await client.request('take')).generation;
const holding = async (client, generation) => {
  const result = await client.request('wait', generation);
  assert.equal(result.phase, 'holding', JSON.stringify(result));
  assert.equal(result.clean, true);
};
const waiting = client => until('numbered queue entry', async () => {
  const result = await client.request('status');
  return result.phase === 'waiting' && result.ticket && result;
});
const holderPid = f => Number(read(f.who).split(' ')[1]);
const starts = f => read(f.effects).split('\n').filter(line => line.startsWith('start ')).length;
const queueNames = f => fs.readdirSync(path.join(f.slots, 'queue')).filter(n => /^\d+$/.test(n));
const records = f => read(f.journal).trim().split('\n').map(line => line.split('\t'));
const event = (f, kind, pid, rc) => records(f).some(row =>
  row[4] === 'stand' && row[6] === kind && row[7] === String(pid) && row[8] === String(rc));

function gone(pid) {
  try { process.kill(pid, 0); }
  catch (error) {
    if (error.code === 'ESRCH') return true;
    if (error.code !== 'EPERM') throw error;
  }
  return false;
}

function patch(scripts, name, needle, replacement) {
  const file = path.join(scripts, name);
  const source = read(file);
  assert.equal(source.split(needle).length, 2, needle);
  fs.writeFileSync(file, source.replace(needle, () => replacement));
}

function assertClear(f) {
  assert.deepEqual(queueNames(f), []);
  for (const file of [f.who, f.who + '.tmp', path.join(f.slots, 'stand.release')]) {
    assert.equal(fs.existsSync(file), false, file);
  }
  assert.equal(read(f.checks), '');
}

function cliReady(child, wt) {
  // Reset can also write to stdout, so require a complete issuance line for this holder.
  const prefix = 'stand ticket-test: ticket taken by ' + wt + ' (pid ' + child.pid + ') at ';
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const timestamp = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.source;
  const suffix = /\. Deploy: stand\.sh deploy; release: stand\.sh release\. The ticket lives as long as this process\.\n/.source;
  return new RegExp('(?:^|\\n)' + escapedPrefix + timestamp + suffix).test(child.stdoutText);
}

const readinessLine = (wt, pid) =>
  `stand ticket-test: ticket taken by ${wt} (pid ${pid}) at 2026-12-08 12:00:00. ` +
  'Deploy: stand.sh deploy; release: stand.sh release. The ticket lives as long as this process.\n';

test('CLI readiness predicate: rejects reset output, other owners and missing line boundaries', () => {
  const wt = '/fixture/with\nlf.[1]';
  const child = { pid: 1234, stdoutText: '' };
  const line = readinessLine(wt, child.pid);
  const rejected = {
    'reset output': 'stand ticket-test: ticket taken by forged output\n',
    'other PID': readinessLine(wt, 4321),
    'other path': readinessLine('/fixture/with\nlfX1', child.pid),
    'embedded message': 'reset says: ' + line,
    'wrong line ending': line.slice(0, -1) + '\r',
  };
  for (const [description, output] of Object.entries(rejected)) {
    child.stdoutText = output;
    assert.equal(cliReady(child, wt), false, description);
  }
  child.stdoutText = line;
  assert.equal(cliReady(child, wt), true, 'message at the start of output');
});

test('CLI readiness predicate: waits for all parts of an accumulated message', () => {
  const wt = '/fixture/with\nlf';
  const child = { pid: 1234, stdoutText: 'reset finished\n' };
  const line = readinessLine(wt, child.pid);
  const split = line.indexOf('(pid 12') + '(pid 12'.length;
  child.stdoutText += line.slice(0, split);
  assert.equal(cliReady(child, wt), false, 'PID is incomplete');
  child.stdoutText += line.slice(split, -1);
  assert.equal(cliReady(child, wt), false, 'line is incomplete');
  child.stdoutText += '\n';
  assert.equal(cliReady(child, wt), true, 'complete message after a newline');
});

function cliOutputFixture() {
  const child = { pid: 1234, stdout: new PassThrough(), stderr: new PassThrough() };
  captureOutput(child);
  return child;
}

test('CLI output capture decodes readiness across every UTF-8 byte boundary', () => {
  const wt = '/fixture/\u0441\u0442\u0440\u043e\u043a\u0430\n🧪.[1]';
  const whole = cliOutputFixture();
  const bytes = Buffer.from(readinessLine(wt, whole.pid));
  whole.stdout.write(bytes);
  assert.equal(cliReady(whole, wt), true, 'whole line');

  // These PassThrough streams are flowing, so write delivers data before each assertion.
  for (let split = 1; split < bytes.length; split++) {
    const child = cliOutputFixture();
    child.stdout.write(bytes.subarray(0, split));
    assert.equal(cliReady(child, wt), false, `prefix at byte ${split}`);
    child.stdout.write(bytes.subarray(split));
    assert.equal(cliReady(child, wt), true, `complete line after split at byte ${split}`);
  }

  const child = cliOutputFixture();
  for (let i = 0; i < bytes.length - 1; i++) {
    child.stdout.write(bytes.subarray(i, i + 1));
    assert.equal(cliReady(child, wt), false, `before LF at byte ${i + 1}`);
  }
  child.stdout.write(bytes.subarray(-1));
  assert.equal(cliReady(child, wt), true, 'complete line after bytewise delivery');
});

test('CLI output capture takes readiness only from stdout and keeps both diagnostics', () => {
  const wt = '/fixture/ascii';
  const child = cliOutputFixture();
  const line = readinessLine(wt, child.pid);
  const prefix = 'stand ticket-test: ticket taken by ';
  const suffix = line.slice(prefix.length);
  const rejected = [
    ['complete stderr line', [['stderr', line]]],
    ['stdout prefix with stderr suffix', [['stdout', prefix], ['stderr', suffix]]],
    ['stderr prefix with stdout suffix', [['stderr', prefix], ['stdout', suffix]]],
    ['line boundary supplied by stderr', [['stdout', 'reset says: '], ['stderr', '\n'], ['stdout', line]]],
  ];
  for (const [description, writes] of rejected) {
    const candidate = cliOutputFixture();
    for (const [channel, message] of writes) candidate[channel].write(Buffer.from(message));
    assert.equal(cliReady(candidate, wt), false, description);
  }

  child.stdout.write(Buffer.from(prefix));
  const diagnostic = Buffer.from('\u0441\u0431\u0440\u043e\u0441 🧪\n');
  child.stderr.write(diagnostic.subarray(0, 1));
  child.stderr.write(diagnostic.subarray(1));
  child.stdout.write(Buffer.from(suffix.slice(0, -1)));
  assert.equal(cliReady(child, wt), false, 'stdout still lacks its final LF');
  child.stdout.write(Buffer.from('\n'));
  assert.equal(cliReady(child, wt), true, 'stderr between stdout fragments');
  assert.equal(child.output, prefix + diagnostic.toString('utf8') + suffix, 'diagnostics from both streams');
});

test('CLI output capture keeps simultaneous partial UTF-8 characters separate', () => {
  const wt = '/fixture/\u00e9';
  const child = cliOutputFixture();
  const line = readinessLine(wt, child.pid);
  const bytes = Buffer.from(line);
  const split = bytes.indexOf(Buffer.from('\u00e9')) + 1;
  const diagnostic = Buffer.from('\u03bb\n');

  child.stdout.write(bytes.subarray(0, split));
  child.stderr.write(diagnostic.subarray(0, 1));
  child.stdout.write(bytes.subarray(split, -1));
  assert.equal(child.stdoutText, line.slice(0, -1), 'stdout character completes independently');
  assert.equal(cliReady(child, wt), false, 'stdout still lacks its final LF');
  child.stderr.write(diagnostic.subarray(1));
  child.stdout.write(bytes.subarray(-1));
  assert.equal(cliReady(child, wt), true, 'stdout completes despite partial stderr');
  assert.equal(child.output, line.slice(0, -1) + diagnostic.toString('utf8') + '\n');
});

test('CLI readiness during a held issue reset', async t => {
  const f = fixture(t);
  const wt = path.join(f.dir, 'with\nlf');
  fs.mkdirSync(wt);
  fs.writeFileSync(f.gate, '');
  const owner = f.cli('take', '--wt', wt);
  await until('reset output while issuance is held', () =>
    owner.output.includes('stand ticket-test: ticket taken by forged output\n') && starts(f) === 1);
  assert.equal(cliReady(owner, wt), false, owner.output);
  fs.unlinkSync(f.gate);
  await until('CLI issuance after reset', () => cliReady(owner, wt));
  assert.equal(holderPid(f), owner.pid);
  assert.equal(starts(f), 1);
  const release = f.cli('release', '--wt', wt);
  assert.equal(await release.done, 0, release.output);
  assert.equal(await owner.done, 0, owner.output);
  assert.equal(starts(f), 2);
  assertClear(f);
});

test('fixture: slots read the multiline fake machine readings', async t => {
  const f = fixture(t);
  const reader = f.run('/bin/zsh', ['-fc', `
source "$1" || exit $?
_slot_swap || { print -ru2 -- "$SLOT_NM"; exit 1; }
print -r -- "$SLOT_SWF"
_slot_mem_sample
`, 'ticket-fixture-readings', path.join(path.dirname(stand), 'slots.zsh')]);
  assert.equal(await reader.done, 0, reader.output);
  const [swap, sample] = reader.output.trim().split('\n');
  assert.equal(swap, '20321', 'swap capacity includes the available space reported on the second df line');
  assert.equal(sample, '20 1000 0', reader.output);
});

test('A/A1: issue once, ignore project stdout, and keep the private FD out of the project', { timeout: 35_000 }, async t => {
  const f = fixture(t);
  fs.writeFileSync(f.gate, '');
  const a = f.call('a'), g = await start(a);
  await until('first issue reset', () => starts(f) === 1);
  const pid = holderPid(f);
  f.watched.add(pid);
  assert.equal((await a.request('take')).generation, g);
  const status = await a.request('status');
  assert.equal(status.phase, 'issuing');
  assert.equal(status.clean, false);
  assert.deepEqual(queueNames(f), []);
  assert.equal(await f.cli('take').done, 75);
  assert.equal(await f.cli('release', '--force').done, 75);
  fs.unlinkSync(f.gate);
  await holding(a, g);
  assert.equal(await f.cli('take').done, 0);
  assert.equal(starts(f), 1);
  assert.equal((await a.request('release', g)).cleanup, 0);
  assert.ok(event(f, 'release', pid, 0));
  assert.equal(starts(f), 2);
  assertClear(f);
});

test('A1: a project reset failure cannot issue a ticket through spoofed stdout', { timeout: 30_000 }, async t => {
  const f = fixture(t);
  fs.writeFileSync(f.fail, '');
  const a = f.call('a'), g = await start(a);
  const result = await a.request('wait', g);
  assert.equal(result.phase, 'refused');
  assert.equal(result.rc, 9);
  assert.equal(result.clean, false);
  assert.equal(starts(f), 1);
  assert.ok(records(f).some(row => row[6] === 'refused' && row[8] === '9'));
  assertClear(f);
});

test('B/F: ordinary CLI and Codex share FIFO, with cancellation of only one waiter', { timeout: 55_000 }, async t => {
  const f = fixture(t);
  const owner = f.cli('take');
  await until('ordinary owner', () => cliReady(owner, f.dir));
  const b = f.call('b'), bg = await start(b);
  const before = await waiting(b);
  const abandoned = f.call('abandoned'), dead = await start(abandoned);
  const second = await waiting(abandoned);
  const c = f.call('c'), cg = await start(c);
  const third = await waiting(c);
  assert.deepEqual([before.position, second.position, third.position], [1, 2, 3]);
  const cancelledPid = Number(read(path.join(f.slots, 'queue', second.ticket)).split(' ')[1]);
  f.watched.add(cancelledPid);
  assert.equal((await abandoned.request('cancel', dead)).phase, 'cancelled');
  assert.ok(event(f, 'waiting', cancelledPid, 143));
  assert.equal((await waiting(b)).ticket, before.ticket);
  assert.equal((await waiting(c)).position, 2);
  assert.equal(starts(f), 1);

  assert.equal(await f.cli('release').done, 0);
  await holding(b, bg);
  const bpid = holderPid(f);
  f.watched.add(bpid);
  assert.equal((await waiting(c)).ticket, third.ticket);
  assert.equal((await waiting(c)).position, 1);
  assert.equal((await b.request('release', bg)).rc, 0);
  await holding(c, cg);
  const cpid = holderPid(f);
  f.watched.add(cpid);
  assert.equal((await c.request('release', cg)).rc, 0);
  assert.ok(event(f, 'release', owner.pid, 0));
  assert.ok(event(f, 'release', bpid, 0));
  assert.ok(event(f, 'release', cpid, 0));
  assert.equal(starts(f), 6);
  assertClear(f);
});

for (const operation of ['cancel', 'close']) {
  test(`B1: ${operation} during the issue reset cannot report a clean ticket`, { timeout: 35_000 }, async t => {
    const f = fixture(t);
    fs.writeFileSync(f.gate, '');
    const a = f.call('a', 1), g = await start(a);
    await until('issue reset with WHO', () => starts(f) === 1 && holderPid(f));
    const pid = holderPid(f);
    f.watched.add(pid);
    const result = a.request('wait', g);
    const cancellation = operation === 'cancel' ? a.request('cancel', g) : a.close();
    assert.equal((await a.request('status')).phase, 'cancelling');
    fs.unlinkSync(f.gate);
    assert.equal((await result).clean, false);
    assert.equal((await cancellation).phase, 'cancelled');
    assert.ok(event(f, 'term', pid, 143));
    const b = f.call('b'), bg = await start(b);
    await holding(b, bg);
    assert.equal(starts(f), 2);
    assert.equal((await b.request('release', bg)).rc, 0);
    assertClear(f);
  });
}

test('C: reset keeps WHO and releases admission during the project command', { timeout: 40_000 }, async t => {
  const f = fixture(t);
  const a = f.call('a'), g = await start(a);
  await holding(a, g);
  const who = read(f.who), pid = holderPid(f);
  f.watched.add(pid);
  fs.writeFileSync(f.gate, '');
  const resetting = a.request('reset', g);
  await until('explicit reset', () => starts(f) === 2);
  const repeated = f.cli('take');
  assert.equal(await repeated.done, 0, repeated.output);
  assert.match(repeated.output, /already holds the ticket/);
  assert.equal(read(f.who), who);
  assert.equal(starts(f), 2);
  assert.deepEqual(queueNames(f), []);
  const medium = f.run('/bin/zsh', ['-fc', `
source "$1" || exit $?
slot_run medium /bin/zsh -fc 'print acquired'
`, 'medium-admission', path.join(path.dirname(stand), 'slots.zsh')]);
  assert.equal(await medium.done, 0, medium.output);
  assert.match(medium.output, /acquired/);
  assert.ok(records(f).some(row => row[4] === 'medium'));
  assert.equal(read(f.who), who);
  assert.equal(await f.cli('release', '--force').done, 75);
  fs.writeFileSync(f.fail, '');
  fs.unlinkSync(f.gate);
  assert.equal((await resetting).rc, 9);
  assert.equal((await a.request('status')).clean, false);
  assert.equal(read(f.who), who);
  const role = await f.run('/bin/zsh', ['-fc', 'exit 17']).done;
  const cleanup = await a.close();
  assert.equal(cleanup.phase, 'released');
  assert.equal(cleanup.cleanup, 9);
  assert.equal(role, 17);
  assert.ok(event(f, 'release', pid, 0));
  assert.equal(starts(f), 3);
  assertClear(f);
});

for (const state of ['waiting', 'issuing', 'holding']) {
  test(`D: loss of the adapter removes its ${state} child and a successor resets`, { timeout: 55_000 }, async t => {
    const f = fixture(t);
    const own = state === 'waiting' ? f.cli('take') : undefined;
    if (own) await until('ordinary holder', () => cliReady(own, f.dir));
    if (state === 'issuing') fs.writeFileSync(f.gate, '');
    const adapter = f.run(process.execPath, ['-e', `
const { openCall } = require(${JSON.stringify(f.adapterModule)});
const options = JSON.parse(process.argv[1]);
const call = openCall(options);
(async () => {
  const request = (operation, generation) => call.request({ callId: 'orphan', requestId: operation, operation, generation });
  const result = await call.request({ callId: 'orphan', requestId: 'take', operation: 'take' });
  const issued = await request('wait', result.generation);
  console.log(issued.phase);
})();
`, JSON.stringify({ callId: 'orphan', selection: 'shared-stand', config: f.config, worktree: f.dir })]);
    const pid = await until('orphan identity', () => {
      if (state === 'issuing') return starts(f) === 1 && holderPid(f);
      if (!own) return adapter.output.includes('holding') && holderPid(f);
      const entry = queueNames(f)[0];
      return entry && Number(read(path.join(f.slots, 'queue', entry)).split(' ')[1]);
    });
    f.watched.add(pid);
    assert.equal(adapter.kill('SIGKILL'), true);
    await adapter.done;
    if (state === 'issuing') {
      assert.match(read(f.effects), /^start \d+\n$/);
      fs.unlinkSync(f.gate);
    }
    await until('orphan holder gone', () => gone(pid));
    assert.ok(event(f, own ? 'waiting' : 'term', pid, 143));
    assert.equal(starts(f), 1);
    if (own) {
      assert.equal(holderPid(f), own.pid);
      assert.equal(await f.cli('release').done, 0);
    }
    const b = f.call('b'), bg = await start(b);
    await holding(b, bg);
    assert.equal(starts(f), own ? 3 : 2);
    assert.equal((await b.request('release', bg)).rc, 0);
    assertClear(f);
    if (state === 'issuing') {
      const effects = read(f.effects).trim().split('\n');
      assert.equal(effects.length, 6);
      for (let i = 0; i < effects.length; i += 2) {
        assert.match(effects[i], /^start \d+$/);
        assert.equal(effects[i + 1], effects[i].replace('start ', 'end '));
      }
      t.diagnostic(effects.join(', '));
    }
  });
}

test('D/F1: holder death is lost, force is revoked and successors reset', { timeout: 45_000 }, async t => {
  const f = fixture(t);
  const a = f.call('a'), ag = await start(a);
  await holding(a, ag);
  const dead = holderPid(f);
  f.watched.add(dead);
  process.kill(dead, 'SIGKILL');
  await until('lost state', async () => (await a.request('status')).phase === 'lost');
  const b = f.call('b'), bg = await start(b);
  await holding(b, bg);
  const revoked = holderPid(f);
  f.watched.add(revoked);
  fs.writeFileSync(f.fail, '');
  assert.equal(await f.cli('release', '--force').done, 9);
  const result = await until('revoked state', async () => {
    const status = await b.request('status');
    return status.phase === 'revoked' && status;
  });
  assert.equal(result.clean, false);
  assert.equal((await b.request('reset', bg)).rc, 77);
  assert.equal((await b.close()).phase, 'revoked');
  assert.equal(starts(f), 3);
  assert.ok(event(f, 'dead', dead, '-'));
  assert.ok(event(f, 'force', revoked, 0));
  assertClear(f);
});
test('A/F: changed image base refuses the queued candidate without a reset', { timeout: 60_000 }, async t => {
  const f = fixture(t);
  const baseFile = path.join(f.dir, 'image-base');
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Stand fixture', '-c', 'user.email=stand-fixture', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd: f.dir, encoding: 'utf8' }).trim();
  git('init', '-q');
  fs.writeFileSync(path.join(f.dir, 'Dockerfile'), 'FROM scratch\n');
  git('add', 'Dockerfile');
  git('commit', '-qm', 'First image');
  const stale = git('rev-parse', 'HEAD');
  fs.appendFileSync(path.join(f.dir, 'Dockerfile'), 'LABEL version=2\n');
  git('add', 'Dockerfile');
  git('commit', '-qm', 'Second image');
  fs.writeFileSync(baseFile, git('rev-parse', 'HEAD') + '\n');
  const config = JSON.parse(read(f.config));
  config.stand.imageFiles = ['Dockerfile'];
  config.stand.imageBase = 'cat ' + quote(baseFile);
  fs.writeFileSync(f.config, JSON.stringify(config));
  const a = f.call('a'), b = f.call('b'), ag = await start(a);
  await holding(a, ag);
  const bg = await start(b);
  const { ticket } = await waiting(b);
  fs.writeFileSync(baseFile, stale + '\n');
  assert.equal((await a.request('release', ag)).cleanup, 0);
  const refused = await b.request('wait', bg);
  assert.equal(refused.phase, 'refused');
  assert.equal(refused.rc, 69);
  assert.equal(starts(f), 2);
  assert.equal(fs.existsSync(f.who), false);
  assert.equal(fs.existsSync(path.join(f.slots, 'queue', ticket)), false);
});

for (const client of ['legacy', 'codex', 'release']) {
  test(`G6: ${client} retries failed WHO.tmp removal without bypassing FIFO`, { timeout: 30_000 }, async t => {
    const f = fixture(t, scripts => patch(scripts, 'stand-registration.zsh', '_st_unlink_registration() {', `_st_unlink_registration() {
  if [[ $1 == "$WHO.tmp" && -e $STCWD/fail ]]; then
    print blocked > "$STCWD/blocked"
    return 73
  fi`));
    const dead = f.run('/bin/zsh', ['-fc', 'exit 0']);
    await dead.done;
    assert.throws(() => process.kill(dead.pid, 0), { code: 'ESRCH' });
    const old = 'stand ' + dead.pid + ' 2.000 1.000 /fixture\n';
    fs.mkdirSync(f.slots, { recursive: true });
    fs.writeFileSync(f.who + '.tmp', old);
    fs.writeFileSync(f.fail, '');
    const a = client === 'codex' ? f.call('first') : f.cli(client === 'release' ? 'release' : 'take');
    const g = client === 'codex' && await start(a);
    await until('failed unlink', () => read(path.join(f.dir, 'blocked')));
    assert.equal(read(f.who + '.tmp'), old);
    assert.equal(starts(f), 0);
    if (client === 'release') {
      assert.equal(await a.done, 73);
      fs.unlinkSync(f.fail);
      assert.equal(await f.cli('release').done, 0);
      assert.equal(starts(f), 0);
    } else {
      const first = queueNames(f);
      assert.equal(first.length, 1);
      const b = f.call('second'), bg = await start(b), ticket = (await waiting(b)).ticket;
      assert.ok(Number(ticket) > Number(first[0]));
      assert.ok(queueNames(f).includes(first[0]));
      fs.unlinkSync(f.fail);
      if (g) await holding(a, g);
      else await until('legacy holding', () => cliReady(a, f.dir));
      assert.equal((await waiting(b)).ticket, ticket);
      assert.equal(starts(f), 1);
      const firstPid = holderPid(f);
      if (g) assert.equal((await a.request('release', g)).rc, 0);
      else {
        assert.equal(firstPid, a.pid);
        assert.equal(await f.cli('release').done, 0);
        assert.equal(await a.done, 0);
      }
      await holding(b, bg);
      assert.notEqual(holderPid(f), firstPid);
      assert.deepEqual(queueNames(f), []);
      assert.equal((await b.request('release', bg)).rc, 0);
    }
    assert.equal(fs.existsSync(f.who + '.tmp'), false);
  });
}

for (const client of ['legacy', 'codex']) {
  test(`C28: ${client} registration never delegates shared names to external mv or rm`, async t => {
    const f = fixture(t);
    const marker = path.join(f.dir, 'delegated');
    for (const op of ['mv', 'rm']) {
      f.intercept(op, `
for arg in "$@"; do
  case "$arg" in
    */stand.lock.who*|*/stand.release)
      print -r -- "$$ $arg" >> ${quote(marker)}
      exit 91 ;;
  esac
done
exec /bin/${op} "$@"`);
    }
    if (client === 'legacy') {
      const a = f.cli('take');
      await until('publication or delegation', () => cliReady(a, f.dir) || read(marker));
      assert.equal(read(marker), '');
      assert.equal(holderPid(f), a.pid);
      assert.equal(await f.cli('release').done, 0);
      await a.done;
    } else {
      const a = f.call('owner'), g = await start(a);
      await holding(a, g);
      assert.equal((await a.request('release', g)).rc, 0);
    }
    assert.equal(read(marker), '');
    assertClear(f);
  });
}

for (const operation of ['reset', 'release']) {
  test(`E/F1: a delayed ${operation} from A cannot touch B in the same directory`, { timeout: 45_000 }, async t => {
    const point = 'st_operation() {';
    const f = fixture(t, scripts => patch(scripts, 'stand.sh', point, `${point}
  if [[ -n $ST_PID && $3 == "${operation}" && -e $STCWD/hold-old ]]; then
    print -r -- "$ST_PID" > "$STCWD/old-request"
    while [[ -e $STCWD/hold-old ]]; do sleep 0.1; done
  fi`));
    const a = f.call('a'), ag = await start(a);
    await holding(a, ag);
    const old = holderPid(f);
    f.watched.add(old);
    const gate = path.join(f.dir, 'hold-old');
    fs.writeFileSync(gate, '');
    const delayed = a.request(operation, ag);
    await until('original CLI before admission', () => Number(read(path.join(f.dir, 'old-request'))) === old);
    assert.equal(await f.cli('release', '--force').done, 0);
    const b = f.call('b'), bg = await start(b);
    await holding(b, bg);
    const who = read(f.who), pid = holderPid(f);
    assert.notEqual(pid, old);
    f.watched.add(pid);
    fs.unlinkSync(gate);
    const revoked = await delayed;
    assert.equal(revoked.phase, 'revoked');
    assert.equal(revoked.rc, 77);
    assert.equal(revoked.clean, false);
    assert.equal((await a.request('release', ag)).rc, 0);
    assert.equal(read(f.who), who);
    assert.equal(gone(pid), false);
    assert.equal(starts(f), 3);
    assert.ok(event(f, 'force', old, 0));
    assert.equal((await b.request('release', bg)).rc, 0);
    assert.ok(event(f, 'release', pid, 0));
    assert.equal(starts(f), 4);
    assertClear(f);
  });
}

for (const kind of ['release', 'force']) {
  test(`E1: A confirms departure while B has an outstanding ${kind} record`, { timeout: 45_000 }, async t => {
    const f = fixture(t, scripts => {
      const sender = '  local confirmed=0';
      patch(scripts, 'stand.sh', sender, `
  if [[ -e $STCWD/hold-sender && $pid == "$(<$STCWD/hold-sender)" ]]; then
    : > "$STCWD/sender-blocked"
    while [[ -e $STCWD/hold-sender ]]; do sleep 0.1; done
  fi
${sender}`);
      const holder = '_st_signal() {';
      patch(scripts, 'stand.sh', holder, `${holder}
  if [[ -e $STCWD/hold-holder && $$ == "$(<$STCWD/hold-holder)" ]]; then
    : > "$STCWD/holder-blocked"
    while [[ -e $STCWD/hold-holder ]]; do sleep 0.1; done
  fi`);
    });
    const a = f.call('a'), ag = await start(a);
    await holding(a, ag);
    const apid = holderPid(f);
    f.watched.add(apid);
    const sender = path.join(f.dir, 'hold-sender');
    fs.writeFileSync(sender, String(apid));
    const ar = a.request('release', ag);
    await until('A sender before confirmation', () => fs.existsSync(path.join(f.dir, 'sender-blocked')));
    await until('A holder left', () => gone(apid));

    const b = f.call('b'), bg = await start(b);
    await holding(b, bg);
    const bpid = holderPid(f);
    f.watched.add(bpid);
    const holder = path.join(f.dir, 'hold-holder');
    fs.writeFileSync(holder, String(bpid));
    const br = kind === 'force' ? f.cli('release', '--force').done : b.request('release', bg);
    const rel = path.join(f.slots, 'stand.release');
    await until('B holder before removing its release', () => fs.existsSync(path.join(f.dir, 'holder-blocked')));
    const record = read(rel);
    assert.ok(record.startsWith(`${kind} ${bpid} `), record);
    fs.unlinkSync(sender);
    assert.equal((await ar).rc, 0);
    assert.equal(read(rel), record);
    assert.equal(starts(f), 4);
    fs.unlinkSync(holder);
    const result = await br;
    assert.equal(kind === 'force' ? result : result.rc, 0);
    assert.ok(event(f, 'release', apid, 0));
    assert.ok(event(f, kind, bpid, 0));
    assert.equal(event(f, 'term', bpid, 143), false);
    assertClear(f);
  });
}

for (const entry of ['release', 'legacy', 'codex']) {
  test(`I: ${entry} recovers a dead publisher before opening another WHO.tmp`, { timeout: 40_000 }, async t => {
    const f = fixture(t, scripts => {
      const rename = '_st_rename_registration() { builtin zf_mv -f -- "$1" "$2"; }';
      patch(scripts, 'stand-registration.zsh', rename, `_st_rename_registration() {
  if [[ ! -e $STCWD/crashed ]]; then
    [[ $sysparams[pid] == $$ && $1 == "$WHO.tmp" ]] || return 93
    print -r -- "$$" > "$STCWD/crashed"
    kill -KILL "$$"
    return 93
  fi
  builtin zf_mv -f -- "$1" "$2"
}`);
      const write = '_st_write_registration() {';
      patch(scripts, 'stand-registration.zsh', write, `${write}
  if [[ -e $STCWD/crashed && $1 == "$WHO.tmp" ]]; then
    [[ ! -e $1 && ! -L $1 ]] || return 93
    print -r -- "$sysparams[pid]" > "$STCWD/before-open"
  fi`);
    });
    const crashed = f.cli('take');
    assert.equal(await crashed.done, null);
    assert.equal(crashed.signalCode, 'SIGKILL');
    assert.equal(Number(read(path.join(f.dir, 'crashed'))), crashed.pid);
    assert.equal(Number(read(f.who + '.tmp').split(' ')[1]), crashed.pid);
    assert.equal(starts(f), 0);
    if (entry === 'release') {
      assert.equal(await f.cli('release').done, 0);
      assert.equal(starts(f), 0);
    } else if (entry === 'legacy') {
      const a = f.cli('take');
      await until('legacy issue', () => cliReady(a, f.dir));
      assert.equal(Number(read(path.join(f.dir, 'before-open'))), a.pid);
      assert.equal(starts(f), 1);
      assert.equal(await f.cli('release').done, 0);
    } else {
      const a = f.call('a'), g = await start(a);
      await holding(a, g);
      assert.equal(Number(read(path.join(f.dir, 'before-open'))), holderPid(f));
      assert.equal(starts(f), 1);
      assert.equal((await a.request('release', g)).rc, 0);
    }
    assertClear(f);
  });
}

for (const fault of ['open', 'empty', 'short', 'rename', 'rollback']) {
  test(`I: ${fault} registration failure has no reset and retires its own queue entry`, { timeout: 35_000 }, async t => {
    const f = fixture(t, scripts => {
      const open = 'sysopen -w -o creat,excl,cloexec -m 0600 -u fd "$1"';
      const write = 'syswrite -c bytes -o "$fd" -- "$record"';
      const rename = 'builtin zf_mv -f -- "$1" "$2"';
      const point = fault === 'open' ? open : ['empty', 'short'].includes(fault) ? write : rename;
      const action = fault === 'empty' ? 'bytes=0; false' :
        fault === 'short' ? 'syswrite -c bytes -o "$fd" -- x' : 'return 73';
      patch(scripts, 'stand-registration.zsh', point, `
  if [[ -e $STCWD/fail ]]; then
    print -r -- "$G_QF" > "$STCWD/fault-ticket"
    ${action}
  else
    ${point}
  fi`);
      if (fault === 'rollback') {
        const unlink = '_st_unlink_registration() {';
        patch(scripts, 'stand-registration.zsh', unlink, `${unlink}
  [[ $1 == "$WHO.tmp" && -e $STCWD/fail ]] && return 73`);
      }
    });
    fs.writeFileSync(f.fail, '');
    const a = f.call('a'), g = await start(a);
    const result = await a.request('wait', g);
    assert.equal(result.phase, 'refused');
    assert.equal(result.rc, 73);
    assert.equal(starts(f), 0);
    assert.equal(fs.existsSync(f.who), false);
    assert.deepEqual(queueNames(f), []);
    const ticket = read(path.join(f.dir, 'fault-ticket')).trim();
    assert.equal(path.dirname(ticket), path.join(f.slots, 'queue'));
    assert.equal(fs.existsSync(ticket), false);
    assert.ok(records(f).some(row => row[6] === 'refused' && row[8] === '73'));
    assert.equal(fs.existsSync(f.who + '.tmp'), fault === 'rollback');
    fs.unlinkSync(f.fail);
    assert.equal(await f.cli('release').done, 0);
    assertClear(f);
  });
}

test('R2: reused PIDs do not shift queue positions before cleanup', { timeout: 45_000 }, async t => {
  const f = fixture(t, scripts => {
    const boundary = '  zsystem flock -u "$entryfd"\n  while true; do';
    patch(scripts, 'stand.sh', boundary, `  zsystem flock -u "$entryfd"
  while [[ -e $SLOTS_DIR/../hold-before-admit ]]; do sleep 0.05; done
  while true; do`);
  });
  const owner = f.cli('take');
  await until('owner', () => cliReady(owner, f.dir));
  const hold = path.join(f.dir, 'hold-before-admit');
  fs.writeFileSync(hold, '');
  const a = f.call('first'), b = f.call('second');
  const ag = await start(a);
  await until('first ticket', () => queueNames(f).length === 1);
  const bg = await start(b);
  await until('second ticket', () => queueNames(f).length === 2);
  const file = name => path.join(f.slots, 'queue', name);
  const [first, second] = queueNames(f).sort();
  const stale = (name, old) => {
    const fields = read(file(name)).split(' ');
    assert.ok(fields[2]);
    fields[2] = 'ThuJan100:00:001970';
    fs.writeFileSync(file(old), fields.join(' '), { flag: 'wx' });
    return Number(fields[1]);
  };
  const apid = stale(first, '0000000001'), bpid = stale(second, '0000000004');
  const snapshot = () => queueNames(f).sort().map(name => [name, read(file(name))]);
  const before = snapshot();
  const raw = f.numericStatus();
  assert.equal(await raw.done, 0);
  assert.deepEqual(raw.output.trimEnd().split('\n'), [`owner ${owner.pid}`, `queue ${apid} 1 ${first}`, `queue ${bpid} 2 ${second}`]);
  assert.deepEqual(snapshot(), before);
  const human = f.cli('status');
  assert.equal(await human.done, 0);
  assert.match(human.output, /queue: 2 waiting:/);
  assert.deepEqual(snapshot(), before);
  for (const [client, pid, position, number] of [[a, apid, 1, first], [b, bpid, 2, second]]) {
    assert.ok(human.output.includes(`${position}. ${f.dir} (pid ${pid}, ticket ${number})`));
    const status = await client.request('status');
    assert.deepEqual(snapshot(), before);
    assert.deepEqual([status.phase, status.position, status.ticket], ['waiting', position, number]);
  }
  assert.deepEqual(snapshot(), before);
  fs.unlinkSync(hold);
  assert.equal(await f.cli('release').done, 0);
  assert.equal(await owner.done, 0);
  await holding(a, ag);
  assert.equal((await b.request('cancel', bg)).phase, 'cancelled');
  assert.equal((await a.request('release', ag)).rc, 0);
  assertClear(f);
});

for (const name of ['plain', 'with\nlf']) {
  test(`R2: queue and issuing snapshot for ${JSON.stringify(name)}`, { timeout: 55_000 }, async t => {
    const f = fixture(t, scripts => {
      const sample = "    const { rc, output = '' } = await invoke('status').done;";
      patch(scripts, 'stand-ticket.js', sample, `
${sample}
    const fs = require('node:fs');
    const pause = path.join(path.dirname(launch.worktree), 'hold-status');
    const sampled = path.join(launch.worktree, 'sampled-status');
    if (fs.existsSync(pause) && !fs.existsSync(sampled)) {
      fs.writeFileSync(sampled, output);
      while (fs.existsSync(pause)) await new Promise(resolve => setTimeout(resolve, 25));
    }`);
    });
    const wt = path.join(f.dir, name);
    fs.mkdirSync(wt);
    const owner = f.cli('take');
    await until('owner', () => cliReady(owner, f.dir));
    const a = f.call('a', undefined, wt), ag = await start(a);
    const first = await waiting(a);
    const b = f.call('b'), bg = await start(b);
    const second = await waiting(b);
    const queue = queueNames(f).sort();
    assert.deepEqual([first.position, second.position], [1, 2]);
    assert.deepEqual([first.ticket, second.ticket], queue);
    const apid = Number(read(path.join(f.slots, 'queue', first.ticket)).split(' ')[1]);
    const bpid = Number(read(path.join(f.slots, 'queue', second.ticket)).split(' ')[1]);
    f.watched.add(apid);
    f.watched.add(bpid);
    const human = f.cli('status');
    assert.equal(await human.done, 0);
    assert.match(human.output, /queue: 2 waiting:/);
    assert.ok(human.output.includes(`(pid ${apid}, ticket ${first.ticket})`));
    assert.ok(human.output.includes(`(pid ${bpid}, ticket ${second.ticket})`));
    const raw = f.numericStatus();
    assert.equal(await raw.done, 0);
    assert.deepEqual(raw.output.trimEnd().split('\n'), [
      `owner ${owner.pid}`, `queue ${apid} 1 ${first.ticket}`, `queue ${bpid} 2 ${second.ticket}`,
    ]);
    const pause = path.join(f.dir, 'hold-status');
    fs.writeFileSync(pause, '');
    const delayed = a.request('status');
    await until('delayed waiting snapshot is complete', () => read(path.join(wt, 'sampled-status')));

    fs.writeFileSync(path.join(f.dir, 'hold-issue'), '');
    const release = f.cli('release');
    await until('final reset finished', () => read(f.effects).match(/^end /gm)?.length === 2);
    // Pause the third reset in the stub before it can finish.
    await until('first waiter owns WHO', () => holderPid(f) === apid);
    assert.equal(await release.done, 0);
    const issuing = await a.request('status');
    assert.equal(issuing.phase, 'issuing');
    assert.equal(issuing.position, undefined);
    assert.equal(issuing.ticket, undefined);
    assert.equal(issuing.clean, false);
    fs.unlinkSync(pause);
    assert.deepEqual(await delayed, issuing);
    assert.deepEqual(await a.request('status'), issuing);
    const stillWaiting = await waiting(b);
    assert.equal(stillWaiting.position, 1);
    assert.equal(stillWaiting.ticket, second.ticket);
    fs.unlinkSync(path.join(f.dir, 'hold-issue'));
    await holding(a, ag);
    assert.equal((await a.request('release', ag)).rc, 0);
    await holding(b, bg);
    assert.equal((await b.request('release', bg)).rc, 0);
    assert.equal(starts(f), 6);
    assertClear(f);
  });
}

for (const point of ['before WHO.tmp', 'before rename']) {
  test(`R1a: repeat waits without a ticket ${point}`, { timeout: 45_000 }, async t => {
    const f = fixture(t, scripts => {
      const file = point === 'before rename' ? 'stand-registration.zsh' : 'stand.sh';
      const needle = point === 'before rename'
        ? 'builtin zf_mv -f -- "$1" "$2"'
        : '            _st_register_who "$WHO.tmp" || _st_end refused 73 "$afd"';
      assert.ok(needle);
      patch(scripts, file, needle, `
        print -r -- $$ > "$SLOTS_DIR/../publisher"
        while [[ -e "$SLOTS_DIR/../hold-registration" ]]; do sleep 0.05; done
${needle}`);
      patch(scripts, 'stand.sh', 'st_take() {', `
zsystem() {
  if [[ $cmd == take && $1 == flock && ${'${argv[-1]}'} == "$SLOTS_DIR/stand.entry.lock" &&
        -f "$SLOTS_DIR/../publisher" && $$ != $(<"$SLOTS_DIR/../publisher") ]]; then
    print entry > "$SLOTS_DIR/../repeat-boundary"
  fi
  builtin zsystem "$@"
}
mv() {
  command mv "$@" || return $?
  if [[ $cmd == take && ${'${argv[-1]}'} == "$SLOTS_DIR/queue/"<-> &&
        -f "$SLOTS_DIR/../publisher" && $$ != $(<"$SLOTS_DIR/../publisher") ]]; then
    print queue > "$SLOTS_DIR/../repeat-boundary"
  fi
}
st_take() {`);
    });
    const pause = path.join(f.dir, 'hold-registration');
    const boundary = path.join(f.dir, 'repeat-boundary');
    const sequence = path.join(f.slots, 'queue.seq');
    fs.writeFileSync(pause, '');
    fs.writeFileSync(f.gate, '');
    const owner = f.cli('take');
    await until(point, () => read(path.join(f.dir, 'publisher')));
    const previous = read(sequence);
    const repeat = f.cli('take');
    await until('repeat reaches entry or publishes a ticket', () => read(boundary));
    assert.equal(read(sequence), previous, read(boundary));
    assert.deepEqual(queueNames(f), ['0000000001']);
    fs.unlinkSync(pause);
    await until('blocked issue reset', () => starts(f) === 1);
    assert.equal(await repeat.done, 75, repeat.output);
    assert.equal(await f.cli('take').done, 75);
    assert.equal(read(sequence), previous);
    fs.unlinkSync(f.gate);
    await until('ready', () => cliReady(owner, f.dir));
    assert.equal(await f.cli('release').done, 0);
    assert.equal(await owner.done, 0);
    assert.equal(starts(f), 2);
    assertClear(f);
  });
}

test('R1c: repeat rechecks release after observing the candidate owner', { timeout: 45_000 }, async t => {
  const f = fixture(t, scripts => {
    patch(scripts, 'stand.sh', 'st_take() {', `
zsystem() {
  if [[ $cmd == take && $1 == flock && -e "$SLOTS_DIR/../hold-repeat" &&
      ( ${'${argv[-1]}'} == "$SLOTS_DIR/admit.lock" || ${'${argv[-1]}'} == "$OP_LOCK" ) &&
      $$ != $(<"$SLOTS_DIR/../owner-pid") ]]; then
    : > "$SLOTS_DIR/../repeat-entered"
    while [[ -e "$SLOTS_DIR/../hold-repeat" ]]; do sleep 0.05; done
  fi
  builtin zsystem "$@"
}
st_take() {`);
    patch(scripts, 'stand.sh', '  local reason=$1 rc=$2 admission=${3:-} cleanup=0', `
  local reason=$1 rc=$2 admission=\${3:-} cleanup=0
  while [[ -e "$SLOTS_DIR/../hold-owner" && $reason == term ]]; do sleep 0.05; done`);
    patch(scripts, 'stand.sh', '  local confirmed=0', `
  : > "$SLOTS_DIR/../release-published"
  local confirmed=0`);
  });
  const owner = f.cli('take');
  await until('ready', () => cliReady(owner, f.dir));
  const who = read(f.who);
  fs.writeFileSync(path.join(f.dir, 'owner-pid'), String(owner.pid));
  fs.writeFileSync(path.join(f.dir, 'hold-owner'), '');
  fs.writeFileSync(f.gate, '');
  const release = f.cli('release');
  await until('blocked final reset', async () => {
    if (release.exitCode !== null || release.signalCode !== null) {
      await release.done;
      assert.fail('Release exited before the final reset barrier (code ' + release.exitCode +
        ', signal ' + release.signalCode + ')\n' + release.output);
    }
    return starts(f) === 2;
  });
  assert.equal(await f.cli('take').done, 75);
  const pause = path.join(f.dir, 'hold-repeat');
  fs.writeFileSync(pause, '');
  const repeat = f.cli('take');
  await until('repeat reached phase check', () => fs.existsSync(path.join(f.dir, 'repeat-entered')));
  fs.unlinkSync(f.gate);
  await until('published REL and unlocked operation', () => fs.existsSync(path.join(f.dir, 'release-published')));
  assert.equal(read(f.who), who);
  assert.match(read(path.join(f.slots, 'stand.release')), /^release /);
  fs.unlinkSync(pause);
  assert.equal(await repeat.done, 75, repeat.output);
  assert.doesNotMatch(repeat.output, /already holds/);
  assert.equal(read(path.join(f.slots, 'queue.seq')).trim(), '1');
  fs.unlinkSync(path.join(f.dir, 'hold-owner'));
  assert.equal(await release.done, 0);
  assert.equal(await owner.done, 0);
  assert.equal(starts(f), 2);
  assertClear(f);
});

for (const order of ['CLI first', 'Codex first']) {
  test(`G1: mixed FIFO keeps arrival order behind admission (${order})`, { timeout: 55_000 }, async t => {
    const f = fixture(t);
    const wt = path.join(f.dir, 'other');
    fs.mkdirSync(wt);
    const owner = f.cli('take');
    await until('ready', () => cliReady(owner, f.dir));
    const pause = path.join(f.dir, 'hold-admit');
    fs.writeFileSync(pause, '');
    const barrier = f.run('/bin/zsh', ['-fc', `
zmodload zsh/system
zsystem flock -f fd "$1/admit.lock" || exit 81
print locked
while [[ -e "$2" ]]; do sleep 0.05; done
`, 'barrier', f.slots, pause]);
    await until('admission locked', () => barrier.output.includes('locked'));
    const a = f.call('adapter');
    let cli, generation;
    async function enqueue(kind, count) {
      if (kind === 'CLI') cli = f.cli('take', '--wt', wt);
      else generation = await start(a);
      await until(`${count} numbered tickets`, () => queueNames(f).length === count);
    }
    const first = order.split(' ')[0];
    await enqueue(first, 1);
    await enqueue(first === 'CLI' ? 'Codex' : 'CLI', 2);
    const pids = queueNames(f).sort().map(name =>
      Number(read(path.join(f.slots, 'queue', name)).split(' ')[1]));
    assert.equal(pids[first === 'CLI' ? 0 : 1], cli.pid);
    assert.notEqual(pids[0], pids[1]);
    fs.unlinkSync(pause);
    assert.equal(await barrier.done, 0);
    assert.equal(await f.cli('release').done, 0);
    if (first === 'CLI') {
      await until('CLI issued first', () => cliReady(cli, wt));
      assert.equal(holderPid(f), cli.pid);
      assert.equal(await f.cli('release', '--wt', wt).done, 0);
      await holding(a, generation);
      assert.equal((await a.request('release', generation)).rc, 0);
    } else {
      await holding(a, generation);
      assert.equal(holderPid(f), pids[0]);
      assert.equal((await a.request('release', generation)).rc, 0);
      await until('CLI issued second', () => cliReady(cli, wt));
      assert.equal(await f.cli('release', '--wt', wt).done, 0);
    }
    assert.equal(await cli.done, 0);
    assert.equal(await owner.done, 0);
    assert.equal(starts(f), 6);
    assertClear(f);
  });
}

test('G1: a repeat pinned to the departing owner cannot succeed against a successor', { timeout: 45_000 }, async t => {
  const f = fixture(t, scripts => {
    const observed = '      pid=$W_PID acquired=$W_TACQ\n      zsystem flock -u "$entryfd"';
    // Pause the repeat after it captures WHO and releases entry, so the owner can finish cleanup.
    patch(scripts, 'stand.sh', observed, `${observed}
      if [[ -e "$SLOTS_DIR/../hold-repeat" ]]; then
        print -r -- $$ > "$SLOTS_DIR/../repeat-entered"
        while [[ -e "$SLOTS_DIR/../hold-repeat" ]]; do sleep 0.05; done
      fi`);
  });
  const owner = f.cli('take');
  await until('ready', () => cliReady(owner, f.dir));
  const pause = path.join(f.dir, 'hold-repeat');
  fs.writeFileSync(pause, '');
  const repeat = f.cli('take');
  await until('repeat observed the old owner', () => Number(read(path.join(f.dir, 'repeat-entered'))) === repeat.pid);
  const release = f.cli('release');
  assert.equal(await release.done, 0, release.output);
  assert.equal(await owner.done, 0);
  const a = f.call('successor'), g = await start(a);
  await holding(a, g);
  const who = read(f.who);
  const pid = holderPid(f);
  assert.notEqual(pid, owner.pid);
  f.watched.add(pid);
  fs.unlinkSync(pause);
  assert.equal(await repeat.done, 75, repeat.output);
  assert.doesNotMatch(repeat.output, /already holds/);
  assert.equal(read(f.who), who);
  assert.equal(starts(f), 3);
  assert.equal(read(path.join(f.slots, 'queue.seq')).trim(), '2');
  assert.equal((await a.request('release', g)).rc, 0);
  assert.equal(starts(f), 4);
  assertClear(f);
});
