'use strict';

// Keep real admission, IPC and registration while bounding the fixture to local processes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const child = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const { key, ledger, fault } = JSON.parse(process.env.CODIS_REISSUE_FIXTURE);
const realSpawn = child.spawn;
const realSpawnSync = child.spawnSync;

if (process.argv[2] === 'run' && process.send) {
  const send = process.send.bind(process);
  process.send = (message, ...args) => {
    if (message?.type === 'ready' && message.tasks?.[key] === 'held') {
      const file = path.join(process.argv[3], 'tasks', key + '.json');
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).state, 'running');
      assert.deepEqual(fs.readdirSync(path.dirname(ledger)).filter(name => name.startsWith('restart-')), [],
        'private receipt must be gone before ready');
    }
    return send(message, ...args);
  };
}

const roots = require(path.join(root, 'scripts', 'role-roots'));
const roleRoots = roots.roleRoots;
roots.roleRoots = input => {
  const result = roleRoots(input);
  return { ...result, reach: result.check };
};
child.spawnSync = function (bin, argv, options) {
  if (bin === 'ps' && argv[0] === '-o' && argv[1] === 'lstart=')
    return { status: 0, stdout: 'Mon Dec  8 12:00:00 2025\n', stderr: '' };
  if (bin === process.execPath && path.basename(argv?.[0] || '') === 'role-exec.js' && argv[1] === 'check')
    return { status: 1, stderr: '', stdout: JSON.stringify({ ok: false, problems: ['Fixture stops before roles'] }) };
  return realSpawnSync(bin, argv, options);
};
child.spawn = function (bin, argv, options) {
  if (bin !== process.execPath || path.basename(argv?.[0] || '') !== 'chain-run.js' || argv[1] !== 'run')
    throw Error('Fixture prohibits other asynchronous subprocesses');
  const conductor = realSpawn(bin, ['--require', __filename, ...argv], options);
  // Keep the launcher alive until the conductor finishes so fixture removal cannot race it.
  conductor.unref = () => {};
  if (fault === 'disconnect') conductor.disconnect();
  if (['binding', 'binding-key', 'binding-source'].includes(fault)) {
    const send = conductor.send.bind(conductor);
    conductor.send = (message, callback) => {
      if (fault === 'binding') return send({ ...message, runId: 'other-run' }, callback);
      const field = fault === 'binding-key' ? 'key' : 'source';
      const entries = [{ ...message.entries[0], [field]: 'other' }, ...message.entries.slice(1)];
      return send({ ...message, entries }, callback);
    };
  }
  return conductor;
};

const ioError = message => Object.assign(Error(message), { code: 'EIO' });
if (process.argv[2] === 'run' && ['absent', 'visible', 'unknown'].includes(fault)) {
  const registration = path.join(process.argv[3], 'tasks', key + '.json');
  const rename = fs.renameSync;
  const stat = fs.lstatSync;
  let failed = false;
  fs.renameSync = (from, to) => {
    if (to === registration) {
      failed = true;
      if (fault === 'visible') {
        rename(from, to);
        throw ioError('Injected after registration rename');
      }
      throw ioError('Injected before registration rename');
    }
    return rename(from, to);
  };
  fs.lstatSync = (file, ...args) => {
    if (fault === 'unknown' && failed && file === registration) throw ioError('Injected registration lookup failure');
    return stat(file, ...args);
  };
}
if (process.argv[2] === 'reissue-restart') {
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (fault === 'receipt' && path.basename(to).startsWith('restart-')) throw ioError('Injected receipt write failure');
    if (fault === 'activate' && to === ledger) throw ioError('Injected activation write failure');
    if (fault === 'locked' && to === ledger) process.kill(process.pid, 'SIGKILL');
    return rename(from, to);
  };
}
