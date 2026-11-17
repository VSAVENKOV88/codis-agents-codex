#!/usr/bin/env node
'use strict';
// guards:needs ps
// Real starts and conductor exits. Run outside the role sandbox: the process identity checks are unchanged.
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const { ok, done } = require('./lib');
const { install } = require('./fixtures/codex-home');
const W = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wake-start-')));
const ROOT = path.resolve(__dirname, '..'), CR = path.join(ROOT, 'scripts/chain-run.js');
const BIN = path.join(__dirname, 'fixtures/chain-run/bin');
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const read = (f) => { try { return JSON.parse(fs.readFileSync(f)); } catch { return null; } };
const put = (f, o) => fs.writeFileSync(f, JSON.stringify(o));
const until = (fn) => { for (let i = 0; i < 600; i++) { const x = fn(); if (x) return x; sleep(50); } return null; };
const groups = new Set();
const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
const repo = path.join(W, 'repo'); fs.mkdirSync(repo);
git('-C', repo, 'init', '-q'); fs.writeFileSync(path.join(repo, 'a'), 'a'); git('-C', repo, 'add', 'a'); git('-C', repo, 'commit', '-qm', 'base');
const head = git('-C', repo, 'rev-parse', 'HEAD').stdout.trim();
const home = path.join(W, 'coord'), roleHome = path.join(W, 'roles'); fs.mkdirSync(home); install(roleHome);
const queue = path.join(W, 'queue-bin'); fs.mkdirSync(queue);
fs.writeFileSync(path.join(queue, 'codex'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(W, 'queue.js')}" "$@"\n`, { mode: 0o755 });
fs.writeFileSync(path.join(W, 'queue.js'), `const fs=require('fs'),path=require('path'); const d=process.cwd(), h=process.env.CODEX_HOME; fs.appendFileSync(path.join(h,'calls'),JSON.stringify({argv:process.argv.slice(2),d,results:fs.existsSync(path.join(d,'results.json')),thread:process.env.CODEX_THREAD_ID,session:process.env.CODEX_SESSION_ID})+'\\n'); if(fs.existsSync(path.join(h,'hang')))setInterval(()=>{},1000);`);
const cfg = path.join(W, 'config.json');
put(cfg, { repoDir: repo, worktreeRoot: path.join(W, 'wt'), sharedDir: path.join(W, 'shared'), guardCommand: 'true {wt}', conductorFullRun: false, commitAuthor: { name: 'test', email: 'test@example.com' } });
const env = { ...process.env, PATH: `${queue}:${BIN}:${process.env.PATH}`, CODEX_HOME: home, CODEX_THREAD_ID: 'coord-thread', CODEX_SESSION_ID: 'coord-session', TMPDIR: path.join(W, 'tmp') }; fs.mkdirSync(env.TMPDIR);
const cr = (args, e = env) => spawnSync(process.execPath, [CR, ...args], { env: e, encoding: 'utf8', timeout: 120000 });
const calls = () => { try { return fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; } };
let seq = 0;
function start({ wake = true, slow = false, host = 'claude' } = {}) {
  const key = `task-${++seq}`, wt = path.join(W, 'wt', key), fd = path.join(W, key);
  git('-C', repo, 'worktree', 'add', '-q', '--detach', wt, head); fs.mkdirSync(fd);
  const prog = { status: 'ready', changedFiles: [], commits: [], head, mutations: '', fullRun: '', questions: [], summary: '' };
  put(path.join(fd, 'answers.json'), { default: { 'gp:blockingQuestions,ok,problems': { ok: true, problems: [], blockingQuestions: [] } }, programmer: [slow ? { $sleep: 60, then: prog } : prog], tester: [{ verdict: 'green', head, summary: '' }], reviewer: [{ verdict: 'done', docsOnly: false, summary: '' }] });
  const tf = path.join(W, `${key}.json`); put(tf, [{ key, title: 'PRIVATE OWNER TEXT', wt, branch: key, kind: 'tail', noAnalysis: 'test', accept: 'test' }]);
  const p = cr(['start', '--host', host, '--tasks', tf, '--config', cfg, ...(host === 'codex' ? ['--bin', path.join(BIN, 'codex'), '--codex-home', roleHome] : []), ...(wake ? ['--wake'] : [])], { ...env, FAKE_CLI_DIR: fd });
  let j; try { j = JSON.parse(p.stdout); } catch {}
  ok(`A1 start ${key} ready`, p.status === 0 && j && j.pid, p.stdout + p.stderr);
  if (!j) throw Error('start failed'); groups.add(j.pid);
  return { ...j, fd, key };
}
try {
  for (const host of ['claude', 'codex']) {
    const s = start({ wake: false, host });
    ok('W1/W5 capability published by conduct before ready for each host without flag', read(path.join(s.runDir, 'run.json')).wakeProtocol === 1);
    ok('G1 env alone never creates a target', s.wake === null && !fs.existsSync(path.join(s.runDir, 'wake-target.json')));
    cr(['status', s.runDir, '--wait', '120']);
    ok('G1 nested unrequested run never queues', !fs.existsSync(path.join(s.runDir, 'wake.json')));
  }
  let s = start();
  ok('A1 start target and response', s.wake && s.wake.thread === 'coord-thread' && read(path.join(s.runDir, 'wake-target.json')).codexHome === home);
  let p = cr(['status', s.runDir, '--wait', '120']);
  let w = until(() => { const x = read(path.join(s.runDir, 'wake.json')); return x && x.rc !== undefined && x; });
  ok('B1 complete conductor queues once after results and lock release', p.status === 0 && JSON.parse(p.stdout).exitCode === 0 && w && w.rc === 0 && !fs.existsSync(path.join(W, 'shared/runs/.locks', `${s.key}.lock`)) && calls().filter((x) => x.d === s.runDir).length === 1 && calls().at(-1).results);
  // All descendant paths inherit the conductor environment, including service/wait/full-run commands.
  const traces = fs.readFileSync(path.join(s.fd, 'trace.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter((x) => x.ev === 'start');
  ok('E1 Claude roles do not receive coordinator identifiers', traces.length && traces.every((x) => !x.coordinatorThread && !x.coordinatorSession));
  s = start({ slow: true });
  p = cr(['status', s.runDir, '--wake'], { ...env, CODEX_THREAD_ID: 'new-thread' });
  ok('A3 new session replaces live target', p.status === 3 && read(path.join(s.runDir, 'wake-target.json')).thread === 'new-thread');
  cr(['stop', s.runDir]); p = cr(['status', s.runDir, '--wait', '120']);
  w = until(() => { const x = read(path.join(s.runDir, 'wake.json')); return x && x.rc !== undefined && x; });
  ok('B3 stop retains exit 143 and queues new target', p.status === 0 && JSON.parse(p.stdout).exitCode === 143 && w && w.thread === 'new-thread' && calls().at(-1).argv[4].includes('exit 143'));
  fs.writeFileSync(path.join(home, 'hang'), '');
  s = start(); p = cr(['status', s.runDir, '--wait', '120']);
  w = until(() => { const x = read(path.join(s.runDir, 'wake.json')); return x && x.queuePid && x; });
  ok('B7 conductor exits while queue hangs', p.status === 0 && w && w.rc === undefined);
  if (w) { try { process.kill(w.queuePid, 'SIGKILL'); } catch {} try { process.kill(w.pid, 'SIGKILL'); } catch {} }
  fs.unlinkSync(path.join(home, 'hang'));
  s = start({ slow: true }); process.kill(s.pid, 'SIGKILL');
  p = cr(['status', s.runDir]);
  ok('B5 SIGKILL retains known gap without queue', p.status === 4 && !fs.existsSync(path.join(s.runDir, 'wake.json')));
} finally {
  for (const pid of groups) { try { process.kill(-pid, 'SIGKILL'); } catch {} }
  fs.rmSync(W, { recursive: true, force: true }); done();
}
