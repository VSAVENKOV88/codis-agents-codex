'use strict';
// Codex exposes installed versions as cache directory names. Read the home without starting Codex; the hook probe
// may synchronize that cache, so callers compare this snapshot after the probe has finished.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const json = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
function revisionOf(dir) {
  try { const r = json(path.join(dir, '.codex-marketplace-install.json')).revision; if (typeof r === 'string' && r) return r; } catch { /* not a Codex cache */ }
  if (fs.existsSync(path.join(dir, '.git'))) {
    const p = spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
    if (p.status === 0) return p.stdout.trim();
  }
  for (let p = dir; path.dirname(p) !== p; p = path.dirname(p)) {
    if (path.basename(p) !== 'plugins') continue;
    try {
      const entries = Object.values(json(path.join(p, 'installed_plugins.json')).plugins).flat();
      const e = entries.find(e => e.installPath && path.resolve(e.installPath) === path.resolve(dir));
      if (e && typeof e.gitCommitSha === 'string') return e.gitCommitSha;
    } catch { /* no Claude installation record */ }
  }
  return null;
}
function expected() {
  return { version: json(path.join(ROOT, '.claude-plugin/plugin.json')).version, revision: revisionOf(ROOT) };
}
function snapshot(home) {
  const copies = [];
  try {
    const cache = path.join(home, 'plugins/cache');
    if (!fs.existsSync(cache)) return { copies };
    for (const market of fs.readdirSync(cache)) {
      const plugin = path.join(cache, market, 'codis-agents');
      if (!fs.existsSync(plugin)) continue;
      for (const version of fs.readdirSync(plugin)) {
        const dir = path.join(plugin, version);
        if (!fs.statSync(dir).isDirectory()) throw new Error(`not a directory: ${dir}`);
        fs.readdirSync(dir);
        copies.push({ version, revision: revisionOf(dir), marketplace: market });
      }
    }
    return { copies };
  } catch (e) { return { copies, error: e.message }; }
}
const quote = s => "'" + String(s).replace(/'/g, "'\\''") + "'";
function recovery(home, { missing = false, multiple = false, coordinator = false, trustOnly = false } = {}) {
  const h = `CODEX_HOME=${quote(home)}`;
  return `${multiple ? `Remove extra copies with ${h} codex plugin remove codis-agents@<marketplace>; then ` : ''}${trustOnly ? '' : `${h} codex plugin ${missing ? 'add codis-agents@codis-agents' : 'marketplace upgrade codis-agents'}; then `}${h} codex: /hooks → codis-agents → Trusted, [x] enabled; then node ${quote(path.join(ROOT, 'scripts/codex-hooks-check.js'))} --codex-home ${quote(home)} --cwd <project>.${coordinator ? ' Rewrite the coordinator rules/codis-agents.rules with the new plugin path, check execpolicy and start a new session.' : ''}`;
}
function problem(home, want = expected(), coordinator = false) {
  const got = snapshot(home);
  let why = got.error ? `cannot read installation: ${got.error}` : got.copies.length === 0 ? 'not installed' : got.copies.length !== 1 ? `multiple installed copies (${got.copies.map(c => `${c.marketplace}/${c.version}`).join(', ')})` : null;
  const one = got.copies[0];
  if (!why && one.version !== want.version) why = `version ${one.version}, expected ${want.version}`;
  if (!why && want.revision && one.revision && one.revision !== want.revision) why = `revision ${one.revision}, expected ${want.revision} (version ${one.version})`;
  if (!why) return null;
  return `codis-agents ${coordinator ? 'coordinator' : 'run'} home ${home}: ${why}. ${recovery(home, { missing: got.copies.length === 0, multiple: got.copies.length > 1, coordinator })} If the conductor copy is behind, Claude Code: git -C ~/.claude/plugins/marketplaces/codis-agents fetch -q origin && git -C ~/.claude/plugins/marketplaces/codis-agents merge --ff-only origin/main; /reload-plugins. Codex coordinator: ${recovery('<coordinator home>', { coordinator: true })}`;
}
function hookHint(home) {
  return `Codex app-server and exec can synchronize a git marketplace at startup; a change to any file of the installed copy, including .git or a reinstall, resets hook trust. ${recovery(home, { trustOnly: true })}`;
}
module.exports = { expected, snapshot, problem, recovery, hookHint };
