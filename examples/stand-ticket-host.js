'use strict';
// Optional owner-installed profile for the stand ticket task. Only use on trusted
// branches. The tests execute repository code with host access in a private copy.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const [task, head, wt, gitModule] = process.argv.slice(1);
const git = require(gitModule);
const repo = fs.readFileSync('stand-ticket.repo', 'utf8').trim();
const common = cwd => fs.realpathSync(git.out(['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim());
if (task !== 'stand-ticket' || !path.isAbsolute(repo) || common(wt) !== common(repo)) throw Error('unexpected project or task');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'stand-profile-'));
const EXTRA = String.raw`
for (const mode of ['sender-first','holder-first','delayed-reader']) {
 test('HOST C24/C28 '+mode, {timeout:45000}, async t=>{
  const f=fixture(t), a=f.call('owner'), g=await start(a);
  await holding(a,g);
  const pid=holderPid(f), name=path.join(f.slots,'stand.force.'+g);
  fs.writeFileSync(f.gate,'');
  if(mode==='delayed-reader') fs.writeFileSync(f.fail,'');
  const release=a.request('release',g);
  await until('release cleanup',()=>starts(f)===2);
  const force=f.cli('release','--force','--wt',f.dir);
  await until('pending',()=>read(name)==='pending\n');
  try {
    // Pause only while the probe owns admission. Stopping the requester first
    // can freeze it inside its own critical section and deadlock the fixture.
    const pause = [
      'zmodload zsh/system || exit 1',
      'zsystem flock -t 5 -i 0.01 -f fd "$1" || exit 2',
      'kill -STOP "$2" || exit 3',
      'repeat 100; do [[ $(/bin/ps -p "$2" -o state=) == *T* ]] && exit 0; sleep 0.01; done',
      'exit 4',
    ].join('\n');
    execFileSync('/bin/zsh', ['-fc', pause, 'probe', path.join(f.slots, 'admit.lock'), String(force.pid)], { timeout: 10000 });
    if(mode==='sender-first') {force.kill('SIGKILL');await force.done;}
    if(mode!=='delayed-reader'){
      process.kill(pid,'SIGKILL');
      assert.equal((await release).phase,'lost');
      if(mode==='holder-first'){force.kill('SIGKILL');await force.done;}
      assert.equal(force.signalCode,'SIGKILL');
      fs.unlinkSync(f.gate);
    } else {
      fs.unlinkSync(f.gate);
      assert.equal((await release).cleanup,9);
      fs.rmSync(f.fail,{force:true});
    }
    const b=f.call('successor'), bg=await start(b);
    await holding(b,bg);
    const next=read(f.who);
    assert.notEqual(g,bg);assert.equal(fs.existsSync(name),false);assert.equal(starts(f),3);
    if(mode==='delayed-reader'){force.kill('SIGCONT');assert.equal(await force.done,9,force.output);}
    assert.equal(read(f.who),next);assert.equal(starts(f),3);
    assert.equal((await b.request('release',bg)).cleanup,0);
    assert.equal(starts(f),4);assert.equal(fs.existsSync(f.who),false);
    assert.equal(fs.existsSync(path.join(f.slots,'stand.managed')),false);
    assert.deepEqual(fs.readdirSync(f.slots).filter(s=>s.startsWith('stand.force.')),[]);
  } finally {if(force.exitCode===null && force.signalCode===null)force.kill('SIGKILL');}
 });
}
`;
const log = [];
let verdict = 'green';
function check(name, args, expected = 0, matches = () => true) {
  const p = spawnSync(process.execPath, args, { cwd: root, timeout: 210000, encoding: 'utf8', maxBuffer: 1024 * 1024,
    env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, LANG: 'C', NODE_TEST_CONTEXT: undefined } });
  if (p.error || p.signal) throw p.error || Error('interrupted: ' + name);
  log.push(name + ' exit ' + p.status, p.stdout, p.stderr);
  if (p.status !== expected || !matches(p.stdout)) verdict = 'red';
}
const processTest = 'tests/stand-ticket-process.test.js';
function mutate(id, file, changes, pattern, red, green) {
  const target = path.join(root, file);
  const saved = fs.readFileSync(target, 'utf8');
  let changed = saved;
  for (const [from, to] of changes) {
    if (changed.split(from).length !== 2) throw Error('unexpected mutation target ' + id);
    changed = changed.replace(from, () => to);
  }
  const args = ['--test', '--test-name-pattern=' + pattern, processTest];
  try {
    fs.writeFileSync(target, changed);
    check(id + ' mutant', args, 1, red);
  } finally { fs.writeFileSync(target, saved); }
  check(id + ' restored', args, 0, green);
}
try {
  const tree = git.out(['-C', wt, 'ls-tree', '-rz', head, '--', 'scripts', 'tests'], { encoding: 'utf8' });
  if (tree.split('\0').some(row => row && !/^100(644|755) blob /.test(row))) throw Error('unsupported archive entry');
  const input = git.out(['-C', wt, 'archive', '--format=tar', head, 'scripts', 'tests'], { maxBuffer: 64 * 1024 * 1024 });
  execFileSync('/usr/bin/tar', ['-x', '-C', root], { input });
  check('process and contract', ['--test', 'tests/stand-ticket.test.js', processTest], 0, s => /# pass [1-9]/.test(s));
  check('legacy', ['tests/stand.test.js'], 0, s => /[1-9]\d* passed, 0 failed/.test(s));
  const extra = path.join(root, 'tests', 'host-extra.test.js');
  const base = fs.readFileSync(path.join(root, processTest), 'utf8');
  fs.writeFileSync(extra, base + '\n' + EXTRA);
  check('C24/C28', ['--test', '--test-name-pattern=HOST C24', extra], 0, s => /# pass 3\b/.test(s));
  const one = s => /# pass 1\b/.test(s);
  if (base.includes('C23a:')) mutate('C23a', 'scripts/stand-managed.zsh',
    [['if [[ $purpose == explicit && -s $FORCE.$OPT_MANAGED ]]; then', 'if false; then']],
    'C23a:', s => /actual: 'holding'/.test(s) && /expected: 'revoked'/.test(s), one);
  if (base.includes('C28b:')) mutate('C28b', 'scripts/stand.sh',
    [['_st_reap() {', '_st_reap() {\n  _st_who || return 1']],
    'C28b:', s => /# fail [89]\b/.test(s) && /actual: true/.test(s) && /expected: false/.test(s),
    s => /# pass 9\b/.test(s));
  mutate('C05', 'scripts/stand.sh', [['node "$H/stand.js" freshness --gate --wt "$wt" || { rc=', 'true || { rc=']],
    'C05: changed image base', s => /actual: 'holding'/.test(s) && /expected: 'refused'/.test(s), one);
  mutate('C19', processTest, [
    ["const { spawn } = require('node:child_process');\nconst { openCall }",
      "const { spawn } = require('node:child_process');\nlet fd;\nrequire('node:child_process').spawn = (...args) => { const child = spawn(...args); if (child.stdin) fd = child.stdin._handle.fd; return child; };\nconst { openCall }"],
    ["['120'], {detached:true, stdio:'ignore'}", "['120'], {detached:true, stdio:['ignore','ignore','ignore',fd]}"],
  ], 'C19/C20/C21: parent EOF', s => s.includes('Timed out waiting for EOF cleanup'), one);
  mutate('C21', 'scripts/stand-effect.js', [["if (result !== 'clear') {",
    "if (!record && result === 'active') { fs.unlinkSync(path.join(directory, name)); continue; } if (result !== 'clear') {"]],
    'C21: recovery blocks', s => (s.match(/gate=closed \["start \d+","start \d+"\]/g) || []).length === 6 && /# fail 6\b/.test(s),
    s => (s.match(/gate=open \["start (\d+)","end \1","start (\d+)","end \2"\]/g) || []).length === 6 && /# pass 6\b/.test(s));
} catch (e) { verdict = 'environment'; log.push(e.message); }
finally { fs.rmSync(root, { recursive: true, force: true }); }
console.log(JSON.stringify({ task, head, verdict, log: log.join('\n') }));
