'use strict';

require('./lib');
const assert = require('node:assert/strict');
const test = require('node:test');

test('C01 and C02: admission and request validation precede starting a holder', async () => {
  const { openCall } = require('../scripts/stand-ticket');
  let starts = 0;
  const startHolder = () => { starts++; throw new Error('unexpected holder'); };
  const take = { callId: 'call', requestId: 'take-1', operation: 'take' };
  const denied = openCall({ callId: 'call', selection: 'own-stack-required' }, startHolder);
  assert.equal((await denied.request(take)).rc, 77);
  const admitted = openCall({ callId: 'call', selection: 'shared-stand' }, startHolder);
  for (const invalid of [
    null, [], { ...take, callId: 'other' }, { ...take, requestId: '../take' },
    { ...take, operation: 'deploy' }, ...['command', 'path', 'project', 'ref', 'force']
      .map(field => ({ ...take, [field]: 'untrusted' })),
  ]) {
    assert.equal((await admitted.request(invalid)).rc, 64);
  }
  assert.equal(starts, 0);
});

test('F1: a clean take exit without our release is a revocation', async () => {
  const { openCall } = require('../scripts/stand-ticket');
  let ready, finish;
  const launched = [];
  const call = openCall({ callId: 'call', selection: 'shared-stand' }, ({ operation, onReady }) => {
    launched.push(operation);
    assert.equal(operation, 'take');
    ready = () => onReady('1234.567');
    return { pid: 123, done: new Promise(resolve => { finish = resolve; }), stop() {} };
  });
  const request = (requestId, operation, generation) => call.request({
    callId: 'call', requestId, operation, ...(generation ? { generation } : {}),
  });
  const { generation } = await request('take', 'take');
  assert.equal(typeof ready, 'function', 'take must start the ordinary CLI');
  ready();
  assert.equal((await request('wait', 'wait', generation)).phase, 'holding');
  finish({ rc: 0 });
  await Promise.resolve();
  const outcome = await call.close();
  assert.equal(outcome.phase, 'revoked');
  assert.equal(outcome.clean, false);
  assert.equal((await request('after', 'reset', generation)).rc, 77);
  assert.deepEqual(launched, ['take']);
});

function client() {
  const commands = [];
  const call = require('../scripts/stand-ticket').openCall({
    callId: 'call', selection: 'shared-stand', killGraceMs: 1,
  }, ({ operation, onReady, owner }) => {
    let finish;
    const cmd = {
      operation, onReady, owner, stopped: 0,
      done: new Promise(resolve => { finish = resolve; }),
      stop() { cmd.stopped++; },
      finish,
    };
    commands.push(cmd);
    return { ...cmd, pid: 100 + commands.length };
  });
  let id = 0;
  const request = (operation, generation, requestId = 'r' + ++id) => call.request({
    callId: 'call', requestId, operation, ...(generation ? { generation } : {}),
  });
  return { request, commands, close: call.close };
}

for (const order of ['take-first', 'release-first']) {
  test(`A/C/E/F1: release confirms both exits (${order}) and replay cannot affect a new take`, async () => {
    const f = client();
    const { generation } = await f.request('take');
    assert.equal((await f.request('take')).generation, generation);
    assert.deepEqual(f.commands.map(c => c.operation), ['take']);
    assert.equal((await f.request('reset', generation)).rc, 77);
    f.commands[0].onReady('12.345');
    assert.equal((await f.request('cancel', generation)).rc, 77);
    const reset = f.request('reset', generation, 'reset-1');
    const replay = f.request('reset', generation, 'reset-1');
    assert.equal((await f.request('release', generation, 'reset-1')).rc, 64);
    assert.equal((await f.request('release', generation)).rc, 75);
    assert.deepEqual(f.commands[1].owner, { pid: 101, acquired: '12.345' });
    f.commands[1].finish({ rc: 9 });
    assert.equal((await reset).rc, 9);
    assert.equal((await replay).clean, false);

    const releasing = f.request('release', generation);
    const repeated = f.request('release', generation);
    let settled = false;
    releasing.then(() => { settled = true; });
    const first = order === 'take-first' ? 0 : 2;
    const second = first === 0 ? 2 : 0;
    const outcome = [{ rc: 0 }, undefined, { rc: 9, confirmed: true }];
    f.commands[first].finish(outcome[first]);
    await Promise.resolve();
    assert.equal(settled, false);
    f.commands[second].finish(outcome[second]);
    assert.deepEqual(await releasing, await repeated);
    assert.equal((await releasing).phase, 'released');
    assert.equal((await releasing).cleanup, 9);
    assert.equal((await releasing).clean, false);

    const next = await f.request('take');
    assert.notEqual(next.generation, generation);
    assert.equal((await f.request('reset', generation)).rc, 77);
    assert.equal((await f.request('release', generation)).rc, 0);
    assert.deepEqual(f.commands.map(c => c.operation), ['take', 'reset', 'release', 'take']);
  });
}

for (const operation of ['cancel', 'close']) {
  test(`B1: ${operation} suppresses a late ready and waits for the take to exit`, async () => {
    const f = client();
    const { generation } = await f.request('take');
    const waiting = f.request('wait', generation);
    const ending = operation === 'close' ? f.close({ stop: true }) : f.request('cancel', generation);
    f.commands[0].onReady('12.345');
    assert.equal(f.commands[0].stopped, 1);
    if (operation === 'close') {
      const result = await ending;
      assert.equal(result.phase, 'cancelling');
      assert.equal(result.rc, 75);
    }
    f.commands[0].finish({ rc: 143 });
    assert.equal((await waiting).phase, 'cancelled');
    assert.equal((await waiting).clean, false);
    assert.equal((await f.close()).cleanup, 'unconfirmed');
    if (operation === 'cancel') assert.deepEqual(await ending, await f.close());
    assert.equal(f.commands.length, 1);
  });
}

test('C: close reports an unconfirmed release without retrying it', async () => {
  const f = client();
  const { generation } = await f.request('take');
  f.commands[0].onReady('12.345');
  const closing = f.close();
  const repeated = f.close();
  f.commands[1].finish({ rc: 0, confirmed: false });
  const outcome = await closing;
  assert.equal(outcome.rc, 75);
  assert.equal(outcome.clean, false);
  assert.equal(outcome.cleanup, 'unconfirmed');
  assert.deepEqual(await repeated, outcome);
  assert.equal((await f.request('reset', generation)).rc, 77);
  assert.deepEqual(f.commands.map(c => c.operation), ['take', 'release']);
});

for (const [{ rc }, phase] of [[{ rc: 137 }, 'lost'], [{ rc: 0 }, 'revoked']]) {
  test(`D/F1: ${phase} settles an in-flight reset without reporting clean`, async () => {
    const f = client();
    const { generation } = await f.request('take');
    f.commands[0].onReady('12.345');
    const resetting = f.request('reset', generation);
    f.commands[0].finish({ rc });
    f.commands[1].finish({ rc: 0 });
    const result = await resetting;
    assert.equal(result.phase, phase);
    assert.equal(result.rc, rc || 77);
    assert.equal(result.clean, false);
    assert.equal(result.cleanup, 'unconfirmed');
    assert.equal((await f.request('reset', generation)).rc, 77);
    assert.equal((await f.request('release', generation)).rc, 0);
    assert.deepEqual(f.commands.map(c => c.operation), ['take', 'reset']);
  });
}

function runRegistration(body, variant) {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'stand-registration-'));
  const stand = fs.readFileSync(require.resolve('../scripts/stand.sh'), 'utf8');
  const helpers = stand.slice(stand.indexOf('# Is the ticket free'), stand.indexOf('st_status()'));
  try {
    return require('node:child_process').spawnSync('/bin/zsh', ['-fc', `
setopt extendedglob
zmodload zsh/system
source "$1"
_st_load_registration || exit 81
SLOTS_DIR=$2 WHO=$2/stand.lock.who REL=$2/stand.release LOCK=$2/stand.lock OP_LOCK=$2/stand.operation.lock
${helpers}
${body}
`, 'registration', require.resolve('../scripts/stand-registration.zsh'), dir, variant],
    { encoding: 'utf8', timeout: 5000 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
for (const variant of ['complete', 'embedded LF', 'missing LF', 'NUL', 'live PID', 'hard link', 'symlink', 'conflict']) {
  test(`C26/C28e: legacy WHO.tmp recovery validates ${variant}`, () => {
    const result = runRegistration(`
: > "$SLOTS_DIR/admit.lock"
zsystem flock -f afd "$SLOTS_DIR/admit.lock"
zsh -fc 'exit 0' & writer=$!
wait "$writer" || exit 80
node -e 'try { process.kill(Number(process.argv[1]), 0); process.exitCode = 1 }
catch (error) { if (error.code !== "ESRCH") process.exitCode = 1 }' "$writer" || exit 81
record="stand $writer 2.000 1.000 /fixture"
case $3 in
  'embedded LF') record+=$'\\nworktree' ;;
  'live PID') record="stand $$ 2.000 1.000 /fixture" ;;
  NUL) record+=$'\\0' ;;
esac
[[ $3 == 'missing LF' ]] || record+=$'\\n'
printf %s "$record" > "$WHO.tmp"
case $3 in
  'hard link') ln "$WHO.tmp" "$SLOTS_DIR/copy" ;;
  symlink)
    mv "$WHO.tmp" "$SLOTS_DIR/copy"
    ln -s "$SLOTS_DIR/copy" "$WHO.tmp" ;;
  conflict) print -r -- "stand $$ 2.000 1.000 /holder" > "$WHO" ;;
esac
_st_reap
print "reap $?"
if [[ -f $WHO.tmp ]]; then
  printf %s "$record" | cmp -s - "$WHO.tmp" || exit 82
  print preserved
fi
`, variant);
    assert.equal(result.status, 0, result.stderr);
    const recoverable = variant === 'complete' || variant === 'embedded LF';
    assert.equal(result.stdout, recoverable ? 'reap 1\n' : 'reap 73\npreserved\n');
  });
}

for (const variant of ['normal', 'unlink failure', 'PID reused after absence check']) {
  test(`I: free release retires the dead WHO.tmp writer ticket (${variant})`, () => {
    const result = runRegistration(`
unsetopt bgnice
mkdir "$SLOTS_DIR/queue"
touch "$SLOTS_DIR/admit.lock" "$LOCK" "$OP_LOCK"
zsh -fc 'exit 0' & writer=$!
wait "$writer" || exit 80
ticket=$SLOTS_DIR/queue/0000000001
print -r -- "stand $writer 2.000 1.000 /fixture" > "$WHO.tmp"
print -r -- "stand $writer MonDec810:00:002026 single /fixture" > "$ticket"
print -r -- "stand $$ MonDec810:00:012026 single /next" > "$SLOTS_DIR/queue/0000000002"
print -r -- "medium $writer MonDec810:00:002026 single" > "$SLOTS_DIR/queue/0000000003"
_st_cmd() { print -u2 "unexpected project command: $*"; exit 81; }
if [[ $3 == 'unlink failure' ]]; then
  functions[_st_saved_unlink]=$functions[_st_unlink_registration]
  (
    _st_unlink_registration() {
      [[ $1 != "$ticket" ]] && _st_saved_unlink "$1"
    }
    st_operation /fixture 0 release
  )
  [[ $? == 73 ]] || { print -u2 'release succeeded without removing the ticket'; exit 86; }
  [[ -f $WHO.tmp && -f $ticket ]] || exit 87
fi
if [[ $3 == 'PID reused after absence check' ]]; then
  successor=$SLOTS_DIR/queue/0000000004
  successor_record="stand $writer MonDec810:00:022026 single /successor"
  functions[_st_saved_pid_absent]=$functions[_st_pid_absent]
  # Queue publication can run outside admission. Model PID reuse at that boundary.
  _st_pid_absent() {
    _st_saved_pid_absent "$1" || return 1
    print -r -- "$successor_record" > "$successor"
  }
fi
st_operation /fixture 0 release || exit $?
[[ ! -e $WHO.tmp ]] || { print -u2 'staged WHO still exists'; exit 82; }
[[ ! -e $ticket ]] || { print -u2 'dead writer ticket still exists'; exit 83; }
[[ $(<$SLOTS_DIR/queue/0000000002) == "stand $$ MonDec810:00:012026 single /next" ]] || exit 84
[[ $(<$SLOTS_DIR/queue/0000000003) == "medium $writer MonDec810:00:002026 single" ]] || exit 85
if [[ $3 == 'PID reused after absence check' ]]; then
  [[ -f $successor && $(<$successor) == "$successor_record" ]] ||
    { print -u2 'new ticket with a reused PID was removed'; exit 88; }
fi
`, variant);
    assert.equal(result.status, 0, result.stderr);
  });
}


test('F: retired managed/effect state and an unconfirmed release are preserved', () => {
  const result = runRegistration(`
print "stand 1 2.000 1.000 /fixture" > "$WHO"
for old in "$SLOTS_DIR/stand.managed" "$SLOTS_DIR/stand.effect" "$SLOTS_DIR/stand.force.other"; do
  print preserved > "$old"
  _st_reap
  [[ $? == 73 && -f $WHO && $(<$old) == preserved ]] || exit 81
  rm -- "$old"
done
print ambiguous > "$REL"
_st_reap
[[ $? == 75 && -f $WHO && $(<$REL) == ambiguous ]] || exit 82
`, '');
  assert.equal(result.status, 0, result.stderr);
});

for (const module of ['zsh/files', 'zsh/stat']) {
  test(`I: missing ${module} refuses registration before slot setup`, () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const stand = require.resolve('../scripts/stand.sh');
    const fixture = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'stand-modules-'));
    try {
      const result = require('node:child_process').spawnSync('/bin/zsh', ['-fc', `
zmodload() {
  [[ " $* " == *" ${module} "* ]] && return 1
  builtin zmodload "$@"
}
${fs.readFileSync(stand, 'utf8')}`, stand, 'take'], {
        cwd: fixture, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: fixture, SLOTS_DIR: fixture },
        timeout: 5000,
      });
      assert.equal(result.status, 73, result.stderr);
      assert.deepEqual(fs.readdirSync(fixture), []);
    } finally {
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  });
}

test('A1: a successful take exit without private readiness does not give ownership', async () => {
  const f = client();
  const { generation } = await f.request('take');
  f.commands[0].finish({ rc: 0, output: 'stand test: this worktree already holds the ticket' });
  assert.equal((await f.request('wait', generation)).phase, 'lost');
  assert.equal((await f.request('wait', generation)).clean, false);
  assert.equal((await f.request('reset', generation)).rc, 77);
  assert.equal(f.commands.length, 1);
});

test('I: published registration preserves whitespace and existing integer timestamps', () => {
  const result = runRegistration(`
worktree=$'/fixture   path\nchild\n'
print -r -- "stand 25 2.000 1 $worktree" > "$WHO"
_st_who || exit 81
[[ $W_PID == 25 && $W_TACQ == 2.000 && $W_TREQ == 1 && $W_WT == "$worktree" ]] || exit 82
`, '');
  assert.equal(result.status, 0, result.stderr);
});

test('R2b: delayed queue snapshot cannot reverse issuing before ready', async () => {
  const f = client();
  await f.request('take');
  const queue = 'owner 102\nqueue 101 2 0000000003\n';
  const initial = f.request('status');
  f.commands[1].finish({ rc: 0, output: queue });
  assert.equal((await initial).ticket, '0000000003');
  const delayed = f.request('status');
  const current = f.request('status');
  f.commands[3].finish({ rc: 0, output: 'owner 101\nqueue 101 1 0000000001\nqueue 102 2 0000000002\n' });
  assert.equal((await current).phase, 'issuing');
  f.commands[2].finish({ rc: 0, output: queue });
  const next = f.request('status');
  f.commands[4].finish({ rc: 0, output: queue });
  for (const result of [await current, await delayed, await next]) {
    assert.equal(result.phase, 'issuing');
    assert.equal(result.position, undefined);
    assert.equal(result.ticket, undefined);
    assert.equal(result.clean, false);
  }
  f.commands[0].finish({ rc: 143 });
});

test('R2: status selects its own PID and preserves the padded ticket from numeric rows', async () => {
  const f = client();
  await f.request('take');
  const status = f.request('status');
  f.commands[1].finish({ rc: 0, output: 'owner 100\nqueue 1010 1 0000000001\nqueue 101 2 0000000005\n' });
  const result = await status;
  assert.equal(result.phase, 'waiting');
  assert.equal(result.position, 2);
  assert.equal(result.ticket, '0000000005');
  f.commands[0].finish({ rc: 143 });
});

test('R3: slot-group refuses the retired gated command', () => {
  const result = require('node:child_process').spawnSync('perl', [
    require.resolve('../scripts/slot-group.pl'), 'gated', 'true',
  ], { input: '', encoding: 'utf8' });
  assert.equal(result.status, 64, result.stderr);
  assert.match(result.stderr, /usage: slot-group\.pl lead\|run\|alive\|pgrp\|stop /);
});
