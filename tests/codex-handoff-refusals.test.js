require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { openJournal, readJournal } = require('../scripts/chain-journal');

const cli = path.resolve(__dirname, '../scripts/chain-run.js');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codis-handoff-refusals-')));
const write = (file, object) => fs.writeFileSync(file, JSON.stringify(object));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const lstart = 'Fri Dec 4 12:00:00 2026';
const preload = path.join(root, 'fixture.js');
fs.writeFileSync(preload, `
  const cp = require('node:child_process');
  const spawn = cp.spawnSync;
  cp.spawnSync = (cmd, args, options) => {
    if (cmd === 'ps') {
      if (args[0] === '-A') return { status: 0, stdout: '42 42 ${lstart} fixture\\n' };
      if (process.env.NO_CONDUCTOR_START) return { status: 1, stdout: '' };
      return { status: 0, stdout: '${lstart}\\n' };
    }
    if (cmd === 'git') {
      return options.cwd?.endsWith('/neighbor-worktree')
        ? { status: 0, stdout: 'fixture@example.com' }
        : { status: 1, stdout: '' };
    }
    if (args[0]?.endsWith('/role-exec.js')) return { status: 1, stderr: 'fixture host check' };
    return spawn(cmd, args, options);
  };
  // Exercise systems whose O_NOFOLLOW applies only to the final component.
  if (process.env.FOLLOW_JOURNAL_PARENT) {
    const fs = require('node:fs');
    const path = require('node:path');
    const open = fs.openSync;
    fs.openSync = (file, flags, mode) => {
      if (typeof file === 'string' && path.dirname(file).endsWith('/attempt/journal/beta')
          && fs.lstatSync(path.dirname(file), { throwIfNoEntry: false })?.isSymbolicLink()) {
        file = path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
      }
      return open(file, flags, mode);
    };
  }
  if (process.env.FAIL_REGISTER) {
    const fs = require('node:fs');
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to.endsWith('/tasks/beta.json')) throw new Error('fixture registration write');
      return rename(from, to);
    };
  }
`);

const cases = {
  history: /^undetermined: run original: another conductor runs it: pid 42, run original, and its task is running/,
  takeover: /^another conductor runs it: pid 42, run claimant is taking over the dead lock \(/,
  lock: /^another conductor runs it: pid 42, run original$/,
  malformed: /^undetermined: the lock .*cannot be read/,
  symlink: /^journal\/run-state not written: .*\/attempt\/journal\/beta is not a folder$/,
  startCheck: /^undetermined: undetermined: resumeAt and head come only from a decision of resolve, and the newest run of the task has none that continues it; calls started without a line in calls\.jsonl: none$/,
  commit: /^undetermined: the commit journal (.+\/runs\/\.commit\/beta\/commits\.jsonl): the journal \1 is damaged at line 1; the commit channel refuses every request of the task until it is repaired by hand \(resolve --commits refuses damage\); calls started without a line in calls\.jsonl: none$/,
  heavy: /^undetermined: the heavy journal .*\/runs\/\.commit\/beta\/heavy\.jsonl is damaged at line 1: the heavy channel refuses every request of the task until it is repaired by hand; calls started without a line in calls\.jsonl: none$/,
  steps: /^journal\/run-state not written: .*\/attempt\/steps\/beta is not a folder$/,
  journalRoot: /^journal\/run-state not written: .*\/attempt\/journal is not a folder$/,
  journal: /^journal\/run-state not written:/,
  register: /^the lock of the task could not be taken: fixture registration write$/,
  directory: /^the lock of the task could not be taken:.*mkdir/,
  author: /^the commit channel needs an author:/,
  lstart: /^the conductor cannot read its own start time/,
};
try {
  for (const [kind, reason] of Object.entries(cases)) {
    if (process.argv[2] && process.argv[2] !== kind) continue;
    for (const order of ['beta-first', 'neighbor-first', 'solo']) {
      if (order !== 'solo' && ['lstart', 'journalRoot'].includes(kind)) continue;
      const label = `${kind}/${order}`;
      const shared = path.join(root, kind, order);
      const runs = path.join(shared, 'history');
      const alias = path.join(shared, 'runs');
      const runDir = path.join(runs, 'attempt');
      const prior = path.join(runs, 'original');
      const locks = path.join(runs, '.locks');
      const lock = path.join(locks, 'beta.lock');
      const beta = path.join(shared, 'separate-beta');
      const config = { repoDir: shared, sharedDir: shared, worktreeRoot: shared };
      const configFile = path.join(shared, 'project.json');
      fs.mkdirSync(runDir, { recursive: true });
      fs.mkdirSync(path.join(prior, 'tasks'), { recursive: true });
      fs.mkdirSync(locks);
      if (kind === 'directory') fs.writeFileSync(beta, 'occupied');
      else fs.mkdirSync(beta);
      if (kind !== 'author') config.commitAuthor = { name: 'Fixture', email: 'fixture@example.com' };
      write(configFile, config);
      const task = { key: 'beta', dir: beta };
      if (kind === 'startCheck') task.head = 'a'.repeat(40);
      const neighbor = { key: 'neighbor', wt: path.join(shared, 'neighbor-worktree') };
      fs.mkdirSync(neighbor.wt);
      const tasks = order === 'solo' ? [task] : order === 'beta-first' ? [task, neighbor] : [neighbor, task];
      const request = (runId, tasks) => ({ runId, host: 'codex', argv: ['start', '--wake'], adapter: {}, args: { config, tasks } });
      write(path.join(runDir, 'request.json'), request('attempt', tasks));

      const originalBrief = path.join(shared, 'beta', 'BRIEF.md');
      fs.mkdirSync(path.dirname(originalBrief));
      fs.writeFileSync(originalBrief, `run: original ${prior} pid 42 host codex 2026-12-06\n`);
      const owner = { pid: 42, lstart, runId: 'original', takenAt: '2026-12-06' };
      write(path.join(prior, 'request.json'), request('original', [{ key: 'beta' }]));
      write(path.join(prior, 'run.json'), owner);
      if (kind === 'history') write(path.join(prior, 'tasks', 'beta.json'), { state: 'running' });
      if (kind === 'lock') write(lock, owner);
      if (kind === 'takeover') {
        write(lock, { ...owner, lstart: 'Fri Dec 4 11:00:00 2026' });
        write(lock + '.takeover', { ...owner, runId: 'claimant' });
      }
      if (kind === 'malformed') fs.writeFileSync(lock, '{');
      if (kind === 'journalRoot') fs.writeFileSync(path.join(runDir, 'journal'), 'occupied');
      if (kind === 'journal') {
        fs.mkdirSync(path.join(runDir, 'journal'));
        fs.writeFileSync(path.join(runDir, 'journal', 'beta'), 'occupied');
      }
      if (kind === 'symlink') {
        openJournal(prior, 'original', 'beta').append({ type: 'end', status: 'stopped' });
        fs.mkdirSync(path.join(runDir, 'journal'));
        fs.symlinkSync('../../original/journal/beta', path.join(runDir, 'journal', 'beta'), 'dir');
      }
      if (kind === 'commit' || kind === 'heavy') {
        const channel = path.join(runs, '.commit', 'beta');
        fs.mkdirSync(channel, { recursive: true });
        fs.writeFileSync(path.join(channel, kind === 'commit' ? 'commits.jsonl' : 'heavy.jsonl'), '{broken}\n');
      }
      if (kind === 'steps') {
        fs.mkdirSync(path.join(runDir, 'steps'));
        fs.writeFileSync(path.join(runDir, 'steps', 'beta'), 'occupied');
      }
      const cliRun = (...args) => spawnSync(process.execPath, ['-r', preload, cli, ...args], {
        encoding: 'utf8',
        env: { ...process.env, NO_CONDUCTOR_START: kind === 'lstart' ? '1' : '',
          FOLLOW_JOURNAL_PARENT: kind === 'symlink' && args[0] === 'handoff' ? '1' : '',
          FAIL_REGISTER: kind === 'register' ? '1' : '' },
      });
      fs.renameSync(runs, alias);
      const conducted = cliRun('run', path.join(alias, 'attempt'));
      fs.renameSync(alias, runs);
      fs.symlinkSync(runs, alias, 'dir');
      assert.equal(conducted.status, 3, conducted.stderr);
      if (kind === 'symlink') {
        const journal = readJournal(prior, 'beta');
        assert.equal(journal.runId, 'original', JSON.stringify(journal));
        assert.equal(journal.seq, 1, label);
      }
      const saved = read(path.join(runDir, 'results.json'));
      const refusal = saved.results.find(row => row.task === 'beta');
      assert.match(refusal.why, reason, label);
      const log = path.join(runDir, 'log.txt');
      const logged = fs.readFileSync(log, 'utf8');
      assert.ok(logged.includes(`[beta] stopped before any role: ${refusal.why}\n`), label);
      assert.ok(!fs.existsSync(path.join(runDir, 'tasks', 'beta.json')), label);

      for (const file of [lock, lock + '.takeover']) fs.rmSync(file, { force: true });
      const original = { task: 'beta', status: 'done' };
      write(path.join(prior, 'tasks', 'beta.json'), { state: 'ended', result: original });
      write(path.join(prior, 'results.json'), { runId: 'original', results: [original] });
      if (kind === 'directory') {
        fs.unlinkSync(beta);
        fs.mkdirSync(beta);
      }
      fs.writeFileSync(path.join(beta, 'BRIEF.md'), `run: attempt ${runDir} pid 54 host codex 2026-12-06\n`);
      if (order !== 'solo') fs.writeFileSync(path.join(shared, 'neighbor', 'BRIEF.md'), `run: attempt ${runDir} pid 54 host codex 2026-12-06\n`);

      function check(code, ...args) {
        const response = cliRun(...args, '--config', configFile);
        assert.equal(response.status, code, `${label}: ${args.join(' ')}: ${response.stderr || response.stdout}`);
        return JSON.parse(response.stdout);
      }
      assert.equal(check(0, 'find-task', 'beta').runId, 'original');
      assert.deepEqual(check(0, 'handoff', 'original').results, [original]);
      for (const target of ['attempt', path.join(alias, 'attempt'), runDir]) {
        assert.deepEqual(check(0, 'handoff', target).results.map(row => row.task), order === 'solo' ? [] : ['neighbor'], label);
        assert.equal(check(4, 'handoff', target, 'beta').state, 'unavailable', label);
        assert.ok(!fs.existsSync(path.join(runDir, 'handoff-beta.json')), label);
      }

      // Neither logs nor the recovery journal establish task admission.
      const resultsFile = path.join(runDir, 'results.json');
      assert.equal(saved.admission.version, 1);
      assert.equal(saved.admission.tasks.beta, 'refused');
      fs.writeFileSync(log, 'unrelated text');
      const accepted = order === 'solo' ? [] : ['neighbor'];
      assert.deepEqual(check(0, 'handoff', 'attempt').results.map(r => r.task), accepted);
      if (kind === 'history') {
        for (const admission of [null, { version: 2, tasks: saved.admission.tasks },
          ...['unknown', 'held', null].map(beta => ({ version: 1, tasks: { ...saved.admission.tasks, beta } }))]) {
          write(resultsFile, { ...saved, admission });
          check(4, 'handoff', 'attempt');
          check(4, 'handoff', 'attempt', 'beta');
        }
        write(resultsFile, { ...saved, admission: undefined });
        check(4, 'handoff', 'attempt');
        write(resultsFile, saved);
        const fake = path.join(runDir, 'tasks', 'beta.json');
        write(fake, { state: 'ended', result: refusal });
        check(4, 'handoff', 'attempt');
        fs.unlinkSync(fake);
        const j = openJournal(runDir, 'attempt', 'beta');
        j.append({ type: 'end', status: 'stopped' });
        fs.writeFileSync(path.join(runDir, 'journal', 'beta', 'snapshot.json'), '{');
        assert.deepEqual(check(0, 'handoff', 'attempt').results.map(r => r.task), accepted);
      }
      if (order !== 'solo') {
        const reg = path.join(runDir, 'tasks', 'neighbor.json');
        const registration = fs.readFileSync(reg);
        fs.unlinkSync(reg);
        for (const target of ['attempt', path.join(alias, 'attempt'), runDir]) {
          assert.match(JSON.stringify(check(4, 'handoff', target)), /missing registration for attempt\/neighbor/, label);
          assert.equal(check(4, 'handoff', target, 'neighbor').state, 'unavailable', label);
        }
        assert.ok(!fs.existsSync(path.join(runDir, 'handoff-neighbor.json')), label);
        fs.writeFileSync(reg, registration);
        assert.deepEqual(check(0, 'handoff', 'attempt').results.map(row => row.task), ['neighbor'], label);
      }
    }
    console.log(`ok M08 ${kind}`);
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
