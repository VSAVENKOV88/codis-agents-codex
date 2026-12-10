'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { constants: { signals } } = require('node:os');
const codisProject = require('./stand-codis');
const { fill, loadStand, q } = require('./stand');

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

function storeContext({ root, python, origin, stateHome, project }) {
  return { root, python, origin, overlay: path.join(stateHome, project, 'task-compose.yml') };
}

function contextFor(options, prepared, codis) {
  const { taskPath, taskDir, taskKey, callId } = options;
  const taskRoot = fs.realpathSync.native(taskDir);
  if (!fs.statSync(taskRoot).isDirectory() || typeof taskPath !== 'string' || !taskPath.trim())
    throw new Error('Invalid task declaration');
  // The trusted task directory anchors relative declarations. The worker checks every input component.
  const input = path.isAbsolute(taskPath) ? taskPath : taskRoot + '/' + taskPath;
  const task = createHash('sha256').update(taskKey + '\0' + taskRoot).digest('hex');
  return { ...storeContext(codis), input, task, call: callId, roots: [taskRoot, prepared.worktree] };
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
  if (!context.python) return { reason: 'stand-task-storage' };
  const parameters = args(operation, context);
  if (operation === 'resetting' && details) parameters.push('-');
  const result = spawnSync(context.python, parameters, {
    encoding: 'utf8', input: details ? JSON.stringify(details) : undefined,
  });
  try {
    const reply = JSON.parse(result.stdout);
    return result.status === 0 ? reply : { reason: reply.reason || 'stand-task-storage' };
  } catch {
    return { reason: 'stand-task-storage' };
  }
}

function existingStore(root) {
  try {
    return fs.lstatSync(root);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function ordinaryAdapter({ config, stand, error } = loadStand()) {
  if (error) throw new Error(error);
  if (!stand.codis) return null;
  const root = codisProject.resourceRoot(stand);
  if (!existingStore(root)) return null;
  return { ...stand.codis, root, project: stand.project, cwd: stand.cwd || config.repoDir,
    python: findPython(process.env) };
}

function literalWords(word) {
  const forms = [q(word)];
  if (/^[A-Za-z0-9_./-]+$/.test(word)) forms.push(word);
  if (!/["$\\`!\x00-\x1f]/.test(word)) forms.push('"' + word + '"');
  return forms;
}

function isDirectReset(command, codis) {
  const script = codis.script;
  const relative = path.relative(codis.cwd, script);
  const scripts = [script, relative, './' + relative].flatMap(literalWords);
  const nodes = ['node', ...literalWords(process.execPath)];
  const projects = literalWords(codis.project);
  // Match a literal invocation before bypassing the shell. A compound template
  // can change the target or mask the project's exit code.
  return nodes.some(node => scripts.some(file => projects.some(project =>
    command === `${node} ${file} reset --project ${project}`)));
}

function ordinaryReset() {
  const loaded = loadStand();
  const codis = ordinaryAdapter(loaded);
  const { config, stand } = loaded;
  const cwd = stand.cwd || config.repoDir;
  const command = fill(stand.reset, config);
  const shellReset = () => spawnSync('/bin/zsh', ['-c', command], { cwd, stdio: 'inherit' });
  if (!codis) return exitStatus(shellReset());

  const context = storeContext(codis);
  const before = runTask('resetting', context, codisProject.releaseProof(codis));
  if (before.reason) return 77;

  let result;
  if (isDirectReset(command.trim(), codis)) {
    // The configuration is trusted by the ordinary CLI. The channel separately
    // checks the adapter paths against the role's writable roots.
    const adapter = codisProject.bindCodis(config, () => true);
    if (!adapter) return 77;
    const origin = codisProject.engineOrigin(adapter);
    if (!origin) return 77;
    result = codisProject.cli(adapter, ['reset'], [], process.env, 'inherit');
    if (result.status === 0) context.origin = origin;
  } else {
    result = shellReset();
  }
  const rc = exitStatus(result);
  if (rc) return rc;

  const proof = codisProject.releaseProof(codis);
  const reply = runTask('reset', context, proof && { ...proof, before: before.result ?? {} });
  if (reply.result?.remaining)
    console.error('stand: cleanup unconfirmed for ' + reply.result.remaining + ' retained task set(s)');
  return reply.reason ? 77 : 0;
}

function exitStatus(result) {
  return result.status ?? (result.signal ? 128 + signals[result.signal] : 78);
}

function checkPlainDeploy(codis, { direct = false } = {}) {
  if (!existingStore(codis.root)) return true;
  return !runTask('plain-deploy', { ...storeContext(codis), direct }).reason;
}

function ordinaryEffect(codis, command, argv) {
  const env = codis ? {
    ...codisProject.dockerEnvironment(codis, process.env), STAND_HOME: codis.stateHome, STAND_DOCKER: codis.docker,
  } : process.env;
  const params = ['zsh', '-c', command, ...argv];
  if (typeof process.execve === 'function') process.execve('/bin/zsh', params, env);
  return exitStatus(spawnSync('/bin/zsh', params.slice(1), { env, stdio: 'inherit' }));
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
      if (operation === 'ordinary-reset') process.exit(ordinaryReset());
      if (operation === 'ordinary-check' || operation === 'ordinary-effect') {
        const codis = ordinaryAdapter();
        if (codis) {
          codis.dockerSocket = codisProject.socketPath(codis);
          codis.origin = codisProject.engineOrigin(codis);
          if (!checkPlainDeploy(codis, { direct: true })) process.exit(77);
        }
        process.exit(operation === 'ordinary-effect' ? ordinaryEffect(codis, input, process.argv.slice(4)) : 0);
      }

      const { task, codis, admission } = JSON.parse(fs.readFileSync(input, 'utf8'));
      if (operation === 'issue') {
        if (!task) process.exit(0);
        if (require('./stand').selectStand(admission).decision !== 'shared-stand') process.exit(77);
      }
      if (!task && (!codis || !existingStore(codis.root))) process.exit(0);
      let proof;
      if (operation === 'reset') {
        proof = codisProject.releaseProof(codis);
        if (!codisProject.sameOrigin(codis.origin, proof?.origin)) proof = null;
      }
      const reply = runTask(operation, task || storeContext(codis), proof);
      if (reply.reason) process.exit(77);
      if (operation === 'reset' && reply.result?.remaining) {
        console.error('stand: cleanup unconfirmed for ' + reply.result.remaining + ' retained task set(s)');
        // The channel reports uncertainty for sources on the engine it reset.
        if (reply.result.uncertain) process.exit(75);
      }
    } catch { process.exitCode = 77; }
  }
}

module.exports = { contextFor, findPython, prepareTask, runTask, checkPlainDeploy };
