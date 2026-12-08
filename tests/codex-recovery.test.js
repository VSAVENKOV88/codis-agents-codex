'use strict';
const { ok, done } = require('./lib');
const fs = require('fs'), path = require('path'), os = require('os');
const { record, interruption, preserve } = require('../scripts/codex-recovery');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-')));
try {
  const wt = path.join(root, 'repo');
  fs.mkdirSync(wt);
  const git = (...a) => require('child_process').execFileSync('git', ['-C', wt, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...a]).toString().trim();
  const put = (f, data) => fs.writeFileSync(path.join(wt, f), data);
  git('init', '-q');
  put('a', 'base'); put('b', 'delete'); put('.gitignore', 'private\n');
  git('add', 'a', 'b', '.gitignore'); git('commit', '-qm', 'base');
  const head = git('rev-parse', 'HEAD');
  const result = { status: 'stopped', counts: { rejections: 1 }, adapter: [{ label: 'prog:task#1', outcome: 'crashed', error: 'turn.failed: unexpected status 403 Forbidden: <html>' }] };
  const event = interruption(result);
  const error = 'turn.failed: This content was flagged for possible cybersecurity risk. More details.';
  const raw = { label: 'prog:task#1', outcome: 'crashed', error };
  const stopped = { ...result, adapter: [raw] };
  const security = interruption(stopped);
  ok('explicit Codex refusal, no message in snapshot', security.kind === 'cybersecurity-risk' && !JSON.stringify(security).includes('details'));
  for (const other of ['log ' + error, 'turn.failed: cybersecurity risk', error.replace('risk.', 'risks.'), 'turn.failed: unexpected status 429 ' + error]) {
    ok('unrelated errors stay distinct', interruption({ ...result, adapter: [{ ...raw, error: other }] }).kind !== 'cybersecurity-risk');
  }
  record(stopped, wt, root, head);
  ok('retains clean snapshot and counters without retry', stopped.recovery.kind === 'cybersecurity-risk' &&
    stopped.recovery.state === 'clean' && stopped.status === 'stopped' && stopped.counts.rejections === 1 && !stopped.retry);
  ok('access classified without response body', event.kind === 'access' && event.status === 403 && !JSON.stringify(event).includes('html'));
  ok('no snapshot for verdict', !interruption({ ...result, status: 'accepted' }) && !interruption({status:'stopped'}));
  ok('clean checkpoint', preserve(wt, root, head, event).state === 'clean');
  put('a', 'staged'); git('add', 'a'); put('a', 'working');
  fs.unlinkSync(path.join(wt, 'b')); put('new', Buffer.from([0, 255])); put('private', 'ignored');
  const status = git('status', '--porcelain');
  record(result, wt, root, head);
  const { directory: dir, state } = result.recovery;
  const get = f => fs.readFileSync(path.join(dir, f));
  ok('saved under lock', state === 'saved' && result.infrastructureStage === 'adapter-prog', JSON.stringify(result.recovery));
  const m = JSON.parse(get('manifest.json'));
  const entry = name => m.entries.find(e => e.name === name);
  ok('separate staged and working versions', get('index.patch').includes('+staged') && get(entry('a').blob).toString() === 'working');
  ok('binary, deletion, exclusions', entry('b').deleted && entry('new').untracked && get(entry('new').blob).equals(Buffer.from([0,255])) && !entry('private'));
  ok('private snapshot', !(fs.statSync(dir).mode & 0o077) && fs.readdirSync(dir).every(f => !(fs.statSync(path.join(dir,f)).mode & 0o077)));
  ok('work and counters retained', status === git('status', '--porcelain') && git('rev-parse','HEAD') === head && result.counts.rejections === 1);
  fs.symlinkSync('private', path.join(wt,'link'));
  const blocked = { ...result, decisionRequired: true, infrastructureStage: undefined };
  record(blocked, wt, root, head);
  ok('link skipped, no overwrite or decision bypass', blocked.recovery.state === 'partial' && blocked.recovery.directory !== dir && !blocked.infrastructureStage && blocked.decisionRequired);
  ok('stale HEAD fails closed', preserve(wt, root, 'bad', event).state === 'incomplete');
  const src = fs.readFileSync(require.resolve('../scripts/chain-run'), 'utf8').split('const endTask =').pop();
  ok('snapshot before result and unlock', src.indexOf('codex-recovery') >= 0 && src.indexOf('codex-recovery') < src.indexOf('steps.finish(') && src.indexOf('steps.finish(') < src.indexOf('releaseLock('));
} finally { fs.rmSync(root, { recursive:true, force:true }); }
done();
