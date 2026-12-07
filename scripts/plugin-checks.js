'use strict';
// The guards supply either local checkout data or a Git commit inventory to these rules.
function hygiene({ files, read }, ok) {
  const rot13 = (s) => s.replace(/[a-z]/gi, (c) => String.fromCharCode((c <= 'Z' ? 65 : 97) + ((c.toLowerCase().charCodeAt(0) - 97 + 13) % 26)));
  // Stored rot13-encoded so that this file does not contain the words it forbids.
  const words = ['svtzn', 'o-vafgnaprf', 'pbqvf-pi'].map(rot13)
    .concat((process.env.CODIS_FORBIDDEN_WORDS || '').split(',').map((s) => s.trim()).filter(Boolean));
  const PATTERNS = [
    ['Cyrillic', new RegExp('[' + [[0x400, 0x52f], [0x2de0, 0x2dff], [0xa640, 0xa69f]].map(([a, b]) => String.fromCharCode(a) + '-' + String.fromCharCode(b)).join('') + ']')],
    ['home path', /\/Users\/[A-Za-z]|\/home\/[a-z]|[A-Z]:\\Users\\/],
    ['e-mail address', /[A-Za-z0-9._%+-]+@(?!example\.(com|org)\b)[A-Za-z0-9-]+\.[A-Za-z]{2,}/],
    ['project word', new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i')],
  ];

  ok('there are files to check', files.length > 20, String(files.length));
  for (const [name, re] of PATTERNS) {
    const hits = [];
    for (const f of files) {
      const text = read(f);
      text.split('\n').forEach((l, i) => { if (re.test(l)) hits.push(`${f}:${i + 1}`); });
      if (re.test(f)) hits.push(`${f} (file name)`);
    }
    ok(`no ${name} in any file`, !hits.length, hits.slice(0, 10).join(', '));
  }
  // The detectors themselves must work, or the checks above prove nothing.
  ok('detectors fire on samples', PATTERNS[0][1].test(String.fromCharCode(0x43f, 0x440, 0x438)) && PATTERNS[1][1].test('/Us' + 'ers/someone/x')
    && PATTERNS[2][1].test('a.b' + '@' + 'mail.org') && !PATTERNS[2][1].test('x' + '@' + 'example.com') && PATTERNS[3][1].test(rot13('svtzn')));
}

function manifests({ files, read, exists, entries }, ok) {
  const FORBIDDEN = ['.codex-plugin', 'plugin.json', '.agents/plugins/marketplace.json', '.agents/plugins/api_marketplace.json'];
  for (const f of FORBIDDEN) {
    const tracked = files.filter((x) => x === f || x.startsWith(f + '/'));
    ok(`P4 no ${f} in the repository`, !exists(f) && !tracked.length, tracked.join(', ') || f);
  }
  ok('P4 the one manifest pair is .claude-plugin/', exists('.claude-plugin/plugin.json') && exists('.claude-plugin/marketplace.json'));

  const readme = read('README.md');
  const section = (h) => { const m = readme.match(new RegExp(`^## ${h}\\s*$[\\s\\S]*?(?=^## )`, 'm')); return m ? m[0] : ''; };
  const install = section('Install');
  ok('D-1 README Install has a Codex CLI part with CODEX_HOME, /hooks, the check and the update', /codex plugin marketplace add/.test(install)
    && /codex plugin add codis-agents@codis-agents/.test(install) && /CODEX_HOME=/.test(install) && /\/hooks/.test(install)
    && /scripts\/codex-hooks-check\.js --codex-home/.test(install) && /marketplace upgrade/.test(install));
  ok('D-1 README "What is inside" lists scripts/codex-hooks-check.js', /\| `scripts\/codex-hooks-check\.js` \|/.test(section('What is inside')));
  const scripts = entries('scripts').filter((f) => f.isFile).length;
  const tests = entries('tests').filter((f) => /\.test\.(js|sh)$/.test(f.name)).length;
  const inside = section("What's inside");
  const counts = inside.match(/\b\d+ (?:scripts|test files)\b/g) || [];
  ok(`D-1 README "What's inside" counts ${scripts} scripts and ${tests} test files`,
    counts.includes(`${scripts} scripts`) && counts.includes(`${tests} test files`), counts.join(', '));
}

module.exports = { hygiene, manifests };
