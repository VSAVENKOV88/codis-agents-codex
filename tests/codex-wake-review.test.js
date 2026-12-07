require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repo = path.resolve(__dirname, '..');

function checkSlots() {
  const rules = fs.readFileSync(path.join(repo, 'rules/multi-agent.md'), 'utf8');
  const slots = rules.split('\n').find(line => line.includes('<!-- role:slots -->'));
  assert.ok(slots, 'the slot instructions must be present');
  assert.doesNotMatch(slots, /on Codex the coordinator waits.*status.*--wait/i,
    'role:slots must not direct the Codex coordinator to poll the conductor');
}

function checkStaleAdmission() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codis-stale-admission-'));
  const dir = path.join(root, 'finished');
  const brief = path.join(root, 'BRIEF.md');
  const claim = path.join(dir, 'handoff-alpha.json');
  const hook = path.join(root, 'before-open.js');
  const arrived = path.join(root, 'arrived');
  try {
    fs.mkdirSync(path.join(dir, 'tasks'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tasks', 'alpha.json'), JSON.stringify({ state: 'ended', result: { task: 'alpha' } }));
    fs.writeFileSync(brief, `run: finished ${dir} pid 42 host codex 2026-12-06\n`);
    fs.writeFileSync(path.join(dir, 'request.json'), JSON.stringify({
      runId: 'finished', args: { tasks: [{ key: 'alpha', dir: root }] },
    }));
    fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({
      runId: 'finished', results: [{ task: 'alpha', status: 'stopped' }],
    }));
    fs.writeFileSync(hook, `
      const fs = require('node:fs');
      const open = fs.openSync;
      fs.openSync = function (file, flags, ...rest) {
        if (typeof file === 'string' && file.endsWith('/handoff-alpha.json') && flags === 'wx') {
          fs.appendFileSync(${JSON.stringify(brief)}, 'run: newer /new\\n');
          fs.writeFileSync(${JSON.stringify(arrived)}, 'before exclusive create');
        }
        return open.call(this, file, flags, ...rest);
      };
    `);
    const child = spawnSync(process.execPath, ['-r', hook, path.join(repo, 'scripts/chain-run.js'),
      'handoff', dir, 'alpha'], { encoding: 'utf8', timeout: 5000 });
    assert.ifError(child.error);
    assert.ok(fs.existsSync(arrived), 'the brief change must precede exclusive creation');
    assert.equal(child.status, 4, `stale run received a positive admission: ${child.stdout}`);
    assert.notEqual(JSON.parse(child.stdout).state, 'granted');
    assert.ok(fs.existsSync(claim), 'keep the admission record after an uncertain transition');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function checkAfterRunConsumers() {
  const skill = fs.readFileSync(path.join(repo, 'skills/role-chain/SKILL.md'), 'utf8');
  const after = skill.split('## 4. After the run')[1];
  assert.ok(after, 'shared result handling must be present');
  assert.match(after, /Before updating the progress board,[\s\S]*latest run line[\s\S]*existing board entry[\s\S]*update the existing entry/);
  assert.match(after, /Before relaunching,[\s\S]*latest run line[\s\S]*relaunch decision[\s\S]*task lock[\s\S]*already started/);
  assert.match(after, /queue, manual status and finished attach[\s\S]*same admission/);
}

function checkUnknownOutcome() {
  const skill = fs.readFileSync(path.join(repo, 'skills/role-chain/SKILL.md'), 'utf8');
  assert.match(skill,
    /On refusal or an\s+interrupted attempt, read the saved result and check existing artifacts\. Report an unknown outcome if there\s+is no receipt and the available artifacts do not establish the outcome, then ask the owner\./);
  assert.match(skill,
    /If execution was interrupted and neither the board nor the start artifacts establish the outcome, ask the owner\s+after checking the available evidence\. A held admission alone does not establish an effect\./);
}

for (const check of [checkSlots, checkStaleAdmission, checkAfterRunConsumers, checkUnknownOutcome]) {
  try {
    check();
    console.log(`PASS ${check.name}`);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
