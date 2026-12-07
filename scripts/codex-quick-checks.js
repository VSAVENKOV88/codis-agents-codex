'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readNoFollow } = require('./commit-service');
const { CHECKS, SHA, MAX_BUFFER, git, tree, commitChecks } = require('./plugin-commit-checks');
const line = (dir, ...args) => git(dir, args, { encoding: 'utf8' }).trimEnd();
const commonDir = (dir) => fs.realpathSync(line(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'));

function identity(wt, repo, branch, head) {
  if (!SHA.test(head)) throw Error('a full commit SHA is required');
  if (commonDir(wt) !== commonDir(repo) || fs.realpathSync(wt) !== fs.realpathSync(line(wt, 'rev-parse', '--show-toplevel'))) {
    throw Error('worktree does not belong to the configured repository');
  }
  const actual = line(wt, 'rev-parse', '--verify', 'HEAD^{commit}');
  const ref = git(wt, ['rev-parse', '--symbolic-full-name', 'HEAD'], { encoding: 'utf8' }).trimEnd();
  if (actual !== head || ref !== `refs/heads/${branch}`) {
    throw Error(`expected ${branch} at ${head}, found ${ref} at ${actual}`);
  }
}

function check(task, wt, repo, branch, head) {
  identity(wt, repo, branch, head);
  const checks = commitChecks(wt, head);
  identity(wt, repo, branch, head);
  return { task, head, checks };
}

const blobId = (bytes) => crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

function matchesNormalizedText(wt, entry, bytes) {
  const text = bytes.toString('latin1');
  const normalized = text.replace(/\r\n/g, '\n');
  if (normalized === text || blobId(Buffer.from(normalized, 'latin1')) !== entry.oid) return false;

  // Git reports attributes and binary classification without running a clean filter.
  const attrs = git(wt, ['check-attr', '-z', 'text', 'crlf', 'eol', 'filter', 'working-tree-encoding',
    '--', entry.name], { encoding: 'utf8' }).split('\0');
  const [treatment, legacy, eol, filter, encoding] = attrs.filter((_, i) => i % 3 === 2);
  const unspecified = (value) => value === 'unspecified' || value === 'unset';
  if (!unspecified(filter) || !unspecified(encoding) || treatment === 'unset') return false;
  if (treatment !== 'auto') {
    if (treatment === 'set') return true;
    if (legacy === 'unset') return false;
    if (eol === 'lf' || eol === 'crlf' || legacy === 'set' || legacy === 'input') return true;
    // Only the scalar config query uses the user's Git configuration scopes.
    const env = { PATH: process.env.PATH, GIT_TERMINAL_PROMPT: '0' };
    for (const key of ['HOME', 'XDG_CONFIG_HOME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM']) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    const auto = git(wt, ['config', '--type=bool-or-str', '--default', 'false', '--get', 'core.autocrlf'], { env, encoding: 'utf8' });
    if (!/^(?:true|input)$/i.test(auto.trimEnd())) return false;
  }
  const info = git(wt, ['--literal-pathspecs', 'ls-files', '--eol', '-z', '--', entry.name], { encoding: 'utf8' });
  return /^i\/lf\s+w\/crlf\s/.test(info);
}

function verifyGitlink(file, oid) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory()) throw Error('expected a submodule directory');
  if (fs.readdirSync(file).length === 0) return;
  if (line(file, 'rev-parse', '--show-toplevel') !== file || line(file, 'rev-parse', '--verify', 'HEAD^{commit}') !== oid) {
    throw Error('submodule checkout differs from the recorded commit');
  }
  verifyTree(file, oid);
  const [untracked] = untrackedPaths(file);
  if (untracked) throw Error(`untracked files in submodule: ${JSON.stringify(untracked)}`);
}

// Checkout cleanliness is independent of the commit verdict. Compare the index and tracked content
// without running checkout filters or trusting Git's index stat cache.
function verifyTree(wt, head) {
  if (git(wt, ['diff-index', '--cached', '--name-only', '--ignore-submodules=none',
    '--no-renames', '--no-ext-diff', '--no-textconv', head, '--']).length) {
    throw Error('the index differs from the checked commit');
  }
  const root = fs.realpathSync(wt);
  for (const entry of tree(wt, head)) {
    const file = path.join(root, entry.name);
    if (fs.realpathSync(path.dirname(file)) !== path.dirname(file)) throw Error(`linked parent of ${entry.name}`);
    if (entry.mode === '160000') {
      try { verifyGitlink(file, entry.oid); } catch (e) { throw Error(`${entry.name}: ${e.message}`); }
      continue;
    }
    let bytes;
    if (entry.mode === '120000' && fs.lstatSync(file).isSymbolicLink()) {
      bytes = fs.readlinkSync(file, 'buffer');
    } else if (entry.mode === '100644' || entry.mode === '100755') {
      if (!fs.lstatSync(file).isFile()) throw Error(`expected a regular file: ${entry.name}`);
      const result = readNoFollow(file, MAX_BUFFER);
      if (result.error) throw Error(`${entry.name}: ${result.error}`);
      if (Boolean(result.st.mode & 0o100) !== (entry.mode === '100755')) throw Error(`mode differs: ${entry.name}`);
      bytes = result.bytes;
      if (blobId(bytes) === entry.oid || matchesNormalizedText(wt, entry, bytes)) continue;
    }
    if (!bytes || blobId(bytes) !== entry.oid) {
      throw Error(`tracked path differs: ${entry.name}`);
    }
  }
}

function verifyTracked(wt, repo, branch, head) {
  identity(wt, repo, branch, head);
  verifyTree(wt, head);
  identity(wt, repo, branch, head);
}

function untrackedPaths(wt, ...options) {
  const list = (args) => git(wt, ['ls-files', '--others', '-z', ...args], { encoding: 'utf8' })
    .split('\0').filter(Boolean);
  // New ignore rules can hide themselves and other inputs from the standard listing.
  const rules = list(['--', ':(glob)**/.gitignore']);
  return [...new Set([...rules, ...list(['--exclude-standard', ...options])])];
}

function verifyHandoff(wt, repo, branch, head) {
  verifyTracked(wt, repo, branch, head);
  const [untracked] = untrackedPaths(wt);
  if (untracked) throw Error(`untracked path at tester handoff: ${JSON.stringify(untracked)}`);
}

function preflight(wt, repo, branch) {
  verifyTracked(wt, repo, branch, line(wt, 'rev-parse', '--verify', 'HEAD^{commit}'));
  return untrackedPaths(wt, '--directory').map((name) => `?? ${JSON.stringify(name)}`);
}

module.exports = { CHECKS, verifyHandoff, preflight };
if (require.main === module) {
  try {
    console.log(JSON.stringify(check(...process.argv.slice(2))));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
