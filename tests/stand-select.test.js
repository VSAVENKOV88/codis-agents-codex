'use strict';
// Real Git, local probe stubs and no stand lifecycle calls.
require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const test = require('node:test');
const TG = require('../scripts/trusted-git');
const { selectStand } = require('../scripts/stand');

const secret = 'PRIVATE_PROBE_OUTPUT';
const quote = s => "'" + s.replace(/'/g, "'\\''") + "'";
const git = (cwd, ...args) => execFileSync('git', [
  '-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args,
], { encoding: 'utf8' }).trim();

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stand-select-')));
  const repo = path.join(root, 'repo');
  const wt = path.join(root, 'task');
  const calls = path.join(root, 'calls');
  const writes = path.join(root, 'writes');
  const probeCwd = path.join(root, 'probe');
  fs.mkdirSync(repo);
  fs.mkdirSync(probeCwd);
  git(repo, 'init', '-q', '-b', 'main');
  function put(dir, name, value) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  }
  function commit(dir, changes) {
    for (const [file, value] of Object.entries(changes)) {
      if (value === null) fs.unlinkSync(path.join(dir, file));
      else put(dir, file, value);
      git(dir, 'add', '--', file);
    }
    git(dir, 'commit', '-qm', 'fixture change');
    return git(dir, 'rev-parse', 'HEAD');
  }
  const base = commit(repo, { 'compose.yml': 'base', 'package.json': '{}' });
  const image = commit(repo, { 'image-notes': 'built' });
  git(repo, 'worktree', 'add', '-q', '--detach', wt, base);
  const head = commit(wt, { 'app.js': 'task' });
  const probe = (name, body) => `printf '%s %s\\n' ${name} "$PWD" >> ${quote(calls)}; ${body}`;
  const mutation = `touch ${quote(writes)}`;
  const stand = {
    project: 'fixture', ports: [], cwd: probeCwd,
    imageFiles: ['package.json', 'compose.yml'],
    status: probe('status', `echo '\u0413\u043e\u0442\u043e\u0432\u043e ${head}'`),
    imageBase: probe('imageBase', `echo ${image}`),
    up: mutation, reset: mutation, deploy: mutation + ' # {wt}', down: mutation,
  };
  const config = { repoDir: repo, configPath: path.join(root, 'launch.json'), stand };
  const env = { ...process.env };
  const observed = [];
  const original = TG.run;
  let intercept;
  TG.run = (args, opts) => {
    observed.push(args);
    return intercept?.(args, opts) ?? original(args, opts);
  };
  t.after(() => {
    TG.run = original;
    try {
      assert.equal(fs.existsSync(writes), false, 'no lifecycle commands invoked');
      assert.ok(observed.every(args => ['rev-parse', 'cat-file', 'diff'].includes(args[2]) ||
        (args[2] === 'merge-base' && args[3] === '--is-ancestor')),
        'only read-only Git commands invoked');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  const log = () => fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trimEnd().split('\n') : [];
  function select(overrides = {}, { headAfter = git(wt, 'rev-parse', 'HEAD') } = {}) {
    const before = git(wt, 'status', '--porcelain=v1');
    const result = selectStand({
      needsDocker: true, launchConfig: { config, errors: [] }, stackDeclared: true,
      worktree: wt, baseSha: base, headSha: head, env, ...overrides,
    });
    assert.equal(git(wt, 'rev-parse', 'HEAD'), headAfter);
    assert.equal(git(wt, 'status', '--porcelain=v1'), before);
    assert.equal(JSON.stringify(result).includes(secret), false);
    return result;
  }
  return { repo, wt, base, image, head, stand, config, env, put, commit, probe, select, log, observed,
    intercept: fn => { intercept = fn; } };
}

function expect(result, decision, reason, evidence = {}) {
  assert.deepEqual(result, {
    decision, reason, coordinator: decision === 'unavailable',
    baseSha: null, headSha: null, imageBase: null, taskFiles: null, freshnessFiles: null, ...evidence,
  });
}
const snapshot = f => ({ baseSha: f.base, headSha: f.head });
const failed = { status: 1, stderr: secret, stdout: '' };

test('1: skip without Docker before reading any inputs', () => {
  expect(selectStand({ needsDocker: false }), 'skip', 'docker-not-needed');
});

test('2–3: without a stand, require an explicitly declared stack', t => {
  const f = fixture(t);
  delete f.config.stand;
  expect(f.select(), 'own-stack-required', 'no-shared-stand', snapshot(f));
  expect(f.select({ stackDeclared: false }), 'unavailable', 'stack-not-declared', snapshot(f));
  assert.deepEqual(f.log(), []);
});

test('4–5: explicit launch config wins over branch and environment', t => {
  const f = fixture(t);
  const branchConfig = { ...f.config, stand: { ...f.stand, status: f.stand.up, imageFiles: ['app.js'] } };
  const file = '.claude/codis-agents.json';
  const head = f.commit(f.wt, { [file]: JSON.stringify(branchConfig) });
  f.env.CODIS_AGENTS_CONFIG = path.join(f.wt, file);
  f.env.CLAUDE_PROJECT_DIR = f.wt;
  f.env.GIT_DIR = path.join(f.repo, '.git');
  f.stand.status += `; test "$CODIS_AGENTS_CONFIG" = ${quote(f.config.configPath)}`;
  for (const launchConfig of [undefined, { config: branchConfig, errors: [secret] }, { config: {}, errors: [] }]) {
    expect(f.select({ headSha: head, launchConfig }), 'unavailable', 'invalid-launch-config');
  }
  assert.deepEqual(f.log(), []);
  expect(f.select({ headSha: head }), 'shared-stand', 'image-fresh', {
    baseSha: f.base, headSha: head, imageBase: f.image, taskFiles: [], freshnessFiles: [],
  });
  assert.deepEqual(f.log(), ['status', 'imageBase'].map(name => name + ' ' + f.stand.cwd));
});

test('6–7, 17: compare committed trees, ignoring dirty files and status text', t => {
  const f = fixture(t);
  delete f.stand.cwd;
  f.put(f.wt, 'package.json', 'staged');
  git(f.wt, 'add', '--', 'package.json');
  f.put(f.wt, 'compose.yml', 'unstaged');
  expect(f.select(), 'shared-stand', 'image-fresh', {
    ...snapshot(f), imageBase: f.image, taskFiles: [], freshnessFiles: [],
  });
  assert.deepEqual(f.log(), ['status', 'imageBase'].map(name => name + ' ' + f.repo));
  const diffs = f.observed.filter(args => args[2] === 'diff');
  assert.equal(diffs.length, 2);
  assert.ok(diffs[0].includes(f.base + '...' + f.head));
  assert.deepEqual(diffs[1].slice(-3), [f.image, f.base, '--']);
});

test('8–9: nested manifests require a stack before probes run', t => {
  const f = fixture(t);
  const head = f.commit(f.wt, { 'web/package.json': '{}' });
  f.stand.imageBase = f.probe('imageBase', 'exit 1');
  const evidence = { baseSha: f.base, headSha: head, taskFiles: ['web/package.json'] };
  expect(f.select({ headSha: head }), 'own-stack-required', 'task-image-changed', evidence);
  expect(f.select({ headSha: head, stackDeclared: false }), 'unavailable', 'stack-not-declared', evidence);
  assert.deepEqual(f.log(), []);
});

test('10–11: deletion and each direction of rename count', t => {
  const f = fixture(t);
  let head = f.commit(f.wt, { 'compose.yml': null });
  expect(f.select({ headSha: head }), 'own-stack-required', 'task-image-changed', {
    baseSha: f.base, headSha: head, taskFiles: ['compose.yml'],
  });
  for (const [from, to] of [['package.json', 'manifest'], ['manifest', 'package.json']]) {
    const base = git(f.wt, 'rev-parse', 'HEAD');
    git(f.wt, 'mv', from, to);
    git(f.wt, 'commit', '-qm', 'rename');
    head = git(f.wt, 'rev-parse', 'HEAD');
    expect(f.select({ baseSha: base, headSha: head }), 'own-stack-required', 'task-image-changed', {
      baseSha: base, headSha: head, taskFiles: ['package.json'],
    });
  }
  assert.deepEqual(f.log(), []);
});

test('12: path globs preserve spaces and newlines', t => {
  const f = fixture(t);
  f.stand.imageFiles = ['docker/*/file?.txt', 'images/**/data*.txt'];
  const matches = ['docker/a b/file1.txt', 'images/a/deep\npath/data\nlog.txt'];
  const head = f.commit(f.wt, Object.fromEntries([
    ...matches, 'docker/deep/a/file1.txt', 'docker/a/b/file1.txt', 'docker/a/file12.txt', 'else/images/data.txt',
  ].map(p => [p, 'fixture'])));
  expect(f.select({ headSha: head }), 'own-stack-required', 'task-image-changed', {
    baseSha: f.base, headSha: head, taskFiles: matches,
  });
  assert.deepEqual(f.log(), []);
});

test('13: stale image retains the confirmed SHA and removed compose path', t => {
  const f = fixture(t);
  const imageBase = f.commit(f.repo, { 'compose.yml': null, 'renamed.yml': 'base' });
  f.stand.imageBase = f.probe('imageBase', 'echo ' + imageBase);
  expect(f.select(), 'unavailable', 'image-stale', {
    ...snapshot(f), imageBase, taskFiles: [], freshnessFiles: ['compose.yml'],
  });
  assert.deepEqual(f.observed.find(args => args.includes(imageBase) && args[2] === 'diff').slice(-3),
    [imageBase, f.base, '--']);
});

test('14–16: missing rules, missing imageBase and failing status refuse the shared stand', t => {
  const f = fixture(t);
  const imageBase = f.stand.imageBase;
  delete f.stand.imageBase;
  const evidence = { ...snapshot(f), taskFiles: [] };
  expect(f.select(), 'unavailable', 'imageBase not configured', evidence);
  f.stand.imageBase = imageBase;
  const rules = f.stand.imageFiles;
  f.stand.imageFiles = [];
  expect(f.select(), 'unavailable', 'no image files configured', evidence);
  assert.deepEqual(f.log(), []);
  f.stand.imageFiles = rules;
  f.stand.status = f.probe('status', 'echo ' + secret + '; exit 9');
  expect(f.select(), 'unavailable', 'status exit 9', evidence);
  const cwd = f.stand.cwd;
  f.stand.cwd = path.join(f.wt, 'missing');
  expect(f.select(), 'unavailable', 'status exit unavailable', evidence);
  assert.deepEqual(f.log(), ['status ' + cwd]);
});

test('18–20: only a successful imageBase probe returning a full commit SHA proves the image', t => {
  const f = fixture(t);
  const evidence = { ...snapshot(f), taskFiles: [] };
  f.stand.imageBase = f.probe('imageBase', 'echo ' + secret + ' >&2; exit 4');
  expect(f.select(), 'unavailable', 'imageBase exit 4', evidence);
  for (const value of [f.image.slice(0, 7), 'main', f.image + '\n' + secret, f.image + ' ' + secret]) {
    f.stand.imageBase = f.probe('imageBase', 'printf "%s\\n" ' + quote(value));
    expect(f.select(), 'unavailable', 'imageBase must return one full commit SHA', evidence);
  }
  git(f.repo, 'tag', '-a', 'annotated', '-m', 'fixture', f.image);
  for (const value of [git(f.repo, 'rev-parse', 'annotated'), git(f.repo, 'rev-parse', 'HEAD:compose.yml'), 'a'.repeat(40)]) {
    f.stand.imageBase = f.probe('imageBase', 'echo ' + value);
    expect(f.select(), 'unavailable', 'imageBase commit unavailable', evidence);
  }
  assert.equal(f.log().length, 16);
});

test('21: reject non-worktrees and inputs that are not exact commits', t => {
  const f = fixture(t);
  expect(f.select({ worktree: f.stand.cwd }), 'unavailable', 'invalid-worktree');
  expect(f.select({ baseSha: 'HEAD' }), 'unavailable', 'invalid-task-base');
  expect(f.select({ baseSha: git(f.repo, 'rev-parse', 'HEAD:compose.yml') }), 'unavailable', 'invalid-task-base');
  expect(f.select({ headSha: 'a'.repeat(40) }), 'unavailable', 'invalid-task-head', { baseSha: f.base });
  assert.deepEqual(f.log(), []);
});

test('22–23: failed task and freshness diffs are distinct from empty diffs', t => {
  const f = fixture(t);
  f.intercept(args => args.includes(f.base + '...' + f.head) ? failed : undefined);
  expect(f.select(), 'unavailable', 'task-diff-failed', snapshot(f));
  assert.deepEqual(f.log(), []);
  f.intercept(args => args[2] === 'diff' && args.includes(f.image) ? failed : undefined);
  expect(f.select(), 'unavailable', 'cannot compare image trees', {
    ...snapshot(f), imageBase: f.image, taskFiles: [],
  });
});

test('24: reject HEAD mismatch before probes and after a probe changes HEAD', t => {
  const f = fixture(t);
  expect(f.select({ headSha: f.base }), 'unavailable', 'head-changed', {
    baseSha: f.base, headSha: f.base, observedHead: f.head,
  });
  assert.deepEqual(f.log(), []);
  // Update only the fixture's detached HEAD so its index and worktree keep their layout.
  f.stand.status = f.probe('status', `git -C ${quote(f.wt)} update-ref --no-deref HEAD ${f.image}`);
  const result = selectStand({
    needsDocker: true, launchConfig: { config: f.config, errors: [] }, stackDeclared: true,
    worktree: f.wt, baseSha: f.base, headSha: f.head, env: f.env,
  });
  assert.equal(git(f.wt, 'rev-parse', 'HEAD'), f.image);
  expect(result, 'unavailable', 'head-changed', {
    ...snapshot(f), observedHead: f.image, imageBase: f.image, taskFiles: [], freshnessFiles: [],
  });
});

test('25: failed final HEAD read overrides an own-stack result without probes', t => {
  const f = fixture(t);
  delete f.config.stand;
  let reads = 0;
  f.intercept(args => args.includes('HEAD^{commit}') && ++reads === 2 ? failed : undefined);
  expect(f.select(), 'unavailable', 'head-read-failed', snapshot(f));
  assert.deepEqual(f.log(), []);
});

test('26: independent calls and repeat use their own inputs', t => {
  const f = fixture(t);
  const other = path.join(f.repo, '..', 'other');
  git(f.repo, 'worktree', 'add', '-q', '--detach', other, f.base);
  const shared = { ...snapshot(f), imageBase: f.image, taskFiles: [], freshnessFiles: [] };
  expect(f.select(), 'shared-stand', 'image-fresh', shared);
  expect(f.select({
    launchConfig: { config: { repoDir: f.repo }, errors: [] }, worktree: other, headSha: f.base,
  }), 'own-stack-required', 'no-shared-stand', { baseSha: f.base, headSha: f.base });
  expect(f.select(), 'shared-stand', 'image-fresh', shared);
  assert.equal(f.log().length, 4);
});

test('diverged history uses the merge base for task changes and the pinned base for freshness', t => {
  const f = fixture(t);
  const baseSha = f.commit(f.repo, { 'compose.yml': 'new task base' });
  f.stand.imageBase = f.probe('imageBase', 'echo ' + baseSha);
  expect(f.select({ baseSha }), 'shared-stand', 'image-fresh', {
    baseSha, headSha: f.head, imageBase: baseSha, taskFiles: [], freshnessFiles: [],
  });
  assert.deepEqual(f.log(), ['status', 'imageBase'].map(name => name + ' ' + f.stand.cwd));
});

test('unrelated commits fail the real Git comparison before either probe', t => {
  const f = fixture(t);
  const tree = git(f.repo, 'rev-parse', 'HEAD^{tree}');
  const baseSha = git(f.repo, 'commit-tree', tree, '-m', 'unrelated root');
  expect(f.select({ baseSha }), 'unavailable', 'task-diff-failed', { baseSha, headSha: f.head });
  assert.deepEqual(f.log(), []);
});

test('task diff includes a changed gitlink even when Git is configured to ignore submodules', t => {
  const f = fixture(t);
  const baseSha = commitGitlink(f, f.wt, f.base);
  const headSha = commitGitlink(f, f.wt, f.image);
  expect(f.select({ baseSha, headSha }), 'own-stack-required', 'task-image-changed', {
    baseSha, headSha, taskFiles: ['vendor/lib'],
  });
  assert.deepEqual(f.log(), []);
});

test('freshness includes a changed gitlink even when Git is configured to ignore submodules', t => {
  const f = fixture(t);
  const baseSha = commitGitlink(f, f.wt, f.base);
  const headSha = f.commit(f.wt, { 'app.js': 'ordinary task change' });
  const imageBase = commitGitlink(f, f.repo, f.image);
  f.stand.imageBase = f.probe('imageBase', 'echo ' + imageBase);
  expect(f.select({ baseSha, headSha }), 'unavailable', 'image-stale', {
    baseSha, headSha, imageBase, taskFiles: [], freshnessFiles: ['vendor/lib'],
  });
});

function commitGitlink(f, dir, sha) {
  f.stand.imageFiles = ['vendor/lib'];
  git(dir, 'config', 'diff.ignoreSubmodules', 'all');
  git(dir, 'config', 'submodule.lib.ignore', 'all');
  git(dir, 'update-index', '--add', '--cacheinfo', '160000,' + sha + ',vendor/lib');
  return f.commit(dir, { '.gitmodules': '[submodule "lib"]\n\tpath = vendor/lib\n\turl = ./lib\n' });
}

test('unchanged gitlinks allow the shared stand even with submodule ignore configured', t => {
  const f = fixture(t);
  const baseSha = commitGitlink(f, f.wt, f.base);
  const headSha = f.commit(f.wt, { 'app.js': 'ordinary task change' });
  const imageBase = commitGitlink(f, f.repo, f.base);
  f.stand.imageBase = f.probe('imageBase', 'echo ' + imageBase);
  expect(f.select({ baseSha, headSha }), 'shared-stand', 'image-fresh', {
    baseSha, headSha, imageBase, taskFiles: [], freshnessFiles: [],
  });
  assert.deepEqual(f.log().map(line => line.split(' ')[0]), ['status', 'imageBase']);
});

test('pinned Git ignores caller repositories and replacement objects and disables lazy fetch', t => {
  const f = fixture(t);
  const replacement = f.commit(f.repo, { 'compose.yml': 'replacement image' });
  git(f.repo, 'replace', f.image, replacement);
  assert.equal(git(f.repo, 'show', f.image + ':compose.yml'), 'replacement image');
  f.env.GIT_DIR = path.join(f.repo, '.git');
  f.env.GIT_NO_LAZY_FETCH = '0';
  f.intercept((args, { env }) => {
    assert.equal(env.GIT_NO_LAZY_FETCH, '1', 'pinned reads must not fetch missing objects');
  });
  expect(f.select(), 'shared-stand', 'image-fresh', {
    ...snapshot(f), imageBase: f.image, taskFiles: [], freshnessFiles: [],
  });
});

test('freshness matches globstar across a newline in a nested directory', t => {
  const f = fixture(t);
  const file = 'images/a/deep\npath/data\nlog.txt';
  f.stand.imageFiles = ['images/**/data*.txt'];
  const imageBase = f.commit(f.repo, { [file]: 'stale image input' });
  f.stand.imageBase = f.probe('imageBase', 'echo ' + imageBase);
  expect(f.select(), 'unavailable', 'image-stale', {
    ...snapshot(f), imageBase, taskFiles: [], freshnessFiles: [file],
  });
});
