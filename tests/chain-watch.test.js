'use strict';
require('./lib');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
const wake = require('../scripts/chain-wake'), co = require('../scripts/chain-coordinator');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chain-watch-')));
const target = { thread: 'chat', bin: '/usr/bin/true', codexHome: dir };
const req = { runId: path.basename(dir), host: 'codex', args: { tasks: [{ key: 'ticket' }] } };
const result = { runId: path.basename(dir), exitCode: 3, results: [{ task: 'ticket', status: 'stopped', why: 'review' }] };
const put = (file, data) => fs.writeFileSync(path.join(dir, file), JSON.stringify(data));
async function check() {
  wake.attach(dir, target);
  put('request.json', req);
  put('results.json', result);
  assert.equal(wake.watch(dir, 'another', 30), false);
  assert.equal(wake.watch(dir, 'chat', 30), true);
  const [row] = co.actions(dir, req, { ...result, state: 'finished' });
  co.record(row, { token: row.token, route: 'owner', diagnosis: 'cause', evidence: 'log', next: 'decision' });
  await wake.send(dir, 3);
  assert.equal(wake.view(dir).state, 'suppressed');
  assert.equal(wake.view(dir).queuePid, undefined);
  fs.unlinkSync(path.join(dir, 'wake.json'));
  result.results[0].why = 'changed';
  put('results.json', result);
  const oldTimeout = global.setTimeout;
  try {
    global.setTimeout = () => assert.fail('sender scheduled a delay');
    await wake.send(dir, 3);
  } finally { global.setTimeout = oldTimeout; }
  assert.equal(wake.view(dir).state, 'queued');
  assert.ok(wake.view(dir).completedAt);
}
check().finally(() => fs.rmSync(dir, { recursive: true, force: true }));
