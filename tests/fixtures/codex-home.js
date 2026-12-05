'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
const version = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin/plugin.json'))).version;
const revision = spawnSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
function install(home, v = version, rev = revision, marketplace = 'codis-agents') {
  const dir = path.join(home, 'plugins/cache', marketplace, 'codis-agents', v);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.codex-marketplace-install.json'), JSON.stringify({ revision: rev }));
  return dir;
}
module.exports = { install, version, revision };
