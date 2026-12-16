---
name: role-chain
description: For the coordinator session; a role of the chain never runs it. Run the codis-agents role chain (preconditions, analyst, programmer, tester, reviewer, security reviewer) on one or more tasks that already have a BRIEF.md and a worktree. Use when the owner asks to start, run or restart the role chain, the agents, or a task through programmer/tester/reviewer.
---

# Run the role chain

**Plugin root.** `${CLAUDE_PLUGIN_ROOT}` below is the root of this plugin. Claude Code sets it; where it is empty or not
expanded (Codex), the root is the folder two levels above this `SKILL.md` (the installed copy,
`$CODEX_HOME/plugins/cache/<marketplace>/codis-agents/<version>`). On Codex write that absolute path literally into every
command, with no variable (`<plugin>` below): the rules of the coordinator's home match only the literal path.

The chain itself is `workflows/role-chain.js`. On Claude Code it runs as the workflow `codis-agents:role-chain`; on
Codex, or with roles on another host, the conductor `scripts/chain-run.js` runs the same script as a detached process
(step 3). The script reads no files, so this skill collects everything it needs and passes it in.

## 1. Read the project config

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/config.js" json`. It finds `.claude/codis-agents.json` (environment
`CODIS_AGENTS_CONFIG`, the project directory, the nearest parent, or the main checkout of a linked worktree), checks it
and prints the resolved config with `scriptsDir` added. If it fails, show its errors to the owner and stop; the
example is `${CLAUDE_PLUGIN_ROOT}/examples/codis-agents.example.json` and the schema
`${CLAUDE_PLUGIN_ROOT}/schemas/codis-agents.schema.json`.

### Codex coordinator preflight

For new work or a changed diagnosis require the completed brief, separate analysis (Astra low unless the owner overrides it) and
coordinator verification from the coordinator skill before launching implementation. Check the
task, HEAD and report digest. Pass the checked report as analysis so preconditions lead directly
to programming. Follow the coordinator diagnosis and confirmed restart procedure. Preserve the exact analysis path.
An analysis check with decisionRequired goes directly to the coordinator. Never start another
check or a programmer to work around it. Follow Codex limits and closure in the coordinator skill.
On Codex every completed diagnostic analyst returns to the coordinator, even when ready.
This includes analystFirst, programmer mechanism questions and tester, reviewer or train returns.
An analysisHandoff requires a consultation and coordinator closure before a separate implementation run.
Preserve counters and the original approval threshold. Use the coordinator skill for the checked restart.
If a different restriction still requires analystFirst, stop and resolve it with the coordinator. Never use noAnalysis for new Codex work. Preserve approvals and counters.

For each Codex handoff follow the coordinator skill for the current scope and replacements.
Check the task base, selected analysis path when applicable, useCases and spec under the existing
preconditions. With project_doc_max_bytes=0 an AGENTS.md freshness check cannot deliver instructions.
Explicitly deliver applicable project and local rules to each affected role through the current brief:
quote with source and limits or direct the role to read a precise accessible section. Keep private
coordinator directories out of role inputs. Use the executor's named body as described in the
coordinator skill. Check actual task prompt.txt and referenced inputs as each role runs.

- Give the analyst the current flows where applicable. On reanalysis include prior sections, trigger
  and the mechanism-or-cells question. Give the programmer the selected analysis and current findings,
  retaining selective reading on fixes.
- Example: for export cancellation keep shared decisions in BRIEF.md. Link the agreed cancellation
  step in useCases to the analysis cell and evidence that the original survived. Tell the first
  programmer via start which round to continue. The Codex exception to the programmer-only table
  below applies on tester continuation with codexFacts. Verify the resumed tester received start
  in the prompt and can read the shared decision in BRIEF.md. For resumeAt=review put the reviewer's
  one-round instruction in BRIEF.md before approval and verify receipt through the actual brief
  reference and readable text. Review receives no start. Respect approved input hashes on returns.
- The full tester exercises main, alternative and error flows against current acceptance. In a short pass
  keep the assigned scope and check affected dependencies and evidence. On continuation verify
  prior evidence and complete missing checks. In light mode the programmer-checker supplies test.md
  instead of a separate tester.
- The reviewer checks the diff and reports against the selected analysis, steps, alternatives,
  errors and evidence, including gaps in test.md, without rerunning acceptance. For an assigned
  security review include applicable rules and accessible review materials.

If either tester or reviewer lacks the cancellation rule, return the gap to the coordinator to
repair delivery. Missing or wrong-revision evidence stays unverified until the authorized check
covers the required revision. Do not accept the affected result meanwhile.

## 2. Collect the tasks

On Codex, check the coordinator case matrix before implementation, including light tasks and reused
analysis. A linked matrix with stable IDs or a single inline case is valid. For useCasesFirst, collect
the flows first. Complete missing rows yourself before launching implementation.

Only tasks the owner asked for in this conversation. For each task:

| field | meaning |
|---|---|
| `key` | short id; the task folder is `<sharedDir>/<key>/` unless `dir` is given |
| `title` | human name of the task |
| `wt` | worktree path, or a name under `worktreeRoot` (create one with `${CLAUDE_PLUGIN_ROOT}/scripts/wt-setup.sh <name> <branch> [base]`) |
| `branch` | the task branch checked out in the worktree |
| `accept` | the acceptance scenario in the real environment, copied from the brief |
| `gdir` | optional: argument of `guards-all.sh` (default `wt`) |
| `start` | optional: what is new for the first programmer (e.g. "continue from prog.md"); text for the programmer only - the workflow counts nothing from it (the counts of earlier runs go into `prior`) |
| `prior` | optional, for a relaunch: what earlier runs of this task did, so the counters of the task go on from there - `{testerReds?: integer >= 0` (red tester verdicts for the product, not `environment`), `trainReds?: integer >= 0` (red trains, `red` only), `rejections?: integer >= 0` (review rejections since the last analyst of the task), `analyst?: "tester-red" \| "rejection" \| "train-red"` (the analyst of a second red tester round, rejection or red train already ran), `mechanism?: true` (the analyst pass after a status `mechanism` was made)`}`; copy the field `counts` of the last run's result as it is (every task result carries it, the seed included), never recount from `test.md`. A wrong value or key stops the task before any agent; `testerReds` above 0 is refused with `mode: "light"` |
| `resumeAt`, `head` | only under the conductor (`scripts/chain-run.js`), from a decision of `chain-run.js resolve`: `resumeAt` `tester`, `review` or `train` and `head` the full sha the chain resumes on; refused under the Workflow runtime, with `analystFirst` or `useCasesFirst`, in the light mode other than `review`, and `train` without `guardSubsetCommand` |
| `priorReason` | optional, under the conductor: why a `prior` that differs from the counts of the newest run of the task (or follows an `abort` of `resolve`) holds - e.g. a Workflow run in between; kept with both sets in the record of the task and the log |
| `kind` | exactly one of `"feature"` (new behaviour: it needs `useCases` or `useCasesFirst`), `"defect"` (a bug), `"tail"` (a small leftover); without it or with another value the task stops before any agent |
| `analystFirst` | `true`: the brief needs a matrix or a diagnosis before code (default for defects) - the analyst runs first |
| `analysis` | absolute path of an existing analyst or diagnosis report of this task (an earlier analyst that proposed the split, a diagnoser run outside the chain - put its report into the task folder); it must lie in the task folder or in the folder of its `feature`, never be the arc specification; the preconditions check it exists, is non-empty and is a matrix or diagnosis of this task; the programmer gets it by name |
| `noAnalysis` | a short reason why no analysis is needed: a tail, a one-line fix; for a defect, why the diagnosis is skipped. "The arc specification covers it" is not a reason. It is logged and given to the programmer |
| `feature` | optional: key of the feature this task is a part of (the task was split from it); its folder `<sharedDir>/<feature>/` may hold the analysis, and `chain-cost.js` sums the parts by it |
| `spec` | optional: path or list of paths of the arc specification (and its `PRINCIPLES.md`); every role gets it as context; it is not the task's analysis |
| `useCases` | optional: absolute path of the feature's `use-cases.md` (in the task folder or the folder of its `feature`, never the arc specification); every role gets it as context, the preconditions check it has no open questions left, the analyst's matrix cites it, the tester builds acceptance along its flows, the reviewer checks its alternative flows and errors |
| `useCasesFirst` | optional: `true` together with `analystFirst` for a feature whose use cases are not written yet - the analyst writes only `<dir>/use-cases.md` with its open questions and the task stops with status `use-cases-review`; review them with the owner, then relaunch with `useCases` and `analystFirst` |
| `stack` | optional: docker compose project the tester may start and tear down; with a shared stand in the config (`stand`) only for a task whose commits change the stand's image files |
| `security` | optional: the brief marks the task as security work - a security reviewer joins |
| `base` | the branch or commit the task started from; `scripts/guards-select.js` takes the changed files since its merge-base (without it the role names the base itself); with `guardSubsetCommand` required: the branch of the arc (a branch of the repository, not a commit and not a protected branch), which the integration train moves |
| `mode` | optional: `mode: "light"` for a small task chosen by the coordinator (rules: up to ~100 lines of product, one subsystem, no attack surface, no Docker acceptance) - one programmer-checker, the step of the task's guards (the selection with `guardSubsetCommand` and `innerSelect` not `false`; none with `innerSelect: false`, where the train is the first run; else the full run - the workflow's step under the conductor, the programmer's own under the Workflow runtime or with `conductorFullRun: false`), one reviewer, no tester - after a red train too: the programmer-checker runs the acceptance of the cells its fix touches itself; refused with `security` or `stack`. Default `"full"` |

Every task carries exactly one of `analystFirst`, `analysis`, `noAnalysis`; with none or several the workflow stops
that task before any agent. A reused analysis is passed as `analysis`, not in free text inside `start`: the Analyst
phase then logs `<title>: analyst reused - <path>` instead of looking skipped. A feature gets its own analysis: the arc
specification goes into `spec`, not into `analysis` (an `analysis` equal to a `spec` path or outside the task's or the
feature's folder stops the task).

Every task also carries exactly one `kind`: `feature`, `defect` or `tail`; without it, or with any other value, the
workflow stops that task before any agent and does not guess it from the other fields. A `feature` without `useCases`
and without `useCasesFirst` stops before any agent too, with "feature without use cases: add useCasesFirst (the analyst
writes them) or useCases (a path)". A defect or a tail needs no use cases (it may carry them).

On Codex, follow the coordinator's current-brief pass before launch. Compare task base, analysis,
spec and use cases with the active scope. Keep superseded reports out of the active spec list on a
new implementation. Preserve approved inputs on checkpoint continuation. All roles receive the
analysis selection from the task. Do not rely on start or a default filename to convey scope.

Check before starting: `BRIEF.md` exists in the task folder, the worktree is on the branch, the task has its analysis
marker (and the `analysis` file exists), and the brief has no unanswered question on which acceptance depends. If something is missing, write it into the brief as a question for
the owner and ask, instead of starting.

## 3. Start the chain

### On Claude Code: the Workflow

```
Workflow({ name: "codis-agents:role-chain", args: {
  owner: "<the owner's request in this conversation, verbatim>",
  config: <the JSON printed in step 1>,
  tasks: [ { key, title, wt, branch, accept, kind, ... } ]
} })
```

`args.agentTypePrefix: ""` runs every role as `general-purpose` instead of the plugin's role agents (a fallback if the
role agents are unavailable).

Roles on Codex from a Claude Code session: start the conductor as in the block below (`--host codex`) and wait in
blocking Bash slices of `node "${CLAUDE_PLUGIN_ROOT}/scripts/chain-run.js" status <runId> --wait 270` (rule "Pauses").
Before a Workflow start of a task that ran under the conductor, `node "${CLAUDE_PLUGIN_ROOT}/scripts/chain-run.js"
resolve --list --task <k>` must show no live conductor run of it (its lock `<sharedDir>/runs/.locks/<k>.lock`); a task
that moves between the Workflow and the conductor carries `prior` (and `priorReason` under the conductor).

### On Codex, or roles on another host: the conductor

There is no Workflow and no Monitor on Codex. The conductor runs the same chain as a detached process; this session
subscribes to its result from the originating Codex TUI. Before the first start of a session on Codex, run the step "First run on Codex" of the
skill `codis-agents:coordinator` (the coordinator home, its `config.toml` and rules) unless this session already did.

1. Write the tasks (a JSON array of the objects of step 2) and the owner's words, verbatim, into two files inside
   `sharedDir`, not inside a worktree (e.g. `<sharedDir>/<key>/chain-tasks.json` and `<sharedDir>/<key>/chain-owner.txt`).
2. On Codex follow "Every stop belongs to the coordinator" in the coordinator skill for every stop,
   including a preflight refusal or a task stopped while peers continue. Inspect status.coordinator and
   chain-run.js status --inbox with the original config. Start the diagnosis immediately. A retry ban leaves
   read-only investigation available. Save the diagnosis before asking for an owner decision.
   Use the enrolled coordinator home. If enrollment is missing, stop and follow the Codex setup in the coordinator skill.
   Never fall back to plain start or a different coordinator home. On `decisionRequired`, stop and return to
   the coordinator. After diagnosis use a new chain on the same branch with exact `prior` from the last
   `counts` and concrete `start` instructions. Escalate only decisions that require the owner.
   For mixed Codex models add `--codex-role-models '{"analyst":{"model":"gpt-6.2-astra","effort":"low"}}'`.
   Other roles inherit the usual settings. Match the owner's choices. See README, "Codex role models and host evidence".
   When a task requires an installed owner-reviewed host profile, pass `--codex-host-checks '{"task-key":"profile-name"}'`.
   Use full mode. Preserve both maps from the previous request on restart unless the owner changes them.
   Check the hostcheck step and the final SHA. A tester commit triggers one fresh evidence pass.
   A pinned profile declaring `// codis-host-cases: A,B` accepts one tester-selected batch per round.
   Inspect the host log and test.md on escalation. Never translate role text into a shell command.
   Never treat an old report as evidence for a changed commit. Keep role sandboxes and review limits intact.
   Start: `node <plugin>/scripts/chain-run.js codex-start --host codex --tasks <tasks file> --owner <owner file> --codex-home <run home> --wake`
   (add `--config <codis-agents.json>` when the config is not found from the working directory). The roles run `gpt-6.3-astra` with effort `low`; for
   another model and effort of the whole run add `--codex-model <slug> --codex-effort <level>` (e.g. `gpt-6-luna` `low`
   for a cheap acceptance run; only with `--host codex`). A slug outside the catalog of the run home or an effort the
   model does not support stops every task before any role; `status` shows `codexModel` and `codexEffort`. Keep the
   command a plain argv - `node`, the literal plugin path, then the arguments - so the coordinator's rule matches it;
   none of these forms matches a rule and each runs in the sandbox: a `node -e` wrapper, `sh -c` or `bash -lc`, `env`
   or `VAR=` in front, a node flag before the script, any other path to node, a relative script path, a variable,
   `nohup`, `&`, a redirection. The run home is the Codex home of the roles, prepared by
   the owner (skill `codis-agents:coordinator`, "On Codex: homes, sandbox and rules"); it is never the `$CODEX_HOME` of
   this session. Roles on Claude Code from a Codex session: replace the host and role-home arguments with
   `--host claude` and keep `--wake`. With a Claude Code coordinator, omit `--wake` and use the
   Claude Code wait above. The answer is one JSON line
   `{runId, runDir, pid, tasks, briefs, wake}`; exit 0 started, 64 arguments, the tasks or owner file or a refusal of the adapter,
   65 the config, 69 `ps` does not answer, so the conductor could not name itself in the lock of a task (it names
   `CODEX_SANDBOX` when the command ran in the sandbox; no run folder is made: start it again as a plain argv), 70 the
   conductor died before it was ready (its tail on stderr).
3. Before ending the launch turn, save the exact successful start stdout as a JSON file in the task's shared
   folder. Run `node <plugin>/scripts/chain-run.js publish-briefs <start-reply.json>` with the original config
   (`--config <file>` when explicit). Use it for every successful start and relaunch, even one that ended at
   once. The publisher writes `run: <runId> <runDir> pid <pid> host <host> <date>` only for `tasks[key] === "held"`,
   in that task's explicit `dir` or `<sharedDir>/<key>`. It checks the registration and predecessor snapshot
   before changing a brief. Report refused tasks and publication diagnostics separately from the published
   run references. If stdout was lost, check the original run directory for the conductor's
   saved start-reply.json and verify its task registrations before publication. Never start another run to recover stdout. A conflicting publication requires diagnosis.
4. Confirm the subscription by comparing `wake.thread` with this TUI's CODEX_THREAD_ID and `wake.codexHome`
   with its CODEX_HOME. For a Desktop chat launched through a dedicated coordinator, the verified Desktop
   session store can be the delivery home while the coordinator home retains the ledger. A successful start may report a null target or an error. For a live run with wake support,
   use `node <plugin>/scripts/chain-run.js status <runId> --wake` once from the intended TUI, with the original config,
   and verify the resulting target. A finished response goes straight to result handling. To move delivery to another
   TUI, use the same explicit attach from that TUI. The sender checks the current delivery target before queueing.
   Tell the owner the runId and whether the subscription was confirmed, then end the turn unless the owner requested active monitoring. Use a manual status
   request if delivery is unavailable. The detached run survives Esc and closing Codex. Stop it explicitly with
   `node <plugin>/scripts/chain-run.js stop <runId>`.
   When asked to wait in this chat, use `node <plugin>/scripts/chain-run.js status <runId> --watch 120 --config <original-config>`
   in bounded slices until completion. Check coordinator rows on every return, including exit 3. If the
   subscription is unavailable use --wait and inspect the inbox between slices. Report meaningful changes.
   For a subscribed single-task stop or success, the sender checks for an existing report or success acknowledgment immediately before delivery.
   Never equate queued with displayed. An already queued hint cannot be recalled.
5. On delivery or a manual request, use the installed plugin and the config of the original launch. Treat the
   notification as a hint and match the runId against the last run line in each relevant brief. In a new
   session with only the task key and original config, run
   `node <plugin>/scripts/chain-run.js find-task <key>` with that config. It checks
   `<sharedDir>/runs/.locks/<key>.lock` when present, the same request candidates that `status <key>` lists
   with exit 64, task registrations, the last `run:` line in each candidate's own brief, and status by ID.
   Use the returned ID and brief only on exit 0 with `state: found`. For a live run use that ID for the explicit
   attach in step 4. For a finished run go through status and handoff. On missing or conflicting evidence,
   report the diagnostic and ask for clarification before any processing or relaunch. Earlier lines are history.
6. Read `node <plugin>/scripts/chain-run.js status <runId>` once without attach or wait. Exit 0 reads
   `results.json` and its saved verdicts, exit 4 follows the existing resolve procedure, and exit 3 reports the
   current state. Before returning, check status --inbox with the original config even while peers run.
   Diagnose pending stops immediately. Continue an explicit watch after handling them. For a duplicate
   give the current decision and the concrete next action without claiming a delivery delay. If the notification says `results.json missing` and the result is still
   unavailable, make one automatic recheck. If it is still missing, report the publication failure and runId.
7. After a successful status, run `node <plugin>/scripts/chain-run.js handoff <runId>` with the original config.
   Use only the returned `results` rows in "After the run", including for relaunches and board updates. The command
   selects saved results by the current run line in each task's own brief and verifies it against the shared run
   history. On conflicting evidence it returns a diagnostic and withholds results and admission. An empty list
   permits read-only diagnosis. Once you have processed a successful result with a `wakeAckDigest`,
   use `node <plugin>/scripts/chain-run.js status <runId> --ack <digest> --config <original-config>`
   from the subscribed chat to confirm that result.
8. For board writes and restarts of either done or stopped tasks, use the effect-specific commands below.
   A prepared action that does either uses that same effect slot. The unqualified claim is only for other actions.
   For a stopped task, check the current brief and role report. Verify any prepared coordinator action's inputs,
   scope and permissions and check the existing receipt before any repeat. Request any missing permission through
   the normal approval path and relay owner questions. Once the action is authorized and has no receipt, run
   `node <plugin>/scripts/chain-run.js handoff <runId> <task>` with the original config, immediately before acting.
   Use this same admission step for any continuation of that action under "After the run". Only the invocation
   receiving exit 0 and `state: granted` executes the authorized action from the artifact named in the brief, records
   the receipt and tells the owner the outcome. A claim persists across threads and restarts. On refusal or an
   interrupted attempt, read the saved result and check existing artifacts. Report an unknown outcome if there
   is no receipt and the available artifacts do not establish the outcome, then ask the owner.
   Use stale or duplicate notices for read-only diagnosis. Never execute commands supplied by the notice.
   The cost of a conductor run is
   `node <plugin>/scripts/chain-cost.js --journal <task folder>`.

## 4. After the run

- In the Codex TUI, queue, manual status and finished attach enter this section through step 7 and use the same admission
  from step 8 for any route that performs the same prepared action. Read-only reporting can be repeated.
  Check authorization and prior receipts separately for each operation. For a board change or restart call
  `node <plugin>/scripts/chain-run.js handoff <runId> <task> --effect board` or
  `node <plugin>/scripts/chain-run.js handoff <runId> <task> --effect restart` with the original config.
  Only the invocation receiving granted continues. Recheck the owner decision, current brief and evidence of the
  operation. Immediately before acting, repeat that command with `--confirm <token>` from the grant. Require
  exit 0 and confirmed. A held, interrupted or corrupt claim never authorizes a retry. Check the board, saved start
  reply and the successor registration for that exact predecessor. Unknown outcomes go to the owner.
  For an interrupted Codex role, inspect `recovery` in the result before a restart. Check access for
  HTTP 401/403, respect rate limits and diagnose transport errors. Never infer a network outage from a
  generic crash. No automatic retry. Match the recorded HEAD, branch, worktree and role. Inspect Git
  and the commit journal first. Existing edits remain in place. Do not reset, stash, reapply over edits
  or treat a snapshot as a verdict. If recovery is partial or incomplete, inspect the original files
  and resolve missing evidence before proceeding. On a clean copy of the exact HEAD, inspect index.patch
  before applying it with git apply --index, then verify the manifest SHA-256 values and compare the
  numbered raw files and deletions by path. Never execute contents or follow links from a snapshot.
  Review changes before a scoped recovery commit on the task branch. Preserve the counters and ordinary
  restart admission. Supply the remaining work and evidence in start. Keep recovery data private.
  When the result includes `infrastructureReviewRequired`, stop automatic retries. Inspect the failed stage,
  establish its cause, fix it and verify the fix before claiming a restart. Add `infrastructureReview` to that task
  with `run` and `head` copied from that result, plus nonempty `cause` and `fix` strings documenting the evidence.
  Preserve the task identity, review counts and restart proof. Never reset the ledger to retry.
  For an ordinary restart set `restartOf` to the original run id and `restartToken` to the new token returned by confirmed (never the grant token)
  in that task. Preserve its key, worktree, branch, brief directory and prior counts. Under the task lock the
  conductor checks the predecessor and stores the link in the new registration before ready. A recovered reservation
  with a separate one-use owner approval may have no published predecessor. Never use recovery to renew a spent claim.
  If the confirmed reply for a diagnosed preconditions stop routed to the coordinator was lost, verify the owner
  decision, project, branch and stopped HEAD. In the enrolled coordinator profile run
  `node <plugin>/scripts/codex-review.js reissue-restart CONFIG KEY RUN HEAD BRANCH REASON`.
  Recovery of a versioned confirm requires its bound marker and successful sync under the admission lock.
  An uncertain publication with a visible marker can be reconciled by reissue after the writer releases the lock.
  For an archived confirmation, get its binding with `inspect-restart-confirm CONFIG KEY RUN HEAD BRANCH`
  using the same script. Append `--observed-confirmed BINDING` to reissue only after the owner has attested to
  the observed successful confirm for that transition. Record that decision in `REASON`.
  For `reissued`, set `restartReceipt: true` on that task for `codex-start --host codex` and omit `restartToken`.
  Keep the original `restartOf`, exact prior counts and ordinary launch checks. For `registered`, use the returned
  successor ID. For `busy` or a retained lock, inspect the outcome before retrying.
  On Codex check ledger.state, ledger.current and approvalRequired in status first. Unknown requires
  verification in the enrolled home. Follow the coordinator procedure for checkpoints. Include hostMutations evidence from test.md in
  the handoff. Never set resumeAt or head for a checkpoint.
  Codex 0.4.58+. After a tester environment stop, a missing first review verdict or a train environment
  stop, repair the cause and use the ordinary confirmed restart above. Keep the accepted inputs unchanged.
  Refer to a completed first analysis with `analysis` pointing at the task's analyst.md. Put new log paths
  in `start`. Never supply resumeAt, resumeSince or head yourself for this route. Only an explicit resolve
  decision allows caller-supplied resumeAt and head. The conductor verifies a private checkpoint under lock,
  then verifies again after preconditions. Check log.txt for "verified continuation" and the actual role.
  A mismatch falls back to ordinary gates or stops. Never bypass a fresh analyst, ledger block or diagnosis.
  On Codex, result.leftovers records resources removed successfully. If cleanup leaves resources, reports an
  error or returns no result after the retry, the task stops. Diagnose and resolve the failure before using
  the ordinary confirmed restart with exact prior and start. Successful cleanup requires no separate approval.
  For a historical result without a verified checkpoint, use the ordinary restart and keep the committed work.
  Until cleanup finishes, keep coordinator checks outside the active role's worktree and omit its path from
  their arguments. The cleanup check identifies task processes by cwd and argv.
  Before updating the progress board, recheck the task's latest run line against the selected result and look up its
  existing board entry by task. If the run is still current, update the existing entry in place with the saved status
  and runId. Skip the write if those values are already recorded. Use the board's idempotent update by task key
  when creating an entry. If a board change itself is the prepared action, obtain the same step 8 admission.
  Before relaunching, recheck the task's latest run line, the applicable relaunch decision, the task lock and whether a
  successor has already started (including a saved start result). Skip a stale or unapproved relaunch and report a
  successor already in progress. For a relaunch that performs the prepared action, require the same step 8 admission
  and repeat these checks immediately before start. Publish the exact successful start reply with `publish-briefs` as in step 3, keeping the task's original directory.
  If execution was interrupted and neither the board nor the start artifacts establish the outcome, ask the owner
  after checking the available evidence. A held admission alone does not establish an effect.

- Each task returns `done` or `stopped` with the reason, questions, proposed split or review findings. A stop with
  `environment` is a red the product did not cause (a cut-off full run, a refused slot queue, disk or swap, Docker): free the
  machine and relaunch the task with `start` pointing to its report, without a programmer round. Every relaunch carries
  `prior` = the `counts` of the last run's result, copied (red tester rounds and red trains for the product, review
  rejections, an analyst that ran, a pass "Mechanism"), so the counts of the task go on. Under the conductor a refused
  start (an open step of a dead run, a verdict whose use is not proven, damage) is lifted with `chain-run.js resolve`
  on the basis `chain-run.js status` prints, and the relaunch carries the `resumeAt`, `head` and `prior` of the
  decision; `chain-run.js resolve --list` gives the decisions as lines for the digest. A conductor run is stopped with
  `chain-run.js stop <run>` (never Ctrl+C: it does not reach the conductor); its tasks end `stopped` with `signal`,
  and the relaunch follows the table "Stopping a run" of the README. Relay them to the
  owner; write the owner's answers into the brief yourself (verbatim, dated) before the next run.
- A light task (`mode: "light"`) stopped after a second rejection goes to the coordinator with the proposal of the
  full mode: relaunch it without `mode` (tester, analyst after a second rejection), `start` pointing to its reports.
- In full Codex review, send `testsOnly` findings to the programmer before the tester verifies the fix. Two checked
  ordinary rejections in the same full review loop can trigger one corrective analysis. An active two-refusal window
  must contain exactly those two review events. A ready result with empty questions and split allows one programmer,
  tester and review pass. A substantive result requiring a decision returns through the coordinator handoff.
- With `guardSubsetCommand` in the config there is no full guard run in the task: after every programmer round with a
  new HEAD the workflow runs the selection of its guards, `guards-all.sh --select <base>` (phase "Selection"); every
  task then needs `base`, the branch of the arc (not a protected branch). Its waiter keeps waiting while the run is
  alive. A stop with "could not run" means the run left no exit code (killed); exit 124 (the step's deadline), a refusal
  of the slot queue before the run (77, 78; 72, 73), 65 (unknown base) or 69 (the remote runner) stops the task with
  `environment`. Either way: free the machine and relaunch the task with `start`.
- With `guardSubsetCommand` and `innerSelect: false` there is no selection inside the task at all (no phase
  "Selection", no selection of the tester); the programmer and the tester run only their own guards and mutations, and
  the train is the first run of all guards. A red train fixed in the product (a file outside docs and `testerWritable`,
  or a commit that names no changed file; not a merge-only conflict round) gets a short tester round before the second
  review: the acceptance of the cells the fix touches and the tester's guards over them. Red there -> a programmer round
  with `test.md` -> the tester again; still red after that -> stopped for you ("the short tester round is still red
  after a fix round - the coordinator decides"); it counts with the task's red tester rounds, so the second sends the
  task to the analyst, whose round goes on in the same ride loop (rides numbered once, at most four per run);
  `environment` -> stopped with it. A fix of guards or docs only goes straight to the second review. The light mode has
  no tester: its programmer-checker runs that acceptance itself.
- With `guardSubsetCommand` a task whose review is done rides the integration train (phase "Train"): one wait step runs
  `scripts/train.js ride --task <key> --branch <branch> --head <head after the review> --base <base> --dir <folder>`,
  and its exit code is the verdict - 0 `green` -> `done` with `train.verdict` and the result file; 10 `green-unmerged`
  -> `done` with the note "the merge waits for the coordinator" (merge `refs/runs/train/<id>` yourself); 11 `red`,
  12 `seam`, 13 `conflict` -> a fix round on `<sharedDir>/train/result/<task>-<head>.json`, the selection (with
  `innerSelect: false` none: a short tester round when the fix touches the product), the second review of the diff,
  the train again (the second red train -> the analyst inside the run; at most four rides); 14
  `arc-red`, 15 `coordinator` -> stopped for you: fix the arc or decide, then `train.js resume`. On Codex with a lost
  waiter, start the subscribed watch before resuming as described in the coordinator skill. 74 and 78 ->
  `environment`, nothing was queued (`train.js enqueue` or a relaunch); 75, 124 -> `environment`, the queue entry stays and its verdict comes later without an addressee (`train.js status` names it,
  `train.js watch` ends on it; a relaunch of the task alone takes it, `train.js ack` takes it by hand); the stops 14 and 15
  name the same, and so does a train step that could not run (the ride killed, the Mac asleep) when `train.js status`
  lists its entry; 65 -> refused (a protected base
  or not a branch). The base must be a branch of the repository, not a commit.
- Accepted branches are merged by the coordinator; pushing, merging into a protected branch and tagging stay the
  owner's call.

### On Claude Code: cost and resume

- Cost: `node "${CLAUDE_PLUGIN_ROOT}/scripts/chain-cost.js" <directory with the run's agent transcripts>...` prints the
  input-equivalent cost per task and flags tasks above twice `medianTaskIE`; give it the transcript directories of all
  runs of a split feature, and it sums the parts that carry the same `feature` and flags the feature above
  `featureIELimit` (default 3 x `medianTaskIE`). Add `--journal <task folder>` for the tasks whose roles ran through the role adapter (`scripts/role-exec.js`, its `calls.jsonl`): their calls are added to the same task key, and the line names its sources. Put the lines into the report to the owner.
- An interrupted Workflow run with several tasks is never resumed with `resumeFromRunId`: cached agent results replay
  by call order, which differs between parallel tasks, so results land in the wrong task. Relaunch each unfinished task
  alone, with `start` pointing to its report and the step it stopped at.

### On Codex: cost and resume

- Cost: `node <plugin>/scripts/chain-cost.js --journal <task folder>...` (a conductor run has no Workflow transcripts;
  the role adapter's `calls.jsonl` is its source). Put the lines into the report to the owner.
- The conductor has no resume of a run: a task is relaunched with `start` and `prior`, or with the `resumeAt`, `head`
  and `prior` of a decision of `chain-run.js resolve`.

### Codex tester sandbox handoff

Select the owner's approved host profile at launch and carry the selection into each authorized successor. When the tester reports `HOST_SANDBOX` on the first line of its environment verdict, the conductor runs the selected profile on the current reviewed commit and sends its evidence back to the tester in the same round. A second refusal returns to the coordinator. Verify the branch, HEAD, log digest and the tester's final verdict before review. A host profile executes only its installed checks.
