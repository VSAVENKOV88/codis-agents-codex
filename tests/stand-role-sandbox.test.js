'use strict';
// guards:needs nested-sandbox, process-list — uses the Codex tester's permissions and a local ticket holder.

require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const { fixture, options, client, run } = require('./fixtures/stand-role');

const inside = String.raw`
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const [client, tdir, other, head] = process.argv.slice(1);
const { CODIS_STAND_BOX: box, CODIS_STAND_ANSWERS: answers, CODIS_STAND_CALL: id } = process.env;
const dir = path.dirname(box);
const request = (...args) => JSON.parse(execFileSync(process.execPath, [client, ...args], { encoding: 'utf8' }));
assert.equal(request('status', 'inside').callId, id);
fs.writeFileSync('worktree-write', '');
fs.writeFileSync(path.join(tdir, 'task-write'), '');
for (const target of [path.join(answers, 'denied'), path.join(dir, 'project.json'),
                      path.join(dir, 'denied'), path.join(other, 'denied'), '.git/denied']) {
  assert.throws(() => fs.writeFileSync(target, 'denied'), { code: 'EPERM' }, target);
}
const {generation} = request('take', 'take');
assert.match(generation, /^[a-f0-9]{32}$/);
assert.equal(request('wait', 'wait', generation).phase, 'holding');
const deployed = request('deploy', 'deploy', generation);
assert.equal(deployed.commit, head);
assert.equal(deployed.operationRc, 0);
assert.equal(request('release', 'release', generation).cleanup, 0);
`;

test('R5/R11/G3 workspace-write permits only the active requests and ordinary role roots', { timeout: 55000 }, async t => {
  const f = fixture(t);
  const neighbor = f.file('state/other/requests');
  fs.mkdirSync(neighbor, { recursive: true });
  f.stub('sysctl', "echo 'total = 30000,00M  used = 1000,00M  free = 20000,00M (encrypted)'");
  f.stub('memory_pressure', "echo 'System-wide memory free percentage: 20%'");
  f.stub('vm_stat', "printf 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nSwapouts: 0.\n'");
  f.stub('df', "printf 'Filesystem 1M-blocks Used Available Capacity Mounted\n/dev/test 100000 99679 321 100%% /\n'");
  const publishReceipt = f.file('publish-receipt.js');
  const receipt = f.file('receipt.json');
  fs.writeFileSync(publishReceipt, `
    const {execFileSync} = require('node:child_process');
    const [receipt, wt, holder] = process.argv.slice(2);
    const commit = execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], {cwd: wt, encoding: 'utf8'}).trim();
    require('node:fs').writeFileSync(receipt, JSON.stringify({status:'ok', commit, wt, holder}));
  `);
  const codex = execFileSync('/bin/sh', ['-c', 'command -v codex'], { encoding: 'utf8' }).trim();
  let privateRoot;
  const stand = { ...f.agentConfig().stand, deployAdapter: {
    project: f.config.stand.project, command: [process.execPath, publishReceipt, receipt],
    receipt, address: 'http://127.0.0.1:8080/',
  } };
  const agent = f.agent({ stand, launch: async plan => {
    const { CODIS_STAND_BOX: box } = plan.env;
    assert.ok(box && plan.env.CODIS_STAND_CALL !== 'stale-call');
    privateRoot = path.dirname(box);
    const permissions = plan.argv.slice(
      plan.argv.findIndex(arg => arg.startsWith('default_permissions=')) - 1, plan.argv.indexOf('--skip-git-repo-check'),
    );
    await run(codex, [
      'sandbox', '-P', 'codis-stand-tester', ...permissions,
      '--', process.execPath, '-e', inside, client, f.file('task'), neighbor, f.head,
    ], { env: plan.env }).catch(error => {
      t.diagnostic(error.stderr || error.code);
      throw new Error('test sandbox execution failed');
    });
    return { outcome: 'crashed', error: 'fixture red', rc: 1 };
  } });
  await agent('Test.', options('test:example#sandbox'));
  assert.ok(privateRoot, f.records[0].error);
  assert.equal(f.records[0].outcome, 'crashed');
  assert.equal(f.records[0].error, 'tester crashed');
  // Only a successful sandbox run returns the deliberately red role result.
  assert.equal(f.records[0].rc, 1, 'sandbox assertions must pass before the fixture returns red');
  assert.equal(f.records[0].stand.cleanup.confirmed, true);
  assert.ok(fs.existsSync(f.file('worktree/worktree-write')));
  assert.ok(fs.existsSync(f.file('task/task-write')));
  assert.ok(fs.existsSync(neighbor));
  assert.equal(fs.existsSync(privateRoot), false);
});
