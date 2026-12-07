'use strict';
const TG = require('./trusted-git');
const { hygiene, manifests } = require('./plugin-checks');

const CHECKS = Object.freeze({
  'tests/hygiene.test.js': hygiene,
  'tests/codex-manifests.test.js': manifests,
});
const SHA = /^[a-f0-9]{40}$/;
const MAX_BUFFER = 64 * 1024 * 1024;
const GIT_OPTIONS = {
  env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  timeout: 10000, maxBuffer: MAX_BUFFER,
};
const git = (dir, args, opts) => TG.out(['-C', dir, ...args], { ...GIT_OPTIONS, ...opts });

function tree(wt, head) {
  const bytes = git(wt, ['ls-tree', '-r', '-z', '--full-tree', head]);
  const result = bytes.toString('utf8');
  if (!Buffer.from(result).equals(bytes) || (result && !result.endsWith('\0'))) {
    throw Error('invalid Git tree data');
  }
  return result.split('\0').filter(Boolean).map((record) => {
    const m = /^(\d+) (blob|commit) ([a-f0-9]{40})\t([\s\S]+)$/.exec(record);
    if (!m || m[4].split('/').some((part) => !part || ['.', '..', '.git'].includes(part.toLowerCase()))) {
      throw Error('unsupported path or entry in the Git tree');
    }
    return { mode: m[1], type: m[2], oid: m[3], name: m[4] };
  });
}

// Read the ordinary blobs from the inventory in one Git process.
function blobs(wt, entries) {
  const ids = [...new Set(entries.map((e) => e.oid))];
  const bytes = git(wt, ['cat-file', '--batch'], { input: ids.map((id) => id + '\n').join('') });
  const result = new Map();
  let start = 0;
  for (const id of ids) {
    const end = bytes.indexOf(10, start);
    if (end < 0) throw Error(`missing blob header for ${id}`);
    const header = /^([a-f0-9]{40}) blob (\d+)$/.exec(bytes.subarray(start, end).toString());
    if (!header || header[1] !== id) throw Error(`cannot read blob ${id}`);
    const next = end + 1 + Number(header[2]);
    if (bytes[next] !== 10) throw Error(`truncated blob ${id}`);
    result.set(id, bytes.subarray(end + 1, next));
    start = next + 1;
  }
  if (start !== bytes.length) throw Error('unexpected Git blob data');
  return result;
}

function snapshot(entries, content) {
  const files = new Map(entries.map(({ name, oid }) => [name, content.get(oid)]));
  const directories = new Map();
  for (const name of files.keys()) {
    let dir = '';
    const parts = name.split('/');
    for (const [index, part] of parts.entries()) {
      if (!directories.has(dir)) directories.set(dir, new Map());
      directories.get(dir).set(part, { name: part, isFile: index === parts.length - 1 });
      dir = dir ? dir + '/' + part : part;
    }
  }
  return {
    files: [...files.keys()],
    read: (name) => files.get(name)?.toString('utf8') ?? '',
    exists: (name) => files.has(name) || directories.has(name),
    entries: (dir) => [...(directories.get(dir)?.values() ?? [])],
    regular: (name) => files.has(name),
  };
}

// A single immutable inventory backs both rules. Reject unsupported modes before asking Git for any blob.
function commitChecks(wt, head, names = Object.keys(CHECKS)) {
  if (typeof head !== 'string' || !SHA.test(head)) throw Error('a full commit SHA is required');
  if (git(wt, ['rev-parse', '--verify', head + '^{commit}'], { encoding: 'utf8' }).trim() !== head) {
    throw Error('the SHA must name a commit');
  }
  const entries = tree(wt, head);
  const unsupported = entries.filter(({ mode, type }) => type !== 'blob' || (mode !== '100644' && mode !== '100755'));
  if (unsupported.length) {
    const failures = unsupported.map(({ name, mode }) => `unsupported Git mode ${mode}: ${JSON.stringify(name)}`);
    return names.map((name) => ({ name, failures }));
  }
  const view = snapshot(entries, blobs(wt, entries));
  return names.map((name) => {
    const failures = [];
    CHECKS[name](view, (label, ok, detail) => { if (!ok) failures.push(detail ? `${label}: ${detail}` : label); });
    if (!view.regular(name)) failures.push(`${name} must be a regular file in the commit`);
    return { name, failures };
  });
}

module.exports = { CHECKS, SHA, MAX_BUFFER, git, tree, commitChecks };
