'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { overlap, realish } = require('./role-roots');

const sha = /^[a-f0-9]{40}$/i;
const containerId = /^[a-f0-9]{12,64}$/;
const resourceRoot = ({ codis, project }) => path.join(codis.stateHome, '.codis-agents', project);

const socketPath = codis => realish(codis.dockerSocket || '/var/run/docker.sock');

function dockerEnvironment(codis, env = process.env) {
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('DOCKER_')));
  clean.DOCKER_HOST = 'unix://' + socketPath(codis);
  return clean;
}

function docker(codis, args, options) {
  return spawnSync(codis.docker, args, {
    ...options, env: dockerEnvironment(codis, options.env), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  });
}

const engineQuery = ['info', '--format', '{{.ID}}'];

function engineOrigin(codis, { env } = {}) {
  const clean = dockerEnvironment(codis, env);
  const observed = spawnSync(codis.docker, engineQuery, {
    cwd: codis.cwd, env: clean, encoding: 'utf8', maxBuffer: 1024,
  });
  const engine = observed.stdout?.trim();
  return observed.status === 0 && !observed.error && engine && /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,255}$/.test(engine)
    ? { version: 1, endpoint: clean.DOCKER_HOST.slice('unix://'.length), engine, project: codis.project } : null;
}

function readEngine(codis, launches, env) {
  const child = launches.spawn(process.execPath, [__filename, '--origin', JSON.stringify(codis)], {
    env, stdio: ['ignore', 'pipe', 'ignore'],
  }, 'docker-identity');
  let output = '';
  child.stdout.setEncoding('utf8').on('data', chunk => {
    if (output.length <= 2048) output += chunk;
  });
  return new Promise(resolve => child.once('close', rc => {
    try {
      resolve(rc === 0 && output.length <= 2048 ? JSON.parse(output) : null);
    } catch { resolve(null); }
  }));
}

function sameOrigin(a, b) {
  return !!a && !!b && a.version === b.version && a.endpoint === b.endpoint &&
    a.engine === b.engine && a.project === b.project;
}

function containers(codis, filter, options) {
  const query = docker(codis, ['ps', '-a', '-q', '--no-trunc', ...filter], options);
  if (query.error || query.status !== 0) return null;
  const output = query.stdout.trim();
  if (!output) return [];
  const ids = output.split(/\s+/);
  if (!ids.every(id => containerId.test(id)) || new Set(ids).size !== ids.length) return null;
  const result = docker(codis, ['inspect', '--type', 'container', ...ids], options);
  if (result.error || result.status !== 0) return null;
  const rows = JSON.parse(result.stdout);
  if (!Array.isArray(rows) || rows.length !== ids.length) return null;
  const seen = new Set();
  for (const row of rows) {
    const actual = row?.Id;
    const matched = typeof actual === 'string' && /^[a-f0-9]{64}$/.test(actual)
      ? ids.filter(id => actual.startsWith(id)) : [];
    if (matched.length !== 1 || seen.has(matched[0])) return null;
    seen.add(matched[0]);
  }
  return rows;
}

function inspectBase({ project, codis }, options) {
  try {
    const target = { ...codis, dockerSocket: socketPath(codis), project };
    const { origin } = options;
    if (origin && (origin.endpoint !== target.dockerSocket || !sameOrigin(origin, engineOrigin(target, options))))
      return { status: 69 };
    const rows = containers(target, ['--filter', 'label=com.docker.compose.project=' + project], options);
    if (!rows) return { status: 69 };
    const services = new Map();
    for (const container of rows) {
      const labels = container?.Config?.Labels;
      if (labels?.['com.docker.compose.project'] !== project || labels['codis.stand.project'] !== project)
        return { status: 69 };
      const service = labels['com.docker.compose.service'];
      if (service !== 'server' && service !== 'builder' && typeof service === 'string' &&
          labels['codis.stand.fake'] === service) continue;
      const base = labels['codis.stand.base'];
      if (!['server', 'builder'].includes(service) || services.has(service) ||
          typeof base !== 'string' || !sha.test(base)) return { status: 69 };
      services.set(service, base.toLowerCase());
    }
    const server = services.get('server');
    if (!server || services.get('builder') !== server ||
        (origin && !sameOrigin(origin, engineOrigin(target, options)))) return { status: 69 };
    return { status: 0, stdout: server + '\n' };
  } catch {
    return { status: 69 };
  }
}

function mountSource(source) {
  if (typeof source !== 'string' || !path.isAbsolute(source) || source.startsWith('//')) throw new Error('Invalid bind source');
  // Docker Desktop can report host paths under the VM's host-filesystem prefix.
  const local = process.platform === 'darwin'
    ? source.replace(/^\/(?:host_mnt|run\/desktop\/mnt\/host)(?=\/)/, '') : source;
  return fs.realpathSync.native(local);
}

function releaseProof(codis, env) {
  try {
    const options = { cwd: codis.cwd, env };
    const origin = engineOrigin(codis, options);
    if (!origin) return null;
    const target = { ...codis, dockerSocket: origin.endpoint };
    // Stopped containers and containers outside the Compose project can still hold a bind.
    const rows = containers(target, [], options);
    if (!rows) return null;
    const sources = new Set();
    for (const { Mounts } of rows) {
      if (!Array.isArray(Mounts)) return null;
      for (const mount of Mounts) {
        if (typeof mount?.Type !== 'string') return null;
        if (mount.Type === 'bind') {
          const source = mountSource(mount.Source);
          if (overlap(source, codis.root)) sources.add(source);
        }
      }
    }
    return sameOrigin(origin, engineOrigin(target, options)) ? { origin, sources: [...sources] } : null;
  } catch {
    return null;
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
    const dockerSocket = socketPath(codis);
    const node = fs.realpathSync.native(process.execPath);
    const files = [script, docker, node];
    if (![...files, config.stand.cwd || config.repoDir, stateHome, receipt, root, dockerSocket].every(trustedPath)) return null;
    if (!files.every(file => fs.realpathSync.native(file) === file && fs.statSync(file).isFile()) ||
        fs.realpathSync.native(stateHome) !== stateHome || !fs.statSync(stateHome).isDirectory() ||
        realish(root) !== root) return null;
    fs.accessSync(docker, fs.constants.X_OK);
    return { address, command: [node, script], cwd, docker, dockerSocket, stateHome, root, receipt, project };
  } catch {
    return null;
  }
}

function cli(adapter, args, flags = [], env = process.env, stdio = 'ignore') {
  const [node, script] = adapter.command;
  const clean = { ...dockerEnvironment(adapter, env), STAND_HOME: adapter.stateHome, STAND_DOCKER: adapter.docker };
  for (const variable of ['STAND_TASK', 'NODE_OPTIONS', 'NODE_PATH', 'CODIS_STAND_TASK_CONTEXT']) delete clean[variable];
  return spawnSync(node, [script, ...args, '--project', adapter.project, ...flags], {
    cwd: adapter.cwd, env: clean, stdio,
  });
}

if (require.main === module) {
  try {
    if (process.argv[2] === '--origin') {
      console.log(JSON.stringify(engineOrigin(JSON.parse(process.argv[3]))));
      process.exitCode = 0;
    } else {
      const { codis } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
      if (!sameOrigin(codis.origin, engineOrigin(codis))) process.exit(77);
      const result = cli(codis, ['reset']);
      process.exitCode = result.status ?? 78;
    }
  } catch {
    process.exitCode = 78;
  }
}

module.exports = { bindCodis, inspectBase, cli, resourceRoot, socketPath, dockerEnvironment,
  engineOrigin, readEngine, sameOrigin, releaseProof };
