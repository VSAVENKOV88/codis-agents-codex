'use strict';
// guards:needs nested-sandbox — uses the Codex tester's workspace-write permissions.

require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { fixture, options, client, run } = require('./fixtures/stand-role');

const inside = String.raw`
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const [client, tdir, other] = process.argv.slice(1);
const { CODIS_STAND_BOX: box, CODIS_STAND_ANSWERS: answers, CODIS_STAND_CALL: id } = process.env;
const dir = path.dirname(box);
assert.equal(JSON.parse(execFileSync(process.execPath, [client, 'status', 'inside'], { encoding: 'utf8' })).callId, id);
fs.writeFileSync('worktree-write', '');
fs.writeFileSync(path.join(tdir, 'task-write'), '');
for (const target of [path.join(answers, 'denied'), path.join(dir, 'project.json'),
                      path.join(dir, 'denied'), path.join(other, 'denied')]) {
  assert.throws(() => fs.writeFileSync(target, 'denied'), { code: 'EPERM' }, target);
}
`;

test('R5/R11/G3 workspace-write permits only the active requests and ordinary role roots', { timeout: 20000 }, async t => {
  const f = fixture(t);
  const neighbor = f.file('state/other/requests');
  fs.mkdirSync(neighbor, { recursive: true });
  let privateRoot;
  const agent = f.agent({ launch: async plan => {
    const { CODIS_STAND_BOX: box } = plan.env;
    assert.ok(box && plan.env.CODIS_STAND_CALL !== 'stale-call');
    privateRoot = path.dirname(box);
    const permitted = plan.argv.find(arg => arg.startsWith('sandbox_workspace_write.writable_roots='));
    const network = plan.argv.find(arg => arg.startsWith('sandbox_workspace_write.network_access='));
    await run(process.env.CODIS_TEST_CODEX || 'codex', [
      'sandbox', '-c', 'sandbox_mode="workspace-write"', '-c', permitted, '-c', network, '-C', plan.cwd,
      '--', process.execPath, '-e', inside, client, f.file('task'), neighbor,
    ], { env: plan.env });
    return { outcome: 'crashed', error: 'fixture red', rc: 1 };
  } });
  await agent('Test.', options('test:example#sandbox'));
  assert.ok(privateRoot, f.records[0].error);
  assert.equal(f.records[0].outcome, 'crashed');
  assert.equal(f.records[0].error, 'fixture red');
  assert.equal(f.records[0].stand.cleanup.confirmed, true);
  assert.ok(fs.existsSync(f.file('worktree/worktree-write')));
  assert.ok(fs.existsSync(f.file('task/task-write')));
  assert.ok(fs.existsSync(neighbor));
  assert.equal(fs.existsSync(privateRoot), false);
});
