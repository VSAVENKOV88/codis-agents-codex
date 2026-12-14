'use strict';

// Keep real admission, IPC and registration while bounding the fixture to local processes.
const fs = require('node:fs');
const path = require('node:path');
const child = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const { key, fault } = JSON.parse(process.env.CODIS_REISSUE_FIXTURE);
const realSpawn = child.spawn;
const realSpawnSync = child.spawnSync;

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
  return conductor;
};

if (process.argv[2] === 'run' && fault === 'absent') {
  const registration = path.join(process.argv[3], 'tasks', key + '.json');
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === registration) throw Object.assign(Error('Injected before registration rename'), { code: 'EIO' });
    return rename(from, to);
  };
}
