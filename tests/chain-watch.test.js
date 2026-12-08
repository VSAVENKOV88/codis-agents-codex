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
  const handled = (pause = () => assert.fail('unexpected delay')) => wake.handled(dir, target, req, result, null, pause);
  assert.equal(wake.watch(dir, 'another', 30), false);
  for (const lease of [null, { thread: 'chat', until: Date.now() - 1 }, { thread: 'other', until: Date.now() + 30000 }]) {
    if (lease) put('watch.json', lease);
    const steps = [];
    assert.equal(await handled(ms => steps.push(ms)), undefined);
    assert.deepEqual(steps, Array(30).fill(2000), 'unwatched stops get 60 seconds');
  }
  assert.equal(wake.watch(dir, 'chat', 30), true);
  const steps = [];
  assert.equal(await handled(ms => steps.push(ms)), undefined);
  assert.deepEqual(steps, Array(60).fill(2000), 'active watch gets 120 seconds');
  put('request.json', { ...req, runId: 'other' });
  assert.equal(await handled(), undefined, 'mismatched request is not eligible');
  put('request.json', req);
  assert.equal(await wake.handled(dir, target, req, result, 'ticket'), undefined);
  assert.equal(await wake.handled(dir, target, req, null), undefined);
  assert.equal(await wake.handled(dir, target, req, { ...result, exitCode: 0 }), undefined);
  assert.equal(await wake.handled(dir, target, { ...req, args: { tasks: [...req.args.tasks, {key:'peer'}] } }, result), undefined);
  const [row] = co.actions(dir, req, { ...result, state: 'finished' });
  fs.unlinkSync(path.join(dir, 'watch.json'));
  let elapsed = 0;
  assert.deepEqual(await handled(ms => {
    elapsed += ms;
    if (elapsed === 60000) co.record(row, { token: row.token, route: 'owner', diagnosis: 'cause', evidence: 'log', next: 'decision' });
  }), { reason: 'stop reported' }, 'last poll still checks proof');
  assert.equal(elapsed, 60000);
  await wake.send(dir, 3);
  assert.equal(wake.view(dir).state, 'suppressed');
  assert.equal(wake.view(dir).queuePid, undefined);
  fs.unlinkSync(path.join(dir, 'wake.json'));
  result.results[0].why = 'changed';
  put('results.json', result);
  const oldTimeout = global.setTimeout;
  try {
    global.setTimeout = (fn, ms) => oldTimeout(fn, ms === 2000 ? 0 : ms);
    assert.equal(await handled(() => {}), undefined);
    await wake.send(dir, 3);
  } finally { global.setTimeout = oldTimeout; }
  assert.equal(wake.view(dir).state, 'queued');
  assert.ok(wake.view(dir).completedAt);
}
check().finally(() => fs.rmSync(dir, { recursive: true, force: true }));
