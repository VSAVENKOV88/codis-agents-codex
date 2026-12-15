'use strict';

// Keep real admission, IPC and registration while bounding the fixture to local processes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const child = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const { key, ledger, fault, native, adminArgs, originalStart, pair } = JSON.parse(process.env.CODIS_REISSUE_FIXTURE);
const realSpawn = child.spawn;
const realSpawnSync = child.spawnSync;

if (process.argv[2] === 'run' && process.send) {
  if (fault === 'cleanup') {
    const unlink = fs.unlinkSync;
    fs.unlinkSync = file => {
      if (pair.includes(file) && fs.existsSync(file)) {
        const saved = JSON.parse(fs.readFileSync(path.join(process.argv[3], 'start-reply.json')));
        assert.equal(saved.tasks[key], 'held');
        fs.writeFileSync(path.join(process.argv[3], 'fixture-cleanup'), saved.runId);
        throw ioError('Injected cleanup failure');
      }
      return unlink(file);
    };
  }
  const send = process.send.bind(process);
  process.send = (message, ...args) => {
    const usesReceipt = () => {
      const request = JSON.parse(fs.readFileSync(path.join(process.argv[3], 'request.json'), 'utf8'));
      return request.args.tasks.some(task => task.key === key && task.restartReceipt === true);
    };
    if (message?.type === 'ready' && message.tasks?.[key] === 'held' && (pair || usesReceipt())) {
      const file = path.join(process.argv[3], 'tasks', key + '.json');
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).state, 'running');
      if (pair) {
        assert.deepEqual(pair.filter(file => fs.existsSync(file)), [], 'receipt still present at ready');
        fs.writeFileSync(path.join(process.argv[3], 'fixture-ready'), message.runId);
      } else assert.deepEqual(fs.readdirSync(path.dirname(ledger)).filter(name => name.startsWith('restart-')), [],
        'private receipt must be gone before ready');
    }
    return send(message, ...args);
  };
}

const roots = require(path.join(root, 'scripts', 'role-roots'));
const roleRoots = roots.roleRoots;
if (!native) roots.roleRoots = input => {
  const result = roleRoots(input);
  return { ...result, reach: result.check };
};
child.spawnSync = function (bin, argv, options) {
  if (!native && bin === 'ps' && argv[0] === '-o' && argv[1] === 'lstart=')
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
if (['confirmed-file', 'confirmed-dir', 'confirmed-killed', 'marker-paused', 'marker-killed',
  'marker-file', 'marker-dir'].includes(fault)) {
  const open = fs.openSync, close = fs.closeSync, sync = fs.fsyncSync;
  const files = new Map();
  let phase, runDir;
  fs.openSync = (file, ...args) => {
    const fd = open(file, ...args);
    files.set(fd, file);
    return fd;
  };
  fs.closeSync = fd => {
    files.delete(fd);
    return close(fd);
  };
  fs.fsyncSync = fd => {
    const file = files.get(fd);
    const target = typeof file === 'string' && path.basename(file);
    if (target === 'handoff.restart.confirmed-' + key + '.json') phase = 'confirmed';
    else if (target === 'handoff.restart.validated-' + key + '.json') phase = 'marker';
    else if (file !== runDir) return sync(fd);
    const boundary = phase + (file === runDir ? '-dir' : '-file');
    if (file !== runDir) runDir = path.dirname(file);
    if (boundary === fault) {
      if (phase === 'confirmed') process.stderr.write('injected ' + fault + '\n');
      throw ioError('injected ' + fault);
    }
    if (boundary === 'confirmed-dir' && fault === 'confirmed-killed') {
      process.stderr.write('injected confirmed-killed\n');
      process.kill(process.pid, 'SIGKILL');
    }
    if (boundary === 'marker-dir' && ['marker-paused', 'marker-killed'].includes(fault)) {
      const before = fs.readFileSync(ledger);
      const competing = realSpawnSync(process.execPath, adminArgs, { encoding: 'utf8', timeout: 5000 });
      assert.ifError(competing.error);
      assert.equal(competing.status, 1, 'reader must refuse while the writer holds admission');
      assert.match(competing.stderr, /cannot acquire .*\.lock/);
      assert.deepEqual(fs.readFileSync(ledger), before);
      assert.deepEqual(fs.readdirSync(path.dirname(ledger)).filter(name => name.startsWith('restart-')), []);
      process.stderr.write('injected ' + fault + '\n');
      if (fault === 'marker-killed') process.kill(process.pid, 'SIGKILL');
      throw ioError(fault);
    }
    return sync(fd);
  };
}
if (process.argv[2] === 'run' && ['absent', 'visible', 'unknown', 'reserved-first', 'registration-killed'].includes(fault)) {
  const registration = path.join(process.argv[3], 'tasks', key + '.json');
  const rename = fs.renameSync;
  const stat = fs.lstatSync;
  let failed = false;
  fs.renameSync = (from, to) => {
    if (to === registration) {
      if (fault === 'reserved-first') {
        const probe = realSpawnSync(process.execPath, adminArgs, { encoding: 'utf8', timeout: 5000 });
        assert.ifError(probe.error);
        assert.equal(probe.status, 0, probe.stderr);
        assert.equal(JSON.parse(probe.stdout).state, 'busy');
        fs.writeFileSync(path.join(process.argv[3], 'fixture-reserved-first.json'), probe.stdout);
        return rename(from, to);
      }
      if (fault === 'registration-killed') process.kill(process.pid, 'SIGKILL');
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
if (process.argv[2] === 'revoke-restart') {
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (fault === 'revoke-write' && to === ledger) throw ioError('Injected revocation write failure');
    return rename(from, to);
  };
  const unlink = fs.unlinkSync;
  fs.unlinkSync = file => {
    if (fault === 'revoke-cleanup' && path.dirname(file) === path.dirname(ledger) &&
        /^restart-.*\.json$/.test(path.basename(file))) throw ioError('Injected revocation cleanup failure');
    return unlink(file);
  };
}
if (process.argv[2] === 'reissue-restart') {
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (fault === 'before-rename' && path.basename(to).startsWith('restart-')) process.kill(process.pid, 'SIGKILL');
    if (fault === 'receipt' && path.basename(to).startsWith('restart-')) throw ioError('Injected receipt write failure');
    if (fault === 'activate' && to === ledger) throw ioError('Injected activation write failure');
    if (fault === 'locked' && to === ledger) process.kill(process.pid, 'SIGKILL');
    return rename(from, to);
  };
  if (fault === 'rotation-first') {
    const log = console.log;
    console.log = value => {
      // Start the competing launcher after the digest is durable and before delivery of the administrative reply.
      const start = realSpawnSync(process.execPath, originalStart, {
        encoding: 'utf8', timeout: 7000,
        env: { ...process.env, CODIS_REISSUE_FIXTURE: JSON.stringify({ key, ledger, native }) },
      });
      assert.ifError(start.error);
      assert.equal(start.status, 0, start.stderr);
      const reply = JSON.parse(start.stdout);
      assert.match(reply.tasks[key], /restart confirmation mismatch/);
      log(value);
    };
  }
}
