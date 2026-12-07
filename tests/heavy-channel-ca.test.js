#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { openHeavyService } = require('../scripts/heavy-service');
const { ok, done } = require('./lib');

const exec = promisify(execFile);
const client = path.resolve(__dirname, '../scripts/heavy-req.js');
const bundle = '/fixture/codex-home/proxy/ca-bundle.pem';
const cloud = 'CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE';
const deno = 'DENO_CERT';
const ca = { CODEX_CA_CERTIFICATE: bundle, [cloud]: bundle, [deno]: bundle };

async function request(version, certificateEnv, probeOverrides = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-ca-')));
  const wt = path.join(root, 'wt');
  const tdir = path.join(root, 'task');
  fs.mkdirSync(wt);
  fs.mkdirSync(tdir);
  const codex = path.join(root, 'codex');
  // Model the sandbox's filesystem and network results while running the worker's probe script.
  fs.writeFileSync(codex, `#!${process.execPath}
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
if (process.argv[2] === '--version') {
  console.log('codex-cli ${version}');
} else {
  const [node, flag, script, own, sys, canary, outside] = process.argv.slice(process.argv.indexOf('--') + 1);
  assert.ok(path.isAbsolute(node));
  assert.equal(flag, '-e');
  Object.assign(process.env, { CODEX_SANDBOX: 'seatbelt', ...${JSON.stringify(certificateEnv)} });
  const overrides = ${JSON.stringify(probeOverrides)};
  const denied = () => Object.assign(new Error('fixture permission denied'), { code: 'EPERM' });
  const modules = {
    path,
    fs: {
      writeFileSync(file) {
        if (file === canary ? overrides.canary !== 'written' : path.dirname(file) !== own) throw denied();
      },
      unlinkSync() {},
    },
    net: {
      createServer() {
        return Object.assign(new EventEmitter(), {
          listen(port, host, listening) { queueMicrotask(listening); return this; },
          address() { return { port: 12345 }; },
          close() {},
        });
      },
      connect(port, host) {
        const socket = Object.assign(new EventEmitter(), { destroy() {}, setTimeout() {} });
        queueMicrotask(() => {
          if (host === '127.0.0.1' || overrides.outside === 'connected') socket.emit('connect');
          else socket.emit('error', denied());
        });
        return socket;
      },
    },
  };
  process.argv = [node, own, sys, canary, outside];
  vm.runInNewContext(script, { process, require: (name) => modules[name] });
}
`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'zsh'), '#!/bin/sh\necho fixture-holder >&2\nexit 77\n', { mode: 0o755 });
  const box = path.join(tdir, 'heavy');
  const service = openHeavyService({ task: 'ca', callId: 'prog-1', role: 'prog', wt, tdir, box,
    stateDir: path.join(root, 'state'), codex,
    userEnv: { HOME: root, PATH: root + path.delimiter + process.env.PATH },
    inject: { exclusive: () => false }, pollMs: 200 });
  try {
    const { stdout } = await exec(process.execPath, [client, '--max', '10', '--', '/usr/bin/true'], {
      cwd: wt, env: { ...process.env, CODIS_HEAVY_BOX: box, CODIS_HEAVY_ANSWERS: service.answers },
    }).catch((error) => { if (!error.stdout) throw error; return error; });
    return JSON.parse(stdout.trim().split('\n').pop());
  } finally {
    await service.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function check(label, version, env, state, why, probe) {
  try {
    const answer = await request(version, env, probe);
    assert.equal(answer.state, state, JSON.stringify(answer));
    assert.match(answer.why, why);
    ok(label, true);
  } catch (error) {
    ok(label, false, error.message);
  }
}

(async () => {
  await check('alpha is outside the stable list', '0.174.0-alpha.17', ca, 'refused', /not among the versions/);
  await check('0.174 accepts both measured proxy CA aliases', '0.174.0', ca, 'cancelled-before-start', /fixture-holder/);
  await check('0.174 accepts Cloud SDK alone when it matches', '0.174.0', { CODEX_CA_CERTIFICATE: bundle, [cloud]: bundle },
    'cancelled-before-start', /fixture-holder/);
  await check('0.174 accepts Deno alone when it matches', '0.174.0', { CODEX_CA_CERTIFICATE: bundle, [deno]: bundle },
    'cancelled-before-start', /fixture-holder/);
  await check('0.174 refuses a different Cloud SDK CA path even if Deno matches', '0.174.0', { ...ca, [cloud]: '/other.pem' },
    'refused', /variables outside the white list: CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE/);
  await check('0.167 accepts its existing proxy CA environment', '0.167.0', { CODEX_CA_CERTIFICATE: bundle },
    'cancelled-before-start', /fixture-holder/);
  await check('0.167 refuses 0.174-only aliases', '0.167.0', ca, 'refused', /variables outside the white list/);
  await check('0.174 refuses an unrelated environment addition', '0.174.0', { ...ca, UNEXPECTED_ENV: '1' },
    'refused', /variables outside the white list: .*UNEXPECTED_ENV/);
  await check('0.174 refuses a different CA path', '0.174.0', { ...ca, [deno]: '/other.pem' },
    'refused', /variables outside the white list: DENO_CERT/);
  await check('0.174 refuses an alias without the canonical CA path', '0.174.0', { [cloud]: bundle },
    'refused', /variables outside the white list: CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE/);
  await check('0.174 still refuses external network access', '0.174.0', ca, 'refused', /outside address/, { outside: 'connected' });
  await check('0.174 still refuses writes outside the roots', '0.174.0', ca, 'refused', /wrote outside the roots/, { canary: 'written' });
  done();
})();
