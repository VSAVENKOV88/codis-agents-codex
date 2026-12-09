'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { TextDecoder } = require('node:util');
const { isId, validRequest } = require('./stand-ticket');
const { isAddress } = require('./stand-deploy');

const POLL_MS = 500;
const DEADLINE_MS = 30_000;
const MAX_BYTES = 4096;
const deliveryPattern = /^[a-f0-9]{32}$/;
const entryPattern = /^([a-f0-9]{32})\.([A-Za-z0-9_-]{1,128})$/;
const readFlags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
// Darwin can reject a link in any path component in the open itself.
const darwinReadFlags = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | 0x20000000;
const decoder = new TextDecoder('utf-8', { fatal: true });
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;
const exactStat = { bigint: true };

function readRequest(box, directory, requestId) {
  let parent;
  let fd;
  try {
    const dir = path.join(box, directory);
    const file = path.join(dir, requestId + '.json');
    const before = fs.lstatSync(dir, exactStat);
    if (!before.isDirectory()) return null;

    if (process.platform === 'darwin') {
      fd = fs.openSync(file, darwinReadFlags);
    } else if (process.platform === 'linux') {
      // The box itself has a trusted parent. Pin the role-controlled delivery directory before opening its file.
      parent = fs.openSync(dir, readFlags | fs.constants.O_DIRECTORY);
      if (!sameFile(before, fs.fstatSync(parent, exactStat))) return null;
      fd = fs.openSync('/proc/self/fd/' + parent + '/' + requestId + '.json', readFlags);
    } else {
      return null;
    }
    const stat = fs.fstatSync(fd, exactStat);
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > MAX_BYTES ||
        !sameFile(before, fs.lstatSync(dir, exactStat)) || !sameFile(stat, fs.lstatSync(file, exactStat))) return null;
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!n) break;
      offset += n;
    }
    if (offset > MAX_BYTES) return null;
    return JSON.parse(decoder.decode(bytes.subarray(0, offset)));
  } catch (error) {
    return error.code === 'ENOENT' ? undefined : null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (parent !== undefined) fs.closeSync(parent);
  }
}

const phases = new Set([
  'idle', 'starting', 'waiting', 'issuing', 'holding', 'cancelling', 'releasing',
  'cancelled', 'released', 'revoked', 'refused', 'lost', 'closed', 'denied', 'unknown',
]);
const isCode = value => Number.isInteger(value) && value >= 0 && value <= 255;
const isGeneration = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const signature = ({ operation, generation }) => JSON.stringify([operation, generation]);

function publicResult(value) {
  const clean = { rc: isCode(value?.rc) ? value.rc : 78 };
  if (phases.has(value?.phase)) clean.phase = value.phase;
  if (isGeneration(value?.generation)) clean.generation = value.generation;
  if (typeof value?.clean === 'boolean') clean.clean = value.clean;
  if (isCode(value?.cleanup) || value?.cleanup === 'unconfirmed') clean.cleanup = value.cleanup;
  if (isCode(value?.operationRc)) clean.operationRc = value.operationRc;
  if (Number.isSafeInteger(value?.position) && value.position >= 0) clean.position = value.position;
  if (typeof value?.ticket === 'string' && /^\d{1,32}$/.test(value.ticket)) clean.ticket = value.ticket;
  if (clean.rc === 0 && clean.operationRc === 0 && typeof value.commit === 'string' &&
      /^[a-f0-9]{40}$/.test(value.commit) && isAddress(value.address)) {
    clean.commit = value.commit;
    clean.address = value.address;
  }
  return clean;
}

module.exports = {
  POLL_MS, DEADLINE_MS, MAX_BYTES, deliveryPattern, entryPattern, isId, validRequest,
  signature, publicResult, isCode, readFlags, darwinReadFlags, readRequest,
};
