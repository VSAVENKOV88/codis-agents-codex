'use strict';
// guards:needs process-list — independently checks the stand channel's process groups.
require('./lib');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { createLaunches } = require('../scripts/stand-channel-service');

const exists = pid => {
  const status = execFileSync('/bin/sh', ['-c', 'ps -o stat= -p "$1" || true', 'ps', String(pid)], { encoding: 'utf8' });
  return Boolean(status.trim()) && !status.trim().startsWith('Z');
};
async function until(check) {
  for (let i = 0; i < 50; i++, await delay(20)) if (check()) return;
  assert.fail('process did not reach the barrier');
}

test('CH17/25/26 G2 signal the live command group before the holder, synchronously', async t => {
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
  assert.equal(exists(command.pid), false);
  const stopping = launches.stop();
  assert.deepEqual(signals, [-command.pid, -holder.pid]);
  assert.throws(() => launches.spawn(process.execPath, ['-e', descendant], {}, 'status'));
  assert.equal(launches.stop(), stopping);
  const [clean] = await Promise.all([stopping, holderClosed, commandClosed]);
  assert.equal(clean, true);
  await until(() => !exists(nested) && !exists(holder.pid));
  assert.equal(exists(neighbour.pid), true);
});
