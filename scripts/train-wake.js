'use strict';
// Detached train watches own the event. A separate process hands its fixed status pointer to Codex.
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { createHash, randomUUID } = require('crypto');
const CJ = require('./chain-journal');
const Wake = require('./chain-wake');
const { alive } = require('./train-lock');

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const orphanKey = o => hash(['orphan', o.task, o.head, o.r.train, o.r.enqueuedAt]);
const haltKey = h => h ? hash(['halt', h]) : null;
const recipientKey = recipient => hash([recipient.codexHome, recipient.thread]);
const outcomeFile = log => log + '.notification.json';

function capture(env) {
  return Wake.capture(env) || { error: 'CODEX_THREAD_ID is unavailable' };
}

function registration(recipient, persist = true) {
  if (recipient.error) return { notification: 'unavailable', reason: recipient.error };
  return { notification: 'subscribed', ...(persist ? { recipientKey: recipientKey(recipient) } : {}) };
}

function reuse(watch, recipient) {
  if (!watch.notification) return { notification: 'unsubscribed', reason: 'the existing watch has no notification subscription' };
  if (watch.notification === 'unavailable') return { notification: watch.notification, reason: watch.reason };
  if (recipientKey(recipient) !== watch.recipientKey) {
    return { notification: 'owned', reason: 'the existing watch belongs to its original Codex chat' };
  }
  return { notification: 'subscribed' };
}

const instanceArg = id => `--train-instance=${id}`;

function instanceState({ pid, instance }) {
  if (!alive(pid)) return 'gone';
  if (!instance) return 'uncertain';
  // The untruncated command line carries a launch UUID, independent of PID and clock precision.
  const result = spawnSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], { encoding: 'utf8' });
  const argv = result.stdout?.trim();
  if (result.status !== 0 || !argv || argv.startsWith('[') || argv.startsWith('(')) return 'uncertain';
  const marker = argv.split(/\s+/).find(arg => arg.startsWith(instanceArg('')));
  return marker === instanceArg(instance) ? 'alive' : 'gone';
}

function handoff(child, request, reserveChild) {
  return new Promise((resolve, reject) => {
    let prepared = false;
    let settled = false;
    const close = () => finish(new Error('watch closed before acknowledgement'));
    const reply = message => {
      if (message?.id === request.id) {
        if (prepared && message.type === 'ready') return finish();
        if (!prepared && message.type === 'prepared') {
          try {
            reserveChild();
            prepared = true;
            send({ type: 'grant', id: request.id });
            return;
          } catch (error) { return finish(error); }
        }
      }
      finish(new Error('invalid watch acknowledgement'));
    };
    function finish(error) {
      if (settled) return;
      settled = true;
      child.removeListener('message', reply);
      child.removeListener('exit', close);
      child.removeListener('disconnect', close);
      child.removeListener('error', finish);
      if (child.connected) child.disconnect();
      if (error) reject(error);
      else resolve();
    }
    function send(message) {
      try { child.send(message, error => { if (error) finish(error); }); }
      catch (error) { finish(error); }
    }
    child.on('message', reply);
    child.once('exit', close);
    child.once('disconnect', close);
    child.once('error', finish);
    send(request);
  });
}

function receive(announce) {
  if (!process.connected) return null;
  return new Promise(resolve => {
    const close = () => finish(null);
    function finish(request) {
      process.removeListener('message', finish);
      process.removeListener('disconnect', close);
      resolve(request);
    }
    process.once('message', finish);
    process.once('disconnect', close);
    if (announce) {
      try { process.send(announce, error => { if (error) close(); }); }
      catch { close(); }
    }
  });
}

async function authorized(id) {
  const grant = await receive({ type: 'prepared', id });
  return grant?.type === 'grant' && grant.id === id;
}

function validSubscription({ recipient, snapshot }) {
  const text = value => typeof value === 'string' && value.length > 0;
  const key = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (!recipient || !Array.isArray(snapshot?.orphans) ||
      !snapshot.orphans.every(key) || (snapshot.halt !== null && !key(snapshot.halt))) return false;
  if (recipient.error !== undefined) return text(recipient.error) && recipient.bin === undefined;
  return text(recipient.thread) && typeof recipient.bin === 'string' && path.isAbsolute(recipient.bin) &&
    typeof recipient.codexHome === 'string' && path.isAbsolute(recipient.codexHome);
}

async function acknowledge(id) {
  // Publication belongs to the child even if the starter loses the reply.
  if (!process.connected) return;
  await new Promise(resolve => {
    try { process.send({ type: 'ready', id }, () => resolve()); }
    catch { resolve(); }
  });
  if (process.connected) process.disconnect();
}

const attempt = instance => ({ state: 'sending', pid: process.pid, instance });

function status(watch) {
  const outcome = CJ.readJsonSafe(outcomeFile(watch.log));
  let state = watch.notification;
  if (outcome) state = outcome.state === 'sending' && instanceState(outcome) !== 'alive' ? 'unknown' : outcome.state;
  else if (state === 'subscribed' && ['gone', 'ended'].includes(watch.state)) state = watch.event ? 'unknown' : 'no event';
  return `  notification: ${state} for watch pid ${watch.pid}${outcome?.reason || watch.reason ? ` (${outcome?.reason || watch.reason})` : ''}`;
}

function claim(dir, key) {
  const file = path.join(dir, key);
  try {
    const fd = fs.openSync(file, 'wx', 0o600);
    fs.closeSync(fd);
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
}

function deliver(projectDir, subscription, config, target, keys, standClaimFailed) {
  const { log, recipient } = subscription;
  const file = outcomeFile(log);
  try {
    // Record a pending attempt before claiming events so an interrupted sender has a visible unknown outcome.
    CJ.writeAtomic(file, attempt(subscription.id));
    if (standClaimFailed) throw new Error('stand claim failed');
    if (keys && !keys.length) {
      CJ.writeAtomic(file, { state: 'recipient changed' });
      return;
    }
    if (keys) {
      const dir = path.join(projectDir, 'wake-claims');
      fs.mkdirSync(dir, { recursive: true });
      // Claim all new members of the batch. Every claimed member stays claimed after any queue outcome.
      if (!keys.filter(key => claim(dir, key)).length) {
        CJ.writeAtomic(file, { state: 'deduplicated' });
        return;
      }
    }
    const args = ['--config', config, ...(target ? ['--target', target] : [])];
    const message = 'codis-agents: detached train watch ended. Read with train.js status using these JSON arguments: ' + JSON.stringify(args);
    const child = spawn(process.execPath, [__filename, instanceArg(randomUUID())], {
      detached: true, stdio: 'ignore', cwd: projectDir,
      env: { ...Wake.childEnv(process.env), CODIS_TRAIN_WAKE: JSON.stringify({ recipient, message, file }) },
    });
    child.on('error', () => {});
    child.unref();
    if (!child.pid) throw new Error('sender did not start');
  } catch (e) {
    try { CJ.writeAtomic(file, { state: 'failed', reason: e.code || e.message }); } catch { /* status reports unknown */ }
  }
}

async function send({ recipient, message, file }, instance) {
  // A persistent claim belongs to the event even after this sender or its queue process dies.
  CJ.writeAtomic(file, attempt(instance));
  const result = await new Promise(resolve => {
    const child = Wake.queue(recipient, message, process.cwd(), 'ignore');
    child.once('error', e => resolve({ state: 'failed', reason: e.code || 'queue unavailable' }));
    child.once('close', (rc, signal) => resolve(rc === 0 ? { state: 'queued' } :
      { state: 'failed', reason: signal || `queue exit ${rc}` }));
  });
  CJ.writeAtomic(file, result);
}

if (require.main === module) {
  const payload = process.env.CODIS_TRAIN_WAKE;
  delete process.env.CODIS_TRAIN_WAKE;
  if (payload) send(JSON.parse(payload), process.argv[2]?.slice(instanceArg('').length)).catch(() => { process.exitCode = 70; });
}

module.exports = { hash, orphanKey, haltKey, capture, registration, reuse, instanceArg, instanceState, handoff, receive, authorized, validSubscription, acknowledge, status, deliver };
