require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const skill = read('skills/role-chain/SKILL.md');
const conductor = skill.split('### On Codex, or roles on another host: the conductor')[1].split('\n## 4.')[0];
const readme = read('README.md');
const pauses = read('rules/multi-agent.md').split('\n').find(line => line.includes('<!-- role:pauses -->'));

assert.match(conductor, /chain-run\.js start [^\n]*--wake\b/, 'Codex TUI start must subscribe');
assert.doesNotMatch(conductor, /status <runId> --wait 25/, 'Codex TUI must end the turn instead of polling');
assert.match(skill, /status <runId> --wait 270/, 'Claude coordinator retains its wait');
assert.match(conductor, /wake\.thread/);
assert.match(conductor, /results\.json/);
assert.match(conductor, /receipt.*before.*repeat/i);
assert.match(conductor, /one automatic recheck/);
assert.doesNotMatch(readme, /status <runId> --wait 25/);
assert.match(pauses, /confirmed subscription/);
console.log('PASS Codex coordinator wake instructions');
