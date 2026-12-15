'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { isDeepStrictEqual: same } = require('node:util');
const { O_RDONLY, O_NONBLOCK, O_DIRECTORY, O_NOFOLLOW } = fs.constants;
const noFollow = process.platform === 'darwin' ? 0x20000000 : O_NOFOLLOW;
const digest = value => createHash('sha256').update(value).digest('hex');
const isToken = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);

function syncProfile(dir) {
  const fd = fs.openSync(dir, O_RDONLY | O_DIRECTORY | noFollow);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function privateFile(dir, identity) {
  const expected = path.join(fs.realpathSync.native(process.env.CODEX_HOME), 'codis-review');
  const st = fs.lstatSync(expected);
  if (dir !== expected || !st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o777) !== 0o700)
    throw Error('restart receipt requires a private coordinator profile directory');
  return path.join(dir, 'restart-' + digest(JSON.stringify(identity)) + '.json');
}

function read(file, identity) {
  let fd;
  try { fd = fs.openSync(file, O_RDONLY | O_NONBLOCK | noFollow); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid() || (st.mode & 0o777) !== 0o600)
      throw Error('restart receipt is not a private regular file');
    let record;
    try { record = JSON.parse(fs.readFileSync(fd, 'utf8')); }
    catch { throw Error('invalid restart receipt'); }
    if (!same(record?.identity, identity) || !isToken(record.token)) throw Error('invalid restart receipt identity');
    return record.token;
  } finally { fs.closeSync(fd); }
}

function unlink(file) {
  try { fs.unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}

// The project lock serializes changes to this file and its activation in the ledger.
function prepare(file, identity) {
  let token = read(file, identity);
  const temp = file + '.tmp';
  unlink(temp);
  if (!token) {
    token = randomBytes(16).toString('hex');
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
      try {
        fs.fchmodSync(fd, 0o600);
        fs.writeFileSync(fd, JSON.stringify({ identity, token }) + '\n');
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
      fs.renameSync(temp, file);
    } finally { unlink(temp); }
  }
  // A retry can see a rename whose directory sync failed.
  syncProfile(path.dirname(file));
  return digest(token);
}

function remove(file) {
  unlink(file + '.tmp');
  unlink(file);
  syncProfile(path.dirname(file));
}

module.exports = { digest, isToken, privateFile, prepare, read, remove };
