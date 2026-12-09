'use strict';

const { randomBytes } = require('node:crypto');
const { realpathSync } = require('node:fs');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { constants: { signals } } = require('node:os');
const { startDeploy } = require('./stand-deploy');

const operations = new Set(['take', 'status', 'wait', 'cancel', 'reset', 'release', 'deploy']);
const changes = new Set(['cancel', 'reset', 'release', 'deploy']);
const isId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const isGeneration = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);

function validRequest(input, callId) {
  return input && Object.getPrototypeOf(input) === Object.prototype &&
    input.callId === callId && isId(input.requestId) && operations.has(input.operation) &&
    Object.keys(input).every(key => ['callId', 'requestId', 'operation', 'generation'].includes(key)) &&
    (changes.has(input.operation) ? isGeneration(input.generation) :
      input.operation === 'wait' ? isGeneration(input.generation) : !Object.hasOwn(input, 'generation'));
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function slice(promise, ms, fallback) {
  let timer;
  try {
    return await Promise.race([promise, new Promise(resolve => {
      timer = setTimeout(() => resolve(fallback()), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function runCli({ operation, onReady, owner, worktree, config, env, execution, taskContext }) {
  const internal = { ...env, CODIS_AGENTS_CONFIG: config };
  for (const key of ['CODIS_STAND_PARENT', 'CODIS_STAND_PID', 'CODIS_STAND_ACQUIRED', 'CODIS_STAND_STATUS', 'CODIS_STAND_TASK_CONTEXT', 'STAND_TASK']) {
    delete internal[key];
  }
  if (operation === 'status') internal.CODIS_STAND_STATUS = '1';
  if (onReady) internal.CODIS_STAND_PARENT = String(process.pid);
  if (taskContext) internal.CODIS_STAND_TASK_CONTEXT = taskContext;
  if (owner) {
    internal.CODIS_STAND_PID = String(owner.pid);
    internal.CODIS_STAND_ACQUIRED = owner.acquired;
  }
  const capture = operation === 'status' || operation === 'release';
  const stdio = ['ignore', capture ? 'pipe' : 'ignore', 'ignore'];
  if (onReady) stdio.push('pipe');
  const args = ['-f', path.join(__dirname, 'stand.sh'), operation, '--wt', worktree];
  const options = { cwd: worktree, env: internal, stdio };
  const child = execution ? execution.spawn('/bin/zsh', args, options, operation) : spawn('/bin/zsh', args, options);
  let output = '';
  child.stdout?.setEncoding('utf8').on('data', chunk => { output += chunk; });
  if (onReady) {
    // Only the take shell can write this identity after its issuance reset.
    let ready = '';
    child.stdio[3].setEncoding('utf8').on('data', chunk => { ready += chunk; });
    child.stdio[3].on('end', () => {
      if (/^\d+\.\d{3}\n$/.test(ready)) onReady(ready.trim());
    });
    child.stdio[3].on('error', () => {});
  }
  const done = new Promise(resolve => {
    child.on('error', () => {});
    child.on('close', (rc, signal) => resolve({
      rc: rc ?? (signal ? 128 + signals[signal] : 78),
      output,
      // Project output is redirected away from this CLI confirmation.
      confirmed: operation === 'release' && /^stand(?: [^\n]+: released |: reset failed at release )/m.test(output),
    }));
  });
  return {
    pid: child.pid, done,
    stop: () => child.kill('SIGTERM'),
    interrupt: execution && (() => execution.interrupt(child)),
  };
}

function openCall(options, startCli = runCli) {
  const { callId, selection, execution, killGraceMs = 30_000 } = options;
  if (!isId(callId)) throw new TypeError('Invalid stand call id');
  const admitted = selection === 'shared-stand';
  const launch = admitted && startCli === runCli ? {
    config: realpathSync(options.config),
    worktree: realpathSync(options.worktree),
    env: { ...(options.env ?? process.env) },
    execution,
    taskContext: options.taskContext,
  } : {};
  const requests = new Map();
  const generations = new Map();
  let active;
  let closed = false;
  let closing;
  let stopping;
  let interrupted = false;

  function snapshot(ticket = active) {
    if (!ticket) return { phase: 'idle', rc: 0 };
    const { generation, phase, rc, clean, cleanup, position, number } = ticket;
    return { generation, phase, rc, clean, cleanup, position, ticket: number };
  }

  function invoke(operation, extra = {}) {
    if (interrupted) return { done: Promise.resolve({ rc: 77 }), stop() {} };
    try {
      return startCli({ ...launch, operation, ...extra });
    } catch {
      return { done: Promise.resolve({ rc: 78 }), stop() {} };
    }
  }

  // A clean take exit can also mean force. Join the two CLI outcomes before declaring release.
  function finish(ticket) {
    if (ticket.takeExit === undefined || ticket.pending?.operation === 'release') return;
    const code = ticket.takeExit;
    ticket.clean = false;
    ticket.position = ticket.number = undefined;
    if (ticket.cancelled) {
      Object.assign(ticket, { phase: 'cancelled', rc: 143, cleanup: 'unconfirmed' });
    } else if (ticket.release?.confirmed && code === 0) {
      Object.assign(ticket, { phase: 'released', rc: ticket.release.rc, cleanup: ticket.release.rc });
    } else if (ticket.owner && code === 0) {
      Object.assign(ticket, { phase: 'revoked', rc: 77, cleanup: 'unconfirmed' });
    } else if (!ticket.owner && code !== 0 && code < 128) {
      Object.assign(ticket, { phase: 'refused', rc: code });
    } else {
      Object.assign(ticket, { phase: 'lost', rc: code || 77, cleanup: 'unconfirmed' });
    }
    const result = snapshot(ticket);
    ticket.issued.resolve(result);
    ticket.finished.resolve(result);
  }

  function take() {
    if (active && active.phase !== 'released') return snapshot();
    const ticket = {
      generation: randomBytes(16).toString('hex'), phase: 'waiting', rc: 0, clean: false,
      issued: deferred(), finished: deferred(),
    };
    active = ticket;
    generations.set(ticket.generation, ticket);
    ticket.child = invoke('take', { onReady(acquired) {
      if (interrupted || ticket.cancelled || ticket.takeExit !== undefined) return;
      ticket.owner = { pid: ticket.child.pid, acquired };
      Object.assign(ticket, { phase: 'holding', clean: true, position: undefined, number: undefined });
      ticket.issued.resolve(snapshot(ticket));
    } });
    ticket.exited = deferred();
    ticket.child.done.then(({ rc }) => {
      ticket.takeExit = rc;
      ticket.exited.resolve();
      if (ticket.pending?.operation === 'release') ticket.clean = false;
      if (execution && !interrupted && ['reset', 'deploy'].includes(ticket.pending?.operation)) {
        ticket.pending.child.interrupt?.();
      }
      finish(ticket);
    });
    return snapshot();
  }

  function cancel(ticket) {
    // Once accepted, cancellation wins over a ready notification already in transit.
    ticket.cancelled = true;
    Object.assign(ticket, { phase: 'cancelling', clean: false });
    ticket.child.stop();
    return ticket.finished.promise;
  }

  function change(ticket, operation) {
    ticket.clean = false;
    if (operation === 'release') ticket.phase = 'releasing';
    const child = operation === 'deploy' ? startDeploy(ticket.owner, launch, { ...options.deploy, generation: ticket.generation }) :
      invoke(operation, { owner: ticket.owner });
    const result = child.done.then(async outcome => {
      if (execution && !interrupted) {
        if (operation === 'deploy' && outcome.operationRc !== undefined) ticket.operationRc = outcome.operationRc;
        if (operation === 'reset' || (operation === 'release' && ticket.operationRc === undefined)) ticket.operationRc = outcome.rc;
      }
      // Deploy reports its own command code. Release also carries the last command code of the ticket.
      const operationRc = operation === 'deploy' ? outcome.operationRc : ticket.operationRc;
      const primary = execution && operation !== 'reset' && operationRc !== undefined ? { operationRc } : {};
      if (operation === 'release') {
        ticket.release = outcome;
        if (outcome.confirmed) await ticket.exited.promise;
      }
      ticket.pending = undefined;
      if (interrupted) return { ...snapshot(ticket), rc: 77, clean: false, cleanup: 'unconfirmed' };
      if (ticket.takeExit !== undefined) {
        finish(ticket);
        if (!outcome.confirmed) {
          if (ticket.phase === 'revoked' || operation === 'deploy') {
            return { ...snapshot(ticket), ...primary, rc: 77 };
          }
          if (ticket.phase === 'lost') return { ...snapshot(ticket), ...primary };
        }
      } else {
        ticket.phase = 'holding';
        ticket.clean = operation === 'reset' && outcome.rc === 0;
      }
      if (operation === 'release' && ticket.phase !== 'released') {
        return { ...snapshot(ticket), ...primary, rc: outcome.rc || 75, cleanup: 'unconfirmed' };
      }
      const proof = operation === 'deploy' ? {
        ...(outcome.cleanup === undefined ? {} : { cleanup: outcome.cleanup }),
        ...(outcome.rc === 0 ? { commit: outcome.commit, address: outcome.address } : {}),
      } : {};
      return { ...snapshot(ticket), ...primary, ...proof, rc: outcome.rc };
    });
    ticket.pending = { operation, result, child };
    return result;
  }

  async function status() {
    const ticket = active;
    const { rc, output = '' } = await invoke('status').done;
    if (rc) return { ...snapshot(), rc };
    if (ticket && ticket === active && !ticket.cancelled && !ticket.owner && ticket.takeExit === undefined) {
      const pid = ticket.child.pid;
      if (new RegExp(`^owner ${pid}$`, 'm').test(output)) {
        ticket.phase = 'issuing';
        ticket.position = ticket.number = undefined;
      } else if (ticket.phase !== 'issuing') {
        // A status gathered before issuance can arrive after a newer sample.
        const queue = output.match(new RegExp(`^queue ${pid} (\\d+) (\\d+)$`, 'm'));
        if (queue) {
          ticket.phase = 'waiting';
          ticket.position = Number(queue[1]);
          ticket.number = queue[2];
        }
      }
    }
    return snapshot();
  }

  function isCurrentTicket(ticket) {
    return Boolean(ticket) && ticket === active && ticket.takeExit === undefined;
  }

  function completedRelease(generation) {
    const ticket = generations.get(generation);
    // A holder can exit before its release command reports the cleanup result.
    if (ticket?.takeExit === undefined || ticket.pending?.operation === 'release') return undefined;
    return { ...snapshot(ticket), rc: 0 };
  }

  function dispatch({ operation, generation }) {
    if (!admitted) return { rc: 77, phase: 'denied' };
    if (execution && closed) return { rc: 77, phase: 'closed' };
    if (operation === 'status') return status();
    const ticket = generations.get(generation);
    if (operation === 'wait') {
      if (!ticket) return { rc: 77 };
      if (ticket.takeExit !== undefined || ticket.owner) return snapshot(ticket);
      return slice(ticket.issued.promise, 25_000, () => snapshot(ticket));
    }
    if (closed) return { rc: 77, phase: 'closed' };
    if (operation === 'take') return take();
    if (ticket?.pending?.operation === 'release' && operation === 'release') return ticket.pending.result;
    if (!isCurrentTicket(ticket)) {
      if (operation === 'release') return completedRelease(generation) ?? { rc: 0 };
      return { rc: 77 };
    }
    if (operation === 'cancel') {
      return ticket.owner ? { rc: 77 } : ticket.cancelled ? ticket.finished.promise : cancel(ticket);
    }
    if (!ticket.owner) return { rc: 77 };
    if (ticket.pending) return { rc: 75 };
    if (operation === 'deploy' && (!execution || !options.deploy)) return { rc: 77, phase: 'denied' };
    return change(ticket, operation);
  }

  async function close() {
    const ticket = active;
    if (!ticket) return snapshot();
    if (ticket.pending?.operation === 'release') return ticket.pending.result;
    if (ticket.takeExit === undefined && !ticket.owner) return cancel(ticket);
    // The Codex holder can exit before the interrupted command reports its result.
    if (ticket.pending && (execution || ticket.takeExit === undefined)) await ticket.pending.result;
    if (interrupted) return stopping;
    if (ticket.takeExit === undefined) return change(ticket, 'release');
    const result = await ticket.finished.promise;
    return execution && ticket.operationRc !== undefined ? { ...result, operationRc: ticket.operationRc } : result;
  }

  return {
    completedRelease,
    needsTake: () => !active || active.phase === 'released',
    hasIssuedGeneration(generation) {
      const ticket = generations.get(generation);
      return isCurrentTicket(ticket) && Boolean(ticket.owner);
    },
    async request(input) {
      if (!validRequest(input, callId)) return { rc: 64 };
      const signature = JSON.stringify([input.operation, input.generation]);
      const prior = requests.get(input.requestId);
      if (prior) return signature === prior.signature ? prior.result : { rc: 64 };
      const result = dispatch(input);
      requests.set(input.requestId, { signature, result });
      return result;
    },
    async close({ stop = false } = {}) {
      if (execution && stop) {
        if (stopping) return stopping;
        closed = interrupted = true;
        const ticket = active;
        const proved = snapshot(ticket);
        const operationRc = ticket?.operationRc ?? (proved.rc || undefined);
        const unconfirmed = { ...proved, rc: 77, clean: false, cleanup: 'unconfirmed', operationRc };
        ticket?.issued.resolve(unconfirmed);
        stopping = execution.stop().then(drained => {
          if (!drained) return { ...unconfirmed, rc: 75 };
          if (!ticket || proved.phase === 'released') return { ...proved, operationRc };
          return unconfirmed;
        });
        return stopping;
      }
      if (!closed) {
        closed = true;
        closing = close();
      }
      return stop ? slice(closing, killGraceMs, () => ({
        ...snapshot(), rc: 75, cleanup: 'unconfirmed',
      })) : closing;
    },
  };
}

module.exports = { openCall, isId, validRequest };
