#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { ok, done } = require('./lib');

// Match related instructions within their host section, ignoring Markdown decoration.
function section(skill, heading, end) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'skills', skill, 'SKILL.md'), 'utf8');
  return (source.split('\n' + heading)[1] || '').split('\n' + end)[0]
    .replace(/[`*]/g, '').replace(/\s+/g, ' ');
}
const analysis = section('coordinator', '### Codex: analysis before', '### Prepare');
const checker = section('coordinator', '### Run the checker', '2. **Run').split('#### On Codex').pop();
const brief = section('brief', '## Coordinator pass on Codex', '## Rules');
const chain = section('role-chain', '### Codex coordinator preflight', '## 2.');
const stop = section('coordinator', '### On Codex: every stop', '## Cleanup');

// Existing boundaries are controls. They cannot establish delivery.
ok('control: read-only analysis', /read-only analyst/i.test(analysis));
ok('control: diagnosis', /defect.*reproduction.*working control/i.test(brief));
ok('control: report grants no effects', /report grants no approval.*board write/i.test(stop));

ok('A: installed source and completeness', /installed version.*agents\/analyst\.md.*without frontmatter.*(?:full|complete) body (?:once|exactly once)/i.test(analysis));
ok('A: named injection only', /do not append.*named role.*legacy-stand.*general-purpose.*no body/i.test(analysis));
ok('A: verify delivery and retain read-only reply', /compare the sent request.*missing.*coordinator saves.*analyst\.md/i.test(analysis));
ok('A/B: explicit checker inputs', /--brief <brief> \[--use-cases <[^>]+>\] \[--spec <[^>]+>\].*verify task-1\.md.*sources/i.test(checker));
ok('B: flows before cases', /agreed flows before the matrix.*useCasesFirst.*use-cases-review.*useCases/i.test(brief));
ok('B: trace and recount after consultation', /after consultation.*scenario step.*dependent.*recount all retained.*subsystems.*split/i.test(brief));
ok('B: explicit project rules', /project_doc_max_bytes=0.*explicitly deliver.*local rules/i.test(chain));
const handoff = chain.split('- Give the analyst')[0].replace(/\s*[:;—–]\s+/g, '. ');
ok('B: verify actual inputs for every role',
  /\. Check actual task prompt\.txt and referenced inputs as each role runs\./i.test(handoff));
ok('A02/B: quote rules or point to a readable section',
  /local rules to each affected role through the current brief\. quote with source and limits or direct the role to read a precise accessible section\./i.test(handoff));
ok('A02/B: exclude private directories',
  /\. Keep private coordinator directories out of role inputs\./i.test(handoff));
ok('B: durable decisions', /keep shared decisions in BRIEF\.md.*first programmer via start/i.test(chain));
ok('B: continued tester', /codexFacts.*verify the resumed tester received start.*shared decision in BRIEF\.md/i.test(chain));
ok('B: resumed reviewer', /resumeAt=review.*put the reviewer[^.]*in BRIEF\.md.*verify receipt.*review receives no start/i.test(chain));
ok('B: tester coverage', /full tester.*main.*alternative.*error.*short pass/i.test(chain));
ok('B: reviewer coverage', /reviewer checks.*reports.*gaps.*without rerunning/i.test(chain));
ok('B: evidence boundary', /missing or wrong-revision evidence stays unverified/i.test(chain));
ok('C: stale vs ambiguous', /duplicate first verify the registered successor.*ambiguous.*do not relaunch/i.test(stop));
ok('C: authority and effects', /stop at an applicable limit or required owner decision.*verify.*actual stage.*separate board authorization.*train status/i.test(stop));
ok('C: diagnosis cannot authorize a return', /report grants no approval, retry, resolve, board write/i.test(stop)
  && /authorized return.*confirmation and one-use admission.*verify successor registration/i.test(stop));
ok('A03: restore matching source before sending', /missing, stale or uncertain.*stop until the matching source is restored/i.test(analysis));
ok('A07: return without widening access', /return to source selection before accepting.*never widen access or automatically call again/i.test(analysis));
ok('A08: reject indirect checker inputs', /link inside the brief cannot replace an applicable argument.*mismatch stop/i.test(checker));
ok('B02: reuse checked flows and snapshot', /reuse current agreed flows after checking.*snapshot.*BRIEF\.md/i.test(brief));
ok('B04: trace both ways', /alternative and error.*independent matrix and back.*expected outcome.*verification/i.test(brief));
ok('B08/B09: preserve reanalysis and fix scope', /reanalysis include prior sections.*mechanism-or-cells.*selective reading on fixes/i.test(chain));
ok('B12: light evidence owner', /light mode the programmer-checker supplies test\.md instead of a separate tester/i.test(chain));
ok('B13: assigned security review inputs', /assigned security review include applicable rules and accessible review materials/i.test(chain));
ok('C03: unresolved registration goes to owner', /ambiguous.*escalate unresolved status to the owner/i.test(stop));
ok('C05/C06: retain history and verify receipt', /authorized return preserve inputs and history.*board authorization before writing and verify its receipt/i.test(stop));
done();
