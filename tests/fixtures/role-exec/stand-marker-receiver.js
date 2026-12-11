'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const env = process.env;
const dir = env.DIAGNOSTIC_DIR;
const marker = env.CODIS_CODEX_ROLE ?? null;
const args = process.argv.slice(2);
const client = require.resolve('../../../scripts/stand-channel-req');
const hook = require.resolve('../../../scripts/hooks/guard-bash');
const channelKeys = ['CODIS_STAND_CALL', 'CODIS_STAND_BOX', 'CODIS_STAND_ANSWERS', 'STAND_TASK'];

function command(program, argv, cwd, input) {
  const result = spawnSync(program, argv, { cwd, input, encoding: 'utf8' });
  if (result.error || result.signal) throw result.error || new Error(result.signal);
  return { rc: result.status, output: result.stdout };
}

async function receive(id) {
  const { cwd, command: text, requestId, peer, runStub } = JSON.parse(fs.readFileSync(path.join(dir, id + '.input')));
  const event = { cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: text } };
  const decision = command(process.execPath, [hook], cwd, JSON.stringify(event));
  const result = {
    event: { name: event.hook_event_name, tool: event.tool_name, inputKeys: Object.keys(event.tool_input) },
    marker, cwdMatches: process.cwd() === cwd,
    hookRc: decision.rc, decision: decision.output ? JSON.parse(decision.output).hookSpecificOutput : null,
    channelKeys: channelKeys.filter(key => key in env),
    network: args.filter(a => a.startsWith('sandbox_workspace_write.network_access=') ||
      a.startsWith('permissions.codis-stand-tester=')).map(a => a.endsWith('network_access=true') || a.includes('network={enabled=true}')),
  };
  if (runStub && !result.decision) result.stubRc = command('docker', [], cwd).rc;
  if (peer) {
    fs.writeFileSync(path.join(dir, id + '.ready'), '');
    // The adapter bounds the receiver's lifetime if either role fails to start.
    while (!fs.existsSync(path.join(dir, peer + '.ready'))) await delay(20);
  }
  if (requestId) {
    const reply = command(process.execPath, [client, 'status', requestId], cwd);
    const value = JSON.parse(reply.output);
    result.client = { rc: reply.rc, phase: value.phase ?? null, requestMatches: value.requestId === requestId,
      callMatches: Boolean(env.CODIS_STAND_CALL && value.callId === env.CODIS_STAND_CALL),
      delivery: value.delivery ?? null };
    result.channel = Object.fromEntries(channelKeys.filter(key => key in env).map(key => [key, env[key]]));
  }
  fs.writeFileSync(path.join(dir, id + '.result'), JSON.stringify(result));
}

async function main() {
  const [mode, first] = args;
  if (['--version', 'login', 'debug', 'app-server'].includes(mode)) {
    fs.appendFileSync(path.join(dir, 'check.jsonl'), JSON.stringify({ mode, marker }) + '\n');
    if (mode === '--version') console.log('codex-cli 0.174.0');
    if (mode === 'debug') console.log(JSON.stringify(require('./codex-models.json')));
    if (mode === 'app-server') require('../chain-run/codex-fake.js');
    return;
  }
  if (mode === 'coordinate') return receive(first);

  let prompt = '';
  for await (const chunk of process.stdin) prompt += chunk;
  const id = /^Observe ([\w-]+)\.$/m.exec(prompt)?.[1];
  if (!id) throw new Error('missing diagnostic observation ID');
  await receive(id);
  const answer = { ok: true };
  if (mode === 'exec') {
    fs.writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify(answer));
    console.log(JSON.stringify({ type: 'turn.completed' }));
  } else {
    console.log(JSON.stringify({ type: 'result', subtype: 'success', structured_output: answer }));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
