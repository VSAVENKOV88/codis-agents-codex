'use strict';
require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-')));
const cfg = path.join(root, 'config.json'), runs = path.join(root, 'runs');
const cli = require.resolve('../scripts/chain-run');
const put = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const target = { thread: 'first', codexHome: root, bin: path.join(root, 'codex'), generation: 'initial' };
const other = { ...target, codexHome: path.join(root, 'other') };
function call(who, args, rc = 0) {
  const p = spawnSync(process.execPath, [cli, 'status', ...args, '--config', who.config || cfg], {
    encoding: 'utf8', env: { ...process.env, PATH: root + ':' + process.env.PATH,
      CODEX_THREAD_ID: who.thread, CODEX_HOME: who.codexHome, ...who.env } });
  assert.equal(p.status, rc, p.stderr + p.stdout);
  if (!rc) return JSON.parse(p.stdout);
}
const inbox = who => call(who, ['--inbox', '--cascade', 'wave']);
const id = i => '20261216T123000Z-00000' + i;
const dir = i => path.join(runs, id(i));
const done = { task: 'b', status: 'done' };
const stop = { task: 'a', status: 'stopped', why: 'review' };
function publish(i, results, extra) {
  put(path.join(dir(i), 'results.json'), { runId: id(i), results, exitCode: results.some(r => r.status !== 'done') ? 3 : 0, extra });
}
try {
  fs.mkdirSync(other.codexHome);
  fs.writeFileSync(target.bin, '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  put(cfg, { repoDir: root, worktreeRoot: root, sharedDir: root, guardCommand: 'true {wt}' });
  for (let i = 0; i < 6; i++) {
    fs.mkdirSync(dir(i), { recursive: true });
    put(path.join(dir(i), 'request.json'), { runId: id(i), host: 'codex', coordinatorVersion: 1,
      args: { config: { sharedDir: root }, tasks: i === 1 ? [{ key: 'a' }, { key: 'b' }] : [{ key: 'b' }] },
      ...(i && { cascade: { id: i === 5 ? 'else' : 'wave', target } }) });
    publish(i, i === 1 ? [stop, done] : [done]);
  }
  const first = inbox(target);
  assert.equal(first.events.length, 4);
  assert.equal(first.rows.length, 1);
  assert.deepEqual(inbox(target), first);
  assert.equal(inbox(other).events.length, 0);
  assert.equal(inbox({ ...target, thread: 'other' }).rows.length, 0);
  const event = (who, i) => inbox(who).events.find(x => x.runId === id(i));
  const ack = (who, i, digest, rc) => call(who, [id(i), '--ack', digest], rc);
  const mixed = event(target, 1).digest;
  ack(other, 1, mixed, 4);
  ack(target, 1, mixed);
  ack(target, 1, mixed);
  assert.equal(event(target, 1), undefined);
  assert.equal(inbox(target).rows.length, 1);
  require('../scripts/chain-coordinator').record(first.rows[0], { token: first.rows[0].token,
    diagnosis: 'review', evidence: 'log', next: 'none', route: 'closed' }, { CODEX_THREAD_ID: target.thread, CODEX_HOME: root });
  publish(1, [stop, done], 'changed');
  ack(target, 1, mixed, 4);
  assert.equal(inbox(target).rows.length, 0);
  assert.ok(event(target, 1));
  const old = event(target, 2).digest;
  call(other, [id(2), '--wake']);
  assert.equal(event(target, 2), undefined);
  const current = event(other, 2).digest;
  ack(target, 2, current, 4);
  ack(other, 2, current);
  assert.equal(event(other, 2), undefined);
  call(other, [id(2), '--wake']);
  assert.notEqual(event(other, 2).digest, current);
  call(target, [id(2), '--wake']);
  ack(target, 2, old, 4);
  assert.ok(event(target, 2));
  const journal = path.join(dir(1), 'analysis-' + first.rows[0].token + '.json');
  const saved = JSON.parse(fs.readFileSync(journal));
  put(journal, { ...saved, task: 'b' });
  assert.equal(inbox(target).rows.length, 1);
  put(journal, saved);
  const missing = path.join(dir(3), 'results.json');
  fs.unlinkSync(missing);
  const lost = inbox(target);
  assert.equal(lost.events.some(x => x.runId === id(3)), false);
  assert.ok(lost.rows.some(x => x.runId === id(3) && x.reason === 'conductor lost'));
  publish(3, [done]);
  const thread = '11111111-1111-4111-8111-111111111111';
  const desktop = path.join(root, '.codex', 'sessions', '2026', '12', '16');
  fs.mkdirSync(desktop, { recursive: true });
  fs.mkdirSync(path.join(other.codexHome, 'codis-review'));
  fs.writeFileSync(path.join(desktop, 'rollout-test-' + thread + '.jsonl'), '');
  const profile = { ...other, thread, env: { HOME: root, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop',
    CODEX_APP_TOOLS_PIPE_PATH: 'fixture' } };
  call(profile, [id(4), '--wake']);
  const personal = event({ ...target, thread, codexHome: path.join(root, '.codex') }, 4);
  assert.ok(personal);
  ack(profile, 4, personal.digest);
  assert.equal(event(profile, 4), undefined);
  const hook = path.join(root, 'interrupt.js');
  const before = fs.readFileSync(path.join(dir(1), 'results.json'));
  fs.writeFileSync(hook, `
    global.setTimeout = () => process.emit('SIGINT');
  `);
  const interrupt = args => spawnSync(process.execPath, ['-r', hook, cli, 'status', ...args, '--config', cfg],
    { encoding: 'utf8', env: { ...process.env, PATH: root + ':' + process.env.PATH,
      CODEX_THREAD_ID: target.thread, CODEX_HOME: root } });
  const empty = ['--inbox', '--cascade', 'empty', '--watch', '1'];
  assert.equal(interrupt(empty).status, 130);
  assert.deepEqual(call(target, empty).events, []);
  assert.deepEqual(fs.readFileSync(path.join(dir(1), 'results.json')), before);
  const reopened = event(target, 1);
  assert.equal(reopened.stops[0].stage, 'closed');
  fs.writeFileSync(hook, `
    const co = require(${JSON.stringify(require.resolve('../scripts/chain-coordinator'))});
    const lock = co.withCascadeWriter;
    co.withCascadeWriter = (...args) => {
      require('child_process').execFileSync(process.execPath, [process.argv[1], 'status', process.argv[3],
        '--wake', '--config', process.argv[7]], { env: { ...process.env, CODEX_HOME: ${JSON.stringify(other.codexHome)} } });
      return lock(...args);
    };
  `);
  assert.equal(interrupt([id(1), '--ack', reopened.digest]).status, 4);
  assert.equal(event(target, 1), undefined);
  const moved = event(other, 1);
  assert.equal(moved.stops[0].stage, 'closed');
  ack(other, 1, moved.digest);
  // The first task ends while the other is still running. Only process identity is simulated.
  const earlyDir = dir(6);
  fs.mkdirSync(path.join(earlyDir, 'tasks'), { recursive: true });
  const earlyReq = JSON.parse(fs.readFileSync(path.join(dir(1), 'request.json')));
  put(path.join(earlyDir, 'request.json'), { ...earlyReq, runId: id(6) });
  const lstart = 'Wed Dec 16 12:00:00 2026';
  put(path.join(earlyDir, 'run.json'), { pid: process.pid, lstart });
  fs.writeFileSync(path.join(root, 'ps'), `#!/bin/sh
echo "${process.pid} ${process.pid} ${lstart} fixture"
`, { mode: 0o755 });
  put(path.join(earlyDir, 'tasks/a.json'), { state: 'ended', result: stop });
  put(path.join(earlyDir, 'tasks/b.json'), { state: 'running' });
  const early = inbox(target);
  assert.equal(early.members.find(m => m.runId === id(6)).state, 'running');
  assert.ok(early.events.some(e => e.runId === id(3)));
  const row = early.rows.find(r => r.runId === id(6));
  assert.equal(row.reason, stop.why);
  const report = path.join(root, 'report.json');
  put(report, { token: row.token, diagnosis: 'review', evidence: 'log', next: 'none', route: 'closed' });
  const handoff = (who, preload = []) => spawnSync(process.execPath, [...preload, cli, 'handoff', '--report', report, '--run', id(6), '--config', cfg],
    { encoding: 'utf8', env: { ...process.env, PATH: root + ':' + process.env.PATH,
      CODEX_HOME: who.codexHome, CODEX_THREAD_ID: who.thread } });
  for (const recipient of [other, { ...target, thread: 'second' }]) {
    call(recipient, [id(6), '--wake'], 3);
    const stale = handoff(target);
    assert.equal(stale.status, 4, stale.stdout);
    assert.ok(!call(target, ['--inbox']).rows.some(r => r.runId === id(6)));
    assert.deepEqual(inbox(recipient).rows.find(r => r.runId === id(6)), row);
    call(target, [id(6), '--wake'], 3);
  }
  fs.writeFileSync(hook, `
    const fs = require('fs'), rename = fs.renameSync;
    fs.renameSync = (src, dst) => {
      rename(src, dst);
      if (!dst.startsWith(${JSON.stringify(row.report + '.')})) return;
      const switched = require('child_process').spawnSync(process.execPath,
        [process.argv[1], 'status', process.argv[6], '--wake', '--config', process.argv[8]],
        { env: { ...process.env, CODEX_HOME: ${JSON.stringify(other.codexHome)} } });
      if (switched.status !== 3) process.exit(72);
    };
  `);
  assert.equal(handoff(target, ['-r', hook]).status, 4);
  assert.deepEqual(inbox(other).rows.find(r => r.runId === id(6)), row);
  const currentRow = call(other, ['--inbox']).rows.find(r => r.runId === id(6));
  assert.deepEqual(currentRow, row);
  const accepted = handoff(other);
  assert.equal(accepted.status, 0, accepted.stderr);
  const recorded = fs.readFileSync(row.report);
  call(target, [id(6), '--wake'], 3);
  assert.equal(handoff(target).status, 4);
  assert.deepEqual(fs.readFileSync(row.report), recorded);
  const sendEarly = () => {
    const p = spawnSync(process.execPath, [cli, 'wake', earlyDir, '3', 'a'],
      { env: { ...process.env, PATH: root + ':' + process.env.PATH }, encoding: 'utf8' });
    assert.equal(p.status, 0, p.stderr);
    return inbox(target).attempts.at(-1)?.members || [];
  };
  assert.ok(!sendEarly().some(m => m.runId === id(6)), 'reported early stop was sent');
  publish(6, [stop, done]);
  const mixedMembers = sendEarly().filter(m => m.runId === id(6));
  assert.equal(mixedMembers.length, 1);
  assert.equal(mixedMembers[0].digest, event(target, 6).digest);
  ack(target, 3, early.events.find(e => e.runId === id(3)).digest);
  const final = event(target, 6);
  assert.equal(final.stops[0].stage, 'closed');
  assert.equal(final.stops[0].token, row.token);
  console.log(JSON.stringify({ thread: target.thread, early, final }));
  ack(target, 6, final.digest);
  assert.equal(event(target, 6), undefined);

  // Identical run, assignment and publication in another project must have a distinct receipt.
  const second = path.join(root, 'second');
  const twin = path.join(second, 'runs', id(5));
  fs.mkdirSync(twin, { recursive: true });
  const peer = { ...target, config: path.join(second, 'config.json') };
  put(peer.config, { repoDir: second, worktreeRoot: second, sharedDir: second, guardCommand: 'true {wt}' });
  const req = JSON.parse(fs.readFileSync(path.join(dir(5), 'request.json')));
  req.args.config.sharedDir = second;
  put(path.join(twin, 'request.json'), req);
  const publication = path.join(dir(5), 'results.json');
  fs.copyFileSync(publication, path.join(twin, 'results.json'));
  const scope = ['--inbox', '--cascade', 'else'];
  const original = call(target, scope).events[0];
  const foreign = call(peer, scope);
  assert.notEqual(foreign.events[0].digest, original.digest);
  ack(peer, 5, original.digest, 4);
  assert.deepEqual(call(peer, scope), foreign);
  ack(target, 5, original.digest);

  // A role republishes after the first empty tick, while the same CLI is still waiting.
  const role = path.join(root, 'publish.js');
  fs.writeFileSync(role, `
    const fs = require('fs'), file = process.argv[2];
    const result = JSON.parse(fs.readFileSync(file));
    fs.writeFileSync(file + '.tmp', JSON.stringify({ ...result, revision: 2 }));
    fs.renameSync(file + '.tmp', file);
  `);
  fs.writeFileSync(hook, `
    const timer = global.setTimeout;
    global.setTimeout = (...args) => {
      global.setTimeout = timer;
      require('child_process').execFileSync(process.execPath, ${JSON.stringify([role, publication])});
      return timer(...args);
    };
  `);
  const watching = interrupt([...scope, '--watch', '1']);
  assert.equal(watching.status, 0, watching.stderr);
  const live = JSON.parse(watching.stdout);
  const restored = call(target, scope);
  assert.notEqual(restored.events[0].digest, original.digest);
  ack(target, 5, original.digest, 4);
  assert.deepEqual(call(peer, scope), foreign);
  console.log(JSON.stringify({ original, live, restored, foreign }));
  // The fake queue records only deliveries that reach the executable.
  fs.writeFileSync(target.bin, '#!/bin/sh\necho "$1" >> delivered\n');
  for (const i of [2, 3]) {
    put(path.join(dir(i), 'wake-target.json'), { ...target, generation: 'last-' + i });
    const digest = event(target, i).digest;
    ack(target, i, digest);
    const previous = inbox(target).attempts.length;
    if (i === 3) publish(i, [done], 'replacement');
    const sender = spawnSync(process.execPath, [cli, 'wake', dir(i), '0'], { encoding: 'utf8' });
    assert.equal(sender.status, 0, sender.stderr);
    const attempts = inbox(target).attempts.slice(previous);
    assert.ok(!attempts.some(a => a.members.some(m => m.runId === id(i) && m.digest === digest)));
    if (i === 3) {
      assert.ok(attempts.some(a => a.members.some(m => m.digest === event(target, i).digest)));
      assert.equal(fs.readFileSync(path.join(dir(i), 'delivered'), 'utf8'), 'queue\n');
    }
  }
  const source = fs.readFileSync(path.resolve(__dirname, '../skills/coordinator/SKILL.md'), 'utf8');
  const code = source.match(/\x60{3}js\n(\/\/ cascade adapter[\s\S]*?)\n\x60{3}/)[1];
  const notices = [];
  const execute = new Function('tools', 'notify', 'return (async()=>{' + code + '})()');
  execute({ exec_command: async ({ cmd }) => {
    assert.match(cmd, /status --inbox --cascade .* --config .* --watch /);
    return { session_id: 7, output: JSON.stringify(first).slice(0, 10) };
  },
    write_stdin: async () => ({ exit_code: 0, output: JSON.stringify(first).slice(10) }) },
    item => notices.push(item)).then(() => {
    assert.deepEqual(notices, [first]);
    assert.deepEqual(live.events, restored.events, 'watch missed replacement after ACK');
  });
} finally { fs.rmSync(root, { recursive: true, force: true }); }
