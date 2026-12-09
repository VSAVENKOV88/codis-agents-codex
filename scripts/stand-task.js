'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const helper = path.join(__dirname, 'stand-task.py');
const args = (operation, context) => ['-I', helper, operation, JSON.stringify(context)];

function findPython(env, trustedPath = () => true) {
  for (const dir of (env.PATH || '').split(path.delimiter).filter(Boolean)) {
    try {
      const file = fs.realpathSync.native(path.join(dir, 'python3'));
      fs.accessSync(file, fs.constants.X_OK);
      if (trustedPath(file) && fs.statSync(file).isFile()) return file;
    } catch { /* Continue with the next trusted PATH entry. */ }
  }
  return null;
}

function contextFor(options, prepared, { root, python }) {
  const { taskPath, taskDir, taskKey, callId } = options;
  const taskRoot = fs.realpathSync.native(taskDir);
  if (!fs.statSync(taskRoot).isDirectory() || typeof taskPath !== 'string' || !taskPath.trim())
    throw new Error('Invalid task declaration');
  // The trusted task directory anchors relative declarations. The worker checks every input component.
  const input = path.isAbsolute(taskPath) ? taskPath : taskRoot + '/' + taskPath;
  const task = createHash('sha256').update(taskKey + '\0' + taskRoot).digest('hex');
  return { root, python, input, task, call: callId, roots: [taskRoot, prepared.worktree] };
}

function prepareTask(launches, context, env) {
  const child = launches.spawn(process.execPath, [__filename, 'lease', JSON.stringify(context)], {
    env, stdio: ['pipe', 'pipe', 'ignore'],
  }, 'task-snapshot');
  const done = new Promise(resolve => child.once('close', rc => resolve(rc === 0)));
  const ready = new Promise(resolve => {
    let line = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      line += chunk;
      const end = line.indexOf('\n');
      if (end < 0) return;
      try { resolve(JSON.parse(line.slice(0, end))); } catch { resolve({ reason: 'stand-task-storage' }); }
    });
    done.then(() => resolve({ reason: 'stand-task-storage' }));
  });
  return { ready, close: () => { child.stdin.end(); return done; } };
}

function runTask(operation, context, details) {
  const parameters = args(operation, context);
  if (details) parameters.push(JSON.stringify(details));
  const result = spawnSync(context.python, parameters, { encoding: 'utf8' });
  try {
    const reply = JSON.parse(result.stdout);
    return result.status === 0 ? reply : { reason: reply.reason || 'stand-task-storage' };
  } catch {
    return { reason: 'stand-task-storage' };
  }
}

function cliResetContext() {
  const { stand, error } = require('./stand').loadStand();
  if (error) throw new Error(error);
  if (!stand.codis) return null;
  const root = require('./stand-codis').resourceRoot(stand);
  try {
    if (!fs.lstatSync(root).isDirectory() || fs.realpathSync.native(root) !== root)
      throw new Error('Invalid stand task store');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  // The direct CLI loads the pinned project config and uses the caller's executable search path.
  return { root, python: findPython(process.env) };
}

if (require.main === module) {
  const [operation, input] = process.argv.slice(2);
  if (operation === 'lease') {
    const context = JSON.parse(input);
    const parameters = args(operation, context);
    // Replace the wrapper so its registered process also owns the live lease.
    if (typeof process.execve === 'function')
      process.execve(context.python, [context.python, ...parameters], process.env);
    const result = spawnSync(context.python, parameters, { stdio: 'inherit' });
    process.exitCode = result.status ?? 78;
  } else {
    try {
      if (input === '' && (operation === 'resetting' || operation === 'reset')) {
        const context = cliResetContext();
        process.exit(context && runTask(operation, context).reason ? 77 : 0);
      }
      const { task, codis, admission } = JSON.parse(fs.readFileSync(input, 'utf8'));
      if (operation === 'issue' && !task) process.exit(0);
      if (operation === 'issue') {
        if (task && require('./stand').selectStand(admission).decision !== 'shared-stand') process.exit(77);
      }
      if (!task && !fs.existsSync(codis.root)) process.exit(0);
      const result = runTask(operation, task || { root: codis.root, python: codis.python });
      process.exitCode = result.reason ? 77 : 0;
    } catch { process.exitCode = 78; }
  }
}

module.exports = { contextFor, findPython, prepareTask, runTask };
