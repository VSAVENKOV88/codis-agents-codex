#!/usr/bin/env node
'use strict';
// A real queue command against a newly built fake home, copied before delivery. No model or daemon is started.
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const { ok, skip, has, done } = require('./lib');
const W = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wake-queue-')));
try {
  if (!has('codex')) skip('G4 real codex queue', 'no codex in PATH');
  else {
    const source = path.join(W, 'source'), home = path.join(W, 'copy'), run = path.join(W, 'run-real-queue');
    const thread = '11111111-1111-4111-8111-111111111111', timestamp = '2026-11-17T00:00:00Z';
    const sessions = path.join(source, 'sessions/2026/11/17'); fs.mkdirSync(sessions, { recursive: true });
    fs.writeFileSync(path.join(sessions, `rollout-2026-11-17T00-00-00-${thread}.jsonl`), JSON.stringify({ timestamp, type: 'session_meta', payload: { id: thread, timestamp, cwd: W, originator: 'codex_cli_rs', cli_version: '0.167.0', source: 'cli', model_provider: 'openai' } }) + '\n');
    fs.writeFileSync(path.join(source, 'config.toml'), 'check_for_update_on_startup = false\n');
    fs.cpSync(source, home, { recursive: true }); fs.mkdirSync(run);
    let wake;
    try { wake = require('../scripts/chain-wake'); } catch (e) { ok('G4 sender exists', false, e.message); }
    if (wake) {
      const env = { ...process.env, CODEX_HOME: home, CODEX_THREAD_ID: thread, CODEX_SANDBOX_NETWORK_DISABLED: '1' };
      fs.writeFileSync(path.join(run, 'wake-target.json'), JSON.stringify(wake.capture(env)));
      fs.writeFileSync(path.join(run, 'results.json'), JSON.stringify({ exitCode: 0, results: [] }));
      const send = () => spawnSync(process.execPath, [path.resolve(__dirname, '../scripts/chain-run.js'), 'wake', run, '0'], { env, encoding: 'utf8' });
      const dump = () => spawnSync('sqlite3', [path.join(home, 'queue_1.sqlite'), '.dump'], { encoding: 'utf8' });
      const p = send();
      const rec = JSON.parse(fs.readFileSync(path.join(run, 'wake.json')));
      ok('G4/B11 real codex queue accepts sender argv with sandbox network flag', p.status === 0 && rec.rc === 0, JSON.stringify(rec) + p.stderr);
      const q = dump();
      ok('G4 queue contains this thread and fixed message', q.status === 0 && q.stdout.includes(thread) && q.stdout.includes('codis-agents: run run-real-queue ended'), q.stderr);
      const retry = send();
      const afterRetry = dump();
      ok('G4 retry leaves the real queue unchanged', retry.status === 0 && afterRetry.status === 0 && afterRetry.stdout === q.stdout, afterRetry.stdout + retry.stderr);
      const unknown = '22222222-2222-4222-8222-222222222222';
      fs.rmSync(path.join(run, 'wake.json'));
      wake.attach(run, wake.capture({ ...env, CODEX_THREAD_ID: unknown }));
      const bad = send();
      const refused = wake.view(run);
      const afterRefusal = dump();
      ok('G4 sender records refusal for the unknown thread',
        bad.status === 0 && refused?.thread === unknown && refused.state === 'failed' && refused.rc === 1 && /no rollout found/.test(refused.stderr),
        JSON.stringify(refused) + bad.stderr);
      ok('G4 refusal adds no queue entry', afterRefusal.status === 0 && afterRefusal.stdout === q.stdout, afterRefusal.stdout);
      ok('G4 original fake home remains unchanged', !fs.existsSync(path.join(source, 'queue_1.sqlite')));
    }
  }
} catch (e) { ok('guard completes without exception', false, e.stack); } finally { fs.rmSync(W, { recursive: true, force: true }); done(); }
