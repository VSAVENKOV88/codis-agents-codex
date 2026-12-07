'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AC = require('../scripts/analysis-check');
const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'check-return-'));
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
      report: '# Analysis check\nTasks: ticket\nVerdict: changes-needed\nSignificant gaps: 1\n\n## Closure\n' }));
    const c = AC.main(['collect', ...args, '--run', '1', '--append']);
    assert.equal(c.code, 0, c.message);
    return sha;
  };
  const first = prep(source + 'v1');
  assert.equal(prep(source + 'parallel').out.decisionRequired, true);
  fs.writeFileSync(doc, source + 'v1');
  const sha = reject(first);
  const closure = 'Closure ' + sha + ' G1: fixed case 1\n';
  for (const bad of ['', closure + closure, closure.replace('fixed', 'pending'), closure.replace('G1', 'G2')])
    assert.equal(prep(source + bad).out.decisionRequired, true);
  const second = prep(source + closure);
  assert.match(fs.readFileSync(path.join(second.out.dir, 'task-1.md'), 'utf8'), /constrained follow-up/);
  reject(second);
  args[3] = path.join(shared, 'renamed.md');
  const third = prep(source.replace('b'.repeat(64), 'c'.repeat(64)) + closure, ['--again', 'another']);
  assert.equal(third.code, 3);
  assert.match(third.message, /limit reached/);
  assert.equal(prep(source.replace('stopped', 'independent')).code, 0);
} finally { fs.rmSync(shared, { recursive: true, force: true }); }
