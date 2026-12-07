require('./lib');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const cli = path.resolve(__dirname, '../scripts/chain-run.js');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codis-handoff-history-')));
const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const failures = [];
function check(label, fn) {
  try { fn(); }
  catch (error) { failures.push(`${label}: ${error.message}`); }
}
try {
  const unrelated = path.join(root, 'unrelated.json');
  json(unrelated, { repoDir: root, sharedDir: root, worktreeRoot: root });
  for (const linked of [true, false]) {
    const shared = path.join(root, linked ? 'linked' : 'ordinary');
    const logical = path.join(shared, 'runs');
    const runs = linked ? path.join(shared, 'journal') : logical;
    fs.mkdirSync(runs, { recursive: true });
    if (linked) fs.symlinkSync(runs, logical, 'dir');
    const config = path.join(shared, 'project.json');
    json(config, { repoDir: root, sharedDir: shared, worktreeRoot: root });
    const call = (cfg, ...args) => {
      const env = { ...process.env };
      delete env.CODIS_AGENTS_CONFIG;
      const p = spawnSync(process.execPath, [cli, ...args, ...(cfg ? ['--config', cfg] : [])],
        { cwd: shared, env, encoding: 'utf8' });
      return { code: p.status, body: p.stdout ? JSON.parse(p.stdout) : null, stderr: p.stderr };
    };
    function fixture(id, explicit) {
      const dir = path.join(runs, id);
      const folder = path.join(shared, explicit ? id : 'beta');
      const brief = path.join(folder, 'BRIEF.md');
      const request = path.join(dir, 'request.json');
      const claim = path.join(dir, 'handoff-beta.json');
      const saved = { runId: id, host: 'codex', args: { config: { sharedDir: shared },
        tasks: [{ key: 'beta', ...(explicit ? { dir: folder } : {}) }] } };
      fs.mkdirSync(path.join(dir, 'tasks'), { recursive: true });
      fs.mkdirSync(folder);
      json(request, saved);
      json(path.join(dir, 'results.json'), { runId: id, results: [{ task: 'beta', status: 'stopped' }] });
      json(path.join(dir, 'tasks', 'beta.json'), { state: 'ended', result: { task: 'beta' } });
      fs.writeFileSync(brief, `run: ${id} ${dir} pid 42\n`);
      return { id, dir, request, claim, saved, brief };
    }
    const a = fixture('first', true);
    const targets = run => [[config, run.id], ...[config, undefined, unrelated].flatMap(cfg =>
      [...new Set([path.join(logical, run.id), run.dir])].map(target => [cfg, target]))];
    for (const [cfg, target] of targets(a)) {
      const p = call(cfg, 'handoff', target);
      assert.equal(p.code, 0, JSON.stringify(p));
      assert.deepEqual(p.body.results.map(row => row.task), ['beta']);
    }
    const b = fixture('second', false);
    function denied(run, expected) {
      for (const [cfg, target] of targets(run)) {
        for (const args of [[], ['beta']]) {
          const p = call(cfg, 'handoff', target, ...args);
          const context = JSON.stringify({ linked, cfg, target, args, p });
          if (p.code === 64 && !fs.existsSync(run.request) && target === run.id) continue;
          assert.equal(p.code, 4, context);
          assert.equal(p.body.state, expected, context);
          assert.equal(p.body.results, undefined, context);
          assert.equal(fs.existsSync(run.claim), false, context);
        }
      }
    }
    denied(a, 'ambiguous');
    denied(b, 'ambiguous');
    for (const run of [a, b]) {
      for (const sharedDir of [undefined, '', './relative', root]) {
        json(run.request, { ...run.saved, args: { ...run.saved.args, config: { sharedDir } } });
        const lookup = call(config, 'find-task', 'beta');
        assert.equal(lookup.code, 4);
        assert.ok(lookup.body.diagnostics.some(row => row.runId === run.id));
        denied(run, 'unavailable');
      }
      fs.writeFileSync(run.request, '{torn');
      denied(run, 'unavailable');
      fs.unlinkSync(run.request);
      denied(run, 'unavailable');
      json(run.request, run.saved);
    }
    fs.writeFileSync(b.brief, 'Owner text\n');
    // A real launch still needs history when its entire saved config is lost.
    // The canonical path with no local config has no runs alias to identify it.
    for (const run of [a, b]) {
      const originalBrief = fs.readFileSync(run.brief);
      fs.writeFileSync(run.brief, `run: ${run.id} ${run.dir} pid 42\n`);
      const { tasks } = run.saved.args;
      json(run.request, { ...run.saved, args: { tasks } });
      denied(run, 'unavailable');
      assert.equal(call(config, 'find-task', 'beta').code, 4);
      json(run.request, run.saved);
      fs.writeFileSync(run.brief, originalBrief);
    }
    const result = path.join(a.dir, 'results.json');
    const registration = path.join(a.dir, 'tasks', 'beta.json');
    // A missing registration is an error only when this run still owns the brief pointer.
    const gammaDir = path.join(shared, 'gamma');
    fs.mkdirSync(gammaDir);
    json(path.join(a.dir, 'tasks', 'gamma.json'), { state: 'ended', result: { task: 'gamma' } });
    fs.writeFileSync(path.join(gammaDir, 'BRIEF.md'), `run: ${a.id} ${a.dir} pid 42\n`);
    json(a.request, { ...a.saved, args: { ...a.saved.args, tasks: [...a.saved.args.tasks, { key: 'gamma' }] } });
    const gamma = { task: 'gamma', status: 'stopped' };
    const ownBrief = fs.readFileSync(a.brief, 'utf8');
    const savedRegistration = fs.readFileSync(registration, 'utf8');
    const staleBrief = `run: ${b.id} ${b.dir} pid 42\n`;
    function checkRows(label, rows, expected) {
      json(result, { runId: a.id, results: rows });
      for (const [cfg, target] of targets(a)) {
        const p = call(cfg, 'handoff', target);
        check(`${label} ${cfg} ${target}`, () => {
          assert.equal(p.code, expected === null ? 4 : 0, JSON.stringify(p));
          assert.equal(p.body.state, expected === null ? 'unavailable' : 'finished');
          if (expected === null) assert.match(p.body.why, /registration.*first\/beta/);
          assert.deepEqual(p.body.results, expected ?? undefined);
        });
      }
    }
    for (const status of ['done', 'stopped']) {
      const beta = { task: 'beta', status };
      for (const rows of [[beta, gamma], [gamma, beta], [beta]]) {
        const label = rows.map(row => row.task).join(',');
        const neighbors = rows.filter(row => row.task === 'gamma');
        fs.writeFileSync(a.brief, ownBrief);
        fs.writeFileSync(registration, savedRegistration);
        checkRows(`current ${status} ${label}`, rows, rows);
        fs.unlinkSync(registration);
        checkRows(`missing ${status} ${label}`, rows, null);
        if (neighbors.length) {
          const gammaClaim = path.join(a.dir, 'handoff-gamma.json');
          for (const [cfg, target] of targets(a)) {
            const p = call(cfg, 'handoff', target, 'gamma');
            check(`neighbor keyed ${status} ${label} ${cfg} ${target}`, () => {
              assert.equal(p.code, 0, JSON.stringify(p));
              assert.equal(p.body.state, 'granted');
              assert.deepEqual(JSON.parse(fs.readFileSync(gammaClaim, 'utf8')), { runId: a.id, task: 'gamma' });
            });
            if (fs.existsSync(gammaClaim)) fs.unlinkSync(gammaClaim);
          }
        }
        fs.writeFileSync(a.brief, staleBrief);
        checkRows(`stale without registration ${status} ${label}`, rows, neighbors);
        fs.writeFileSync(registration, savedRegistration);
        checkRows(`stale with registration ${status} ${label}`, rows, neighbors);
      }
    }
    const refused = { task: 'beta', status: 'stopped', why: 'held by another run' };
    fs.unlinkSync(registration);
    for (const rows of [[refused, gamma], [gamma, refused], [refused]]) {
      checkRows('partial refusal', rows, rows.filter(row => row.task === 'gamma'));
    }
    checkRows('neighbor alone', [gamma], [gamma]);
    for (const [cfg, target] of targets(a)) {
      for (const [label, brief] of [['missing', ownBrief], ['stale/refused', staleBrief]]) {
        fs.writeFileSync(a.brief, brief);
        json(result, { runId: a.id, results: [refused, gamma] });
        check(`${label} keyed ${cfg} ${target}`, () => {
          const p = call(cfg, 'handoff', target, 'beta');
          assert.equal(p.code, 4, JSON.stringify(p));
          assert.equal(p.body.state, 'unavailable');
          assert.equal(fs.existsSync(a.claim), false);
        });
      }
    }
    fs.writeFileSync(registration, savedRegistration);
    fs.writeFileSync(a.brief, ownBrief);
    json(a.request, a.saved);
    json(result, { runId: a.id, results: [{ task: 'beta', status: 'stopped' }] });

    const hook = path.join(shared, 'during-claim.js');
    const changes = [
      ['request', a.request, '{torn'],
      ['results-shape', result, '{"results":[]}'],
      ['results-status', result, JSON.stringify({ runId: a.id, results: [{ task: 'beta', status: 'done' }] })],
      ['registration', registration, '{"state":"refused"}'],
      ['brief', a.brief, 'Owner text\n'],
      ['competitor', b.brief, `run: ${b.id} ${b.dir} pid 42\n`],
    ];
    if (linked) changes.push(['history', logical, path.join(shared, 'different-journal')]);
    for (const [kind, file, content] of changes) {
      const prior = kind === 'history' ? fs.readlinkSync(file) : fs.readFileSync(file, 'utf8');
      fs.writeFileSync(hook, `
        const fs = require('node:fs');
        const sync = fs.fsyncSync;
        fs.fsyncSync = fd => {
          sync(fd);
          if (!fs.existsSync(${JSON.stringify(a.claim)})) return;
          fs.fsyncSync = sync;
          ${kind === 'history'
            ? `fs.unlinkSync(${JSON.stringify(file)});
               fs.mkdirSync(${JSON.stringify(content)});
               fs.symlinkSync(${JSON.stringify(content)}, ${JSON.stringify(file)}, 'dir');`
            : `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(content)});`}
        };
      `);
      const p = spawnSync(process.execPath, ['-r', hook, cli, 'handoff', a.dir, 'beta', '--config', config],
        { encoding: 'utf8' });
      check(`after claim ${kind}`, () => {
        assert.equal(p.status, 4, p.stdout || p.stderr);
        assert.equal(JSON.parse(p.stdout).state, kind === 'competitor' ? 'ambiguous' : 'unavailable');
      });
      const retained = fs.readFileSync(a.claim, 'utf8');
      assert.equal(JSON.parse(retained).runId, a.id);
      if (kind === 'history') {
        fs.unlinkSync(file);
        fs.symlinkSync(prior, file, 'dir');
      } else {
        fs.writeFileSync(file, prior);
      }
      assert.equal(call(config, 'handoff', a.dir, 'beta').body.state, 'held');
      assert.equal(fs.readFileSync(a.claim, 'utf8'), retained);
      fs.unlinkSync(a.claim);
    }
    json(result, { runId: a.id, results: [{ task: 'beta', status: 'done' }] });
    assert.equal(call(config, 'handoff', a.id).body.results[0].status, 'done');
    assert.equal(call(config, 'handoff', a.id, 'beta').body.state, 'unavailable');
    json(result, { runId: a.id, results: [{ task: 'beta', status: 'stopped' }] });
    const grant = call(config, 'handoff', a.id, 'beta');
    assert.equal(grant.body.state, 'granted');
    const claim = fs.readFileSync(a.claim, 'utf8');
    assert.equal(call(config, 'handoff', a.dir, 'beta').body.state, 'held');
    json(a.request, { ...a.saved, args: { ...a.saved.args, config: {} } });
    assert.equal(call(config, 'handoff', a.dir, 'beta').body.state, 'unavailable');
    assert.equal(fs.readFileSync(a.claim, 'utf8'), claim);
  }
  if (failures.length) assert.fail(failures.join('\n'));
  console.log('ok - handoff verifies shared history through IDs and both directory paths');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
