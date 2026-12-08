'use strict';
// Only coordinator-selected profiles may run outside the role sandbox.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const QC = require('./codex-quick-checks');
const { readText } = require('./chain-journal');
const digest = x => crypto.createHash('sha256').update(x).digest('hex');
const object = x => x && typeof x === 'object' && !Array.isArray(x);
const roles = ['preconditions', 'analyst', 'programmer', 'tester', 'reviewer', 'security-reviewer'];

function models(map) {
  if (!object(map)) throw Error('expected a role model map');
  for (const [role, item] of Object.entries(map)) {
    if (!roles.includes(role) || !object(item) || Object.keys(item).some(k => !['model', 'effort'].includes(k))
        || typeof item.model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(item.model)
        || (item.effort !== undefined && !['none','minimal','low','medium','high','xhigh','max','ultra'].includes(item.effort)))
      throw Error('invalid Codex model settings for ' + role);
  }
  return map;
}

function catalogProblems(map, fallback, catalog) {
  const problems = [];
  for (const [role, item] of Object.entries(models(map))) {
    const m = catalog.models.find(x => x.slug === item.model);
    const effort = item.effort || (role === 'preconditions' ? 'low' : fallback);
    if (!m || !m.supported_reasoning_levels?.includes(effort))
      problems.push('unsupported Codex selection for ' + role + ': ' + item.model + ' / ' + effort);
  }
  return problems;
}

function source(dir, name) {
  if (!dir || typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) throw Error('invalid host profile');
  const file = path.join(dir, 'host-checks', name + '.js');
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw Error('host profile must be a regular file');
  const code = readText(file);
  if (!code.trim() || Buffer.byteLength(code) > 96000) throw Error('empty or oversized host profile');
  return code;
}

function profiles(dir, map, tasks) {
  if (!dir || !object(map)) throw Error('host checks require an enrolled coordinator and a task map');
  return Object.fromEntries(Object.entries(map).map(([key, name]) => {
    const t = tasks.find(x => x.key === key);
    if (!t || t.mode === 'light') throw Error('host checks require a full task: ' + key);
    return [key, { name, hash: digest(source(dir, name)) }];
  }));
}

// The pinned profile owns the list. The role supplies only IDs.
function allowedCases(code) {
  const line = code.split(/\r?\n/, 1)[0];
  if (!line.startsWith('// codis-host-cases:')) return [];
  const ids = line.slice('// codis-host-cases:'.length).split(',').map(x => x.trim());
  if (ids.length > 64 || new Set(ids).size !== ids.length ||
      ids.some(id => !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(id))) throw Error('invalid host case list');
  return ids;
}

function service({ dir, profiles: map, table, repo, runDir, execute }) {
  return async (key, head, round, ids = []) => {
    if (!Object.hasOwn(map, key)) return null;
    const t = table[key], profile = map[key];
    const verify = () => {
      QC.verifyHandoff(t.wt, repo, t.branch, head);
      if (digest(source(dir, profile.name)) !== profile.hash) throw Error('host profile changed');
    };
    try {
      verify();
      const code = source(dir, profile.name);
      if (digest(code) !== profile.hash) throw Error('host profile changed');
      const allowed = allowedCases(code);
      if (!Array.isArray(ids) || ids.length > allowed.length || new Set(ids).size !== ids.length ||
          ids.some(id => !allowed.includes(id))) throw Error('unapproved host case');
      const step = { kind: 'hostcheck', label: 'hostcheck:' + key + '#' + round,
        phase: 'Tester', effect: 'never', cwd: path.join(dir, 'host-checks'),
        argv: [process.execPath, '-e', code, '--', key, head, t.wt, require.resolve('./trusted-git'), ...(ids.length ? [JSON.stringify(ids)] : [])],
        env: { PATH: process.env.PATH, LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1' },
        schema: { type: 'object', properties: Object.fromEntries(['task','head','verdict','log'].map(k => [k, { type: 'string' }])),
          required: ['task','head','verdict','log'] }, noJson: { error: '$error' } };
      const r = await execute(step);
      verify();
      if (!r || r.error || r.task !== key || r.head !== head || !['green','red','environment'].includes(r.verdict)
          || typeof r.log !== 'string' || !r.log.trim()) throw Error(r?.error || 'missing or mismatched host evidence');
      if (ids.length && r.verdict === 'green' && (!Array.isArray(r.cases) || r.cases.length !== ids.length ||
          ids.some((id, i) => r.cases[i]?.id !== id || r.cases[i].mutant !== 'red' || r.cases[i].restored !== 'green')))
        throw Error('incomplete host mutation evidence');
      if (ids.length) r.log = JSON.stringify({ task: key, head, requested: ids, cases: r.cases }) + '\n' + r.log;
      const file = path.join(runDir, 'host-' + head + '-' + crypto.randomUUID() + '.log');
      fs.writeFileSync(file, r.log, { flag: 'wx', mode: 0o600 });
      const hash = digest(r.log);
      const check = () => {
        verify();
        if (!fs.lstatSync(file).isFile() || digest(readText(file)) !== hash) throw Error('host evidence changed');
      };
      return { verdict: r.verdict, file, hash, check, allowed };
    } catch (e) {
      if (e.name === 'StopError') throw e;
      return { error: e.message };
    }
  };
}
module.exports = { models, catalogProblems, profiles, service };
