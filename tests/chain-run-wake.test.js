#!/usr/bin/env node
'use strict';
// Target, status and sender checks use synthetic run records; no process identity is forged or ps replaced.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const { ok, done } = require('./lib');
const ROOT = path.resolve(__dirname, '..'), CR = path.join(ROOT, 'scripts/chain-run.js');
const W = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chain-wake-')));
const read = (f) => { try { return JSON.parse(fs.readFileSync(f)); } catch { return null; } };
const put = (f, v) => fs.writeFileSync(f, JSON.stringify(v));
const cr = (args, env) => spawnSync(process.execPath, [CR, ...args], { env: { ...process.env, ...env }, encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  try {
    let wake;
    try { wake = require('../scripts/chain-wake'); } catch (e) { ok('wake protocol exists', false, e.message); return; }
    const home = path.join(W, 'fake home'), bin = path.join(W, 'codex');
    fs.mkdirSync(home);
    fs.writeFileSync(bin, `#!${process.execPath}\nconst fs=require('fs'); const path=require('path'); const home=process.env.CODEX_HOME; fs.appendFileSync(path.join(home,'calls'), JSON.stringify({argv:process.argv.slice(2),home,thread:process.env.CODEX_THREAD_ID,session:process.env.CODEX_SESSION_ID,results:fs.existsSync(path.join(process.cwd(),'results.json'))})+'\\n'); if(fs.existsSync(path.join(home,'hang'))) setInterval(()=>{},1000); else {process.stderr.write('x'.repeat(12000)); process.exit(fs.existsSync(path.join(home,'fail'))?7:0);}\n`, { mode: 0o755 });
    const env = { ...process.env, CODEX_THREAD_ID: 'thread-one', CODEX_SESSION_ID: 'session-one', CODEX_HOME: home, PATH: W };
    const desktop = path.join(W, '.codex');
    const thread = '12345678-1234-1234-1234-123456789abc';
    const app = { ...env, HOME: W, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop', CODEX_APP_TOOLS_PIPE_PATH: 'pipe', CODEX_THREAD_ID: thread };
    const record = (folder) => {
      const day = path.join(folder, 'sessions/2026/12/06');
      fs.mkdirSync(day, { recursive: true });
      fs.writeFileSync(path.join(day, 'rollout-date-' + thread + '.jsonl'), '');
    };
    fs.mkdirSync(path.join(home, 'codis-review'));
    ok('Desktop missing rollout keeps original target', wake.capture(app).codexHome === home);
    record(desktop);
    ok('Desktop thread belongs to the personal profile', wake.capture(app).codexHome === desktop);
    ok('terminal never switches homes', wake.capture({ ...app, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'cli' }).codexHome === home);
    record(home);
    ok('a local thread wins even with inherited Desktop variables', wake.capture(app).codexHome === home);
    const target = wake.capture(env);
    ok('A1 target captures absolute binary and fake home', target.thread === 'thread-one' && target.codexHome === home && target.bin === bin);
    ok('A2 missing session has no target', wake.capture({ ...env, CODEX_THREAD_ID: '' }) === null);
    ok('A7 missing binary is an error', !!wake.capture({ ...env, PATH: path.join(W, 'absent') }).error);
    ok('E1 child environment strips both session identifiers, keeps other variables', (() => { const e = wake.childEnv(env); return !('CODEX_THREAD_ID' in e) && !('CODEX_SESSION_ID' in e) && e.CODEX_HOME === home; })());
    const { createAgent } = require('../scripts/role-exec');
    let plan = null;
    const agent = createAgent({ host: 'codex', pluginRoot: ROOT, callsDir: path.join(W, 'calls'),
      tasks: { x: { wt: path.join(W, 'wt'), dir: path.join(W, 'task') } }, env,
      codex: { home, catalog: JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/role-exec/codex-models.json'))) },
      launch: async (p) => { plan = p; return { output: { ok: true } }; }, log: () => {},
    });
    await agent('review', { label: 'review:x#1', agentType: 'general-purpose', schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] } });
    ok('E1 Codex role launch receives no inherited coordinator session', plan && !plan.env.CODEX_THREAD_ID && !plan.env.CODEX_SESSION_ID && plan.env.CODEX_HOME === home);
    let seq = 0;
    const run = (protocol = 1) => {
      const d = path.join(W, `run-${++seq}`); fs.mkdirSync(d);
      put(path.join(d, 'request.json'), { runId: path.basename(d), pluginVersion: '0.4.51', wakeProtocol: 1, args: { tasks: [] } });
      // An unknown identity remains running under the existing conservative classification.
      put(path.join(d, 'run.json'), { pid: null, wakeProtocol: protocol, pluginVersion: '0.4.51' });
      return d;
    };
    const spawnLog = path.join(W, 'status-spawns');
    const spawnProbe = path.join(W, 'status-probe.js');
    fs.writeFileSync(spawnProbe, `
const cp = require('child_process'), fs = require('fs');
const spawn = cp.spawn;
cp.spawn = function (bin, args, ...options) {
  fs.appendFileSync(${JSON.stringify(spawnLog)}, JSON.stringify({bin, args}) + '\\n');
  return spawn.call(this, bin, args, ...options);
};`);
    for (const existing of [false, true]) {
      const dir = run();
      const targetFile = path.join(dir, 'wake-target.json');
      const original = JSON.stringify(target, null, 2) + '\n';
      if (existing) fs.writeFileSync(targetFile, original);
      const result = cr(['status', dir, '--wake'], {
        ...env, PATH: path.join(W, 'absent'), CODEX_THREAD_ID: 'new-thread', NODE_OPTIONS: `--require=${spawnProbe}`,
      });
      const status = JSON.parse(result.stdout);
      ok(`A7.${existing ? 3 : 2} live status reports missing Codex and preserves the target state`,
        result.status === 3 && status.state === 'running' && status.runId === path.basename(dir)
          && /codex not found in PATH/.test(status.wake?.error)
          && (existing ? fs.readFileSync(targetFile, 'utf8') === original : !fs.existsSync(targetFile))
          && !fs.existsSync(spawnLog) && !fs.existsSync(path.join(dir, 'wake.json')),
        result.stdout + result.stderr);
    }
    let d = run();
    let p = cr(['status', d, '--wake'], env), s = read(path.join(d, 'wake-target.json'));
    ok('A3/W1 unknown liveness remains running and compatible status attaches', p.status === 3 && s && s.thread === 'thread-one', p.stdout + p.stderr);
    p = cr(['status', d, '--wake'], { ...env, CODEX_THREAD_ID: 'thread-two' });
    ok('A3 last session wins and status reports target', p.status === 3 && JSON.parse(p.stdout).wake.thread === 'thread-two');
    const before = fs.readFileSync(path.join(d, 'wake-target.json'), 'utf8');
    p = cr(['status', d, '--wake'], { ...env, CODEX_THREAD_ID: '' });
    ok('A5 no session rejected without changing target', p.status === 64 && /no Codex session to wake/.test(p.stderr) && fs.readFileSync(path.join(d, 'wake-target.json'), 'utf8') === before);
    p = cr(['status', d, '--wake', '--wait', '0'], env);
    ok('A6 wake and wait are incompatible', p.status === 64);
    for (const protocol of [undefined, '1', 0, 2, null]) {
      const old = run(protocol);
      if (protocol === undefined) put(path.join(old, 'run.json'), { pid: null });
      put(path.join(old, 'wake-target.json'), { thread: 'unchanged' });
      const q = cr(['status', old, '--wake'], env);
      ok(`W2-W4 reject unsupported capability ${JSON.stringify(protocol)} despite request claim/version/target`, q.status === 3 && JSON.parse(q.stdout).wake.error && read(path.join(old, 'wake-target.json')).thread === 'unchanged', q.stdout + q.stderr);
    }
    const corrupt = run(); fs.writeFileSync(path.join(corrupt, 'run.json'), '{');
    p = cr(['status', corrupt, '--wake'], env);
    ok('W4 unreadable run cannot acquire a target', p.status === 4 && !fs.existsSync(path.join(corrupt, 'wake-target.json')));
    const other = run();
    ok('W5 attaching one run leaves another target absent', !fs.existsSync(path.join(other, 'wake-target.json')));
    const finished = run(undefined); put(path.join(finished, 'results.json'), { runId: 'finished', exitCode: 3, results: [] });
    p = cr(['status', finished, '--wake'], env);
    ok('A4/W6 old finished run needs no capability or sender', p.status === 0 && JSON.parse(p.stdout).state === 'finished' && !fs.existsSync(path.join(finished, 'wake.json')));
    const dead = path.join(W, 'dead'); fs.mkdirSync(dead); put(path.join(dead, 'request.json'), { args: { tasks: [] } });
    p = cr(['status', dead, '--wake'], env);
    ok('W6 old dead run remains dead without target', p.status === 4 && !fs.existsSync(path.join(dead, 'wake-target.json')));
    p = cr(['status', other], env);
    ok('B8 plain status has null wake and does not write target', p.status === 3 && JSON.parse(p.stdout).wake === null && !fs.existsSync(path.join(other, 'wake-target.json')));
    const send = (dir, code = 0) => cr(['wake', dir, String(code)], env);
    const calls = () => { try { return fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; } };
    for (const code of [0, 3, 143, 4]) {
      const dir = run(); put(path.join(dir, 'wake-target.json'), target);
      if (code !== 4) put(path.join(dir, 'results.json'), { exitCode: code, results: [], title: 'NEVER INCLUDE OWNER TEXT' });
      p = send(dir, code);
      const w = read(path.join(dir, 'wake.json')), c = calls().at(-1);
      ok(`B1-B4/B10 sender exit ${code} fixed message and target environment`, p.status === 0 && w && w.rc === 0 && c && c.argv[0] === 'queue' && c.argv[1] === '--thread' && c.argv[2] === target.thread && c.argv[3] === '--message' && c.argv.length === 5 && c.argv[4].includes(`exit ${code}`) && c.argv[4].includes(code === 4 ? 'results.json missing' : 'finished') && c.argv[4].includes(`status ${path.basename(dir)}`) && !c.argv[4].includes('NEVER INCLUDE') && c.home === home && !c.thread && !c.session, p.stderr);
      if (code !== 4) ok('B1 queue observes results already published', c.results);
      const n = calls().length;
      send(dir, code); ok('B9 exclusive claim prevents duplicate sender', calls().length === n);
      p = cr(['status', dir], env);
      ok('G7 status says queued rather than started', JSON.parse(p.stdout).wake.state === 'queued');
    }
    d = run(); put(path.join(d, 'wake-target.json'), target); fs.writeFileSync(path.join(home, 'fail'), '');
    send(d); let w = read(path.join(d, 'wake.json'));
    ok('B6 nonzero queue records bounded stderr and failed state', w && w.rc === 7 && w.stderr.length <= 4096 && wake.view(d).state === 'failed');
    fs.unlinkSync(path.join(home, 'fail'));
    d = run(); const n = calls().length; send(d); ok('B8 no target does not queue or claim delivery', calls().length === n && !fs.existsSync(path.join(d, 'wake.json')));
    // Opposite publication orders cover the race without a product timing hook.
    d = run(); put(path.join(d, 'wake-target.json'), target); put(path.join(d, 'results.json'), { exitCode: 0, results: [] }); send(d);
    ok('A8 target before result queues once', read(path.join(d, 'wake.json')).rc === 0);
    d = run(); put(path.join(d, 'results.json'), { exitCode: 0, results: [] }); p = cr(['status', d, '--wake'], env);
    ok('A8 result before attachment returns finished without queue', p.status === 0 && !fs.existsSync(path.join(d, 'wake.json')));
    d = run();
    const preload = path.join(W, 'result-at-attachment.js');
    // Publish a result exactly when status publishes its target, without a product hook or a timing threshold.
    fs.writeFileSync(preload, `const fs=require('fs'); const rename=fs.renameSync; fs.renameSync=function(a,b){const r=rename.call(this,a,b); if(b===${JSON.stringify(path.join(d, 'wake-target.json'))}) fs.writeFileSync(${JSON.stringify(path.join(d, 'results.json'))}, JSON.stringify({exitCode:0,results:[]})); return r;};`);
    p = spawnSync(process.execPath, ['--require', preload, CR, 'status', d, '--wake'], { env, encoding: 'utf8' });
    ok('A8 result appearing at target publication is observed by the final status read', p.status === 0 && JSON.parse(p.stdout).state === 'finished' && !fs.existsSync(path.join(d, 'wake.json')), p.stdout + p.stderr);
    d = run(); put(path.join(d, 'wake-target.json'), target); fs.writeFileSync(path.join(home, 'hang'), '');
    const c = spawn(process.execPath, [CR, 'wake', d, '0'], { env, stdio: 'ignore' });
    try {
      for (let i = 0; i < 100 && !read(path.join(d, 'wake.json')); i++) await sleep(20);
      ok('B7 hanging sender exposes sending and pid without timeout', wake.view(d).state === 'sending' && wake.view(d).pid === c.pid);
    } finally {
      const rec = read(path.join(d, 'wake.json')); if (rec && rec.queuePid) { try { process.kill(rec.queuePid, 'SIGKILL'); } catch {} }
      c.kill('SIGKILL'); await new Promise((r) => c.on('close', r));
    }
    await require('./chain-wake-tester-cases')();
  } catch (e) { ok('guard completes without exception', false, e.stack); }
  finally { fs.rmSync(W, { recursive: true, force: true }); done(); }
})();
