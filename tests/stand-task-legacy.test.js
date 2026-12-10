'use strict';

require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const run = promisify(execFile);

test('legacy cleanup retains sources even if a previous reset published released before crashing', async t => {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'stand-legacy-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'project');
  const sets = path.join(root, 'sets');
  fs.mkdirSync(sets, { recursive: true });
  const origin = { version: 1, endpoint: '/run/fixture.sock', engine: 'fixture', project: 'fixture' };
  const helper = path.resolve(__dirname, '../scripts/stand-task.py');
  const context = { root, origin, overlay: path.join(temp, 'task-compose.yml') };
  const recordFor = (id, kind, provenance) => {
    const dir = path.join(sets, id.repeat(32));
    fs.mkdirSync(path.join(dir, 'fake', 'example'), { recursive: true });
    const body = path.join(dir, 'fake', 'example', 'fake.js');
    fs.writeFileSync(body, 'original-' + id);
    const record = path.join(dir, 'record');
    const saved = JSON.stringify({ kind, call: 'old', ticket: 'ticket', holder: 'holder', owner: {}, ...provenance });
    fs.writeFileSync(record, saved);
    return { dir, body, record, saved, id };
  };
  const legacy = [
    recordFor('0', 'released'), recordFor('1', 'resetting'), recordFor('2', 'mounted'),
  ];
  // A release published with provenance by the current collector can finish removing its remainder.
  const confirmed = recordFor('3', 'released', { origin });
  for (const [operation, proof] of [['resetting', []], ['reset', [{ origin, sources: [] }]]]) {
    const result = await run('python3', ['-I', helper, operation, JSON.stringify(context), ...proof.map(JSON.stringify)]);
    assert.equal(JSON.parse(result.stdout).reason, undefined);
    for (const { body, record, saved, id } of legacy) {
      assert.ok(fs.existsSync(body), 'legacy source disappeared in ' + operation);
      assert.equal(fs.readFileSync(body, 'utf8'), 'original-' + id);
      assert.equal(fs.readFileSync(record, 'utf8'), saved);
    }
    assert.equal(fs.existsSync(confirmed.dir), false);
    assert.equal(fs.readdirSync(sets).length, 3);
  }
});
