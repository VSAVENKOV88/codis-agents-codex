'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { ok, done } = require('./lib');
const { adapterCfg } = require('../scripts/chain-run');
const { createAgent } = require('../scripts/role-exec');
const bin = path.join(__dirname, 'fixtures/chain-run/bin/codex');
const root = fs.realpathSync(fs.mkdtempSync(path.join(require('os').tmpdir(), 'astra-')));
const file = name => path.join(root, name);
const write = (name, value) => fs.writeFileSync(file(name), JSON.stringify(value));
const last = name => JSON.parse(fs.readFileSync(file(name), 'utf8').trim().split('\n').pop());
const astra = 'gpt-6.3-astra', sol = 'gpt-6.1-sol';
const args = { config: { sharedDir: root, worktreeRoot: root }, tasks: [{ key: 'K', wt: 'wt' }] };
const config = choices => adapterCfg('codex', args, { bin, codexHome: file('home'), ...choices }, file('calls'), () => {});
const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };

async function check(id, choices, label, model, effort, opts = {}) {
  const cfg = config(choices);
  delete cfg.commit; // These read-only roles have no commit channel.
  cfg.codex.catalog = require('./fixtures/role-exec/codex-models.json');
  cfg.env = { ...process.env, FAKE_CLI_DIR: root };
  const result = await createAgent(cfg)('test', { label, schema, agentType: 'general-purpose', ...opts });
  const call = last('K/calls.jsonl');
  const start = fs.readFileSync(file('trace.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter(e => e.ev === 'start').pop();
  const argv = start?.argv || [];
  ok(id + ' ' + label + ' argv and calls ' + model + '/' + effort,
    result?.ok && call.label === label && call.model === model && call.effort === effort &&
    argv[argv.indexOf('-m') + 1] === model && argv.includes('model_reasoning_effort=' + effort),
    JSON.stringify({ call, argv }));
}

(async () => {
  try {
    for (const dir of ['K', 'home', 'wt']) fs.mkdirSync(file(dir));
    require('./fixtures/codex-home').install(file('home'));
    write('home/fake-hooks.json', { trust: 'trusted' });
    write('answers.json', { default: { 'gp:ok': { ok: true } } });
    await check('B1', { codexModel: sol }, 'review:K#1', sol, 'low');
    await check('A7', {}, 'review:K#2', astra, 'low');
    await check('A6', {}, 'analyst:K#1', astra, 'low');
    await check('A6', {}, 'sec:K#1', astra, 'low');
    await check('B2', { codexEffort: 'high' }, 'review:K#1', astra, 'high');
    await check('B2', { codexEffort: 'high' }, 'pre:K', astra, 'low', { effort: 'low' });
    const role = reviewer => ({ codexModel: sol, codexEffort: 'high', roleModels: { reviewer } });
    await check('B4', role({ model: astra }), 'review:K#1', astra, 'high');
    await check('B5', role({ model: astra, effort: 'low' }), 'review:K#1', astra, 'low');
    let error;
    try { config(role({ effort: 'low' })); } catch (e) { error = e; }
    ok('B6 effort alone refused', /invalid Codex model settings for reviewer/.test(error?.message));

    write('request.json', { args: { tasks: [] } });
    write('results.json', { results: [], exitCode: 0 });
    write('run.json', { codexModel: sol, codexEffort: 'high' });
    const before = fs.readFileSync(file('run.json'));
    const status = JSON.parse(execFileSync(process.execPath, [require.resolve('../scripts/chain-run'), 'status', root]));
    ok('D2 status preserves historical Sol/high', status.codexModel === sol && status.codexEffort === 'high' &&
      before.equals(fs.readFileSync(file('run.json'))));
  } catch (e) { ok(e.stack, false); } finally {
    fs.rmSync(root, { recursive: true, force: true });
    done();
  }
})();
