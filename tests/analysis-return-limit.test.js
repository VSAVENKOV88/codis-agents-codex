'use strict';
require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AC = require('../scripts/analysis-check');
const shared = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'check-return-')));
try {
  const doc = path.join(shared, 'analysis.md');
  const args = ['--shared', shared, '--analysis', doc];
  const prep = (text, extra = []) => {
    fs.writeFileSync(args[3], text);
    return AC.main(['prepare', ...args, '--worktree', shared, '--task', 'ticket', '--model', 'test', ...extra]);
  };
  const source = 'Codex-return: ticket stopped ' + 'a'.repeat(40) + ' ' + 'b'.repeat(64) + '\n';
  const reject = p => {
    assert.equal(p.code, 0, p.message);
    const sha = path.basename(p.out.dir);
    const prefix = path.join(p.out.dir, 'runs', '1.');
    fs.writeFileSync(prefix + 'running', JSON.stringify({pid: process.pid}));
    fs.writeFileSync(prefix + 'exit', '0');
    fs.writeFileSync(prefix + 'json', JSON.stringify({ analysisSha256: sha, tasks: ['ticket'],
      verdict: 'changes-needed', significantGaps: 1,
      report: '# Analysis check\nTasks: ticket\nVerdict: changes-needed\nSignificant gaps: 1\n\n## Gaps\n| G1 | a | yes | fix | 2 |\n\n## Closure\n' }));
    const c = AC.main(['collect', ...args, '--run', '1', '--append']);
    assert.equal(c.code, 0, c.message);
    return sha;
  };
  const first = prep(source + 'v1');
  assert.equal(prep(source + 'parallel').out.decisionRequired, true);
  fs.writeFileSync(doc, source + 'v1');
  reject(first);
  const inspect = () => AC.closureEvidence(shared, doc, 'ticket', 'stopped', 'a'.repeat(40), shared);
  assert.throws(inspect, /closure needed/);
  const report = doc.replace('.md', '.check.md');
  fs.appendFileSync(report, '\n- G1: fixed BRIEF.md case 1, layer 2\n');
  assert.equal(inspect().records.length, 1);
  assert.equal(prep(source + 'amended').out.decisionRequired, true);
  args[3] = path.join(shared, 'renamed.md');
  const second = prep(source.replace('b'.repeat(64), 'c'.repeat(64)), ['--again', 'another']);
  assert.equal(second.code, 3);
  assert.match(second.message, /coordinator Closure/);
  const ready = prep(source.replace('stopped', 'independent'));
  assert.equal(ready.code, 0);
  const base = path.join(ready.out.dir, 'runs', '1.');
  fs.writeFileSync(base + 'running', JSON.stringify({pid: process.pid}));
  fs.writeFileSync(base + 'exit', '0');
  fs.writeFileSync(base + 'json', JSON.stringify({ analysisSha256: path.basename(ready.out.dir),
    tasks: ['ticket'], verdict: 'ready', significantGaps: 0,
    report: '# Analysis check\nTasks: ticket\nVerdict: ready\nSignificant gaps: 0\n\n## Closure\n' }));
  assert.equal(AC.main(['collect', ...args, '--run', '1', '--append']).code, 0);
  assert.equal(AC.closureEvidence(shared, args[3], 'ticket', 'independent', 'a'.repeat(40), shared).records.length, 1);
} finally { fs.rmSync(shared, { recursive: true, force: true }); }
