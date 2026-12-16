'use strict';
require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'writers-')));
const cli = require.resolve('../scripts/chain-run');
const cfg = path.join(root, 'config.json'), hook = path.join(root, 'hook.js');
const put = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const target = { thread: 'first', codexHome: root, bin: path.join(root, 'codex'), generation: 'initial' };
const other = path.join(root, 'other');
const children = new Set();

async function check(mode, n) {
  const id = '20261216T123000Z-00000' + n.toString(16), dir = path.join(root, 'runs', id);
  const task = path.join(dir, 'tasks/a.json'), report = path.join(dir, 'input.json');
  fs.mkdirSync(path.dirname(task), { recursive: true });
  put(path.join(dir, 'request.json'), { runId: id, host: 'codex', coordinatorVersion: 1,
    args: { config: { sharedDir: root }, tasks: [{ key: 'a' }, { key: 'b' }] }, cascade: { id: 'wave', target } });
  put(path.join(dir, 'run.json'), { pid: process.pid, lstart: 'Wed Dec 16 12:00:00 2026' });
  put(task, { state: 'ended', result: { task: 'a', status: 'stopped', why: 'review' } });
  put(path.join(dir, 'tasks/b.json'), { state: 'running' });
  const env = home => ({ ...process.env, PATH: root + ':' + process.env.PATH,
    CODEX_THREAD_ID: target.thread, CODEX_HOME: home });
  const args = cmd => [...cmd, '--config', cfg];
  const wake = ['status', id, '--wake'], handoff = ['handoff', '--report', report, '--run', id];
  function run(home, cmd, rc) {
    const p = spawnSync(process.execPath, [cli, ...args(cmd)], { env: env(home), encoding: 'utf8' });
    if (cmd.includes('--inbox') && mode === 'missing' && cmd.includes('--cascade')) {
      assert.equal(p.status, 4);
      const box = JSON.parse(p.stdout);
      assert.deepEqual(box.errors, [{ runId: id, error: 'unverified publication' }]);
      return box;
    }
    assert.equal(p.status, rc, p.stderr);
    if (!rc) return JSON.parse(p.stdout);
  }
  const open = home => run(home, ['status', '--inbox', '--cascade', 'wave'], 0).rows.find(r => r.runId === id);
  if (mode === 'refused') {
    fs.unlinkSync(task);
    put(path.join(dir, 'refused.json'), { a: { task: 'a', status: 'refused' } });
  }
  if (mode === 'lost') {
    fs.unlinkSync(task);
    fs.unlinkSync(path.join(dir, 'run.json'));
  }
  if (mode === 'missing' || mode === 'finished') {
    const results = [{ task: 'b', status: 'done' }];
    if (mode === 'finished') results.push({ task: 'a', status: 'stopped', why: 'review' });
    put(path.join(dir, 'results.json'), { runId: id, results, exitCode: 3 });
  }
  const row = open(root);
  put(report, { token: row.token, diagnosis: 'review', evidence: 'log', next: 'none', route: 'closed' });
  const reason = { refused: 'refused', lost: 'conductor lost', missing: 'missing task result', finished: 'review' }[mode];
  if (reason) {
    assert.equal(row.reason, reason);
    const route = mode === 'lost' || mode === 'finished' ? 'owner' : 'coordinator';
    put(report, { token: row.token, diagnosis: reason, evidence: 'log', next: 'inspect', route });
    run(other, wake, mode === 'refused' ? 3 : mode === 'lost' ? 4 : 0);
    run(root, handoff, 4);
    assert.equal(fs.existsSync(row.report), false);
    assert.deepEqual(open(other), row);
    run(other, handoff, 0);
    const bytes = fs.readFileSync(row.report);
    run(root, handoff, 4);
    assert.deepEqual(fs.readFileSync(row.report), bytes);
    for (const flags of [[], ['--cascade', 'wave']]) {
      const box = run(other, ['status', '--inbox', ...flags], 0);
      assert.equal(box.routed.find(r => r.token === row.token)?.stage, route);
      assert.ok(!box.rows.some(r => r.token === row.token));
    }
    console.log({ id, reason, route, recipient: other });
    return;
  }
  function start(cmd, point) {
    const child = spawn(process.execPath, ['-r', hook, cli, ...args(cmd)], {
      env: { ...env(cmd === wake ? other : root), POINT: point, REPORT: row.report } });
    child.stdout.resume();
    child.stdin.on('error', () => {});
    const end = new Promise(resolve => child.once('close', (code, signal) => resolve(signal || code)));
    children.add(child);
    child.end = end;
    const mark = new Promise(resolve => child.stderr.on('data', data => {
      if (String(data).includes('boundary')) resolve('boundary');
    }));
    return { child, end, reached: Promise.race([mark, end]) };
  }
  if (mode === 'error') {
    assert.equal(await start(handoff, mode).end, 4);
    assert.equal(fs.existsSync(row.report), false);
    run(other, wake, 3);
    run(other, handoff, 0);
    return;
  }
  if (mode === 'interrupt') {
    assert.equal(await start(wake, mode).end, 71);
    run(root, handoff, 4);
    assert.deepEqual(open(other), row);
    assert.ok(!fs.existsSync(row.report));
    return;
  }
  const first = start(mode === 'rename' ? wake : handoff, mode);
  assert.equal(await first.reached, 'boundary');
  if (mode === 'link') {
    // A held parent must not serialize a descendant with the same task key.
    const childId = '20261216T123000Z-0000ff', childDir = path.join(root, 'runs', childId);
    fs.mkdirSync(childDir);
    const req = JSON.parse(fs.readFileSync(path.join(dir, 'request.json')));
    req.cascade.parent = id;
    req.args.tasks[0].restartOf = id;
    put(path.join(childDir, 'request.json'), { ...req, runId: childId });
    const moved = spawnSync(process.execPath, [cli, ...args(['status', childId, '--wake'])],
      { env: env(other), timeout: 5000, encoding: 'utf8' });
    assert.equal(moved.status, 4, String(moved.error || moved.stderr));
    assert.equal(JSON.parse(fs.readFileSync(path.join(childDir, 'wake-target.json'))).codexHome, other);
  }
  if (mode.startsWith('kill')) {
    first.child.kill('SIGKILL');
    assert.equal(await first.end, 'SIGKILL');
    run(other, wake, 3);
    assert.equal(!!open(other), mode === 'kill-before');
    return;
  }
  if (mode === 'staged') {
    put(task, { state: 'ended', result: { task: 'a', status: 'stopped', why: 'changed' } });
    first.child.stdin.end('x');
    assert.equal(await first.end, 4);
    assert.equal(fs.existsSync(row.report), false);
    return;
  }
  const second = start(mode === 'link' ? wake : handoff, 'compete');
  const reached = await second.reached;
  const observed = reached === 3 && !!open(other);
  first.child.stdin.end('x');
  const codes = await Promise.all([first.end, second.end]);
  assert.ok(!(observed && !open(other)), 'B saw an open stop disappear after reassignment');
  assert.deepEqual(codes, mode === 'rename' ? [3, 4] : [0, mode === 'two' ? 4 : 3]);
  assert.equal(!!open(other), mode === 'rename');
}

(async () => {
  try {
    fs.mkdirSync(other);
    put(cfg, { repoDir: root, worktreeRoot: root, sharedDir: root, guardCommand: 'true {wt}' });
    fs.writeFileSync(target.bin, '#!/bin/sh\nexit 99\n', { mode: 0o755 });
    fs.writeFileSync(path.join(root, 'ps'), `#!/bin/sh
echo "${process.pid} ${process.pid} Wed Dec 16 12:00:00 2026 fixture"
`, { mode: 0o755 });
    fs.writeFileSync(hook, `
      const fs = require('fs'), { POINT, REPORT } = process.env;
      function pause() {
        fs.writeSync(2, 'boundary');
        fs.readSync(0, Buffer.alloc(1), 0, 1, null);
      }
      const link = fs.linkSync, rename = fs.renameSync, open = fs.openSync;
      fs.linkSync = (src, dst) => {
        if (dst === REPORT && ['link', 'two', 'kill-before'].includes(POINT)) pause();
        if (dst === REPORT && POINT === 'error') throw Error('write failed');
        link(src, dst);
        if (dst === REPORT && POINT === 'kill-after') pause();
      };
      fs.renameSync = (src, dst) => {
        if (POINT === 'rename' && dst.endsWith('/wake-target.json')) pause();
        rename(src, dst);
        if (POINT === 'interrupt' && dst.endsWith('/wake-target.json')) process.exit(71);
        if (POINT === 'staged' && dst.startsWith(REPORT + '.')) pause();
      };
      // Only release the first writer once the competing process finds the lock held,
      // or finishes without waiting (the unprotected implementation).
      fs.openSync = (file, ...args) => {
        const fd = open(file, ...args);
        if (POINT === 'compete' && String(file).endsWith('/cascade-writer.lock')) {
          const probe = require('child_process').spawnSync('python3', ['-I', '-S', '-c',
            'import fcntl\\ntry: fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)\\nexcept BlockingIOError: exit_code = 7\\nelse: exit_code = 0\\nraise SystemExit(exit_code)'],
            { stdio: ['ignore', 'ignore', 'inherit', fd] });
          if (probe.status === 7) fs.writeSync(2, 'boundary');
          else if (probe.status !== 0) process.exit(71);
        }
        return fd;
      };
    `);
    const modes = ['link', 'rename', 'kill-before', 'kill-after', 'staged', 'error', 'two', 'interrupt', 'refused', 'lost', 'finished', 'missing'];
    for (const [i, mode] of modes.entries()) await check(mode, i);
  } finally {
    for (const child of children) if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    await Promise.all([...children].map(child => child.end));
    fs.rmSync(root, { recursive: true, force: true });
  }
})();
