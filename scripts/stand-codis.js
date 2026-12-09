'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { realish } = require('./role-roots');

const sha = /^[a-f0-9]{40}$/i;
const containerId = /^[a-f0-9]{12,64}$/;
const resourceRoot = ({ codis, project }) => path.join(codis.stateHome, '.codis-agents', project);

function inspectBase({ project, codis }, options) {
  function docker(args) {
    return spawnSync(codis.docker, args, { ...options, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  }
  const query = docker(['ps', '-a', '-q', '--filter', 'label=com.docker.compose.project=' + project]);
  if (query.error || query.status !== 0) return query;
  const ids = query.stdout.trim().split(/\s+/);
  if (!ids.every(id => containerId.test(id)) || new Set(ids).size !== ids.length) return { status: 69 };
  const result = docker(['inspect', ...ids]);
  if (result.error || result.status !== 0) return result;
  try {
    const containers = JSON.parse(result.stdout);
    if (!Array.isArray(containers) || containers.length !== ids.length) return { status: 69 };
    const seen = new Set();
    const services = new Map();
    for (const container of containers) {
      const labels = container?.Config?.Labels;
      const observed = container?.Id;
      const matched = typeof observed === 'string' && /^[a-f0-9]{64}$/.test(observed)
        ? ids.filter(id => observed.startsWith(id)) : [];
      if (matched.length !== 1 || seen.has(matched[0]) ||
          labels?.['com.docker.compose.project'] !== project || labels['codis.stand.project'] !== project)
        return { status: 69 };
      seen.add(matched[0]);
      const service = labels['com.docker.compose.service'];
      if (service !== 'server' && service !== 'builder' && typeof service === 'string' &&
          labels['codis.stand.fake'] === service) continue;
      const base = labels['codis.stand.base'];
      if (!['server', 'builder'].includes(service) || services.has(service) ||
          typeof base !== 'string' || !sha.test(base)) return { status: 69 };
      services.set(service, base.toLowerCase());
    }
    const server = services.get('server');
    if (!server || services.get('builder') !== server) return { status: 69 };
    return { status: 0, stdout: server + '\n' };
  } catch {
    return { status: 69 };
  }
}

function bindCodis(config, trustedPath) {
  const { project, codis } = config.stand;
  if (!codis || !config.ownerStackReadOnly || project === config.ownerStackReadOnly) return null;
  try {
    const { script, stateHome, docker, address } = codis;
    const cwd = path.dirname(script);
    const receipt = path.join(stateHome, project, 'state.json');
    const root = resourceRoot(config.stand);
    const node = fs.realpathSync.native(process.execPath);
    const files = [script, docker, node];
    if (![...files, config.stand.cwd || config.repoDir, stateHome, receipt, root].every(trustedPath)) return null;
    if (!files.every(file => fs.realpathSync.native(file) === file && fs.statSync(file).isFile()) ||
        fs.realpathSync.native(stateHome) !== stateHome || !fs.statSync(stateHome).isDirectory() ||
        realish(root) !== root) return null;
    fs.accessSync(docker, fs.constants.X_OK);
    return { address, command: [node, script], cwd, docker, stateHome, root, receipt, project };
  } catch {
    return null;
  }
}

function cli(adapter, args, flags = [], env = process.env) {
  const [node, script] = adapter.command;
  const clean = { ...env, STAND_HOME: adapter.stateHome, STAND_DOCKER: adapter.docker };
  for (const variable of ['STAND_TASK', 'NODE_OPTIONS', 'NODE_PATH', 'CODIS_STAND_TASK_CONTEXT']) delete clean[variable];
  return spawnSync(node, [script, ...args, '--project', adapter.project, ...flags], {
    cwd: adapter.cwd, env: clean, stdio: 'ignore',
  });
}

if (require.main === module) {
  try {
    const { codis } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    const result = cli(codis, ['reset']);
    process.exitCode = result.status ?? 78;
  } catch {
    process.exitCode = 78;
  }
}

module.exports = { bindCodis, inspectBase, cli, resourceRoot };
