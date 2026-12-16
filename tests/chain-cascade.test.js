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
  const p = spawnSync(process.execPath, [cli, 'status', ...args, '--config', cfg], {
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
    diagnosis: 'review', evidence: 'log', next: 'none', route: 'closed' });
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
    const fs = require('fs'), rename = fs.renameSync;
    fs.renameSync = (src, dst) => {
      if (dst.endsWith('cascade-ack-' + process.argv[5] + '.json')) {
        require('child_process').execFileSync(process.execPath, [process.argv[1], 'status', process.argv[3],
          '--wake', '--config', process.argv[7]], { env: { ...process.env, CODEX_HOME: ${JSON.stringify(other.codexHome)} } });
      }
      rename(src, dst);
    };
  `);
  assert.equal(interrupt([id(1), '--ack', reopened.digest]).status, 4);
  assert.equal(event(target, 1), undefined);
  const moved = event(other, 1);
  assert.equal(moved.stops[0].stage, 'closed');
  ack(other, 1, moved.digest);
  const source = fs.readFileSync(path.resolve(__dirname, '../skills/coordinator/SKILL.md'), 'utf8');
  const code = source.match(/\x60{3}js\n(\/\/ cascade adapter[\s\S]*?)\n\x60{3}/)[1];
  const notices = [];
  const execute = new Function('tools', 'notify', 'return (async()=>{' + code + '})()');
  execute({ exec_command: async ({ cmd }) => {
    assert.match(cmd, /status --inbox --cascade .* --config .* --watch /);
    return { session_id: 7, output: JSON.stringify(first).slice(0, 10) };
  },
    write_stdin: async () => ({ exit_code: 0, output: JSON.stringify(first).slice(10) }) },
    item => notices.push(item)).then(() => assert.deepEqual(notices, [first]));
} finally { fs.rmSync(root, { recursive: true, force: true }); }
