#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const {
  DEADLINE_MS, POLL_MS, MAX_BYTES, deliveryPattern, isId, validRequest,
  signature, publicResult, isCode, readFlags, darwinReadFlags,
} = require('./stand-channel-protocol');

function publish({ box }, input) {
  if (!isId(input.requestId)) throw new TypeError('Invalid request ID');
  const delivery = randomBytes(16).toString('hex');
  const dir = path.join(box, delivery + '.' + input.requestId);
  fs.mkdirSync(dir, { mode: 0o700 });
  const tmp = path.join(dir, 'request.tmp');
  fs.writeFileSync(tmp, JSON.stringify(input), { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, path.join(dir, input.requestId + '.json'));
  return delivery;
}

function readAnswer({ answers }, input, delivery) {
  if (!deliveryPattern.test(delivery) || !validRequest(input, input.callId)) return null;
  let fd;
  try {
    const flags = process.platform === 'darwin' ? darwinReadFlags : readFlags;
    fd = fs.openSync(path.join(answers, delivery + '.json'), flags);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES) return null;
    const buf = Buffer.alloc(MAX_BYTES + 1);
    const n = fs.readSync(fd, buf, 0, buf.length, null);
    if (n !== stat.size) return null;
    const answer = JSON.parse(buf.toString('utf8', 0, n));
    const { callId, requestId, signature: signed, delivery: attempt, ...result } = answer;
    if (callId !== input.callId || requestId !== input.requestId ||
        attempt !== delivery || signed !== signature(input) || !isCode(result.rc)) return null;
    const sanitized = publicResult(result);
    if (Object.keys(result).length !== Object.keys(sanitized).length) return null;
    return { callId, requestId, delivery, ...sanitized };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

async function request(channel, input, { timeout = DEADLINE_MS, sleep = delay, now = () => performance.now() } = {}) {
  const context = { callId: input.callId, requestId: input.requestId };
  if (!validRequest(input, channel.callId) || Buffer.byteLength(JSON.stringify(input)) > MAX_BYTES) return { rc: 64 };
  const closed = () => fs.existsSync(path.join(channel.answers, 'closed'));
  if (closed()) return { ...context, rc: 77, phase: 'closed' };
  const deadline = now() + timeout;
  let delivery;
  try {
    delivery = publish(channel, input);
  } catch {
    return { ...context, rc: 77, phase: 'unknown' };
  }
  for (;;) {
    const answer = readAnswer(channel, input, delivery);
    if (answer) return answer;
    if (closed()) return { ...context, rc: 77, phase: 'closed' };
    const remaining = deadline - now();
    if (remaining <= 0) return { ...context, rc: 75, phase: 'pending' };
    await sleep(Math.min(POLL_MS, remaining));
  }
}

async function main([operation, requestId, generation, ...rest], env) {
  const { CODIS_STAND_CALL: callId, CODIS_STAND_BOX: box, CODIS_STAND_ANSWERS: answers } = env;
  if (!isId(callId) || ![box, answers].every(p => typeof p === 'string' && path.isAbsolute(p))) {
    return { rc: 77, phase: 'closed' };
  }
  if (rest.length) return { rc: 64 };
  const input = {
    callId, requestId: requestId === undefined ? randomBytes(16).toString('hex') : requestId, operation,
    ...(generation === undefined ? {} : { generation }),
  };
  return request({ callId, box, answers }, input);
}

if (require.main === module) {
  main(process.argv.slice(2), process.env).then(result => {
    process.stdout.write(JSON.stringify(result) + '\n');
    process.exitCode = result.rc;
  }, () => {
    process.stdout.write('{"rc":78,"phase":"unknown"}\n');
    process.exitCode = 78;
  });
}

module.exports = { publish, readAnswer, request };
