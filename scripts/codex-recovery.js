'use strict';
// A snapshot is evidence, never permission to skip a gate or to replay a role.
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const TG = require('./trusted-git');
const { readNoFollow } = require('./commit-service');
const MAX = 64 * 1024 * 1024;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function cyberRefusal(rec) {
  return rec?.failureCode === 'cybersecurity-risk' || rec?.cause === 'cybersecurity-risk' ||
    (rec?.outcome === 'crashed' && typeof rec.error === 'string' &&
    /^turn\.failed: This content was flagged for possible cybersecurity risk\.(?:\s|$)/.test(rec.error));
}

function interruption(result) {
  if (result?.status !== 'stopped' || !Array.isArray(result.adapter)) return null;
  const rec = [...result.adapter].reverse().find(r => cyberRefusal(r) || ['crashed', 'no-result', 'killed', 'auth', 'rate-limited', 'ceiling', 'signalled'].includes(r?.outcome));
  if (!rec || typeof rec.label !== 'string') return null;
  const role = rec.label.split(':')[0];
  if (cyberRefusal(rec)) return { role, label: rec.label, kind: 'cybersecurity-risk' };
  let status;
  const message = String(rec.error || '').split('turn.failed: ').at(-1);
  const match = /^unexpected status ([1-5]\d\d)\b/.exec(message);
  if (match) status = Number(match[1]);
  else {
    try { const n = JSON.parse(message)?.status; if (Number.isInteger(n) && n >= 100 && n < 600) status = n; } catch {}
  }
  const kind = status === 401 || status === 403 || rec.outcome === 'auth' ? 'access'
    : status === 429 || rec.outcome === 'rate-limited' ? 'rate-limit'
    : status ? 'http' : 'interrupted';
  return { role, label: rec.label, kind, ...(status ? { status } : {}) };
}

function preserve(wt, stepDir, head, event) {
  const info = { ...event, head, state: 'incomplete' };
  try {
    if (!head || !fs.lstatSync(stepDir).isDirectory()) throw Error('invalid recovery root or HEAD');
    const root = fs.realpathSync(wt);
    const git = (...args) => TG.out(['-C', root, ...args], {
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1' },
      timeout: 30000, maxBuffer: MAX,
    });
    const tip = () => git('rev-parse', '--verify', 'HEAD').toString().trim();
    if (tip() !== head) throw Error('HEAD changed');
    const dest = fs.mkdtempSync(path.join(stepDir, 'recovery-'));
    info.directory = dest;
    const save = (file, data) => fs.writeFileSync(path.join(dest, file), data, { flag: 'wx', mode: 0o600 });
    const staged = git('diff', '--cached', '--binary', '--no-color', '--no-renames', '--full-index', '--no-ext-diff', '--no-textconv', head, '--');
    save('index.patch', staged);
    const entries = [], skipped = [];
    let remaining = MAX;
    const capture = (name, oid, mode) => {
      const file = path.join(root, name);
      if (!file.startsWith(root + path.sep) || name.includes('\ufffd') || !name || name.endsWith('/')) {
        skipped.push(name); return;
      }
      if (mode && !['100644', '100755'].includes(mode)) { skipped.push(name); return; }
      if (process.platform !== 'darwin') {
        try {
          if (fs.realpathSync(path.dirname(file)) !== path.dirname(file) || fs.lstatSync(file).isSymbolicLink()) { skipped.push(name); return; }
        } catch (e) { if (e.code !== 'ENOENT') throw e; }
      }
      const r = readNoFollow(file, MAX);
      if (r.error) {
        if (oid && r.code === 'ENOENT') entries.push({ name, deleted: true });
        else skipped.push(name);
        return;
      }
      const bytes = r.bytes;
      const executable = Boolean(r.st.mode & 0o100);
      if (oid && executable === (mode === '100755') &&
          createHash(head.length === 64 ? 'sha256' : 'sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex') === oid) return;
      if (bytes.length > remaining || r.st.nlink !== 1) { skipped.push(name); return; }
      remaining -= bytes.length;
      const blob = 'file-' + entries.length;
      save(blob, bytes);
      entries.push({ name, blob, executable, untracked: !oid, sha256: digest(bytes) });
    };
    // Compare raw bytes to the index without running worktree clean filters.
    const index = git('ls-files', '--stage', '-z');
    for (const item of index.toString().split('\0').filter(Boolean)) {
      const m = /^(\d+) ([a-f0-9]+) 0\t([\s\S]+)$/.exec(item);
      if (!m) { skipped.push('unmerged index'); continue; }
      capture(m[3], m[2], m[1]);
    }
    for (const name of git('ls-files', '--others', '--exclude-standard', '-z').toString().split('\0').filter(Boolean)) capture(name);
    if (tip() !== head || !git('ls-files', '--stage', '-z').equals(index)) throw Error('HEAD or index changed');
    const state = skipped.length ? 'partial' : entries.length || staged.length ? 'saved' : 'clean';
    save('manifest.json', JSON.stringify({ ...event, head, state, indexSha256: digest(staged), entries, skipped }, null, 2));
    Object.assign(info, { state, files: entries.length, staged: !!staged.length, skipped: skipped.length });
  } catch (e) { info.error = e.code || 'snapshot failed'; }
  return info;
}

function record(result, wt, stepDir, head) {
  const event = interruption(result);
  if (!event) return;
  result.recovery = preserve(wt, stepDir, head, event);
  if (!result.decisionRequired && !result.signal && !result.infrastructureStage)
    result.infrastructureStage = 'adapter-' + event.role;
}
module.exports = { cyberRefusal, interruption, preserve, record };
