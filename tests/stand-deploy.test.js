'use strict';

require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { openStandService } = require('../scripts/stand-channel-service');
const { request } = require('../scripts/stand-channel-req');

test('D07/G3 the channel reserves either operation before admission and still answers status', async t => {
  for (const first of ['reset', 'deploy']) {
    await t.test(first, async t => {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-dispatch-')));
      const worktree = path.join(root, 'worktree');
      const configPath = path.join(root, 'project.json');
      fs.mkdirSync(worktree);
      fs.writeFileSync(configPath, '{}');
      const generation = '1'.repeat(32);
      const operations = [];
      let releaseAdmission;
      let startAdmission;
      const admitting = new Promise(resolve => { startAdmission = resolve; });
      const service = openStandService({
        engine: 'codex', role: 'tester', runId: 'run', taskId: 'task', callId: 'call',
        selection: { decision: 'shared-stand' }, worktree, configPath, channelRoot: root,
        baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), writableRoots: [worktree],
      }, {
        openCall: () => ({
          request(input) {
            operations.push(input.operation);
            return { rc: 0 };
          },
          close: async () => ({ rc: 0 }),
        }),
        admission(operation) {
          if (operation !== 'reset') return true;
          return new Promise(resolve => {
            releaseAdmission = resolve;
            startAdmission();
          });
        },
      });
      t.after(async () => {
        releaseAdmission?.(true);
        await service.close({ stop: true });
        fs.rmSync(root, { force: true, recursive: true });
      });
      const send = (operation, requestId, extra = {}) => request(service, {
        callId: 'call', requestId, operation, ...(operation === 'status' ? {} : { generation }), ...extra,
      }, { timeout: 500, sleep: async () => { service.scan(); await new Promise(setImmediate); } });

      const second = first === 'reset' ? 'deploy' : 'reset';
      if (first === 'deploy') {
        // The real medium/worker barrier for this order is covered in the process guard.
        assert.equal((await send('deploy', 'valid')).rc, 0);
        assert.deepEqual(operations, ['deploy']);
        return;
      }
      const pending = send(first, 'first');
      await admitting;
      assert.equal((await send(second, 'second')).rc, 75);
      assert.equal((await send('release', 'release')).rc, 75);
      assert.equal((await send('status', 'status')).rc, 0);
      assert.deepEqual(operations, ['status']);
      releaseAdmission(true);
      assert.equal((await pending).rc, 0);
      assert.deepEqual(operations, ['status', 'reset']);
    });
  }
});
