'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { Socket } = require('node:net');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { openCall } = require('./stand-ticket');
const { bindAdapter } = require('./stand-deploy');
const { bindCodis, readEngine, dockerEnvironment } = require('./stand-codis');
const { contextFor, findPython, prepareTask } = require('./stand-task');
const { selectStand } = require('./stand');
const config = require('./config');
const { realish, overlap, within } = require('./role-roots');
const {
  DEADLINE_MS, POLL_MS, entryPattern, isId, validRequest, signature, publicResult, readRequest,
} = require('./stand-channel-protocol');

function createLaunches({
  kill = process.kill.bind(process), now = () => performance.now(), sleep = delay, start = spawn,
} = {}) {
  const live = new Set();
  let stopped = false;
  let stopping;

  function groupLives(pid) {
    try { kill(-pid, 0); } catch (error) { return error.code !== 'ESRCH'; }
    return true;
  }

  function reap() {
    for (const resource of live) {
      if (!resource.groupGone && !groupLives(resource.child.pid)) resource.groupGone = true;
      if (resource.closed && resource.groupGone && !resource.draining) {
        if (!resource.onDrain) live.delete(resource);
        else {
          resource.draining = true;
          resource.onDrain().finally(() => live.delete(resource));
        }
      }
    }
    return live.size === 0;
  }

  return {
    spawn(file, args, options, operation) {
      if (stopped) throw new Error('Stand channel stopped');
      if (file !== process.execPath && file !== '/bin/zsh') throw new Error('Invalid stand process');
      const child = start(file, args, { ...options, detached: true });
      child.on('error', () => {});
      for (const stream of child.stdio) stream?.on('error', () => {});
      if (child.pid) {
        const resource = { child, operation, closed: false };
        live.add(resource);
        child.once('close', () => {
          resource.closed = true;
          reap();
        });
      }
      return child;
    },
    reap,
    onDrain(child, callback) {
      const resource = [...live].find(item => item.child === child);
      if (resource) resource.onDrain = callback;
      else callback();
    },
    interrupt(child) {
      reap();
      for (const resource of live) {
        if (resource.child !== child || resource.groupGone) continue;
        try { kill(-child.pid, resource.operation === 'deploy-slot' ? 'SIGTERM' : 'SIGKILL'); } catch { /* The group may have already exited. */ }
        return true;
      }
      return false;
    },
    stop() {
      if (stopped) return stopping;
      stopped = true;
      const deadline = now() + DEADLINE_MS;
      reap();
      // Stop commands first, so none can act on the ticket while its holder is being removed.
      for (const holder of [false, true]) {
        for (const { child, operation, groupGone } of live) {
          if (groupGone || (operation === 'take') !== holder) continue;
          // The slot waiter must run its existing queue and holder cleanup trap.
          try { kill(-child.pid, operation === 'deploy-slot' ? 'SIGTERM' : 'SIGKILL'); } catch { /* The drain check decides whether it exited. */ }
        }
      }
      for (const { child } of live) {
        for (const stream of child.stdio) stream?.destroy();
      }
      stopping = (async () => {
        while (!reap()) {
          const remaining = deadline - now();
          if (remaining <= 0) {
            for (const { child } of live) child.unref();
            return false;
          }
          await sleep(Math.min(POLL_MS, remaining));
        }
        return true;
      })();
      return stopping;
    },
  };
}

function checkAdmission(launches, options) {
  // selectStand uses synchronous Git and project probes. The service must still process stop and status.
  const child = launches.spawn(process.execPath, [__filename, '--admission'], {
    env: options.env, cwd: options.worktree, stdio: ['pipe', 'ignore', 'ignore'],
  }, 'admission');
  const result = new Promise(resolve => child.on('close', rc => resolve(rc === 0)));
  child.stdin.end(JSON.stringify(options));
  return result;
}

const closedResult = Object.freeze({ rc: 77, phase: 'closed' });
function refused(reason) {
  const result = { rc: 77, phase: 'denied', reason };
  return { ...result, close: async () => result };
}
const sha = value => typeof value === 'string' && /^[a-fA-F0-9]{40}$/.test(value);
const absolute = value => typeof value === 'string' && path.isAbsolute(value);

const decisionReasons = {
  skip: /^(docker-not-needed)$/,
  'shared-stand': /^(image-fresh)$/,
  'own-stack-required': /^(no-shared-stand|task-image-changed)$/,
  unavailable: /^(invalid-launch-config|invalid-worktree|invalid-task-base|invalid-task-head|head-read-failed|head-changed|base-not-ancestor|ancestry-check-failed|stack-not-declared|task-diff-failed|image-stale|imageBase not configured|no image files configured|status exit (unavailable|[0-9]{1,3})|imageBase exit (unavailable|[0-9]{1,3})|imageBase must return one full commit SHA|imageBase commit unavailable|cannot compare image trees)$/,
};

function channelContext(options) {
  const { runId, taskId, callId, writableRoots } = options;
  if (![runId, taskId, callId].every(isId) ||
      ![options.worktree, options.configPath, options.channelRoot].every(absolute) ||
      !Array.isArray(writableRoots) || !writableRoots.every(absolute)) return { reason: 'invalid-context' };
  const worktree = fs.realpathSync.native(options.worktree);
  const configPath = fs.realpathSync.native(options.configPath);
  const channelRoot = fs.realpathSync.native(options.channelRoot);
  const callRoot = path.join(channelRoot, 'stand-' + runId + '.' + taskId + '.' + callId);
  const roots = [worktree, ...writableRoots.map(realish)];
  const trustedPath = file => absolute(file) && !roots.some(root => overlap(realish(file), root));
  if (![configPath, callRoot].every(trustedPath)) return { reason: 'role-writable-path' };
  const source = fs.statSync(configPath);
  if (!fs.statSync(worktree).isDirectory() || !source.isFile() || source.nlink !== 1)
    return { reason: 'invalid-launch-path' };

  const env = Object.fromEntries(Object.entries(options.env || {}).filter(([key, value]) =>
    typeof value === 'string' && /^(PATH|HOME|TMPDIR|LANG|LC_[A-Z_]+|XDG_CONFIG_HOME|CODIS_AGENTS_MACHINE)$/.test(key)));
  // Probes and ticket operations use trusted executables and machine settings.
  const envPaths = [env.HOME, env.XDG_CONFIG_HOME, env.CODIS_AGENTS_MACHINE].filter(value => value !== undefined);
  if (env.PATH !== undefined) envPaths.push(...env.PATH.split(path.delimiter));
  if (!envPaths.every(file => absolute(file) && !roots.some(root => within(realish(file), root))))
    return { reason: 'invalid-launch-environment' };
  return { worktree, configPath, callRoot, env, trustedPath };
}

// The call owns this snapshot from before the first probe through the last operation.
function prepareStandSnapshot(options) {
  let ownedRoot;
  function dispose() {
    if (!ownedRoot) return true;
    try {
      fs.rmSync(ownedRoot, { recursive: true, force: true });
      ownedRoot = undefined;
      return true;
    } catch { return false; }
  }
  try {
    const context = channelContext(options);
    if (context.reason) return context;
    const { callRoot, configPath } = context;
    fs.mkdirSync(callRoot, { mode: 0o700 });
    ownedRoot = callRoot;
    const snapshot = path.join(callRoot, 'project.json');
    fs.copyFileSync(configPath, snapshot, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(snapshot, 0o400);
    return { ...context, snapshot, dispose };
  } catch {
    return { reason: 'channel-unavailable', dispose };
  }
}

function readSelection(child, { baseSha, headSha }) {
  // One decision at most. Check string types before looking up the reason vocabulary to avoid coercing JSON values.
  const stream = child.stdio[3];
  let bytes = 0;
  let eof = false;
  const chunks = [];
  stream.on('data', chunk => {
    bytes += chunk.length;
    if (bytes <= 384) chunks.push(chunk);
  });
  stream.once('end', () => { eof = true; });
  return new Promise(resolve => child.once('close', rc => {
    let result = null;
    if (rc === 0 && eof && bytes <= 384) {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const value = JSON.parse(raw);
        if (JSON.stringify(value) + '\n' !== raw) return resolve(null);
        if (typeof value.decision !== 'string' || typeof value.reason !== 'string') return resolve(null);
        const reason = Object.hasOwn(decisionReasons, value.decision) && decisionReasons[value.decision];
        if (raw.endsWith('\n') && Object.keys(value).length === 5 &&
            reason && reason.test(value.reason) &&
            (value.baseSha === null || (sha(value.baseSha) && value.baseSha === baseSha?.toLowerCase())) &&
            (value.headSha === null || (sha(value.headSha) && (headSha === undefined || value.headSha === headSha?.toLowerCase()))) &&
            (value.imageBase === null || sha(value.imageBase)) &&
            (value.decision !== 'shared-stand' || (value.baseSha && value.headSha && value.imageBase)))
          result = value;
      } catch { /* The private transport failed. */ }
    }
    resolve(result);
  }));
}

async function selectForRole(options, prepared, launches) {
  const unavailable = reason => ({ decision: 'unavailable', reason, baseSha: null, headSha: null, imageBase: null });
  if (!sha(options.baseSha)) return unavailable('invalid-task-base');
  try {
    const { reason, worktree, snapshot, env } = prepared;
    if (reason) return unavailable(reason);
    const launchConfig = config.resolve(JSON.parse(fs.readFileSync(snapshot, 'utf8')), { file: snapshot, env });
    if (launchConfig.errors.length) return unavailable('invalid-launch-config');
    if (launchConfig.config?.stand?.codis) {
      prepared.codis = bindCodis(launchConfig.config, prepared.trustedPath);
      if (!prepared.codis || !bindAdapter(prepared.codis, prepared.codis.project, prepared.trustedPath))
        return unavailable('stand-codis-invalid');
      prepared.codis.origin = await readEngine(prepared.codis, launches, env);
      if (!prepared.codis.origin) return unavailable('stand-codis-invalid');
      prepared.codis.python = findPython(env, prepared.trustedPath);
      if (!prepared.codis.python && (options.taskPath !== undefined || fs.existsSync(prepared.codis.root)))
        return unavailable('stand-task-python-unavailable');
    }
    if (options.taskPath !== undefined) {
      if (!prepared.codis) return unavailable('stand-task-adapter-required');
      try {
        prepared.task = contextFor(options, prepared, prepared.codis);
      } catch {
        return unavailable('stand-task-invalid-input');
      }
      const task = prepareTask(launches, prepared.task, env);
      prepared.closeTask = task.close;
      const outcome = await task.ready;
      if (outcome.reason) return unavailable(outcome.reason);
    }
    const input = {
      needsDocker: true, stackDeclared: options.stackDeclared, baseSha: options.baseSha, headSha: options.headSha,
      worktree, env, origin: prepared.codis?.origin,
    };
    const child = launches.spawn(process.execPath, [__filename, '--select', snapshot], {
      env, cwd: worktree, stdio: ['pipe', 'ignore', 'ignore', 'pipe'],
    }, 'selection');
    const result = readSelection(child, input);
    child.stdin.end(JSON.stringify(input));
    return await result || unavailable('selection-transport');
  } catch {
    return unavailable('selection-transport');
  }
}

// All options are from the trusted caller. The role may write box contents only.
function openStandService(options, {
  openCall: makeCall = openCall, admission, launches = createLaunches(), prepared,
} = {}) {
  const { engine, role, runId, taskId, callId, selection, baseSha, headSha, writableRoots } = options;
  if (!['darwin', 'linux'].includes(process.platform) ||
      engine !== 'codex' || role !== 'tester' || ![runId, taskId, callId].every(isId) ||
      !sha(baseSha) || !sha(headSha) ||
      ![options.worktree, options.configPath, options.channelRoot].every(absolute) ||
      !Array.isArray(writableRoots) || !writableRoots.every(absolute)) return refused('invalid-context');
  if (selection?.decision !== 'shared-stand') {
    const decision = selection?.decision;
    if (!['skip', 'unavailable', 'own-stack-required'].includes(decision)) return refused('missing-selection');
    const reason = typeof selection.reason === 'string' && selection.reason;
    return refused(reason || decision);
  }

  let box;
  let answers;
  let adapter;
  let check;
  let taskContext;
  const { reason, dispose, worktree, callRoot, snapshot, env, trustedPath, codis, task, closeTask } =
    prepared || prepareStandSnapshot(options);
  const failOpen = reason => ({ ...refused(reason), dispose });
  if (reason) return failOpen(reason);
  try {
    const launchConfig = config.resolve(JSON.parse(fs.readFileSync(snapshot, 'utf8')), { file: snapshot, env });
    if (!admission && (!launchConfig.config?.stand || launchConfig.errors.length)) return failOpen('invalid-launch-config');
    if (launchConfig.config) launchConfig.config.configPath = snapshot;

    box = path.join(callRoot, 'requests');
    answers = path.join(callRoot, 'answers');
    fs.mkdirSync(box, { mode: 0o700 });
    fs.mkdirSync(answers, { mode: 0o700 });
    const admissionContext = {
      needsDocker: true, launchConfig, stackDeclared: false, worktree,
      baseSha: baseSha.toLowerCase(), headSha: headSha.toLowerCase(), env, origin: codis?.origin,
    };
    if (launchConfig.config?.stand?.codis && !codis) return failOpen('stand-codis-invalid');
    const deployAdapter = bindAdapter(codis || options.deployAdapter, launchConfig.config?.stand?.project, trustedPath);
    if (codis) {
      taskContext = path.join(callRoot, 'stand-task-context.json');
      fs.writeFileSync(taskContext, JSON.stringify({ codis, task, admission: admissionContext }),
        { flag: 'wx', mode: 0o600 });
    }
    adapter = makeCall({
      callId, selection: 'shared-stand', worktree, config: snapshot, env: codis ? dockerEnvironment(codis, env) : env, execution: launches, taskContext,
      deploy: deployAdapter && { ...admissionContext, callRoot, adapter: deployAdapter, codis, task },
    });
    check = admission || (() => checkAdmission(launches, admissionContext));
  } catch {
    return failOpen('channel-unavailable');
  }

  let closed = false;
  let stopped = false;
  let changing = false;
  let closing;
  let stopping;
  let resolveStop;
  const interrupted = new Promise(resolve => { resolveStop = resolve; });
  const deliveries = new Set();
  const requests = new Map();
  const inFlight = new Set();

  async function dispatch(input) {
    const { operation } = input;
    if (changing) {
      // Only a deploy with an issued ticket can be refused as busy.
      if (operation === 'deploy') return { rc: adapter.hasIssuedGeneration(input.generation) ? 75 : 77 };
      // Reading a completed release snapshot cannot start a second stand operation.
      if (operation === 'release') return adapter.completedRelease(input.generation) ?? { rc: 75 };
      if (operation === 'reset') return { rc: 75 };
    }
    if (operation === 'take' || operation === 'reset' || operation === 'deploy') {
      const changes = operation !== 'take';
      if (changes) changing = true;
      try {
        if (operation === 'take' && task && adapter.needsTake()) {
          const reservation = launches.spawn(process.execPath, [require.resolve('./stand-task'), 'check', taskContext],
            { env, cwd: worktree, stdio: 'ignore' }, 'task-reservation');
          const rc = await new Promise(resolve => reservation.once('close', resolve));
          if (closed) return closedResult;
          if (rc !== 0) return { rc: rc || 78, phase: 'denied' };
        }
        // Deploy repeats admission after the medium wait, under the operation lock.
        if (operation !== 'deploy' && !await check(operation)) {
          return closed ? closedResult : { rc: 77, phase: 'denied' };
        }
        return closed ? closedResult : await adapter.request(input);
      } finally {
        if (changes) changing = false;
      }
    }
    return adapter.request(input);
  }

  function accept(input, key) {
    const prior = requests.get(input.requestId);
    if (prior) return key === prior.key ? prior.result : Promise.resolve({ rc: 64 });
    // The microtask cannot dispatch until the ID and its immutable signature have been reserved.
    const result = Promise.resolve().then(() => closed ? closedResult : dispatch(input))
      .then(publicResult, () => ({ rc: 78, phase: 'unknown' }));
    requests.set(input.requestId, { key, result });
    inFlight.add(result);
    result.then(() => inFlight.delete(result));
    return result;
  }

  function answer(delivery, requestId, key, result) {
    const tmp = path.join(answers, '.' + randomBytes(16).toString('hex'));
    try {
      fs.writeFileSync(tmp, JSON.stringify({
        callId, requestId, delivery, signature: key, ...result,
      }), { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, path.join(answers, delivery + '.json'));
    } catch {
      // The result belongs to the ID even if its delivery fails. A new attempt can retrieve it.
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* Already renamed or never created. */ }
    }
  }

  function scan() {
    if (closed) return;
    launches.reap();
    let entries;
    try { entries = fs.readdirSync(box); } catch { return; }
    for (const entry of entries) {
      const match = entryPattern.exec(entry);
      if (!match) continue;
      const [, delivery, requestId] = match;
      if (deliveries.has(delivery)) continue;
      const input = readRequest(box, entry, requestId);
      if (input === undefined) continue;
      deliveries.add(delivery);
      if (!validRequest(input, callId) || input.requestId !== requestId) {
        answer(delivery, requestId, null, { rc: 64 });
        continue;
      }
      const key = signature(input);
      accept(input, key).then(result => answer(delivery, requestId, key, stopped ? closedResult : result));
    }
  }

  const poll = setInterval(scan, POLL_MS);
  function closeInput() {
    closed = true;
    clearInterval(poll);
  }

  function publishClosed(result) {
    try { fs.writeFileSync(path.join(answers, 'closed'), '', { flag: 'wx', mode: 0o600 }); } catch { /* Best effort. */ }
    return publicResult(result);
  }

  return {
    rc: 0, callId, box, answers, scan, dispose,
    close({ stop = false } = {}) {
      closeInput();
      if (stop) {
        if (!stopping) {
          stopped = true;
          stopping = Promise.resolve(adapter.close({ stop: true })).then(publishClosed);
          resolveStop(stopping);
        }
        return stopping;
      }
      if (!closing) {
        const complete = (async () => {
          const result = await adapter.close();
          await Promise.all(inFlight);
          const taskClosed = closeTask ? await closeTask() : true;
          while (!stopped && !launches.reap()) await delay(POLL_MS);
          return stopped ? stopping : publishClosed(taskClosed ? result : { ...result, cleanup: 'unconfirmed' });
        })();
        closing = Promise.race([complete, interrupted]);
      }
      return stopping || closing;
    },
  };
}

if (require.main === module && ['--admission', '--select'].includes(process.argv[2])) {
  try {
    const options = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (process.argv[2] === '--admission') {
      process.exitCode = selectStand(options).decision === 'shared-stand' ? 0 : 77;
    } else {
      // Opening the inherited pipe as a socket sets close-on-exec before project probes run.
      const reply = new Socket({ fd: 3, readable: false, writable: true });
      reply.on('error', () => { process.exitCode = 78; });
      const file = process.argv[3];
      const launchConfig = config.resolve(JSON.parse(fs.readFileSync(file, 'utf8')), { file, env: options.env });
      if (launchConfig.config) launchConfig.config.configPath = file;
      const { decision, reason, baseSha, headSha, imageBase } = selectStand({ ...options, launchConfig, captureHead: true });
      reply.end(JSON.stringify({ decision, reason, baseSha, headSha, imageBase }) + '\n');
    }
  } catch {
    process.exitCode = 78;
  }
}

module.exports = { openStandService, createLaunches, prepareStandSnapshot, selectForRole };
