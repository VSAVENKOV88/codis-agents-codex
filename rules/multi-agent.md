# Multi-agent work: process rules

These are the rules of the codis-agents process. A project imports them from its `CLAUDE.md`
(`@<plugin>/rules/multi-agent.md`, or a copy) so that the coordinator session follows them; a coordinator on Codex gets
them from the project `AGENTS.md` that `scripts/agents-md.js` generates from it.

Workflow agents do **not** see `CLAUDE.md`: a rule reaches a role only through its prompt. Lines marked
`<!-- role:<id> -->` are therefore carried into every role prompt by `workflows/role-chain.js` (`RULE_LIST`, same id),
and `tests/role-chain.test.js` fails when a marked line has no rule or a role prompt lacks one. The roles of the
conductor on Codex (`scripts/chain-run.js`) do not see the project `AGENTS.md` either (their argv carries
`-c project_doc_max_bytes=0`): the prompt is their only source of the rules.

## Roles

Larger changes run as a chain of agents, each in its own role:

- **Coordinator.** The main session. Writes `BRIEF.md`, launches and routes roles, merges accepted branches and resolves
  merge conflicts. Does not write product code inside a role's task. When roles disagree or the brief does not answer a
  question, it decides by three layers, in this order:
  1. **Follows from an accepted principle** of the arc (its numbered `PRINCIPLES.md`): the coordinator decides itself,
     writes "decided by principle N" into the brief and tells the owner in one line.
  2. **No principle answers it, but the answer is reversible and local** (one task; not a storage format, an address,
     sharing, data deletion or security; not a mechanism whose choice is seen on the screen or rests on time, see "A
     mechanism is challenged before cells"): the coordinator decides itself, writes "coordinator's decision, not from the
     model - candidate" into the brief and lists it in its report, where the owner can overturn it.
  3. **Everything else goes to the owner**: anything the owner judges by the screen (look, placement, wording of the
     UI), anything new (scope, a new principle), irreversible, or two principles in conflict. Questions are collected
     and sent as one list at a seam between tasks, each with a recommendation. (A "local" layout decision taken from a
     mockup had to be redone: what is judged by the screen is never decided by an agent.)
  - Only the coordinator writes the owner's decisions into a brief: verbatim, dated, in the same turn, before the next
    action. A role that meets an open question writes it into its own report as "❓ coordinator:" and does not answer it itself (a programmer once recorded "owner's answers" that the owner never gave). <!-- role:decisions -->
  - The coordinator's own context grows too: around 700k it saves the continuation point and continues in a fresh
    session or after a compaction, in a pause between runs (an early compaction loses the owner's exact words).
- **Analyst or diagnoser.** Goes before the programmer when the work needs a spec, or when a defect needs its cause
  found first. A diagnosis costs little and halves code rejections, so use it by default for defects.
  - Every chain task carries exactly one of `analystFirst`, `analysis`, `noAnalysis`. A reused analysis is named per task
    (`analysis`: the path of the earlier analyst or diagnosis report), not left in free text, so the programmer gets it
    by name and the Analyst phase shows it. Skipping a diagnosis for a defect needs a written reason (`noAnalysis`).
    With no marker or several the chain does not start the task: it does not guess whether a task is a defect.
  - Every chain task also carries exactly one `kind`: `feature`, `defect` or `tail`. Without it, or with any other
    value, the task stops before any agent, with no guess from its other fields. A `feature` without `useCases` and
    without `useCasesFirst` stops too, before any agent ("feature without use cases"): no tokens go into a feature
    whose use cases nobody wrote. A defect or a tail needs no use cases.
  - **A feature gets its own analysis; the arc specification does not replace it.** `analysis` names a matrix of cases
    or a diagnosis of this task: an absolute path inside the task's folder, or inside the folder of the feature it was
    split from (task field `feature`). The arc specification goes into the separate field `spec`: every role gets it as
    context, and an `analysis` equal to it or outside those folders stops the task before any agent. A task without its
    own analysis is either `analystFirst` or a tail with `noAnalysis` and a named reason ("the arc specification covers
    it" is not one; the preconditions refuse it). Why: tasks that had only the arc specification had 44 % red testers
    and 2.4 programmer rounds, tasks with their own analysis 24 % and 1.65: the specification describes the surface, not
    the matrix of the task.
  - **Use cases before the matrix, for a feature** (not a defect, not a tail). The analyst's first step is the use
    cases, `use-cases.md` in the folder of the task or of the feature: for every use case the actor, trigger, main flow,
    alternative flows, errors, out of scope. The open questions of the use cases go to the owner as one list and are
    settled with the owner before the matrix of cases; every cell of the matrix then cites its use case. Every role gets
    the use cases as context (task field `useCases`, a path inside the task's or feature's folder, like `analysis`); the
    tester builds the acceptance along the flows (main, alternative, errors), the reviewer checks that the alternative
    flows and errors are closed too, not only the main flow. In the chain: `useCasesFirst` (`true`, with `analystFirst`):
    the analyst writes only the use cases with their questions and the task stops with status `use-cases-review`;
    after the review with the owner the coordinator relaunches it with `useCases` set to that path and `analystFirst`
    (the matrix on the use cases).
    Why: questions were born during the task instead of before it - in one task about 40 questions to the coordinator on
    the way and 8 programmer rounds, almost all from one flow nobody had written down (an AI edited the code, then a
    person sent the result back).
  - For a feature with several dimensions the analyst first writes a matrix of cases into the brief (every dimension:
    states x events x environments). Without it each round closed one cell and broke the next.
  - **Every source of a new channel, state or data path has a cell.** For each new channel (a message, an event), state or data path of the task the analyst lists in the matrix every source and consumer (input events, existing data and old frames, nesting, parallel paths) and gives each its cell; a source without a cell is named "out of the task" with its reason. The reviewer and the security reviewer write a section "What is not in the diff" in their report: the sources of a new channel, state or data path that have no handling or no guard; such a finding is not docs only. <!-- role:sources -->
    Why (measure 2026-10-30): 9 escapes in 10-30.10, all of one class: a path or an event of a new channel without handling and without a guard, missing from the matrix (a new channel whose sources - drops, arrow keys, scrolling, dragging by the label - nobody listed); the analyst, the tester and the reviewer missed it together.
  - **Plugin security: the cheap path first.** For any risk in the security of the plugin itself (not of a product it builds), before cells and code, the coordinator and the analyst write the scenario and its consequences, the cheap path and the full one, and what the cheap path leaves open (likelihood in words, no invented percentages). The default is the cheap path that closes most of the likelihood; the rest goes into Known gaps. The roles count as trusted participants that can make mistakes: the plugin guards against accidental damage to data, repeated execution, mixed runs and overuse of resources; a deliberate forgery of state by one role against another is outside its guarantees, and running a role's code outside a sandbox is accepted by the owner's policy.
    Why (owner 2026-11-07, translated: "for any task about the security of the plugin, always look for another path that closes most of the likelihood of the risk and costs less"): one task took six rounds and over 15M tokens on bypasses that damaged nothing.
  - **A mechanism is challenged before cells.** For a task that brings a new channel, protocol, timing or state (judged by its sense in the brief and the analysis, not by a field or the preconditions) the analyst writes a section "Mechanism" before the matrix: 2-3 mechanisms with their cost, the invariant of the new state, the visible limits (engine, memory, timing) and a recommendation; a choice that is seen on the screen or rests on time (a timer, a threshold, a race) is a question to the owner ("❓ owner: ..."), layer 3, never the coordinator's layer 2, even when it is reversible and local. A programmer whose solution needs a protocol, timer or state that the analysis does not name stops before the code with status `mechanism` (one line in its report) and gets one analyst pass per task, which writes that section; a second `mechanism` of the task goes to the coordinator. The analyst of a second red (tester or train) or a second rejection first answers "mechanism or cells?" and may replace the mechanism (a new section "Mechanism" that names the one it replaces, and the matrix on it), not only add cells; an answer "cells" keeps every section "Mechanism" and adds the matrix to the earlier sections, and the pass keeps the other sections too. Every later role of the run is told who wrote the section last (the analyst before the first programmer among them, when it wrote one). When an earlier run already made the pass, the relaunch passes `prior: {mechanism: true}` (the task field `prior`, a copy of that run's `counts`, rule "Red tester rounds"), and a status `mechanism` then goes to the coordinator; `start` only tells the programmer what is new. The reviewer writes one line in its report: a simpler mechanism without timings, named, or "no". Before adding a mechanism, identify what you can reuse from the existing implementation. If you cannot reuse an existing path, cite the requirement it fails to meet. After a second rejection, a second red tester round or a second red train, in analyst.md, group the findings by shared cause or explain why they are independent. Give a distinguishing check with expected and observed results that separates a missing case from a flawed assumption. Compare a local fix with a simplification that removes duplicated logic or state. Explain which option preserves the acceptance scenarios at lower cost. Choose "cells" only if the evidence supports the current mechanism. If evidence is missing, name the check still needed and do not declare ready. When reviewing a repeated failure, challenge the diagnosis against the distinguishing check and the original acceptance scenarios. A design preference alone does not justify rejection. <!-- role:mechanism -->
    Why (diagnosis mechanism-gap, 2026-11-01): no role could say "the approach is wrong". In cvm-wheel-b the programmer invented a height probe with a 1500 ms timer in round 1 and noted its flicker as one question among 36; the second analyst named another mechanism and deferred it, the review judged the timer: 7 rounds, 30M, 500 min, and the owner saw the flicker an hour after the acceptance. The selection handles (11.1M) had three mechanisms named before the code, but the one with a visible limit was chosen by layer 2; cvm-xy-2 (33.2M) had no invariant of its new state until the second analyst. About 75-85M in one window over four tasks.
  - **Split the task before the first programmer** if any holds: the matrix has more than ~30 cells; it spans more
    than two subsystems; acceptance depends on a question the owner has not answered; or the change lifts an
    "inactive while ..." restriction (that creates new pairs of transports). Rounds grow with the number of dimensions,
    not with lines of code.
    Whenever acceptance expands, the coordinator recounts the full task matrix before handing work back to a programmer. Include previous cases still required for acceptance, group equivalent inputs by expected outcome, and name the affected subsystems. Record the count and split decision in the brief. If either size threshold is exceeded, split into independently acceptable tasks and assign every case, including shared integration checks, before continuing.
- **Programmer.** Commits a red guard first, then the code: for a defect the guard reproduces it; for a feature it is
  the brief's acceptance scenario turned into a test before any code.
  - **A code comment says what the code does now and why**: the invariant, a non-obvious constraint, the source of a rule. The history of decisions belongs in the commit message, the brief and the task's reports, not in the code: rounds, who decided what, which defect led to the line, earlier variants. A programmer who changes behaviour rewrites the comments next to it to match the new behaviour instead of appending a new paragraph. The reviewer treats a comment that contradicts the code as docs the code contradicts (a rejection); a comment that only retells history goes under "Tails", not into a rejection. <!-- role:comments -->
    Why (2026-11-05): an outside review of the product project by GPT found that the comments of its AI edit loop retell the history of decisions and hide the current behaviour; the owner agreed to this rule.
- **Tester.** Builds an inventory independently of the programmer (routes, controls, places) and compares the two.
  Adds guards and mutation-tests them after committing. Does not edit product code. Runs the brief's acceptance
  scenario in the real environment and puts the evidence (log, screenshot, numbers) into `test.md`.
- **Reviewer.** Reads only and tries to refute the claim; may rerun guards. Checks the tester's evidence against the
  acceptance scenario rather than re-running the scenario. Gives a verdict of done or rejected, with file:line. It rejects
  only for a broken cell of the acceptance or the matrix, a changed path without a guard or mutation, a regression, a
  security hole or docs the code contradicts; a minor point or a risk outside the task's cells goes under "Tails" in
  `review.md`, not into a rejection. Do not
  lower the reviewer's effort: it pays for itself (security holes, a guard fed data the server never sends).
- **Security reviewer.** Only when the brief marks the task as security work (accounts and login, connectors and OAuth,
  access passes, rollout to a host). Reads the diff with an attacker's view against the project's threat model.
- **Analysis checker.** Not a role of the chain: the coordinator runs it (`codis-agents:analysis-checker`) on an
  analysis before the task's chain starts (rule "Waves"). Reads only, tries to refute the analysis (premises against
  the code, missing sources and consumers, guards that would be green without the fix, the acceptance on the owner's
  real data, the basis of the coordinator's decisions) and writes one report per analysis,
  `<name of the analysis>.check.md` next to it (`analyst.check.md`).

## Arcs: specification, principles, mockups

- **An arc starts with a specification agreed with the owner before its first task.** An arc (a set of tasks over one
  surface) is specified up front, not discovered task by task. What the specification holds depends on the arc: use
  cases, user flows, a state model with an action x state matrix over the whole surface (not one task), cross-cutting
  rules (errors, retry, cancel, codes, navigation, security), the look of every state. The analyst writes it; its open
  questions go to the owner as one list and are answered in one sitting. Tasks then cite its cells and do not reopen
  them. (A specification that covered only the architecture left the behaviour to be settled piecemeal, task by task:
  about ten owner questions per task.)
- **One numbered `PRINCIPLES.md` per arc**, every accepted decision with its source and date, and a new decision with
  a "Replaces: N" line naming the one it overturns, so no rule exists in several versions (one decision flipped three
  times before this rule). A decision that is not in the principles is lost.
- **A mockup of all states before code** for whatever the owner judges by the screen: one page with every state (rows,
  buttons, hints) is shown to the owner before the programmer starts. It costs less than the fix rounds that the first
  look at the live screen otherwise starts.
- Living specs change in the same commit as the behaviour they describe (UX specs, state models, gap lists): a spec left behind at one redesign says nothing about what came after. <!-- role:specs -->

## Order and shortcuts

- If the tester finds red, skip the review and send the task straight back to the programmer.
- **A red from the environment goes to the coordinator, not to the programmer.** The tester tells a red of the product
  from a red of the environment (a full run cut off before its tally, the slot queue refused the job, disk or swap
  exhausted, Docker down; a long queue while its own process is alive is not one) and gives the latter its own verdict, `environment`, with the cause and its evidence; the workflow stops the
  task with that cause, and the coordinator frees the machine and relaunches it. The preconditions check free disk and
  swap headroom (`scripts/env-check.js`, floors in the machine file, `minFreeDiskGB` and `swapMinMB`: by default 10 GB
  of disk and 4000 MB of swap, so a 4 GiB swap passes; older `preconditions` keys of a project config apply only with
  no machine file). Why: programmer rounds "without changes" after such reds cost about 3.3M tokens in one window.
  A run given guards by `--only` (a selection, the attribution of a train, the part here of a remote run, and a single
  rerun of a new red when the project sets `guardRerun.uncountedIsRed`) that accounted for fewer of them than it was given (group 1 of `guardRerun.tallyPattern`, minus the guards its
  log names as skipped by a flag), or has no tally line, is an environment red too: exit 69 with
  "environment: ... accounted for T of N selected guards", never a green run. Why: on 2026-10-30 the part here ran 0 of
  10 guards and exited 0, and two trains went green without the Mac part.
- **A project config's guard commands change only after a green smoke.** Before an edited project config (its guard
  commands, `guardRerun`, `remoteRun`) is committed or used by a task or a train, the coordinator runs `config.js smoke <worktree> <guard> [<guard of the part here>]` on it (an edited copy through `CODIS_AGENTS_CONFIG`, in the background: it takes heavy slots): one guard on every path that narrows a command to named guards (the selection here, the runner's selection, the part here); a config error or a path that ran 0 of its guard is red, and the edit waits. The full commands get the static check of `config.js check` only.
  Why: on 2026-10-30 the edited `guardSubsetCommand` was first run by a train, whose part here ran 0 of 10 guards.
- **A new red is first rerun alone.** After a red full run `guards-all.sh` reruns each new red by itself in the same slot (project config `guardRerun`): red again alone - a new red, a regression for the programmer; green alone - flaky, red only under load: not a regression and not sent to the programmer as one, but named in the role's report and written into the project backlog by the coordinator. Known reds of the project (config `guardBaseline`, each with its reason) are subtracted first and never rerun. With `guardBaseline` a guard green alone is also written into the project's quarantine (`<sharedDir>/guards-quarantine.json`, outside the worktree, the same format `{"<guard>": "flaky: <run>, green alone, <date>"}`), which every later run subtracts as known; the coordinator moves its entries into `guardBaseline` and commits them (`guards-result.js quarantine-take`), or drops one after its fix (`quarantine-drop`); an entry `flaky:` is never named as "not red now". On the remote runner the quarantine of this machine goes with the run and is subtracted there read-only; this machine writes the flaky guards of the log that comes back, and a broken quarantine or one the runner cannot take is an environment red (69), never a run without it. A flaky guard of a task's selection (not a full run) goes only into the role's report. A full run on the same HEAD with a clean tracked tree that ended without a repeated new red is not run again: `guards-all.sh` prints "reused, HEAD <sha>" with the saved summary (`--force` runs anyway). <!-- role:rerun -->
  Why: 6 of 17 full runs ended red only from guards unstable under load, and each cost a programmer round or a stopped
  task.
- A review rejection goes to the programmer with `review.md` before the next review. In Codex this includes
  `testsOnly` findings. The tester checks the fix diff and affected cases and can add independent guards and mutations
  within tester permissions. In the full Codex review loop, two ordinary rejections in one run can trigger corrective
  analysis after both post-checks pass and with a passing security verdict on each joint review. The task gets one such
  analysis, including across relaunches. An active owner refusal window must contain exactly those two review events.
  A ready analysis with empty questions and split leads to one programmer, tester and review pass. A red full run,
  selection or quick check on the corrective programmer's HEAD stops the pass before the tester.
  A substantive analysis needing a decision returns to the coordinator and a missing result stops the task.
  A question of scope goes to the owner.
- **The second red tester round sends the task to the analyst, like the second rejection.** Red tester verdicts for the product are counted per task: the second one, in any cells (not only the same ones), sends the task to the analyst inside the same run; the analyst writes the matrix of cases from the tester's findings (`test.md`, every round) and their cause (`prog.md`), then one round programmer -> tester -> review on that matrix; a red tester round after that analyst goes to the coordinator (the task stops with that cause). A red of the environment (verdict `environment`) does not count; the light mode has no tester, so the rule does not apply there. The tester names every failed case in `test.md` with its expected and actual result, so the analyst builds the matrix from them. Only one analyst of a second red or a second rejection runs per task (the analyst's pass after a programmer's status `mechanism` is apart, rule "Mechanism"): the corrective Codex review pass gives the tester one round, and a product red ends that pass. The counts are per task across runs, review rejections too: every result of a task carries the field `counts` (seed included), and a relaunch copies the `counts` of the last earlier run into the task field `prior` (`testerReds` - red tester verdicts for the product, `trainReds` - red trains, `rejections` - review rejections since the last analyst of the task, `analyst` - which analyst already ran: `tester-red`, `rejection` or `train-red`, `mechanism: true` - the pass was made); nobody recounts them from `test.md`. The workflow starts its counters from them and checks the field before any agent. <!-- role:testerred -->
  Why the field (p-testerred-route, 2026-11-01): a relaunch with `start` began every count from zero - in cvm-wheel-c the first red tester round of the relaunch was the second of the task and went to the programmer, not to the analyst.
  Why: cvm-xy-1 (2026-10-23) went tester -> programmer four times in a row, each red opening a new cell of a matrix
  nobody had written; the chain counted only rejections, so it never stopped for the analyst.
- A rejection only for docs, guard wording or comments is fixed by the programmer and re-reviewed on that diff only,
  without a tester round. The workflow checks the claim: a fix that touches only docs and the guard files the tester
  may change (`testerWritable`) goes straight to the second review; a fix that touches other files (a comment in
  product code) goes to the second review too, which must confirm on the diff that it changes no behaviour
  (`fixBehaviourUnchanged`); only an unconfirmed fix gets a tester round. Why: when only `.md` and `docs/` counted,
  4 of 5 such rejections still went through the tester for a stale comment in a `.js` or `.html` file.
- **A fix round reads the findings and the diff, and mutates only the guards of its fix.** A programmer round after the first (after a red tester, a red selection or a rejection) is a new agent: its prompt names the report with the findings (`test.md`, `review.md` or the log of the selection) and the task's diff; it reads the brief, the analysis and the arc specification only in the sections the findings cite, of `prog.md` only the last round, and mutates only the guards new or changed in this round (the diff of the round from the HEAD before it), the guards the findings name (a finding "guard G has no mutation" is fixed by mutating G) and the guards that cover the product code changed in it, not the whole table again. The first round, and the first round after an analyst (a new matrix), read and mutate as before. <!-- role:fixround -->
  Why (audit of 2026-10-24, P5): the workflow runtime does not continue an agent, so every fix round reread the brief, the analysis, `prog.md`, `test.md` and the code - 33 % of its input, a median of 0.13M per round, about 8M in the measured window - and mutated every guard again (1.3-2.9M).
- **Only the train: no selection inside the task, with `innerSelect: false`.** Replaces, with that key: "No full guard run in the task: the selection of its diff, run by the workflow after every programmer round" (p-train-a2), which stays for `innerSelect: true`, the default (p-train-only, owner 2026-11-01, translated: "1. Only the train, plus a short tester round after a red train"). No wait step of a selection after any programmer round and no selection of the tester: the programmer and the tester run only their new or changed guards and their mutations, and the integration train after the review is the first run of all guards. A red train comes back as a fix round: a fix that touches the product (a file outside docs and `testerWritable`, or a commit that names no changed file) gets a short tester round before the second review - the acceptance of the cells the fix touches and the tester's own guards over them; red there - a programmer round with `test.md`, then the tester again (still red - the coordinator decides), counted with the task's red tester rounds (the second sends it to the analyst, whose round goes on in the same ride loop: the rides of a run are numbered once and at most four) -; in the light mode the programmer-checker runs that acceptance itself; a fix of guards or docs only, or a conflict round that is only the merge of the arc with docs resolved (`mergeOnlyFiles`), goes straight to the second review; then the train again. The second red train of the task sends it to the analyst; only `red` counts (the task's own finding by the attribution), not `seam`, `conflict`, `arc-red`, `coordinator` or the environment. Why (diagnosis train-only, 80 tasks 2026-10-24..11-01): a selection found a real finding in 21 % of tasks (a product regression in 7.5 %), while every task waited for it - a median of 32 min, 84-125 min under load; the runner at six parallel tasks 94 % -> 65 % of its capacity. With `innerSelect: true`: **No full guard run in the task: the selection of its diff, run by the workflow after every programmer round.** Replaces: "One full guard run per task, run by the workflow after the programmer's last commit" (p-wait, 2026-10-24); the one full run of a branch moves to the integration train of the arc (p-train, owner 2026-10-27: "A is merged together with C"). With `guardSubsetCommand` in the project config the programmer runs only its new guards and mutations, never the selection and never the full suite: after every programmer round with a new HEAD the workflow runs `guards-all.sh --select <base>` as a wait step (`scripts/wait-step.js`, a cheap agent waiting in slices of at most 270 s while no role waits, for as long as the run is alive) - the guards of the task's diff by `scripts/guards-select.js` (changed guards, guards that import a changed file or name it, plus the project's `guardAlways`, such as scanners of the diff), run by `guardSubsetCommand` (the contract of the key: it narrows `guardCommand` to the selected guards of the same suite and keeps its `{jobs}` and `{limitFile}`: without both a selection is counted as the whole worker budget, so selections and the train's run go one at a time), with the same rerun of new reds alone and known reds as a full run, the quarantine read only (a flaky guard of a selection goes into the role's report), its own log `guards-<name>.select.txt`, on the remote runner only with `remoteRun.subsetCommand` (without it in a heavy slot here). Red (after the rerun of new reds) - a programmer round with the log, then the selection again; nothing selected - the log says so and nothing runs; exit 124 (the deadline of the step), a refusal of the slot queue before the run (exit 77, 78), a selection that could not be computed (65, an unknown base) or the remote runner (69) is a red of the environment: `environment`, the task stops for the coordinator; green - the tester, who reuses that log, runs its own guards, mutations and, after its own commits, the selection of its own diff from the programmer's HEAD (`guards-all.sh --select <the programmer's HEAD>`: its guards, the guards that import or name a fixture it changed, `guardAlways`; it changes only guards and fixtures, so the product guards of the task's selection are already green on the same code), not the full suite; no commit of the tester - no selection of its own. A HEAD whose selection is done is not run again; a round of docs only gets one on its new HEAD, except a train conflict round that is only the merge of the arc with docs resolved (`mergeOnlyFiles`, see the train rule). With the key the task's `base` is required and is not a protected branch (the branch of the arc). Without the key, under the conductor (`scripts/chain-run.js`, on either host) the workflow runs the full guard run itself: `guards-all.sh <worktree>` with the chain's config as a wait step on every new programmer HEAD and on the HEAD of a green tester's own commits, outside the sandbox of every role, and hands the checked copy of its log to the next role (red - a programmer round with it, then the run again; an exit code of the environment, a signal or a run cut off before its tally - `environment`); no role runs the full suite, and the heavy channel of a codex role refuses a full run of the role (not as the environment). Replaces, for a run of the conductor: "Without the key the programmer runs the full run itself and the tester reuses its log" (p-codex-fullrun, owner 2026-11-16 on the questions of wave 38, translated: "yes, write it so; the rest as recommended" - the step on any run of the conductor); that path stays with `conductorFullRun: false` and under the Claude Code Workflow, which has no step of its own. <!-- role:onerun -->
- **Codex quick checks when developing this plugin.** Set `codisPluginQuickChecks: true` in the trusted project config for the updated Codex conductor. Each tester handoff, including resume and short rounds, runs `tests/hygiene.test.js` and `tests/codex-manifests.test.js` by their installed implementations against the candidate commit. The conductor journals the results and verifies the repository, exact HEAD, branch, index and tracked files at launch. Both rules read the same Git commit inventory and accept file modes 100644 and 100755. A symbolic link or gitlink is reported with its path and mode. Run either guard from the target repository with `--commit <full SHA>` to use the same commit rules. With no arguments the guards check the local checkout. The separate checkout check accepts Git CRLF conversion and runs without checkout filters. Non-ignored untracked paths and any untracked `.gitignore` stop the handoff. A red result gives the programmer the SHA and findings for up to two fixes. A repeated red SHA, an invalid result or a failed handoff stops the task. This applies with either setting of `innerSelect`.

  Why (measurement 2026-10-10..20, 73 tasks): 3.9 full runs per task took about 81 min, 37 % of a task's calendar
  (up to 64 %); about 80 % of their new reds were the environment, flaky guards or an expectedly red new guard; real
  findings in other guards came in 26 % of tasks (6-7 product regressions, 12 stale guards). Selection by imports alone
  caught 1 of 6 of those regressions, by imports plus the names of the changed files all of them; the one full run
  catches the rest before acceptance. Why the selection replaced it (p-train, 2026-10-27..29): that one full run per
  task still held a heavy slot for most of a task's calendar, and the seam of parallel branches stayed unchecked until
  the merge; the integration train runs one full run over the ready branches together.
  Why the tester selects only its own diff (p-tester-select, measured 2026-11-01): the tester's repeat of the whole
  task's selection took a median of 17.9 min of a task's path; without it the remote runner goes from 85 % to 58 % of
  its capacity, while the selection itself stays (all selections as full runs: 161 %).
  Why the conductor runs the full run (p-stand-stale, 2026-11-16): inside the sandbox of a codex role the guards that
  start a sandbox of their own or ask `ps` fail with EPERM, so the role's full run ended as the environment four times
  in one morning, each time the coordinator stopped the run by hand, ran the suite outside the sandbox and relaunched.
- **Light mode for small tasks** (task field `mode: "light"`). For a task of up to ~100 lines of product in one subsystem, not on the attack surface (no security work, no routes or access classes) and whose acceptance needs no Docker stack, the coordinator may choose it, and the owner may overturn it: preconditions -> one programmer-checker (brief, red guard, code, mutations after the commit, its own acceptance with evidence in `test.md`) -> the same step of the task's guards (the selection; none with `innerSelect: false`; without `guardSubsetCommand` the workflow's full run under the conductor) -> one reviewer, who only reads. No tester role and no tester post-check, after a red train too: with `innerSelect: false` the programmer-checker runs the acceptance of the cells its fix touches itself, in place of the short tester round; the reviewer's git post-check and the leftovers check run as usual. A rejection -> a programmer round -> the second review; a second rejection goes to the coordinator with the proposal to relaunch the task in the full mode.
  Why: tasks of up to 100 lines of product took 2-2.6 h through the chain against about 0.6 h in one session.
- After the tester and after each reviewer, a git post-check (`scripts/role-diff-check.js`) compares the worktree with
  the HEAD of the previous committing role: the tester may change only guards and their fixtures, a reviewer nothing.
  A violation stops the chain. A post-check that fails (or returns nothing) is repeated once by the default model (the
  roles' model when the project config names one) and
  the second answer decides: a cheap agent sometimes reports a failure without running the script, while the script
  itself gives the same answer twice.
- **One post-check agent after the tester; the reviewers together.** After the tester one service agent runs the git post-check and the leftovers post-check in one command (`scripts/role-post-check.js`, one JSON with both answers); with security work the reviewer and the security reviewer run at the same time on the same HEAD, and one git post-check after both: neither may change the worktree, a change by either stops the task, a rejection by either is a rejection. <!-- role:postcheck -->
  Why (plugin audit 2026-10-24, P2 and P3): two service agents per tester round each paid a system prompt and the tool
  descriptions for one deterministic command, and the security reviewer waited for the reviewer and its post-check
  although both only read.
- **Do not resume a multi-task workflow run with `resumeFromRunId`** (the Claude Code Workflow only; the conductor has
  no resume of a run). Cached agent results replay by call order; with
  tasks in parallel the order differs, so results land in the wrong task (after a pause one task's programmer HEAD
  became another task's base, and the post-check stopped both chains on files their testers never touched). Relaunch
  each unfinished task alone, with `start` pointing to its report and the step it stopped at.
- **The train is the seam check: a reviewed branch rides the integration train before it is done.** Replaces: "Check the seam of parallel branches" (the coordinator's guards of both tasks and full run after the second merge) for a project with `guardSubsetCommand` (p-train, owner 2026-10-27: "a train leaves as soon as the previous one is back and a branch is ready"; "the dispatcher merges a green train itself: a fast-forward of the arc branch onto the tree that ran, no push, a line to the coordinator"). After the review is done the workflow runs one wait step, `scripts/train.js ride` (enqueue the task, its branch, the head after the review, `base` and its folder; then wait, dispatching trains while it waits), and its exit code is the verdict: 0 `green` (the arc branch moved) and 10 `green-unmerged` (the arc's worktree has tracked changes or refused the fast-forward: the coordinator merges `refs/runs/train/<id>`) end the task as done; 11 `red`, 12 `seam` (the partner's own result first; when the partner's train halts, the halt's code - 14, 15 or 75 - is the verdict), 13 `conflict` give a fix round on the result file - programmer, the selection on the new HEAD, the second review of the diff, then the train again; a round without a commit (a red explained) goes to the coordinator; the second red train of a task sends it to the analyst inside the same run, then one round, and a red after it stops the task; 14 `arc-red` and 15 `coordinator` stop it for the coordinator, who fixes the arc or decides and runs `train.js resume`; 74 (the queue unavailable), 75 (the queue halted by the environment of a train) and 124 (the step's deadline) are `environment`, and the entry stays: its verdict comes later **without an addressee** (the ride that waited for it is gone): `train.js status` names it under "verdicts without an addressee", `train.js watch` (the coordinator's background wait) ends on it - or on a new halt that leaves an entry without a live waiter -, and the coordinator relaunches the task alone (its ride takes the ready verdict) or takes it by hand with `train.js ack --task <t> --head <sha>`; the same for 14 and 15 after `resume`, and for a train step that could not run (no exit code: the ride killed from outside, the Mac asleep or rebooted) when `train.js status` lists its entry - otherwise nothing was queued and the coordinator queues it (`train.js enqueue`), like 74 and 78. A ride and an await of their own entry write a waiter file (`train/waiters/`), marked when they leave, so the entry of a ride of an older version, which has none, is never an orphan; `watch` dispatches trains like any waiter, so the coordinator does not end its session while `train.js status` shows a live lock of `watch` (`lock: train <id> ... by watch pid N (alive)`: a train it drives would die with it), and the move to a plugin version with waiters goes between waves, in the same step as the plugin of the remote runner. Why (cvy-text-reader-1, 2026-11-03): its ride left with 75 under a halt 8 s before `resume`, its entry rode the next train, the verdict red came at 15:17 with nobody waiting, and the coordinator found it by hand and relaunched at 15:41; 65 - the base is a protected branch or not a branch, refused before the queue (the preconditions refuse it earlier); 64 - refused arguments, among them `head is not a full sha: <value>`. A conflict round that is only the merge of the arc skips the selection when the project names its docs (`mergeOnlyFiles`, globs; empty by default, then nothing changes): `scripts/merge-only.js <before> <head> --base <arc>` confirms that the round is one merge commit whose first parent is the head the train rode and whose second parent is an ancestor of the arc, and that every file the automatic merge of its parents (`git merge-tree --write-tree`) names as conflicted, and every file where the commit differs from that merge (conflicts resolved and edits by hand), matches those globs (a conflict counts even when its resolution equals the merge's tree: modify/delete kept, a binary side, committed markers); then "merge-only docs: selection skipped", the second review of the diff and the train; a conflict or an edit in code or a guard, or a check that cannot answer, keeps the selection. Why: cvm-line-shell 2026-11-01, select-t1 took 21 min after a merge that resolved only `canvas-model.md`; 8 of 15 conflicts before the trains were in docs only, and the train runs the full suite over the same tree. The head is the full sha: an abbreviated head of a role is resolved by `git rev-parse` right after the role's answer (p-noghost-d: a ride with "3fb1d6dd" stopped a task as the environment, 2026-10-30). The light mode rides as well. The dispatcher and the queue: `scripts/train.js` (one train at a time under a lock, the arc head plus every ready branch, one full guard run, the attribution of a red train).
  Why (p-train, 2026-10-27..29): each branch was green alone, the seam showed only after the coordinator's merge (one guard gave six reds after the second of two merges), and the one full run per task held a heavy slot for most of a task's calendar; the train runs one full run over the ready branches together and merges only the tree that ran.
- **The coordinator does not move the arc under a train.** A service change of the coordinator for the arc branch (a
  config, a backlog line) rides the train as a passenger - a service branch from the arc head, its commit, `train.js
  ride --task <svc> --branch <svc> --head <full sha> --base <arc>` in the background - or waits until `train.js status`
  says `lock: free`; the session hook refuses a commit, merge, rebase or reset of the arc in its worktree while a live
  train holds the lock that names it (`lock/owner.json` `base`). Why (2026-10-30): a commit in the arc's worktree
  (ab9ae807, 16:11) moved the arc under the green train K3a (15:56-16:12) -> arc-moved, 16 minutes lost.
- **Check the seam of parallel branches** (without `guardSubsetCommand`, the old path). After merging the second of parallel branches that touched the same files,
  the coordinator runs the new and touched guards of both tasks, then the full guard run. Each branch was green alone;
  after such a merge one guard gave six red from the seam alone. After any other merge the coordinator runs a full
  guard run only at a seam: when the merged branch and another branch merged since the last full run touched the same
  files; otherwise the CI of the branch decides (each task already had its one full run).

## Codex coordinator handoff

The coordinator maintains one current contract at the top of BRIEF.md. Before analysis, identify the
existing mechanism, closest working example and minimal scope. After consultation reconcile cases,
evidence and exclusions with the current owner decisions. Before launch give all roles the same
analysis selection and comparison base. Preserve history separately from active instructions.
For each rejection trace the applicable requirement or review rule and the missed boundary before
routing the result. See the coordinator and brief skills for the return and checkpoint procedures.

## Task folder and reports

- **One shared directory per task**: `<sharedDir>/<task>/` holds `BRIEF.md` and one report per role (`analyst.md`,
  `prog.md`, `test.md`, `review.md`, `review-sec.md`).
- Agents write their report as they go. A restarted agent resumes from its report plus `git log`, not from scratch. The report always ends with an up-to-date line "Next step: ...". <!-- role:report -->
- The brief states the owner's acceptance as a scenario in the real environment ("Add -> the item builds with no tab
  open"), not just a feature name. The review checks the scenario, not the wording.
- A workflow gives agents only tasks the owner asked for, and says so explicitly; an agent that sees "the owner asked only for H" next to task F refuses F. <!-- role:scope -->

## Waves: a rolling wave, two modes of the owner

- **Codex coordinator override for implementation.** Apply this section to product and plugin work.
  Before a new task or a changed diagnosis, prepare the brief, run a separate Astra low analyst,
  verify the analysis and close significant findings. Use analysis for the implementation chain.
  Its preconditions lead to the programmer. The generic noAnalysis shortcut does not apply here.
  For blocked reviews follow the owner-only checked return in the coordinator skill. Keep the
  rejection ledger, approved checkpoints and the limits below. Never silently repeat analysis.

- **A rolling wave: at most three product chains at once, and a freed place is taken at once.** At most three
  product chains run at once, and at most two of them with acceptance in their own Docker stack. When a chain ends
  (done, stopped for the owner or the coordinator), the next prepared task takes its place at once: the wave no longer
  waits for its slowest task. A product task starts only prepared: the brief with its acceptance, the use cases and
  the matrix (or a diagnosis), the section "Mechanism" when the task brings a new channel, protocol, timing or state, a
  mockup of all states for whatever the owner judges by the screen, the list of the owner's experiments, and the check
  of its analysis with its Closure (below). A task never runs next to a task it continues or depends on (its next
  part, a task that waits for its result, shared files): it starts after that one ends. A chain of the process plugin
  is apart: at most one, its questions go the same way as those of the product chains.
- **Codex consultation.** One consultation per task, including blocked returns. The checker
  recommends and the coordinator decides. Resolve each significant finding in Closure. Do not
  ask the checker to approve those decisions. After diagnosis, confirm one new chain on the same branch with exact `prior` and explicit `start`. Keep all rejection counts.
- **The analysis is checked before the start.** Every analysis a task of the wave runs on (its own matrix, a diagnosis,
  the analysis of the feature it was split from), of a product task and of a plugin task alike, is read by the analysis
  checker (`codis-agents:analysis-checker`, run by the coordinator, at most the model `opus`) before the chain starts;
  a task with `noAnalysis` has nothing to check and gets no check. The report `<name of the analysis>.check.md` lies next
  to the analysis (`analyst.check.md`, `diagnosis.check.md`: one per analysis, two analyses in a folder get two), with
  the verdict `ready` or `changes-needed` and the significant gaps G-n; a repeated check (another part of the feature,
  a run again) appends a run with its own header and Closure, and the earlier runs stay as they are. Every significant
  gap is closed before the start: in the brief or the analysis (a decision of layer 1 or 2, marked as such), or as one
  of the questions of the preparation that go to the owner in one list; the coordinator writes one line per gap into
  the section Closure of that run. The check of a task is a run whose `Tasks` line names its key: a run for another part
  of the feature does not count for this task. A task whose check is missing, or `changes-needed` without a Closure line for every
  significant gap, does not go into the wave. Two runs of one version for a task with different verdicts (a run again,
  a late answer): a `changes-needed` needs its Closure lines, and a later `ready` of the same version does not cancel
  it; both verdicts go to the owner (owner 2026-11-10). The checker changes nothing but its report: the coordinator compares the
  worktree and the task and feature folders before and after its run (rules of the coordinator skill).
  Why (wave 2, 2026-11-02): three checks cost 0.46M tokens and about 20 minutes and found 14 significant gaps (a guard
  green without the fix, an acceptance bound to fail on the owner's data, a missed proxy path), against about 0.7M and
  35-60 minutes for one return of a task in wave 1.
- **Two modes of the owner: present and away.** The owner switches them in words ("I'm here", "busy until ...", in
  the owner's own language, by sense); no word from the owner for more than about 2 h counts as away. The current mode
  is shown on the project's progress board, when the project has one. In both modes layers 1 and 2 are decided by the
  coordinator as before (written into the brief as candidates), and a relaunch that needs no answer of the owner
  (after an analyst, an environment stop, a train verdict) goes on without the owner.
- **Present: questions go in small batches as they come.** The coordinator sends the owner's questions in small
  batches, each with a recommendation, as soon as they appear; the preparation of the next tasks runs next to the
  chains, and its questions go at once too, so a prepared task is ready when a place frees.
- **Away: only answered tasks start, one digest.** A freed place is taken only by a task whose questions are all
  answered. A question of layer 3 born inside a task stops only that task, which waits for the digest; the others go
  on. Only something irreversible or a threat to data or security goes to the owner at once.
- **One digest for the away mode.** When the owner comes back (or every running task is done or waits for the
  owner), the coordinator writes one page, per task: the result; what to check on the screen (steps, browser); the
  owner's questions, each with a recommendation and the principle it may contradict; the coordinator's candidate
  decisions, which the owner may overturn; the tails for the backlog. The same digest carries the questions of the
  preparation of the next tasks. One sitting with the owner answers all of it; then the waiting tasks are relaunched
  and the answered ones take free places. Merges by the train and the progress board go on without the owner, as
  before.
  Why the digest (owner 2026-11-01, translated: "today the cognitive load was excessive - a risk of wrong or
  contradictory decisions from me"): on 2026-11-01 about six product chains ran at once and their questions reached
  the owner one by one through the day (a mechanism, two defects, mockups, plugin measures); questions born inside a
  chain cannot all be prepared away, but they can wait for one sitting.
  Why the rolling wave and the two modes (owner 2026-11-26, translated: "I would make two modes depending on my load";
  after the measure: "yes, write it"). Replaces: "At most three product chains at once, launched as one wave" and "No
  question to the owner while a wave runs" (p-waves, 2026-11-01); "One digest per wave" stays for the away mode. The
  measure of 2026-11-26 (one day, 8.4 h, 8 tasks; against the waves of 2026-11-19..25): merged per calendar hour
  0.42 -> 0.95; from a merge to the next start, median 86 min -> 1 min; chains at once on average 0.89 -> 2.12; time
  with no chain running 51 % -> 12 %; IE per task without growth (median 6.7M -> 7.3M, on larger tasks: 1038 -> 1280
  lines). One task did not get faster (start to merge, median 2.3 -> 2.6 h), and the train queue grew from 28 to 48
  min (median): the train is the next bottleneck. The data are one day and few tasks.

## Waiting, context and cost

- **Never sit idle longer than 270 s at a time.** Prompt caches of workflow agents expire after about 5 minutes; after a longer pause the whole context is written again (such pauses were 21 % of all token spend before this rule, 7.4 % after it). Start anything long with Bash `run_in_background`, then wait for it with a blocking Bash loop of at most 270 s (`until <its log's final line, or the process has died>; do sleep 3; done`, timeout 270000) and repeat it. 270 s is the longest single wait, not a required interval: a tool that returns earlier (the command ended) does not end the role, which goes on with its work or waits again (on both hosts; a role on codex waits with `scripts/wait-step.js`, as the host section of its prompt says); a role (a workflow agent) that ends a turn without a tool call ends its role - Monitor does not wake a workflow agent (its events arrive only as an attachment to the next request, and a turn of text makes none), so never end a turn with text like `Waiting.` (the coordinator's own session has a user turn and keeps Monitor on Claude Code; a Codex TUI coordinator ends its launch turn after recording the run and checking its confirmed subscription, and handles delivery or manual status by the role-chain skill). An agent with no output for 10 minutes is killed. A long deterministic step (the selection of a task's guards after a programmer round, with `guardSubsetCommand`) is waited for by the workflow's wait step, a cheap agent, not by a role. A role waits for its own heavy commands itself, in slices, while its process is alive in the slot queue or running, and does not end its work to wait: the chain has no status "continue after the wait" (a role returns only its verdict), and a handover would not pay (in a long episode a role spends about 0.37-0.43M per hour of waiting, while a fresh role costs 0.13-0.33M to read in plus about 0.06M per handover, and the waiting itself remains). <!-- role:pauses -->
- **Context about 200k is a cost signpost, not a limit.** Every call re-reads the whole context, so a step at 400k costs twice a step at 200k. Past ~200k an agent finishes its current stage instead of starting a new large one; if much work remains, it writes the report with its next step and hands over to a fresh agent; if the task is nearly done, it finishes itself. <!-- role:context -->
- Size the task so one programmer can finish it (see "Split the task") rather than relying on the handover.
- After a run, `scripts/chain-cost.js` computes the cost of each task from the transcripts and flags tasks above twice
  the median (`medianTaskIE`); the next similar task is split.
- **Cost is also counted per feature.** The parts of a split feature carry the same task field `feature` (named
  explicitly, never guessed from a common key prefix); `chain-cost.js` sums them across all the runs it is given and
  flags the feature above `featureIELimit` (default 3 x `medianTaskIE`, about 15M), next to the flag per part. Why:
  parts stayed under their own flag (above 10M only 4 of 62) while whole features cost 8-30M.

## Machine and environment

- **Heavy work goes through memory slots, not one shared lock.** Light (read-only agents, guards without a bundler, browser or tsc): no slot. Medium (<= 0.85 GB: tsc, a plugin build, one bundler build without a browser): `scripts/medium.sh <cmd>`. Heavy (~1 GB+: browser and bundler guards, full guard runs, measurements, docker image builds and test stacks): `scripts/heavy.sh <cmd>` and `scripts/guards-all.sh <worktree>`, started by a role (a workflow agent) only through Bash `run_in_background`, never as a blocking call (the Bash timeout kills the waiter, the slot's trap drops its ticket, and it rejoins the queue at the end), then waited for by a separate blocking Bash loop of at most 270 s (`until <its log's final line, or the process has died>; do sleep 3; done`, timeout 270000), not by Monitor and not by ending the turn - a turn without a tool call ends the role. A role on Codex follows the host section of its prompt instead, and on Codex the coordinator in the TUI ends the launch turn after recording the run and confirming the subscription. Without confirmation, use the manual status path in the role-chain skill. <!-- role:slots -->
- **Every slot hold is journaled**, so the queue for a slot can be told from the job itself: one line per hold in
  `<lockDir>/journal.tsv` (request, acquire, release, class, slot, pid, worktree, short command, exit code; a failed
  write never stops the slot). `scripts/slot-journal.js --since <2d>` gives queue wait and hold, total and median, per
  class and per worktree.
- A full guard run picks its worker count from what else holds heavy slots: all full runs together never exceed the
  budget (`slots.jobsAlone`).
- **The train goes first in the heavy queue.** Its full run and the attribution of a red train ask for the priority
  explicitly (`guards-all.sh --priority`); a priority ticket is ahead of every waiting heavy job without it, trains keep
  their order of arrival among themselves, nothing running is stopped, and nothing gets the priority from its name.
  The priority holds in the worker budget and on the remote runner too: the flag travels with the remote run, and a
  run with it never shares its workers with a full run without it - a selection that comes waits or takes what a
  train with a fixed worker count leaves of `slots.jobsAlone` (the runner's own there; an adaptive train claims all of
  it), a selection already running drops to one worker while its running guards finish.
  Why (2026-10-30): a train waited 16 minutes behind task selections that queued before it, and the arc waits for the
  train. Why the budget and the runner (2026-11-01): on the runner a train alone took 14-16 minutes, with the
  selections of neighbouring tasks 20-26: the flag did not travel there, and an adaptive train shed to its share
  whenever a selection came.
- Guards that share a resource (a fixed port, a shared temp dir or corpus file, a docker project) carry
  `// guards:exclusive — <reason>` (the comment marker of the project's language, config key `guardExclusive`) and
  run one at a time under their own lock.
- **Docker.** The owner's stack is read-only for roles (`docker cp` out is fine); writing into its containers needs explicit consent. Only a tester runs its own stack, and only when the brief asks for one; afterwards it removes that stack with its images and volumes: `docker compose -p <stack> down -v --rmi all`. The owner's stack and its images are never removed; other images and the shared build cache are not cleaned by roles (that is the coordinator's or the owner's call). A post-check, `scripts/role-leftovers-check.js`, runs after the tester and at the end of the task: what the task left (containers, networks, volumes and images labelled with its compose project, processes whose cwd or argv lies in its worktree, slots they hold) it removes and writes into the task's `leftovers.md`; what it cannot remove stops the task. <!-- role:docker -->
- **At most two chains with acceptance in Docker at once.** An acceptance stack (several services, its image build, a
  browser driving it) is the heaviest job on a 16 GB machine; the coordinator starts a third such chain only after one
  of the two is done. Acceptance on the project's shared stand does not count: its testers queue for the ticket.
- **A project with a shared stand (config `stand`) accepts in that one stand, by ticket, instead of a stack per task.** A full Codex tester with `standAcceptance: { mode: 'shared' }` uses the client supplied by its adapter. If files matched by `stand.imageFiles` differ between the task's committed HEAD and the branch-point SHA pinned in the task card, selection reports `task-image-changed` when the task declares its own stack and `stack-not-declared` otherwise. In either case, the shared-stand tester step stops for the coordinator before the tester launches. For other tasks, the tester takes the ticket (`scripts/stand.sh take`, kept running in the background: that process is the holder), deploys the committed HEAD of its worktree (`stand.sh deploy`, in a medium slot), runs the acceptance and releases the ticket (`stand.sh release`: the project's reset runs first); waiters queue in order, a dead holder frees the ticket, the stand is reset before every holder. On the legacy path, a task whose commits change the stand's image files (`stand.sh image-diff --base <ref>`, config `imageFiles`) builds its own stack as before. The stand holds no memory slot (it has its own fixed ceiling); roles never bring it up or down, that is the coordinator's. The stand's config is the project config found from the directory `stand.sh` is called in (or `CODIS_AGENTS_CONFIG`), not from the task's worktree, so the tester calls every stand command from one directory. Why: a stack per task held its own memory, so only two acceptances in Docker ran at once (36 stack tasks: bring-up median 35 s, acceptance about 11 min each); a shared stand with a queue lifts that limit, while the image built from the branch caught defects only in tasks that changed compose or the image files. <!-- role:stand -->
- A step that changes process launch, permissions, Docker or the runtime version is accepted only after a smoke run in
  the real image (an own compose project, torn down after).
- **Worktrees get their own copy of ignored data** (an APFS clone, `scripts/wt-setup.sh`), never a symlink to the main
  checkout: with a symlink, guards in the worktree write into the main data.
- **A remote runner gets the corpus one way only** (`scripts/corpus-sync.js`, machine key `remote`): from the main
  checkout to a donor on the runner, and from the donor a real copy per run; nothing comes back, and the donor never
  changes during a run. Secrets and sessions never leave the machine: the ready file list is checked before any
  transfer, and a `.env*` or a `sessions/` folder in it (in any case: a case-insensitive disk opens `Sessions/` as
  `sessions/`) refuses the sync. An empty source never empties the donor; an interrupted sync marks it
  incomplete and no run copies it until a full sync. The donor is wiped only by its list, in two commands.
  Why: the corpus is the owner's data with the project's secrets next to it, and a guard once wiped a corpus it could reach.
- **With a remote runner, the full guard run goes there** (`guards-all.sh` through `scripts/guards-remote.js`: machine
  key `remote` and project key `remoteRun`; without either nothing changes). Only the committed HEAD runs there
  (tracked changes are refused with 78): it is pushed over the pinned ssh into the runner's bare repository at
  `refs/runs/<name>/<sha>`, never a branch or a tag and never forced. The runner makes its own worktree with its own
  copy of the donor (a copy that changes a file the commit holds, or brings a `.env*` the commit does not hold, is
  refused with 69 before any project code runs) and dependencies from a cache keyed by the lock files, runs its own
  `guards-all.sh` detached from
  ssh and reruns new reds there; this machine holds no slot while it waits (one journal line of class `remote`), and
  the guards the runner cannot run (`remoteRun.localPattern`) run here afterwards in a heavy slot, the worse exit code
  being the run's. The log keeps its name and starts "ran on runner <host>, HEAD <sha>, workers N"; its meta names the
  environment, and a result is never reused across environments. A red of the environment (runner unreachable, host
  key mismatch, another plugin version there, a push refused, dependencies failing, the run vanished) is exit 69 with
  the first log line `environment: <reason>`; there is no fallback to this machine.
  Every remote run first sweeps the runner's run copies (each a whole copy of the donor): live runs and the 3 newest
  finished ones stay, older ones and orphans go, never through a link and never the donor, the dependency cache, the
  repository or the run logs. Why: on 2026-11-09 198 copies (440 GB) filled the runner's disk and a train stopped with 69.
  Why: full runs held a heavy slot of a 16 GB machine for about 37 % of a task's calendar; a runner with its own memory
  takes them, and a red found on its Linux must stay red there, not turn green alone on the Mac.
  The dependency cache is read-only after its install, and a reuse checks it against the manifest written then (paths,
  types, modes, sizes, link targets); an incomplete or changed cache is installed again before any guard (write bits
  back, removed, installed, read-only again). A manual clone on the runner (an agent's experiment) takes its
  dependencies only by the layout of `remoteRun.deps` or from its own copy, and never links its `node_modules` into the
  shared cache. Why: an `npm ci` in a manual clone whose `node_modules` was a link into the cache emptied the shared
  cache through that link, its `.ok` stayed, and the next full run started on an empty cache with nine reds.
- **No full guard run in the main working copy.** `guards-all.sh` and the preconditions of the chain
  (`scripts/env-check.js --worktree`) refuse with 78 a directory that is the main working copy of its repository
  (`git rev-parse --git-dir` equals `--git-common-dir`, `scripts/main-checkout.js`) and name `wt-setup.sh`; a project
  that has no worktrees passes `--main-checkout` on the command line (a flag, never an environment variable, so that it
  is not inherited silently). git's own variables (`GIT_DIR`, `GIT_WORK_TREE`, set by git hooks) are ignored, and a
  git error inside a tree with `.git` above it (a repository of another owner in a container) is a refusal, not a pass.
  Why: a full run started with the main working copy as its worktree let a guard of the
  project wipe the measurement corpus there, the only original; the worktrees held clones.
- **Before removing a worktree or a data directory, the coordinator shows the owner what goes with it and removes only
  after a "yes" to that list:** (a) ignored data inside, with sizes (`git status --ignored --porcelain`, `du`);
  (b) references to the path: the path named in the project's code, and symbolic links outside it that lead into it
  (`find -type l` + `readlink`). `scripts/wt-remove-check.js <path> [--search <dir>]...` prints both and removes nothing.
  A clean `git status --porcelain` is not enough: it does not show ignored files. Why: a merged worktree removed after
  a clean `git status` held the only copy of a measurement corpus in ignored files (~288 MB, an hour of the owner's
  manual capture to restore), and the project's guards named its path as a fallback; an old copy of the repository
  removed the same way was the target of 1809 `node_modules` symlinks elsewhere.

## Git

- Stage files by path; never `git add -A` or `git add .` (cloud-synced folders spawn conflict copies named "name 2.ext", and a blanket add sweeps in other agents' scratch files). <!-- role:gitadd -->
- Never push, merge into a protected branch, or create or push tags (a release tag may deploy to production) on your own initiative. Pushing and merging are the owner's call; one explicit request authorizes exactly one push, merge or tag. <!-- role:push -->
- A project may grant standing permission to push process-rule changes to the plugin repository (rules, skills,
  workflows, agents, scripts, tests, README, CHANGELOG) without a separate "yes" for each. The coordinator still checks the diff
  for secrets and personal paths before the push and commits as a noreply author. The permission does not extend to
  the product repository: its protected branches, merges into them and tags still need an explicit request.
  The hooks let it through only from the plugin repository's own committed `standingPush` (its HEAD, no force, tags never, its hygiene test green).
- **A long branch does not stay local: CI sees it from the start.**
  - An arc's branch gets a draft pull request into the protected branch when the arc starts, and the coordinator pushes
    it after every merged task. A project may grant standing permission to push working branches (never protected
    ones, never tags, never force); without it the coordinator asks the owner for the push at each merge.
  - Each push runs only the cheap CI (type checks, the image build: minutes). The full guard suite runs in CI only on a
    ready (not draft) pull request into the protected branch, on a push to it and on a manual run; no schedule. The
    seam and regressions of every step are covered by the one full guard run of each task on the machine.
  - Before a rule "run X on every step", count its CI minutes and money per day against the CI quota.
  - A red CI on the branch counts like a new red in the full guard run: the task and the seam are not accepted until it
    is green or its red is explained in the backlog.
  - An arc is merged into the protected branch when it closes, not carried into the next arc.
  - Why: an arc branch of 1038 commits (one architecture change, a polishing arc and the start of the next one) never
    went through CI; at the merge CI showed 40 new reds that the local runs never could: a browser engine CI did not
    install, and differences of the Linux runner.
  - Why (2026-10-24): the draft pull request of an arc ran the full guard suite (about 68 min) on every push, about ten
    pushes a day; the 2 000 free GitHub Actions minutes were gone in three days, and CI and the release stopped until
    the quota reset. The owner (translated): "yes, save CI; keep the full CI for the PR into main and the release. Why
    run 800 guards once a day?"
- Every fix gets a guard, and the guard is mutation-tested **after** committing: break the code, see red,
  `git checkout` the file, see green. Mutating before the commit loses the fix silently.
