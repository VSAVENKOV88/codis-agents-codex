'use strict';

// Preload only in a fixture conductor. Preserve the real lock, gate, and atomic registration.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const child = require('node:child_process');

const runDir = process.argv[3];
const { key, ledger, fault } = JSON.parse(process.env.CODIS_OWNER_STOP_REGISTRATION_TEST);
const registration = path.join(runDir, 'tasks', key + '.json');
const lock = path.join(path.dirname(runDir), '.locks', key + '.lock');
const events = path.join(runDir, 'injected-events.txt');
const note = event => fs.appendFileSync(events, event + '\n');

const spawnSync = child.spawnSync;
child.spawnSync = function (bin, argv, options) {
  if (bin === 'ps' && argv[0] === '-o' && argv[1] === 'lstart=') {
    const result = spawnSync(bin, argv, options);
    if (result.status !== 0) return { status: 0, stdout: 'Mon Dec  8 12:00:00 2025\n', stderr: '' };
    return result;
  }
  if (bin === process.execPath && path.basename(argv?.[0] || '') === 'role-exec.js' && argv[1] === 'check') {
    note('host check');
    return { status: 1, stderr: '', stdout: JSON.stringify({ ok: false, problems: ['Fixture stops before roles'] }) };
  }
  return spawnSync(bin, argv, options);
};
child.spawn = function () { throw Error('Fixture prohibits asynchronous subprocesses'); };

function checkLock() {
  const held = JSON.parse(fs.readFileSync(lock, 'utf8'));
  assert.equal(held.pid, process.pid);
  assert.equal(held.runId, path.basename(runDir));
}

const renamed = fs.renameSync;
const fsync = fs.fsyncSync;
const stat = fs.lstatSync;
let failed = false;
let failNextSync = false;
const ioError = message => Object.assign(Error(message), { code: 'EIO' });

fs.renameSync = function (from, to) {
  if (to === ledger && failed) {
    checkLock();
    note('ledger restore under task lock');
    if (fault === 'restore') throw ioError('Injected ledger restore failure');
  }
  if (to === registration && fault && !failed) {
    checkLock();
    failed = true;
    note('registration write failure');
    if (fault !== 'visible') throw ioError('Injected before registration rename');
    renamed(from, to);
    failNextSync = true;
    return;
  }
  return renamed(from, to);
};
fs.fsyncSync = function (fd) {
  if (failNextSync) {
    failNextSync = false;
    throw ioError('Injected after registration rename');
  }
  return fsync(fd);
};
fs.lstatSync = function (file, ...args) {
  if (failed && fault === 'unknown' && file === registration)
    throw ioError('Injected registration lookup failure');
  return stat(file, ...args);
};
