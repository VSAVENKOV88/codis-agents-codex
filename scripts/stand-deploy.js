'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { constants: { signals } } = require('node:os');
const { selectStand } = require('./stand');
const codisProject = require('./stand-codis');
const { runTask, checkPlainDeploy } = require('./stand-task');
const git = require('./trusted-git');

const fullSha = /^[a-f0-9]{40}$/;
const receiptLimit = 4096;
const noFollow = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
const stat = { bigint: true };
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

function isAddress(value) {
  if (typeof value !== 'string' || value.length > 1024 || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

// The launcher chooses one receipt location for the project in its trusted config.
function bindAdapter(adapter, project, trustedPath) {
  if (!project || adapter?.project !== project || !isAddress(adapter.address) ||
      !Array.isArray(adapter.command) || !adapter.command.every(arg => typeof arg === 'string' && !arg.includes('\0')) ||
      !trustedPath(adapter.command[0]) || !trustedPath(adapter.receipt)) return null;
  try {
    const parent = path.dirname(adapter.receipt);
    if (fs.realpathSync.native(parent) !== parent || !fs.statSync(parent).isDirectory()) return null;
    const { dev, ino } = fs.statSync(parent, stat);
    return {
      address: adapter.address, command: [...adapter.command], receipt: adapter.receipt,
      parentIdentity: { dev: String(dev), ino: String(ino) },
    };
  } catch {
    return null;
  }
}

function openLinuxDirectory(parent) {
  const flags = noFollow | fs.constants.O_DIRECTORY;
  let directory = fs.openSync('/', flags);
  try {
    // O_NOFOLLOW applies to the last component only. Each directory anchors the next open.
    for (const component of parent.split('/').filter(Boolean)) {
      const next = fs.openSync('/proc/self/fd/' + directory + '/' + component, flags);
      fs.closeSync(directory);
      directory = next;
    }
    return directory;
  } catch (error) {
    fs.closeSync(directory);
    throw error;
  }
}

function readReceipt(adapter, limit = receiptLimit) {
  const parent = path.dirname(adapter.receipt);
  let directory;
  let fd;
  try {
    const before = fs.lstatSync(parent, stat);
    const { dev, ino } = adapter.parentIdentity;
    if (!before.isDirectory() || String(before.dev) !== dev || String(before.ino) !== ino) return null;
    if (process.platform === 'linux') {
      directory = openLinuxDirectory(parent);
      if (!sameFile(before, fs.fstatSync(directory, stat))) return null;
      fd = fs.openSync('/proc/self/fd/' + directory + '/' + path.basename(adapter.receipt), noFollow);
    } else {
      // Darwin's O_NOFOLLOW_ANY rejects a link in any path component.
      fd = fs.openSync(adapter.receipt, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | 0x20000000);
    }
    const proof = fs.fstatSync(fd, stat);
    if (!proof.isFile() || proof.nlink !== 1n || proof.size > BigInt(limit) ||
        !sameFile(before, fs.lstatSync(parent, stat)) || !sameFile(proof, fs.lstatSync(adapter.receipt, stat))) return null;
    const bytes = Buffer.alloc(limit + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset);
      if (!n) break;
      offset += n;
    }
    if (offset > limit) return null;
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset)));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (directory !== undefined) fs.closeSync(directory);
  }
}

const gitEnv = () => ({
  ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'file',
});
const gitOptions = cwd => ({ cwd, env: gitEnv(), encoding: 'utf8' });
const isExpectedHead = (worktree, headSha) => {
  const result = git.run(['rev-parse', '--verify', 'HEAD^{commit}'], gitOptions(worktree));
  return result.status === 0 && result.stdout === headSha + '\n';
};

function prepare(context) {
  const { worktree, headSha, copy, codis, task } = context;
  if (!isExpectedHead(worktree, headSha)) return 77;
  // Fetch only the exact object over the local transport. The copy has its own objects, index and detached HEAD.
  fs.mkdirSync(copy, { mode: 0o700 });
  const opts = gitOptions(copy);
  git.out(['init', '--quiet', '--template='], opts);
  git.out(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-auto-maintenance',
    '--no-write-fetch-head', '--', worktree, headSha], opts);
  git.out(['checkout', '--quiet', '--detach', headSha], opts);
  // Reconcile before project probes, including when deploy reuses a mounted set or has no declaration.
  const refusal = task && runTask('deploy-ready', task).reason;
  if (refusal === 'stand-task-project-limit') return 75;
  if (refusal || (codis && !task && !checkPlainDeploy(codis))) return 77;
  return isExpectedHead(copy, headSha) && selectStand(context).decision === 'shared-stand' ? 0 : 77;
}

function effect({ adapter, codis, task, generation, owner, copy, headSha, worktree, holder, outcome, env }) {
  if (!isExpectedHead(worktree, headSha) || !isExpectedHead(copy, headSha)) return 77;
  const [file, ...args] = adapter.command;
  let result;
  if (codis) {
    if (!codisProject.sameOrigin(codis.origin, codisProject.engineOrigin(codis, { env }))) return 77;
    if (!task && !checkPlainDeploy(codis)) return 77;
    const flags = ['--holder', holder];
    if (task) {
      const { result: declaration, reason } = runTask('expose', task, { ticket: generation, owner, holder });
      if (reason || !declaration) return 77;
      flags.push('--task', declaration);
    }
    if (!isExpectedHead(worktree, headSha) || !isExpectedHead(copy, headSha)) return 77;
    result = codisProject.cli(codis, ['deploy', copy], flags, env);
  } else {
    result = cp.spawnSync(file, [...args, copy, holder], { cwd: copy, stdio: 'ignore' });
  }
  const operationRc = result.status ?? (result.signal ? 128 + signals[result.signal] : 78);
  const output = { rc: operationRc, operationRc };
  if (operationRc === 0) {
    output.rc = 75;
    output.cleanup = 'unconfirmed';
    // CoDis stores the task summary with the receipt. Only the matching operation is projected to the channel.
    const proof = readReceipt(adapter, codis ? 1024 * 1024 : receiptLimit);
    if (!isExpectedHead(worktree, headSha)) {
      output.rc = 77;
    } else if (proof?.status === 'ok' && proof.commit === headSha && proof.holder === holder && proof.wt === copy) {
      Object.assign(output, { rc: 0, commit: headSha, address: adapter.address });
      delete output.cleanup;
    }
  }
  fs.writeFileSync(outcome, JSON.stringify(output), { flag: 'wx', mode: 0o600 });
  return output.rc;
}

function startDeploy(owner, launch, context) {
  const { execution, worktree, config, env } = launch;
  const { callRoot } = context;
  let slot;
  let worker;
  let aborted = false;
  let directory;
  let marker;

  async function remove() {
    try {
      if (marker) await fs.promises.rm(marker, { force: true });
      if (directory) await fs.promises.rm(directory, { force: true, recursive: true });
      return true;
    } catch {
      return false;
    }
  }
  const done = (async () => {
    try {
      slot = execution.spawn('/bin/zsh', ['-f', path.join(__dirname, 'slot-hold.sh'), 'medium'], {
        cwd: worktree,
        env: { ...env, CODIS_AGENTS_CONFIG: config, SLOT_LABEL: 'stand deploy' },
        stdio: ['pipe', 'pipe', 'ignore'],
      }, 'deploy-slot');
      const exit = new Promise(resolve => slot.once('close', resolve));
      try {
        const acquired = await new Promise(resolve => {
          let line = '';
          slot.stdout.setEncoding('utf8').on('data', chunk => {
            line += chunk;
            let newline;
            while ((newline = line.indexOf('\n')) >= 0) {
              const match = /^acquired (.+) \d+\.\d+$/.exec(line.slice(0, newline));
              line = line.slice(newline + 1);
              if (match) resolve(match[1]);
            }
          });
          exit.then(() => resolve(null));
        });
        if (aborted) return { rc: 77 };
        if (!acquired) return { rc: (await exit) || 78 };

        directory = fs.mkdtempSync(path.join(callRoot, 'deploy-'));
        const outcome = path.join(directory, 'result.json');
        const input = {
          ...context, owner, copy: path.join(directory, 'repo'), outcome, holder: randomBytes(16).toString('hex'),
        };
        worker = execution.spawn('/bin/zsh', ['-f', path.join(__dirname, 'stand.sh'), 'deploy-pinned', '--wt', worktree, directory], {
          cwd: worktree,
          env: {
            ...env, CODIS_AGENTS_CONFIG: config, CODIS_STAND_PID: String(owner.pid),
            CODIS_STAND_ACQUIRED: owner.acquired, CODIS_SLOT_HELD: 'medium ' + acquired,
          },
          stdio: ['pipe', 'pipe', 'ignore'],
        }, 'deploy');
        const exited = new Promise(resolve => worker.once('close', rc => resolve(rc ?? 77)));
        const cleaned = new Promise(resolve => {
          execution.onDrain(worker, async () => resolve(await remove()));
        });
        // Keep the slot occupied even if its holding loop exits while the deploy group drains.
        if (worker.pid) {
          const tmp = acquired + '.exectmp.' + worker.pid;
          marker = acquired + '.exec.' + worker.pid;
          try {
            fs.writeFileSync(tmp, worker.pid + '\n', { flag: 'wx' });
            fs.renameSync(tmp, marker);
          } finally {
            fs.rmSync(tmp, { force: true });
          }
        }
        if (slot.exitCode !== null || slot.signalCode !== null) {
          execution.interrupt(worker);
          return { rc: 77 };
        }
        worker.stdin.end(JSON.stringify(input));
        let output = '';
        worker.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
        const rc = await exited;
        if (aborted) return { rc: 77 };
        let result;
        try { result = JSON.parse(output); } catch { /* The runtime may exit before a project result exists. */ }
        if (execution.interrupt(worker) || !await cleaned) {
          return { rc: 75, operationRc: result?.operationRc, cleanup: 'unconfirmed' };
        }
        if (!result) return rc ? { rc } : { rc: 75, cleanup: 'unconfirmed' };
        if (rc === 0 && (result.operationRc !== 0 || result.commit !== context.headSha ||
            result.address !== context.adapter.address)) {
          return { rc: 75, operationRc: result.operationRc, cleanup: 'unconfirmed' };
        }
        if (rc === result.rc) return result;
        return { rc, operationRc: result.operationRc, cleanup: 'unconfirmed' };
      } finally {
        slot.stdin.end('release\n');
        await exit;
      }
    } catch {
      if (worker) execution.interrupt(worker);
      else await remove();
      return { rc: 78 };
    }
  })();
  return {
    done,
    interrupt() {
      aborted = true;
      if (worker) execution.interrupt(worker);
      if (slot) execution.interrupt(slot);
    },
  };
}

if (require.main === module) {
  try {
    const context = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
    if (!fullSha.test(context.headSha)) throw new Error('Invalid pinned commit');
    process.exitCode = (process.argv[2] === 'prepare' ? prepare : effect)(context);
  } catch {
    process.exitCode = 78;
  }
}

module.exports = { bindAdapter, isAddress, startDeploy };
