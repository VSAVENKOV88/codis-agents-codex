'use strict';
require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const co = require('../scripts/chain-coordinator');
const wakePath = require.resolve('../scripts/chain-wake');
const cli = require.resolve('../scripts/chain-run');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-wake-')));
const runs = path.join(root, 'runs');
const brief = path.join(root, 'ticket', 'BRIEF.md');
fs.mkdirSync(path.dirname(brief));
const home = path.join(root, 'old home'), newHome = path.join(root, 'new home');
fs.mkdirSync(home); fs.mkdirSync(newHome);
const bin = path.join(root, 'codex'), alternateBin = path.join(root, 'unexpected-bin');
const calls = path.join(root, 'calls');
fs.writeFileSync(bin, `#!${process.execPath}
require('fs').appendFileSync(${JSON.stringify(calls)}, JSON.stringify({
  home: process.env.CODEX_HOME, argv: process.argv.slice(2), cwd: process.cwd()
}) + '\\n');
`, { mode: 0o755 });
fs.writeFileSync(alternateBin, `#!${process.execPath}
require('fs').writeFileSync(${JSON.stringify(alternateBin + '.ran')}, '');
`, { mode: 0o755 });
const target = { thread: 'original', codexHome: home, bin };
const preload = path.join(root, 'clock.js');
// Pause only the fixture process between the initial publication and its verification.
fs.writeFileSync(preload, `
const fs = require('fs'), path = require('path');
if (process.argv[2] === 'wake' || process.argv[2] === 'observe') {
  const journal = require(${JSON.stringify(require.resolve('../scripts/chain-journal'))});
  const dir = process.argv[3], original = journal.readJsonSafe;
  let captured = false;
  journal.readJsonSafe = function(file, ...args) {
    const data = original.call(this, file, ...args);
    if (!captured && file === path.join(dir, 'results.json')) {
      captured = true;
      fs.writeFileSync(path.join(dir, 'ticks'), '');
      const lock = new Int32Array(new SharedArrayBuffer(4));
      while (!fs.existsSync(path.join(dir, 'advance'))) Atomics.wait(lock, 0, 0, 5);
    }
    return data;
  };
}
`);
const put = (dir, name, data) => fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
const get = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const env = { ...process.env, CODEX_THREAD_ID: target.thread, CODEX_HOME: home };
const runCli = (dir, args = [], thread = target.thread) =>
  spawnSync(process.execPath, [cli, 'status', dir, ...args], { env: { ...env, CODEX_THREAD_ID: thread }, encoding: 'utf8' });
let seq = 0;
function fixture(status = 'stopped') {
  const runId = '20261208T123456Z-' + (++seq).toString(16).padStart(6, '0');
  const dir = path.join(runs, runId);
  fs.mkdirSync(dir, { recursive: true });
  const req = { runId, host: 'codex', args: { config: { sharedDir: root }, tasks: [{ key: 'ticket' }] } };
  const result = { runId, exitCode: status === 'done' ? 0 : 3, results: [{ task: 'ticket', status, stopHead: 'a'.repeat(40) }] };
  put(dir, 'request.json', req); put(dir, 'results.json', result); put(dir, 'wake-target.json', target);
  return { dir, req, result };
}
function report({ dir, req, result }) {
  const [row] = co.actions(dir, req, { ...result, state: 'finished' });
  co.record(row, { token: row.token, route: 'closed', diagnosis: 'cause', evidence: 'log', next: 'closed' });
  return row.report;
}
function restart(previous, pointer = 'matching') {
  const next = fixture();
  next.req.args.tasks[0].restartOf = previous.req.runId;
  put(next.dir, 'request.json', next.req);
  fs.unlinkSync(path.join(next.dir, 'results.json'));
  fs.mkdirSync(path.join(next.dir, 'tasks'));
  put(next.dir, 'tasks/ticket.json', { state: 'running' });
  const folder = pointer === 'matching' ? next.dir : previous.dir;
  fs.writeFileSync(brief, pointer === 'absent' ? '' : `run: ${next.req.runId} ${folder} pid 123 host codex\n`);
  return next.req.runId;
}
function start({ dir, result }, observer = false) {
  const code = observer ? 'wake.observe(dir)' : 'wake.launch(dir, +process.argv[2])';
  const p = spawnSync(process.execPath, ['-e',
    `const wake = require(${JSON.stringify(wakePath)}), dir = process.argv[1]; ${code}`, dir, String(result.exitCode)],
  { env: { ...env, NODE_OPTIONS: `--require=${preload}` }, encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
}
async function until(read, description) {
  for (let i = 0; i < 500; i++) {
    const value = read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(description);
}
const tick = dir => until(() => fs.existsSync(path.join(dir, 'ticks')), 'sender did not capture the publication');
const finish = async (dir) => {
  fs.writeFileSync(path.join(dir, 'advance'), '');
  const record = await until(() => {
    try {
      const row = get(dir, 'wake.json');
      return (row.suppressed || row.rc !== undefined) && row;
    } catch { return null; }
  }, 'sender did not finish');
  const sent = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse) : [];
  return { record, delivered: sent.filter(call => call.cwd === dir) };
};
const digest = dir => {
  const p = runCli(dir);
  assert.equal(p.status, 0, p.stderr);
  const digest = JSON.parse(p.stdout).wakeAckDigest;
  assert.match(digest, /^[a-f0-9]{64}$/, 'successful status exposes its digest');
  return digest;
};

async function check(group) {
  if (group === 'success') {
    const f = fixture('done'), other = fixture('done');
    start(f);
    const old = digest(f.dir);
    await tick(f.dir);
    assert.notEqual(runCli(f.dir, ['--ack', old], 'wrong').status, 0);
    assert.notEqual(runCli(f.dir, ['--ack', old], '').status, 0);
    assert.notEqual(runCli(other.dir, ['--ack', old]).status, 0);
    assert.notEqual(runCli(f.dir, ['--ack', '0'.repeat(64)]).status, 0);
    assert.equal(runCli(f.dir, ['--ack', old]).status, 0);
    fs.copyFileSync(path.join(f.dir, 'wake-ack.json'), path.join(other.dir, 'wake-ack.json'));
    start(other);
    await tick(other.dir);
    assert.equal((await finish(other.dir)).delivered.length, 1, 'copied ACK is not evidence');
    const { record, delivered } = await finish(f.dir);
    assert.equal(record.reason, 'success acknowledged');
    assert.deepEqual(delivered, []);
    const changed = fixture('done');
    const before = digest(changed.dir);
    changed.result.extra = 'fresh result';
    put(changed.dir, 'results.json', changed.result);
    assert.notEqual(runCli(changed.dir, ['--ack', before]).status, 0);
    const current = digest(changed.dir);
    assert.notEqual(current, before);
    put(changed.dir, 'wake-target.json', { ...target, codexHome: newHome });
    assert.notEqual(runCli(changed.dir, ['--ack', current]).status, 0, 'old delivery home invalidates the digest');
    assert(!fs.existsSync(path.join(changed.dir, 'wake-ack.json')));
    start(changed);
    await tick(changed.dir);
    assert.equal((await finish(changed.dir)).delivered.length, 1, 'plain status does not acknowledge success');
  } else if (group === 'stale-ack') {
    for (const timing of ['before claim', 'after claim']) {
      const f = fixture('done'), { dir } = f;
      if (timing === 'after claim') {
        start(f);
        await tick(dir);
      }
      assert.equal(runCli(dir, ['--ack', digest(dir)]).status, 0);
      f.result.extra = 'replacement publication with the same task result';
      put(dir, 'results.json', f.result);
      if (timing === 'before claim') start(f);
      const { record, delivered } = await finish(dir);
      assert.equal(record.rc, 0, timing + ': replacement must invalidate the ACK already on disk');
      assert.equal(delivered.length, 1);
    }
  } else if (group === 'current-ack') {
    for (const mode of ['new recipient ACK', 'old recipient ACK', 'new publication ACK']) {
      const f = fixture('done'), { dir } = f;
      start(f);
      await tick(dir);
      const before = digest(dir);
      assert.equal(runCli(dir, ['--ack', before]).status, 0);
      const thread = mode === 'new publication ACK' ? target.thread : 'fresh';
      if (thread === target.thread) {
        f.result.extra = 'fresh result';
        put(dir, 'results.json', f.result);
      } else {
        put(dir, 'wake-target.json', { ...target, thread, codexHome: newHome });
      }
      const current = digest(dir);
      assert.notEqual(current, before);
      if (mode !== 'old recipient ACK') {
        const ack = runCli(dir, ['--ack', current], thread);
        assert.equal(ack.status, 0, ack.stderr);
      }
      const { record, delivered } = await finish(dir);
      assert.equal(record.thread, thread, mode);
      if (mode === 'old recipient ACK') {
        assert.equal(record.rc, 0, mode);
        assert.equal(delivered.length, 1, mode);
        assert.equal(delivered[0].argv[2], thread, mode);
        assert.equal(delivered[0].home, newHome, mode);
      } else {
        assert.equal(record.reason, 'success acknowledged', mode);
        assert.deepEqual(delivered, [], mode);
      }
    }
  } else if (group === 'successor-proof') {
    for (const pointer of ['absent', 'wrong-folder']) {
      const f = fixture(), { dir } = f;
      start(f);
      await tick(dir);
      const successor = restart(f, pointer);
      report(f);
      const { record, delivered } = await finish(dir);
      assert.equal(record.reason, 'stop reported');
      assert.equal(record.successor, pointer === 'absent' ? successor : undefined, pointer + ' BRIEF pointer');
      assert.deepEqual(delivered, []);
      // Remove this case's registration before looking for a successor in the next case.
      fs.unlinkSync(path.join(runs, successor, 'tasks/ticket.json'));
      fs.unlinkSync(brief);
    }
  } else if (group === 'stop') {
    for (const mode of ['report', 'successor', 'both', 'bad-report']) {
      const f = fixture(), { dir } = f;
      start(f, mode === 'report');
      await tick(dir);
      let successor;
      if (mode === 'successor' || mode === 'both') successor = restart(f);
      if (mode !== 'successor') {
        const file = report(f);
        if (mode === 'bad-report') {
          const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
          fs.writeFileSync(file, JSON.stringify({ ...saved, head: null }));
        }
      }
      const { record, delivered } = await finish(dir);
      if (mode === 'report' || mode === 'both') {
        assert.equal(record.reason, 'stop reported');
        assert.equal(record.successor, successor);
        assert.equal(delivered.length, 0);
      } else {
        assert.equal(delivered.length, 1, mode + ' must preserve delivery');
      }
    }
  } else if (group === 'fresh') {
    for (const mode of ['target', 'bad-target', 'result', 'request', 'publication']) {
      const f = fixture(), { dir } = f;
      start(f);
      await tick(dir);
      assert.equal(get(dir, 'wake.json').thread, target.thread, 'claim precedes waiting');
      const competitor = spawn(process.execPath, [cli, 'wake', dir, '3'], { env, stdio: 'ignore' });
      await new Promise((resolve, reject) => {
        competitor.on('error', reject);
        competitor.on('close', rc => rc === 0 ? resolve() : reject(Error('competing sender failed')));
      });
      report(f);
      if (mode === 'result') {
        f.result.exitCode = 4;
        put(dir, 'results.json', f.result);
      } else if (mode === 'request') {
        f.req.args.config.configPath = path.join(root, 'fresh config');
        put(dir, 'request.json', f.req);
      } else if (mode === 'publication') {
        fs.writeFileSync(path.join(dir, 'results.json'), '{');
      } else {
        put(dir, 'wake-target.json', { thread: 'fresh', codexHome: mode === 'bad-target' ? 'relative' : newHome, bin: alternateBin });
      }
      const { record, delivered } = await finish(dir);
      assert.equal(delivered.length, 1, mode + ' change invalidates stop suppression');
      const expected = mode === 'target' ? 'fresh' : target.thread;
      assert.equal(record.thread, expected);
      assert.deepEqual(delivered[0].argv.slice(0, 4), ['queue', '--thread', expected, '--message']);
      assert.equal(delivered[0].home, mode === 'target' ? newHome : home);
      assert.match(delivered[0].argv[4], mode === 'result' ? /exit 4/ : /exit 3/);
      if (mode === 'request') assert(delivered[0].argv[4].endsWith(`--config '${f.req.args.config.configPath}'`));
      if (mode === 'publication') assert.match(delivered[0].argv[4], /results.json missing/);
      assert(!fs.existsSync(alternateBin + '.ran'), 'the initial executable remains trusted');
    }
  } else if (group === 'foreign') {
    for (const mode of ['foreign result run', 'foreign result task', 'foreign request run', 'foreign request task']) {
      const f = fixture(), { dir } = f;
      const config = path.join(root, 'original config');
      f.req.args.config.configPath = config;
      put(dir, 'request.json', f.req);
      start(f);
      await tick(dir);
      f.req.args.config.configPath = path.join(root, 'replacement config');
      const replacement = { ...f.result, exitCode: 0, results: [{ task: 'ticket', status: 'done' }] };
      if (mode === 'foreign result run') replacement.runId = 'another-run';
      if (mode === 'foreign result task') replacement.results[0].task = 'another-task';
      if (mode === 'foreign request run') f.req.runId = 'another-run';
      if (mode === 'foreign request task') {
        f.req.args.tasks[0].key = 'another-task';
        replacement.results[0].task = 'another-task';
      }
      put(dir, 'request.json', f.req);
      put(dir, 'results.json', replacement);
      const { record, delivered } = await finish(dir);
      assert.equal(record.rc, 0, mode);
      assert.equal(delivered.length, 1, mode);
      const message = delivered[0].argv[4];
      assert.match(message, /results.json unverified, exit 3.*Coordinator: inspect pending stops now/, mode);
      assert(message.endsWith(`--config '${config}'`), mode);
    }
  }
}

(async () => {
  try {
    for (const group of process.argv[2] ? [process.argv[2]] :
      ['stop', 'success', 'stale-ack', 'current-ack', 'successor-proof', 'fresh', 'foreign']) await check(group);
    console.log('PASS immediate detached wake, evidence, recipient freshness and exclusive delivery');
  } finally {
    // Release any child held at a test tick even if an assertion fails.
    if (fs.existsSync(runs)) for (const name of fs.readdirSync(runs)) {
      const dir = path.join(runs, name);
      if (fs.existsSync(path.join(dir, 'ticks'))) await finish(dir).catch(() => {});
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
