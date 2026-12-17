# Changelog

Every version of the codis-agents plugin, newest first. What the plugin does now is described in
[README.md](README.md); its [Technical reference](README.md#technical-reference) is the current state of every rule,
key and script, and this file says when and why each one changed. Versions before 0.4.14 are in the git history.

## 0.4.90 - 2026-12-17

- Codex coordinators can watch multiple chains in one cascade and reconcile open results after an interruption. A shared notification covers the current set of open publications.
- Acknowledged results and reported stops drop out of the next delivery. Temporary claims expire so an interrupted investigation can resume. The inbox shows delivery attempts, including uncertain outcomes.
- After restarting Desktop, load the receiving chat and reconcile its inbox. A queued notification does not guarantee that an unloaded chat will wake automatically.

## 0.4.89 - 2026-12-16

- Codex roles, standalone analysis and analysis checks default to gpt-6.3-astra with low reasoning effort. Explicit model choices and previously prepared checks are preserved.

## 0.4.88 - 2026-12-15

- Codex coordination instructions cover the full standalone analyst prompt, separate use cases and test matrices, and the project rules each role needs.
- The coordinator checks the revised scope and evidence before handoff and reconciles stops with the run journal. Existing role order, permissions and refusal limits still apply.

## 0.4.87 - 2026-12-15

- Codex coordinators can reissue a lost restart receipt after verified confirmation, or revoke it. The original task history, refusal counts and analysis requirements remain in force.
- A retry identifies the direct registered successor even when a later registration is uncertain. Registration cleans up the private receipt, and a repeat can finish interrupted cleanup.

## 0.4.86 - 2026-12-14

- Codex snapshots use cases shared with the task brief so publication of a run receipt preserves verified inputs. Changes to requirements still invalidate the check.
- Preconditions distinguish inputs for analyst-first tasks from evidence due later. Coordinator and consultation rules now cover role capabilities, evidence and dependent acceptance criteria after a mechanism change.

## 0.4.85 - 2026-12-14

- Ordinary owner returns preserve the task ledger and carry the stopped run counters into its successor.
- Subscribed Codex chains queue their result immediately unless already handled.

## 0.4.84 - 2026-12-13

- Codex preserves refusal counters when a task stops before its first step. For a 0.4.83 stop with missing counters, the coordinator can recover them from the original request when the journal confirms that no step ran.
- The originating Codex coordinator follows standalone train verdicts through handoff, including findings reported by a delegated watcher.

## 0.4.83 - 2026-12-12

- Mark Codex stand roles and reject direct stand commands before shell execution. Roles use the stand channel client.
- Document coordinator cleanup after completed tasks.

## 0.4.82 - 2026-12-11

- Route Codex review findings about tests to the programmer before independent testing and review.
- After two ordinary review rejections in the same full chain, allow one corrective analysis and one correction when the analysis is ready. Keep the refusal history and stop on unresolved questions or a failed corrective check, including a saved red result for the same commit.

## 0.4.81 - 2026-12-10

- Connect the Codex tester to the stand request channel. Deploy the committed task revision, verify its project receipt, and support pinned STAND_TASK settings and cleanup through the CoDis adapter.

## 0.4.80 - 2026-12-10

- Preserve exact Codex restart counters on stops before any role. Verify legacy host stops that omitted zero counts against the originally approved analysis digest.

## 0.4.79 - 2026-12-10

- Reassess the complete acceptance matrix when scope grows and record the split decision before the next programmer handoff.

- Accept the numeric owner refusal limit of two through the Codex conductor CLI. Reject unsupported values before starting a chain.

## 0.4.78 - 2026-12-10

- Allow one owner-approved, analyst-first restart of a review-blocked task after a service refusal. The original stop, rejection history and confirmed handoff remain required.

- Return a selected host profile’s evidence to the tester once in the same round after a role sandbox refusal.

- Honor an owner-selected two-verdict limit across tester, review and train, including successor runs.

## 0.4.77 - 2026-12-09

- After the owner answers a question for an ordinary idle stop, its coordinator can continue the task. The ledger binds the answer to the original report, run and commit.

## 0.4.76 - 2026-12-09

- Let the owner inspect and authorize one continuation of an idle Codex task after a service refusal.
  Preserve the refusal, review counts and normal restart checks. No automatic retry is enabled.

## 0.4.75 - 2026-12-08

- Preserve each admitted Codex task's prior counts when the host check stops the run before the first role.
  Record an empty count object for a task with no prior counts so a diagnosed stop can restart with exact prior counts.

## 0.4.74 - 2026-12-08

- Give subscribed single-task Codex completions 60 seconds for a matching stop report or success
  acknowledgment, or 120 seconds with an active watch. Recheck every two seconds and verify the current
  result and recipient before the one-shot queue fallback. Early and mixed events keep immediate delivery.
- Use ordinary CLI stand tickets for Codex acceptance on a configured project stand. Confirm the holder's
  issuance reset and verify holder identity for later reset and release. Recover complete unpublished
  registrations from exited writers and leave ambiguous registrations for manual review. The feature
  depends on the project's stand commands. The packaged process guards exercise those commands with stubs.
- Allow eligible Codex continuations after successful cleanup. Stop the task if cleanup fails
  and require diagnosis before restarting.

## 0.4.73 - 2026-12-08

- After a recorded coordinator diagnosis, start a new chain on the same branch with exact prior counts and explicit start instructions. Preserve review history and confirmed handoffs.
- Recheck the previously authenticated analysis after a technical stop on unchanged HEAD. Keep owner decisions and closed routes separate.

## 0.4.72 - 2026-12-08

- Keep active requirements, evidence and exclusions at the top of the Codex task brief.
  Reconcile the existing mechanism and consultation findings before implementation.
- Give all Codex roles the selected analysis and comparison base. Check for conflicting
  requirements before coding and require evidence for each blocking review finding.

## 0.4.71 - 2026-12-08

- Let the Codex tester request one batch of preapproved host mutations per round.
  Verify the profile, commit and results, then return evidence to the tester in the same chain.
- Keep existing profiles compatible and route missing permissions or incomplete evidence
  to the coordinator. Include a CLI ticket example with seven controls.

## 0.4.70 - 2026-12-08

- Return every completed Codex diagnostic analysis to the coordinator, including ready answers
  and repeat admissions. Implementation starts in a separate run after consultation and closure.
- Recheck consultation evidence after preconditions and preserve the existing owner approval threshold.

## 0.4.69 - 2026-12-08

- Report explicit Codex cybersecurity risk refusals as `cybersecurity-risk` in the adapter,
  recovery snapshot and coordinator inbox. Preserve the work and review counters without
  automatically retrying the role. Existing inbox entries retain their original receipts.

## 0.4.68 - 2026-12-08

- Route repeated programmer mechanism requests to the coordinator for a decision.
- Support checked returns from earlier repeated mechanism stops. Bind the original stop
  to the one-use approval and preserve the review counters.

## 0.4.67 - 2026-12-08

- Support an owner-approved return after a programmer question and verified coordinator commits.
  Bind the linear history, evidence, consultation and current task to one restart.
- Allow an explicit reasoning effort for the read-only analysis consultation.

## 0.4.66 - 2026-12-08

- Make the Codex analysis checker an adviser. The coordinator records decisions
  for significant findings in Closure without requesting another checker verdict.
- Verify the original reports and coordinator decisions across earlier revisions
  of a blocked task. Keep the one-use owner approval and rejection counters.

## 0.4.65 - 2026-12-07

- Prepare and check task analyses before implementation. Make rolling wave limits,
  dependencies, owner availability and board updates explicit for Codex coordinators.
- Add a one-use owner approval bound to a checked analysis of a blocked review.
  Recheck the inputs after preconditions and keep the lifetime rejection count.

## 0.4.64 - 2026-12-07

- Let the subscribed Codex chat watch an active run and surface stops while peers continue.
- Allow up to two minutes for a watched single-task stop to receive a matching coordinator
  report before sending a fallback notification. Record queue timing and suppression separately.
- Require the coordinator to check pending stops and state the next decision on handoff.

## 0.4.63 - 2026-12-07

- Forward host-only mutation case IDs from testers to the Codex coordinator.
  Add C23a and C28b negative controls to the optional ticket profile.
- Read approval state from the enrolled review ledger and report unverifiable state as unknown.
- Support a one-use owner-approved continuation at the tester after an environment stop.
  Preserve lifetime rejection counts and verify the task, commit, reports and restart proof.
  An eligible 0.4.62 stop requires explicit attestation of the existing evidence.

## 0.4.62 - 2026-12-07

- Route Codex stops to the coordinator and recover pending diagnoses with status --inbox.
  Record the diagnosis with handoff --report while preserving review locks and approval rules.
- Notify the coordinator when one task stops while others continue. Observe conductor loss
  through IPC and include the original project config in Codex status notices.

## 0.4.61 - 2026-12-07

- Select Codex models and reasoning effort by role with --codex-role-models.
  Validate the choices against the run catalog and record effective settings.
- Pass commit-specific evidence from trusted coordinator profiles to the tester with
  --codex-host-checks. Refresh evidence after a tester commit and limit the follow-up
  to one additional tester call. Reject stale results and preserve review limits.
- Include an optional stand ticket profile with process checks and mutation controls.

## 0.4.60 - 2026-12-07

- Require a preliminary coordinator case matrix before implementation and an independent analyst check.
- Record interrupted Codex work before releasing the task lock. Preserve HEAD, staged changes, ordinary
  working files and non-ignored new files in a private recovery directory. Mark missing evidence explicitly.
  Access errors and rate limits stop for diagnosis. A snapshot grants no restart or review approval.

## 0.4.59 - 2026-12-07

- Verify the Git commit before tester handoff on Codex projects that enable codisPluginQuickChecks.
  Revalidate the checkout and reject changes that hide new files.
- Notify the originating Codex chat when the integration train needs attention. Check sender identity,
  deduplicate events and preserve the event without delivery when a stale stand claim cannot be saved.

## 0.4.58 - 2026-12-07

- Continue an authorized Codex restart at the tester, review or integration train when the protected
  project ledger confirms the stopped stage, Git state, task inputs, reports and counters.
- Route an explicit evidence-only rejection to the tester. Focus repeated acceptance and review on the
  fix, dependencies and missing evidence. Keep product fixes, security review and integration checks mandatory.
- Require the analyst to explain recurring failures and compare a simpler mechanism.

## 0.4.57 - 2026-12-07

- Resolve the guard log of an external worktree using the runner's checksum convention.
- Route Desktop wake messages to the profile holding the original chat. Keep the coordinator ledger separate.
- Check managed Codex worktrees before task registration. After two infrastructure stops at one stage,
  require a coordinator diagnosis tied to the stopped run and HEAD.

## 0.4.56 - 2026-12-07

- Support stable Codex CLI 0.174.0 for setup, role execution, commit checks and the heavy channel.
  Keep prerelease builds separate when reading the CLI version. Earlier supported releases remain available.

## 0.4.55 - 2026-12-07

- Codex installations use `main` in the separate `codis-agents-codex` repository. The setup command checks prerequisites and installs
  the plugin in two fresh profiles. The coordinator guides project configuration and owner confirmation.

## 0.4.54 - 2026-12-07

- Codex-only release branch. Enroll a dedicated coordinator home, replace the old broad conductor rule and use
  `codex-start`. A third review rejection blocks the task across restarts. Owner approval allows one full run.
- The coordinator can recover a lost start reply and publish only registered tasks to their original briefs.
  Board updates and restarts use separate single-use confirmations. A registered successor records its source run.

- A conductor run can subscribe the originating Codex CLI thread to a single completion message with `--wake`.
  Check the saved result with `status` if delivery fails. An older run without a subscription still needs a watcher.
- Codex role startup checks the installed plugin revision and hook trust before work begins. After upgrading both
  homes, update the coordinator rules to the new installation path and confirm hook trust in each home.
- Isolated heavy-service trials can test Codex CLI 0.174.0 through `codexVersions`. The heavy channel checks its proxy CA
  aliases. This does not change the default verified CLI versions.

- The Codex TUI coordinator confirms a completion subscription before ending the launch turn. Delivery brings the
  coordinator back to the original thread to read the saved result and carry out any authorized follow-up in the brief.

## 0.4.53 - 2026-12-01

- **A slot gives the command's own code after a SIGSTOP + SIGCONT** (p-slot-rc19). zsh 5.9 hands every state change of
  a background child to `wait` one by one (stopped: 145, continued: 19, then the exit), and the holder and `slot_run`
  took the first one: after a stop and continue of the command's or the holder's group (an outside event that reaches
  every group of the Mac every few days) `heavy.sh` / `medium.sh` returned 19 or 145 and the journal said the same; on
  2026-11-30 a train whose part here was green (exit 0) halted the queue as `coordinator` on exit 19. Now the perl of
  `slot-group.pl run` leads the command's group, forks the command, ignores TERM/INT/HUP, waits with
  `waitpid(kid, 0)` and writes the code to `<slot>.rc.<pgid>`; the holder reads it (and writes its own code, 75 and 143
  included, to `<got-file>.rc` for `slot_run`); without a file `wait` is repeated until "not a child" and the last
  status counts. The command is a member of its slot's group, no longer its leader (`tests/slots-exec.test.sh` A'5);
  the waiter that takes a slot removes the code files of dead groups with their markers. New exit codes of `run`: 71
  (fork failed), 70 (waitpid failed). Guard `tests/slots-rc.test.sh`.
- **A rolling wave and two modes of the owner** (rule "Waves"; owner 2026-11-26). At most three product chains run at
  once (at most two with acceptance in their own Docker stack); when one ends, the next prepared task takes its place
  at once instead of the wave waiting for its slowest task. Present mode: the owner's questions go in small batches as
  they come, the preparation of the next tasks runs next to the chains. Away mode (the owner's word, or no word for
  about 2 h): only fully answered tasks start, a layer 3 question stops only its task, one digest. Replaces "launched
  as one wave" and "No question to the owner while a wave runs"; "One digest per wave" stays for the away mode. Why:
  the measure of 2026-11-26 (one day, 8 tasks): merged per calendar hour 0.42 -> 0.95, merge to next start 86 -> 1 min,
  chains at once 0.89 -> 2.12, idle 51 % -> 12 %, IE per task 6.7M -> 7.3M on larger tasks; one task not faster, the
  train queue 28 -> 48 min is the next bottleneck.

## 0.4.52 - 2026-11-19

- **A train verdict is never taken from another task's log** (p-train-log-per-task). Under the Claude Code Workflow the
  wait steps of a task live in the task folder, which the parts of a split feature share; the step ids were bare
  (`wait-train-1`, `wait-select-1`), so a task read the finished log of another task's step of the same name: on
  2026-11-18 acc-addr-issue-perf-b1 took the green train of -b3 for its own and ended "done" while its branch never rode.
  Now the id carries the task key there (`wait-<task>-train-<n>`, `wait-<task>-select-<n>` and their `.guards.txt`
  copies; the steps folder of a conductor run is per task and keeps the bare names), and a ride whose last JSON line
  names another task or head stops the task as the environment, never as a verdict of this task (`tests/train-chain.test.js`
  W5b).

## 0.4.51 - 2026-11-17

- **The conductor runs the full guard run itself** (p-codex-fullrun-a1; owner 2026-11-16). New project key
  `conductorFullRun` (default `true`; only without `guardSubsetCommand`, under `scripts/chain-run.js`, any `--host`):
  the workflow runs `guards-all.sh <worktree>` as a wait step outside every role's sandbox on each new programmer HEAD
  and on the HEAD of a green tester's own commits, checks the copy of its log (`guards-result.js copy-check`: HEAD, clean
  tree, exit code, tally) and hands it to the next role. A red run goes back to the programmer; an environment exit
  code, a signal or a run cut off before its tally stops the task as the environment; a restart reconciles a live step
  and reuses its result. `false` keeps the earlier path (the programmer runs the full run); the Workflow runtime ignores
  the key. Why: Codex roles hit EPERM of the nested sandbox on the full suite and the coordinator had to stop and
  relaunch them by hand.
- **Codex roles under the mark do not run guard runs** (p-codex-fullrun-a2). When the workflow owns the full run
  (`cfg.heavy.fullByWorkflow`), the heavy channel of a codex role refuses `--kind full`, `--kind select` and an argv with
  `guards-all.sh` before the queue, without the prefix `environment:` (the role goes on with its own new and touched
  guards), and the host section of prog and test offers no guard run. Without the mark nothing changes.
- `chain-run.js resolve` knows the full run steps (`run:<key>:full-*`, `full-tester-*`, `full-entry` and their copy
  checks): a stop on such a step continues with that run again, not with a programmer round.
- Role texts (`agents/programmer.md`, `agents/tester.md`), the rules (`onerun`), the coordinator and role-chain skills and
  README describe the new path; the README row of `guardSubsetCommand` no longer says the programmer always runs the
  full run without it.
- The plugin's own config gets `guardRerun` without `guardBaseline`: new reds of its full run rerun alone in the same
  slot, timing tests red only under load (`slots-priority`, `slots-fifo`) count as flaky; no quarantine is read or written.

## 0.4.50 - 2026-11-16

- Codex roles default to `gpt-6.1-sol` with `low` effort; explicit run settings and role effort keep precedence.
  The coordinator configuration example uses `gpt-6.1-sol` with `medium`.

## 0.4.49 - 2026-11-15

- **Stand freshness** (p-stand-stale): optional read-only `stand.imageBase` supplies the actual full image-base SHA.
  Compare committed trees by imageFiles, report stale/fresh/unknown/down/unchecked, and refuse stale/unknown before
  take's reset and deploy. Recheck after both the ticket queue and the medium-slot queue. Legacy configs remain
  unchecked and keep their existing take/deploy behaviour; raw probe output is never disclosed.
- A green train reports the current arc's stand compatibility without changing its code verdict. Explicit
  `--target <ref-or-full-sha>` on stand status and train status/watch makes manual merges observable, without
  guessing from train history. Watch emits each stale snapshot once and rearms after observing fresh. Rebuilds
  remain manual; the project's deploy check remains the final protection against an external rebuild race.
- Real git/zsh fake integration covers pinned config/cwd, divergent trees, live holders, queued take/deploy,
  CAS/ff-only trains, manual targets, rebuilds and watch deduplication; no live Docker is used.

## 0.4.48 - 2026-11-13

- **The new user's path on Codex** (p-codex-setup; owner 2026-11-13: "let's just explain in the README how to fill
  config.toml", then "maybe a skill so the model offers to create it at start"). The coordinator skill gets the section
  "First run on Codex": on the first message of a coordinator session on Codex, on the owner's request ("Check the Codex
  setup of codis-agents") and before the first `chain-run.js start`, the model checks the home (`$CODEX_HOME` set and
  not the personal `~/.codex`; `rules/codis-agents.rules` with the path of the enabled plugin copy; the sandbox keys and
  the project trust in `config.toml`), fills in the values (folders from the project config, the project root, the
  installed copy) and shows the ready file texts and one Terminal command (a dated backup, then the write); it never
  writes into the home itself. After a plugin update it does the same for the rules. The README describes the same path
  by hand: two homes (`~/.codex-codis-coord` for the coordinator, `~/.codex-codis` for the roles), where each value
  comes from, that the sandbox keys apply to every session of the home, the trust prompt at the first start ("Trust all
  and continue") and `/hooks` as a visual check only, not updating Codex before its version is verified, the folder to
  start from.

## 0.4.47 - 2026-11-13

- **Branches whose roles ran on codex ride the selection and the train like branches of Claude roles**
  (p-codex-A2b-2h-2; owner 2026-11-12: the container isolation goes to the backlog). The task field
  `requiresIsolation`, its stop with status `coordinator` (`isolation: "A2b"`) at the selection wait step and at the
  ride, `chain-run.js requiresIsolationOf` and its refusal in `parseTasks` are gone; `train.js enqueue`/`ride
  --requires-isolation` is refused as an unknown option (64) anywhere in argv instead of 65. The line of a codex role's
  guard run through the heavy channel no longer says the remote runner waits for A2b-2.
- **The selection takes the chain's config, not the branch's** (owner 2026-11-12: the config of a trusted process
  comes only from the task). The selection wait step and the tester's selection in its prompt run
  `CODIS_AGENTS_CONFIG=<the chain's config> guards-all.sh --select ...`, as the ride already did; a branch that commits
  its own `.claude/codis-agents.json` gets it for the selection and the train only after its merge into the arc. A
  chain without a config file (the defaults) gets no prefix.

## 0.4.46 - 2026-11-12

- **Declared needs of guards and the incomplete result of a codex role's guard run** (p-codex-A2b-1c2a). The new
  project key `guardNeeds` (`glob`, default `guardFiles`; `marker`, a string or a list) marks guards that need what the
  sandbox of a codex role lacks; `{skipArgs}` is filled only in `guardCommand` and `guardCommandLegacy` (`guardNeeds`
  without it in either: 78). Under `CODIS_GUARDS_EXEC` `guards-all.sh` lists the marked guards before the slot: a full
  run skips them through `{skipArgs}`, a selection drops them from `{onlyArgs}` and from its count, a selection of only
  marked guards takes no slot; the run then ends 79 (`incomplete`, with the list) instead of 0, a red stays red, and an
  unreadable list is 69. A marker new against the base of a selection is named "(marker new in this diff)". The answer
  of the heavy channel carries `verdict` (green, incomplete, red, environment, judged only from the run's own meta) and
  `notRun`. Without the variable nothing changes.
- **Trusted git: no hook and no fsmonitor of the repository runs in a trusted process** (p-codex-A2b-2h-1; owner
  2026-11-12: hooks off in every trusted git operation). The new `scripts/trusted-git.js` runs git with
  `-c core.hooksPath=/dev/null -c core.fsmonitor=false --no-optional-locks`; every git call of the conductor's service
  steps (`role-diff-check.js`, `chain-resolve.js`, the step journal of `chain-run.js`, `stand.js image-diff`), the train
  (its git wrapper, `branchOk`, the merge `--ff-only` into the arc's worktree), `guards-all.sh`, `guards-select.js`,
  `guards-result.js` (the meta, the quarantine reason, the enumerator of `guardNeeds`), `wt-setup.sh`, `merge-only.js`,
  `main-checkout.js`, `config.js` (`originHead`, `gitMainRoot`), `corpus-sync.js`, the heavy channel's check of the
  worktree, `guards-remote.js` (status, push) and the runner's half (bundled), `wt-remove-check.js`, `agents-md.js` and
  `detect.js` (which still reports the repository's own `core.hooksPath`) goes through it. The hooks of the main
  checkout do not run either: a `post-merge` that ran after the train's merge no longer does. The census
  `tests/trusted-git-census.test.js` fails on a git call outside the module and its named exceptions.
- **The runner lists the files of the commit from `repo.git`** (`ls-tree`), not from the copy's index: the check of
  `.env*` after the prepare commands runs no config the copy's `.git` holds.
- **`guardBaseline` is read without following links**: a link, a path through a directory link, a path out of the
  worktree or anything but a regular file is "not a regular file inside the worktree" and nothing is read (a rerun keeps
  the runner's code, `quarantine-take` writes nothing); a broken JSON no longer quotes the file's first bytes.

- Known gaps added: a project runner that itself exits 79 is judged `environment` (or `incomplete` when guards were
  skipped), not `red` (A2b-1c2a, coordinator's decision: the runner's code is not kept apart from the plugin's 79);
  trusted git closes hooks and `core.fsmonitor` only - other executable config written by a branch (`clean`/`smudge`/
  `process` filters, `diff.textconv`, `core.sshCommand`) is not closed (A2b-2h, gap 13).
## 0.4.45 - 2026-11-12

- **Guard runs of a Codex role go through the heavy channel** (p-codex-A2b-1c1, M-B). `heavy-req.js --kind full` and
  `--kind select --base <ref>` (no argv) make the adapter refuse tracked changes ("commit first") and a base that is not
  a plain ref or not a commit, then start `guards-all.sh --local` outside the sandbox with `CODIS_GUARDS_EXEC` naming
  `heavy-runs/<id>/exec.json`. `guards-all.sh` queues its own heavy slot, budget, exclusive lock, meta and log; every
  command of the project (the runner, a single rerun of a new red) runs through the new `scripts/heavy-exec.js` inside
  `codex sandbox` in the slot's command group (exit 69 `environment: heavy-exec: ...` without a spec, a slot or codex).
  Under the variable the slot journal line is labelled `guards-all <name> codex <task> <role> <id>` and the meta says
  `sandbox:codex` (a Codex role may reuse a host run, never the other way); without it nothing changes.
  `guards-all.sh` refuses (64) inside a held slot. The stop of a guard run waits 60 s after TERM before KILL (owner
  2026-11-12), and the spec and the run's TMPDIR are removed once the group is empty. `slots.kinds` `full` and `select`
  are reserved.
- **The stop of a slot command reaches it before `setpgrp`, and signals come from one place** (p-codex-A2b-1a tails
  T3, T4). `slot-group.pl stop` signals the group, or the pid itself while it is still in the holder's group, and never
  a reused pid of another group; the trap of `slot-holder.zsh` only sets the stop flag.
- **The train keeps only live groups in `<lock>/exec`** (T5.2): before each guard run the noted groups that are gone
  are dropped, so a dead train run no longer keeps the train lock alive through a foreign group.
- README Known gaps: the exclusive lock free during the pause (T1), no journal line when the wrapper is killed (T2),
  `stopRun` of `guards-remote-host.js` waits only for the leader (T5.1), a pgid reused within one train run.

## 0.4.44 - 2026-11-12

- **The analysis checker on Codex is started only by `analysis-check.js run`** (p-codex-D2b-1b, mechanism M4). The
  fourth execpolicy rule of the coordinator home is now `["node", "<plugin>/scripts/analysis-check.js", "run"]`
  instead of `["codex", "exec", "--sandbox", "read-only"]`: rewrite `$CODEX_HOME/rules/codis-agents.rules` after the
  update; a direct `codex exec` no longer matches a rule. `run --shared --analysis --sha --run <n>` (any other argument
  exits 64) needs `ps` (69 in the sandbox), refuses symbolic links on its paths and a marker whose argv is not the
  template of this copy of the plugin (65), claims `runs/<n>.running` `{pid, lstart}` exclusively, starts the checker
  in the foreground with stdin `/dev/null`, passes INT, TERM and HUP to it and records `runs/<n>.exit` before it reads
  the answer. A second `run` of the run is refused (3) while its process lives, and records `runs/<n>.died` when it is
  gone (the state `not-run: died`, after the journal). `prepare` prints the `run` command; `collect --exit` and
  `prepare --abandon` refuse a run with `runs/<n>.running`.
- **An exclusive guard under the exclusive lock already taken up the process no longer waits for itself**
  (p-codex-A2b-1c0, G30). `heavy.sh zsh heavy.sh node x-run.js` of a role of Claude, and `heavy-req -- heavy.sh ...`
  of the heavy channel, waited forever: the inner `heavy.sh` opened the `flock(2)` lock again in another process.
  `slot_exclusive_run` now gives its command `GUARDS_EXCLUSIVE_HELD="<lock> <process group>"`, and `heavy.sh` of an
  exclusive guard whose lock path and process group match it runs without a second `lockf`; a value from another
  group or for another lock path takes the lock as before. Tests that run the slot scripts neutralise the new
  variable (`tests/slots-hermetic.test.js`).

## 0.4.43 - 2026-11-11

- **The heavy channel of a Codex role** (p-codex-A2b-1b). A `prog` or `test` role on Codex asks the adapter to run a
  heavy or medium command in a memory slot: `scripts/heavy-req.js [--kind <k>] [--cwd <dir>] [--max <s>] -- <argv>`
  (and `wait`, `cancel`). The adapter's service, `scripts/heavy-service.js`, queues `slot-hold.sh`, runs the command as
  `codex sandbox -P codis-heavy -- zsh <class>.sh <argv>` in a group it names in the exec marker, and releases the slot
  only after that group is gone; the journal is `<commit.stateDir>/<task>/heavy.jsonl`, shown by
  `chain-run.js status --heavy`. The slot holder and the executor both get the run's project config
  (`CODIS_AGENTS_CONFIG`), so a guard marked exclusive by a config outside the worktree still runs under its lock.
- **Answers of an analysis check on Codex are never lost** (p-codex-D2b-1). `scripts/analysis-check.js` records every
  valid answer any of its commands saw in `runs/<n>.json` in the journal of the run, `runs/<n>.answers/<k>.json`
  (an exclusive create), before anything is printed; every answer of the journal is a verdict for its keys, so a second
  `codex exec` that rewrites the file adds an answer and hides none, and `--append` writes every answer not yet
  appended, in the order seen. Step 4 of the coordinator skill: an exit or an answer condition no longer makes a run
  not-run when its journal already holds an answer.
- **A single dropped ssh connection to the remote runner no longer halts the train** (p-runner-ssh-retry).
  `scripts/guards-remote.js` retries an ssh call only when ssh exits 255 with the host key matched (ssh(1) EXIT
  STATUS; the runner itself exits only 0, 64 or 69): 3 attempts, pauses of 10 s and 30 s
  (`GUARDS_REMOTE_SSH_PAUSE` overrides them). After a failed `git push` the runner is asked whether it has the commit.
  A host key mismatch, an answer of the runner, a missing ssh and an ssh killed by a signal stop at once, as before.
  Exhausted attempts end with `remote runner unreachable: <ssh line> (<op>, 3 attempts)`; a successful run with
  retries names them in one log line after the sweep line.

## 0.4.42 - 2026-11-11

- **The holder of a slot stops its command before the slot is released** (p-codex-A2b-1a). The command of a slot runs
  in its own process group, named by the marker `<slot>.exec.<pgid>`; the holder runs in a process group of its own,
  and on a signal or at the end it stops the command's group: TERM and CONT, up to `SLOT_KILL_GRACE` (30 s), KILL, then
  up to `SLOT_EMPTY_WAIT` (30 s) for the group to empty. A waiter gets the slot only after the group is gone; a command
  that outlives that wait keeps its slot under the marker. `CODIS_SLOT_HELD` lets a command inside a held slot run a
  nested slot command in the same slots directory without queueing again; `slot-hold.sh` holds a slot for a caller
  that is not a child (one line `acquired <slot> <epoch.ms>`, held until `release` or EOF). The train passes
  `SLOT_EXEC_NOTE`, so its lock sees the command's group and not only the dispatcher. A behaviour change for roles on
  Claude too: cancelling `heavy.sh`, `medium.sh` or `guards-all.sh` now stops the whole command group instead of leaving
  orphans, and perl is required by `slots.zsh`.

## 0.4.41 - 2026-11-10

- **The remote runner sweeps its run copies** (p-runner-cleanup). Every preflight of the runner, before its env-check
  (so a disk filled by copies is freed before its floor is judged), sweeps `<root>/wt`: live runs (pid and start time)
  stay and are not counted, the 3 newest finished runs stay, older ones and orphans without `runs/<name>/run.json` are
  removed. Each removal is decided again under the run's lock taken without waiting, a locked git worktree is skipped,
  a link is unlinked and never followed, what cannot be removed is named and the run goes on; one sweep at a time. The
  result is a field of preflight's answer, and `guards-remote.js` prints it as the log's second line ("runner: swept
  ..."). Why: copies were removed only by the next run of the same name, and train names are unique - 198 copies,
  440 GB on 2026-11-09.
- **The selection and the train refuse a branch whose roles ran on Codex** (p-codex-train-guard). The conductor marks
  every task it runs with roles on Codex `requiresIsolation` (a tasks file may not set the field); before the
  selection wait step and before the ride such a task stops with status `coordinator` and the reason "train and
  selection for codex role branches wait for A2b isolation", and `train.js enqueue`/`ride --requires-isolation` exits
  65 before the queue. Why: a selection or a train runs the code of the branch with the rights of this machine or of
  the runner, and until A2b nothing isolates a branch written by roles on Codex.

## 0.4.40 - 2026-11-10

- **Slots take the swap floor from the machine file** (p-runner-swap). `config.js shell` now passes `swapMinMB` of the
  machine file to the slot scripts as `SLOT_SWAP_MIN_MB` when a project config is found, so the slots and `env-check`
  use one threshold; an explicit `SLOT_SWAP_MIN_MB` in the environment still wins, and without a machine file the
  default 4000 stays. Why: a runner with `swapMinMB 3000` in its machine file still queued every slot at 4000 - a train
  waited 1 h 45 min behind "swap: capacity 3988 MB < 4000" with 29 GB of free memory. Without a project config the slot
  scripts still read no machine file (Known gaps).
- **The conductor on Codex finds runs by task key and refuses inside the sandbox** (p-codex-D2b-2). `chain-run.js start`
  run inside a Codex sandbox (`CODEX_SANDBOX` set, `ps` not answering) refuses with 69 before any run folder exists and
  names the sandbox; `status <key>` lists the runs of that task with their brief path; `status` adds a `why` field to a
  blocked step; the slot scripts name the sandbox when the slot directory is not writable from a role. The coordinator
  and role-chain skills name the brief path `<sharedDir>/<key>/BRIEF.md`, its `run:` line and require a plain argv for
  `chain-run.js` (an `node -e`, `sh -c` or `env` wrapper does not match the execpolicy rule and lands in the sandbox).
  Why: in the live acceptance of 0.4.38 a coordinator on Codex wrapped `chain-run.js` in `node -e`, ran it inside the
  sandbox and failed on `ps -o lstart`, and could not find a run by the task's name.

## 0.4.39 - 2026-11-09

- **Codex 0.167.0 is verified** (p-codex-v167). It behaves as 0.166.0 in everything the plugin relies on: the argv of
  `codex exec` and its `--json` events, `-o` with `--output-schema`, `project_doc_max_bytes`, `codex sandbox` with a
  permission profile and the variables it adds, `codex debug models`, the app-server hooks schema and the trust hash
  of the hook, the PreToolUse input, `codex plugin`. The verified versions are one list, `VERIFIED_CODEX_VERSIONS` of
  `scripts/commit-service.js` (the probe of the commit channel's sandbox), and `role-exec.js check` takes that same
  array as its allowed list (`DEFAULT_CODEX_VERSIONS`, exported, `===`): before, `check` and the commit channel each
  had a list of their own, so a check green on 0.167 still refused every commit. The list is 0.166.0, 0.167.0.
- **The model and effort of the roles of a conductor run** (p-codex-v167; owner 2026-11-09, wave 18 digest, point 2).
  `chain-run.js start --host codex --codex-model <slug> --codex-effort <level>`: every model alias of the config and
  `default` go to the slug, the level is the effort of a call that names none (`pre` keeps its `low`). Without them the
  roles run `gpt-6-astra` with `high`, as before. The conductor's host check (`role-exec.js check --model --effort`)
  refuses a slug outside the catalog of the run home or an effort the model does not support, and every task stops
  before any role; with `--host claude` either flag is refused (exit 64). `run.json` records `codexModel` and
  `codexEffort`, `status` shows them.

## 0.4.38 - 2026-11-09

- **The hooks of a commit check against the tip at the start of the call** (p-codex A2a-3b; owner 2026-11-09, "hooks:
  B"). Replaces the refusal of 0.4.37 for a hooks folder in a place the role writes. The location of the hooks folder at
  the open of the commit service (P0) must stay the same before and after every pass, wherever it is configured
  (`the hooks location changed during the call`). When P0 lies in the role's write places, the folder must be tracked
  in the tip at the start of the call, no path of the request may lie in it, and every file in it on disk must equal
  that tip by bytes and mode, nothing added or deleted; otherwise the request is refused before any hook, and before
  each pass. Verified on the real codex sandbox (`tests/commit-hooks-place-cases.js`, H1-H9).
- **The conductor connects the commit channel** (p-codex A2a-3c). Under `chain-run.js` the `commit.stateDir` of prog
  and test on codex is `<sharedDir>/runs/.commit`, one per project, so a task's journal
  (`<sharedDir>/runs/.commit/<key>/commits.jsonl`) lives across runs and every event carries the `runId` of its run
  (older lines without it are read the same). New project key `commitAuthor` (`{name, email}`), else
  `user.name`/`user.email` of git; without either the conductor stops a codex task before any role. A task whose
  journal holds an `undetermined` step or is damaged stops under its lock; the coordinator reads it with
  `chain-run.js status --commits` and settles it with `chain-run.js resolve --commits ... --as committed|refused`.
  `start` refuses a `.commit` folder inside a write root of a role (exit 64).
- **The coordinator on Codex, preview** (p-codex-D2, light; owner 2026-11-09, answers 1-5, (a), G2, G3, G6). The skills
  `role-chain`, `coordinator` and `brief` carry one text for both hosts: a step that needs a Claude Code tool stands
  under "On Claude Code", the same step for Codex under "On Codex" next to it (`tests/codex-coordinator.test.js` keeps
  every Claude Code tool inside such a block); each skill names its plugin root (the folder two levels above it where
  `CLAUDE_PLUGIN_ROOT` is not set) and starts its description with "For the coordinator session; a role of the chain
  never runs it". On Codex the coordinator starts `chain-run.js start --host codex`, writes the `run:` line into the
  brief and waits in slices of `status --wait 25`; Esc cancels only the wait. Its home runs in `workspace-write` with
  `writable_roots = [sharedDir, worktreeRoot]` and four execpolicy rules (`chain-run.js`, `train.js`, `git`,
  `codex exec --sandbox read-only`), so every such command is a plain argv with the literal path of the installed copy.
  The analysis checker on Codex is `codex exec --sandbox read-only --output-schema schemas/analysis-check.schema.json`
  on a copy named by its sha256; a launch that fails is "analysis check not run", never a passed check.
  New `train.js watch --detach` (the watch in a session of its own, `{pid, log}`, one at a time); `train.js status`
  names each detached watch (alive, ended with its event, gone without one), since the coordinator's sandbox cannot
  see that process. The host section of a codex role
  waits in slices of 25 s instead of 270 (the shell tool of Codex answers "still running" after about 30 s, measured on
  0.167.0). The rules name the coordinator's wait on Codex and that the conductor's roles read no `AGENTS.md`. README:
  the badge "Codex CLI: preview", "The coordinator on Codex" and "Preview on Codex: verified and limits".

## 0.4.37 - 2026-11-09

- **prog and test run on the codex CLI** (p-codex A2a-3a; owner 2026-11-09, hooks answer B). The adapter no longer
  refuses prog and test on codex when `cfg.commit` is given: they run with `-C <worktree>`, the task folder as the only
  extra writable root, the network on for test only, and a per-call npm cache; the commit channel (`commit-req.js`) is
  their only way to commit. After the call the adapter compares the answer with the commit journal: `commits` must be
  the commits of this call (an ancestor of the start tip is noted, not refused), `head` the branch tip, and the tip must
  not move outside the channel (`invalid-result` otherwise); the start tip is the adapter's own when the service is
  broken. Every codex role gets a host section at the end of its prompt (waiting through `wait-step.js`, the commit
  client). Until part b, a request with a check refuses when the hooks folder lies in a place the role writes ("Changing
  the hooks of the check through the commit adapter is not supported; it needs a separate task of the coordinator").
  Verified on codex 0.166.0; the conductor connects the channel in part c.

## 0.4.36 - 2026-11-09

- **stop: a conductor run stops on a signal** (p-codex-B1-b2b-2, UC-6). New `chain-run.js stop <run>`: SIGTERM to the
  conductor's own pid only, after its identity (the pid above 1 started at the recorded time); exit 0 sent, 2 finished,
  4 dead, 6 the identity cannot be established, 64 arguments. The conductor handles SIGTERM, SIGINT and SIGHUP from its
  first line: no new step after the line `stopping <SIG>`, live roles get SIGTERM and SIGKILL after the pause, a running
  service step ends, a wait step is left open; every task not ended gets `stopped` with `signal`, `counts`, `head`,
  `open`, `untaken` (a role interrupted with no answer, the precondition role included, gives that result, never
  "... returned no result"; with review and security review at once the task ends only after both calls have ended,
  so the conductor exits only after every role of a task has ended); the exit is 128+n of the first signal. The role adapter gains `stopAll` and keeps a role from
  starting after a signal during its hook check. README "Stopping a run": the restart table with `resolve`.
- **resolve: the way out of a refused start of the conductor** (p-codex-B1-b2b; the owner's answer to question 4,
  2026-11-07: "A, bound"). New `scripts/chain-resolve.js`, run as `chain-run.js resolve`: one decision per step in
  `runs/<runId>/resolved/<task>/`, written whole under the lock of the task and bound to the basis of the journal; the
  table of continuations with the context of the step and the threshold of the analyst; the start follows the decisions
  of the newest run (`resumeAt`, `head`, `prior`), `priorReason` lets a `prior` that differs pass; `resolve --list`;
  `resolve --commits` and `status --commits` for the commits journal. The chain enters in the middle under the conductor
  (`resumeAt` tester, review, train) after the post-check the chain runs before that point.
- **The conductor's runs of a task are reconciled** (p-codex-B1-b2a). The conductor reconciles the runs of a task
  from their journals, takes a dead lock over under a takeover token (never when the lock was released between the
  read and `ps`), and keeps the files of service steps in the steps folder of the run; `wait-step.js` signals only its
  own run and starts once per id with `--once`.
- **Codex roles take the project rules only from their prompt; AGENTS.md is checked in the chain** (p-codex-D3-3).
  Every codex role runs with `-c project_doc_max_bytes=0`, so no project `AGENTS.md` reaches it at any working
  directory. `check` of the codex host refuses instruction files in the run home apart from the login (`AGENTS.md`,
  `AGENTS.override.md`, any entry of `skills/` except `skills/.system` with its marker) with the path and "remove it".
  The preconditions run `agents-md.js check` with the task's base (a red check names the update route from the base),
  the programmer writes and commits a stale `AGENTS.md` when the task changes a `CLAUDE.md` or a file it imports, and
  the reviewer rejects such a change without `write`; exit 69 of the check is the environment.

## 0.4.35 - 2026-11-07

- **The re-check, the untracked files, the paths of a request and the limits of the walk** (p-codex A2a-2b; owner
  2026-11-06: answers 1, 2, 5, G7; owner 2026-11-07 on the walk). A check that changes a named path or the message
  now gets one re-check: a new snapshot and the hooks again (`rechecked`, `changed`), a second change refuses
  `the check is not stable`, a tree equal to the parent's is `nothing`, an empty message refuses; the message is
  compared after `git stripspace`. New `scripts/commit-walk.js`, a process of its own under limits
  (`commit.walkMaxEntries` 200 000, `commit.walkTimeoutMs` 15 s, `walkMaxResultBytes`, `walkMaxIgnoreBytes`,
  `walkMaxReadBytes`; any limit, a crash or a folder replaced during the walk refuses `no safe check path` with
  "walked N entries, the walk did not finish"; the end of the call and SIGTERM remove it): untracked files created,
  changed or removed by a check refuse, classed by the ignore rules before the pass, so a hook cannot hide its writes
  with a `.gitignore`; ignored ones are listed (`ignoredChanged`); `untrackedInputs` names the inputs of a check.
  A folder the walk cannot look into is a note and an entry of its own: a change of it, a chmod included, refuses with
  its path whatever the ignore rules say, so a hook cannot hide a write by taking the rights away.
  Renames are paired (`renamed`, `from`). A compare through a conversion runs inside the sandbox, after the probe,
  with the attributes of the tip and the user's conversion keys as `-c`; a named path with a conversion is refused
  with its path (`core.eol` alone is no longer refused: it converts nothing). Named paths: a link is committed as a
  link entry; a path inside a gitlink, under a tracked file, another spelling of a tracked entry (by dev and inode) and
  an untracked ignored path are refused, on the path without hooks too. Lists in an answer are cut to 200 entries
  with counts and `changesFile`, the notes on ignored copies of a deleted file to 200 paths in all; the journal holds
  only the counts. The JSON of the rename pairs (every deleted file with every copy) and of the whole lists is bounded
  by `commit.walkMaxResultBytes`: pairs above it refuse `no safe check path` before they are built, so the adapter holds no
  product of two lists; lists above it, or a file that cannot be written, give `changesFileError` and no file, and change
  no status (a failed write after `update-ref` was a refusal of a commit whose branch had moved). The same for the answer itself and the result line: a request has one result, an answer that cannot be written comes on a later poll or from the journal for the same id, a line of the journal written in part is cut back, and a result line that cannot be written refuses the rest of the call and is settled at the next start by `intent-commit`; new `tests/commit-answer-fail.test.js` (a real full disk image). A file name that starts with `:` is no pathspec to `git check-ignore`: it is classed as
  `git status` classes it. New `tests/commit-recheck.test.js`; the cells of
  2a that refused a changed snapshot and the link path now expect the re-check and the link entry.
- **Plugin security: the cheap path first, and the boundary of its guarantees** (owner 2026-11-07, translated: "for any task
  about the security of the plugin, always look for another path that closes most of the likelihood of the risk and
  costs less"). New rule in `rules/multi-agent.md`; README says that the roles are trusted participants that can make
  mistakes and that the sandbox is no protection from a hostile agent.

## 0.4.34 - 2026-11-07

- **`agents-md.js` counts the budget of `project_doc_max_bytes`** (p-codex D3-1b; owner 2026-11-06, answer 1: the limit
  is on the sum of the root and the nested files, and answer 18: connecting ends with a green check). Codex silently
  cuts the `AGENTS.md` files it reads from the root down to its working directory at one limit for the whole chain;
  `check` and `write` now add up the chain of every generated file and name each with its bytes and the limit. The
  limit comes from the top level of the root `.codex/config.toml` by a strict scan of its structure, 32768 without it.
  In the sum: `AGENTS.override.md` in place of the `AGENTS.md` beside it, foreign files, a file git ignores on the way,
  generated files by the bytes `write` would write. A chain over the limit is exit 1: `write` on a connected project
  still writes the files, `write --enable` writes nothing and sets no key. Red with the line: a value Codex would not
  take, `= 0`, a config the scan cannot read, a nested config with the key, `project_doc_fallback_filenames` in a
  project config. A file off every way to a generated file is named, not counted. Measured on codex 0.166.0.

## 0.4.33 - 2026-11-06

- **The checks of a commit run inside the role's sandbox** (p-codex A2a-2a; owner 2026-11-06: answers 4 to 6 of the
  digest of wave 10, the answer to G7, c4). A repository with hooks of a check (`pre-commit`, `prepare-commit-msg`,
  `commit-msg`) is no longer refused with `no safe check path`: `scripts/commit-service.js` runs its hooks - from the
  folder the user's git would use - under `codex sandbox` with the rights of the role (write to the worktree, the task
  folder and a message folder of the adapter; the npm cache of the call must resolve inside the worktree or the task
  folder and adds no root of its own, so a call folder swapped for a link refuses the request; `.git` and `.codex` of the worktree read
  only; the role's network, only the tester's on), asynchronously in a process group of their own, in an environment
  built from a white list (no key, token, `NODE_OPTIONS` or `GIT_*` of the adapter; a new empty home per launch).
  Once per call codex of a verified version (0.166.0) and a probe of the sandbox. Before the hooks, tracked changes
  outside the request and the staged entries of the real index refuse with the whole list (G7); after them the
  private index, the git dir, HEAD, the tip, the tracked paths and the index are compared again, and the snapshot
  must be unchanged (a check that changes it is refused until the re-check of A2a-2b; a conversion is refused too).
  The commit gets exactly the tree and message the checks passed; the answer carries `checks` (rc, the tail of the
  output, the log file, the record of the launch), `changed` and `environment`. `close()` is a Promise: it cancels a
  running check (SIGTERM to its group, SIGKILL after `killGraceMs`) and waits for it; `role-exec.js` passes the role's
  network, task folder, npm cache and grace, and keeps its signal handlers on while a check is stopped, so a second
  signal does not orphan it. `heavy.sh` and `medium.sh` inside a check refuse at once with code 77 (`slots.zsh`: a
  slot directory, `admit.lock`, `queue/` or `queue.lock` that cannot be created or opened for writing is refused like
  an unwritable lock, not retried forever), so the hook fails and the request is refused with its output. Known gaps:
  untracked inputs, setsid, Docker inside a check. New
  `tests/commit-checks.test.js` under the real `codex sandbox` without a model; the A2a-1 tests await `close()` and
  OC-12 now expects the hooks to run in the sandbox.
- **Nested AGENTS.md and AGENTS.override.md** (p-codex-D3-2; owner 2026-11-06 answers 29 and 18, the analysis check
  run 2 G-A...G-I). `scripts/agents-md.js` now writes one `AGENTS.md` next to each `CLAUDE.md` git tracks (the index
  counts), with the source in the marker as a path from the root (`%`, whitespace, `;` and `>` percent-encoded). A
  nested file leaves out what the files of its parent directories already carry - Codex reads them all on the way
  down, and Claude Code started in that directory reads each file once (measured). Its own file whose `CLAUDE.md` left
  git is removed by `write`, found on disk also when git ignores it (an edited one is kept and red, a foreign one kept
  and named unless git ignores it); a file moved with its
  directory is stale; a `.claude/CLAUDE.md` is refused; an untracked `CLAUDE.md` is named. `AGENTS.override.md` next
  to a generated file is red (looked up on disk, so one git ignores counts), one on the way is named. `write` and
  `--enable` build every file first and change nothing while one is in the way, naming each. The import grammar now
  reads list items and block quotes as CommonMark containers (oracle O-list on Claude Code 2.1.318: an indented line
  after a blank line inside a list item is an import there, it was dropped silently), and an import of a generated
  `AGENTS.md` or of an `AGENTS.override.md` is refused (the file grew with every write). The "not supported until
  D3-2" reds are gone.
- README "What's inside" counts recounted for both changes.

## 0.4.32 - 2026-11-06

- **The commit channel of the role adapter and a safe outside commit** (p-codex A2a-1; owner 2026-11-06: answers 3
  and 4 to the use cases of A2, the answer to G2 of the analysis check, question 6). A role on Codex cannot commit
  inside its sandbox, so a programmer or tester asks the adapter: new `scripts/commit-req.js` (the client: a request
  `{id, paths, message}` published into the call's box by a rename, the answer - sha or the reason - within at most
  270 s, `pending` and `wait --id` after that) and `scripts/commit-service.js` (the adapter's half). The box is an
  untrusted source: read only, never renamed, removed or written by the adapter, each request opened with
  `O_NOFOLLOW_ANY | O_NONBLOCK` and `fstat` (a symbolic link in any component, a FIFO or a folder: refused, no
  hang), answers and the journal in the adapter's `commit.stateDir`, which `createAgent` refuses under any folder a
  role writes. The box is scanned at once, on each `fs.watch` event (a signal only) and every second; requests run
  one at a time in order. The commit is plumbing only with every hook, fsmonitor, filter, signing program and
  promisor transport off (`-c core.hooksPath=<empty> -c core.fsmonitor=false -c commit.gpgSign=false`,
  `--no-filters`, `--no-gpg-sign`, `GIT_NO_LAZY_FETCH=1`, an environment built from nothing, git of a verified
  version), the author from the user's config or `commit.author`; a repository with hooks of a check is refused
  with `no safe check path` until part A2a-2. A journal per task (one writer, numbered events, intent before each
  action, a torn tail cut off, a damaged line refuses, recovery by the tip of the branch, `undetermined` blocks).
  `role-exec.js`: `cfg.commit`, `tasks[k].branch`, the channel for `prog`/`test` on codex with a launcher (the real
  CLI keeps refusing them until part A2a-3), the record's `commit`; the record of a call (`<task dir>/calls.jsonl`, a
  folder the role writes) is opened with no link followed, without blocking and only as a regular file with one link,
  so a link, a FIFO or a hard link the role leaves there is never written through by the adapter. Tested on real repositories with a hostile
  config (`tests/commit-channel.test.js`) and under the real `codex sandbox` without a model
  (`tests/commit-channel-sandbox.test.js`). README "What's inside" counts recounted.

## 0.4.31 - 2026-11-06

- **AGENTS.md for Codex generated from CLAUDE.md** (p-codex-D3-1a; owner 2026-11-06 answers 25-31 and 18). New
  `scripts/agents-md.js write|check`: the root `AGENTS.md` is CLAUDE.md with its `@imports` expanded the way Claude Code
  2.1.318 reads them (measured: a whitespace-led `@token` outside code spans, fences, indented code and HTML comments;
  depth first, each file once, four hops), with a marker line that names the owner, the source, the generator version and
  the sha256 of the body. `check` compares the body byte for byte with the generator's output and writes nothing: a
  missing file while generation is connected, a stale body, a hand edit (hint: edit CLAUDE.md), a foreign file and a file
  generated without the connection are red. `write` refuses a foreign or hand-edited file (`--discard-edits` for its own),
  `--enable` writes and then sets the new project key `agentsMd`, or changes nothing. A broken import is exit 1 inside the
  repository and 69 outside. A tracked nested CLAUDE.md and a root `AGENTS.override.md` are red until part D3-2. The
  budget check, nested files, the chain preconditions and the adapter flag come in D3-1b, D3-2 and D3-3. Why: Codex reads
  `AGENTS.md`, not CLAUDE.md, and a hand-kept copy goes stale silently. Order of rollout (owner): this version first, then
  the installs here and on the runner, and only then the key and the generated file in a project.

## 0.4.30 - 2026-11-05

- **Install under Codex CLI and a read-only check of the hook's trust** (p-codex-D1b; owner 2026-11-05 answers 1, 2
  and 5: "all as recommended"). Codex runs a plugin hook only after the user trusts it in `/hooks`, and resets that
  trust at every change of any file of the installed plugin, an update included, so the git protection of the hook
  went silent after each update without a sign. New `scripts/codex-hooks-check.js --codex-home <dir> [--cwd <dir>]`
  asks Codex itself: it starts `codex app-server` with `CODEX_HOME` = the realpath of `--codex-home` (never the
  parent's) and `hooks/list` over stdio JSON-RPC, matches answers by `id` and skips notifications, checks that
  `initialize` names the same `codexHome`, and exits 0 only when every hook of this plugin (`pluginId` before `@` =
  the `name` of `.claude-plugin/plugin.json`) is `trusted` and `enabled` and the answer has no errors; 1 names what
  to do (`/hooks`), 3 is "not checked" (no `codex`, no answer in `--timeout-ms`, 30000 by default, an answer off the
  schema), 2 refuses the personal `~/.codex` before any start (the same directory by device and inode, so a link, a case
  variant on a case-insensitive disk and the `/System/Volumes/Data` firmlink are refused too). It never writes trust. Tested on a fake app-server
  (`tests/codex-hooks-check.test.js`). No second Codex manifest: `tests/codex-manifests.test.js` forbids
  `.codex-plugin/`, a root `plugin.json`, `.agents/plugins/marketplace.json` and `api_marketplace.json`, each of
  which Codex would read over `.claude-plugin/`. README "Install" has a Codex CLI part (install, `/hooks`, the check,
  update = `marketplace upgrade` + `plugin add` + `/hooks` again); "What's inside" counts recounted.

## 0.4.29 - 2026-11-05

- **The session hook under Codex CLI** (p-codex-D1a; owner 2026-11-05 "p-codex: 1-5 as recommended", "all as
  recommended, start wave 8"). Codex CLI 0.166.0 installs this repository as a plugin as it is and runs the same
  PreToolUse hook `scripts/hooks/guard-bash.js` from `hooks/hooks.json`; measured (experiment X-D), the model's shell
  `exec_command` reaches it as `tool_name: "Bash"`, `tool_input: {"command": "<string>"}` with the tool's working
  directory as the input's absolute `cwd`, and no `CLAUDE_PROJECT_DIR` in its environment. No change of the hook's
  code: new `tests/hooks-codex.test.js` pins its verdicts on that input (a blanket `git add`, pushes to protected
  branches and tags, a commit of the arc under a live train, the real process started by the line of
  `hooks/hooks.json`, the input's `cwd` judged rather than the process's directory, the raw inputs of X-D, silence for
  `apply_patch` and MCP tools) and that `hooks/hooks.json` and `.claude-plugin/marketplace.json` stay as they were for
  Claude Code. README "Known gaps": what the hook does not see under Codex (`write_stdin`, the user's own `!`
  commands), the trust Codex resets at every change of the plugin, fail-open, the chain not yet on Codex.

## 0.4.28 - 2026-11-05

- **Chain cost for both hosts: `chain-cost.js --journal`** (p-codex-C; owner 2026-11-05 "C 1-2 as recommended").
  Calls of the role adapter leave no transcript (`codex exec --ephemeral`, `claude -p --no-session-persistence`); the
  adapter already writes one line per call to `<task dir>/calls.jsonl`, and `--journal <task folder | calls.jsonl>`
  (repeatable) now reads it: one IE formula, fresh + 1.25 x cache write + 0.1 x cache read + 5 x output, where codex
  fresh is `input - cachedInput - cacheWrite` (its input holds the cache) by the price table of `gpt-6-astra` (cache
  writes $12.5 = 1.25 x input, so they are not zero on an API key) and claude fresh is `input`; output is the real
  output tokens, codex reasoning not added. Every call counts once: a journal named twice is read once (device and
  inode), the same `callDir` in two journals once, records without `callDir` never merged, `refused` calls are no
  agents, the call folders are never read. Transcripts and journals add up per task key, the line names its sources
  (`[workflow 4.2M, claude 0.5M, codex 0.6M]`) and the 2 x median flag uses the one `medianTaskIE`; the feature of a
  journal key comes from the run record or the records' `feature`. Without `--journal` the output is unchanged. New
  guard `tests/chain-cost-journal.test.js` on the real usage of experiments X0 and G6 (E1 343 913, G6 202 019.75,
  E1c 529 714.2 IE).

## 0.4.27 - 2026-11-05

- **The role adapter, part A1b: the process of a role** (p-codex-A1b; owner 2026-11-05 "p-codex: 1-5 as recommended",
  "9 questions on p-codex-A1 as recommended", wave 8). `scripts/role-exec.js` now starts the host CLI itself when
  `cfg.launch` is not given (`spawnRole`): no shell, a process group of its own, the prompt on stdin, the JSONL stream
  saved and parsed line by line, the outcome by the fields of the terminal event, the exit code and the signal
  (`ok`, `schema-refused`, `rate-limited`, `auth`, `crashed`, `killed`, `ceiling`, `signalled`, `no-result`,
  `invalid-result`; no retries). The ceiling is 3 h on the monotonic clock with SIGTERM, 30 s, SIGKILL to the group
  (owner answers 2 and 9; no silence timer); SIGTERM/SIGINT/SIGHUP to the adapter stop every live group the same way,
  then `process.exitCode = 128+n` and no new call starts. The record of a call carries the host's raw usage numbers
  (codex: the sum of every `turn.completed`, the number of them in `notes`), `costUSD` of claude, notes (error events,
  rate limit events, permission denials, `modelUsage` against `result.usage`, the codis-agents plugin and the tools of
  the claude `init` event) and the reason of every non-ok outcome in `cfg.log`. `claude -p` runs with cwd the task
  folder, `--strict-mcp-config` and `--disallowedTools` (subagents, schedules, notifications). Every call gets a folder
  of its own (`mkdtemp`); the personal `~/.codex` as the run home is refused (owner decision 6). `env-check.js`: a swap
  that cannot be measured is a problem when the floor is on the command line (a codex sandbox refuses `sysctl`).
  Claude: a `rate_limit_event` whose status is not `allowed`, followed by an error, is `rate-limited` (UC-2 Errors 5).
  Codex: the plain-text plan limit of a ChatGPT subscription is `crashed` for now (README, Known gaps): the
  `exec --json` stream of codex 0.166.0 has no structured field for it.

## 0.4.26 - 2026-11-05

- **Code comments describe the current code** (owner 2026-11-05 "yes", after an outside review of the product project
  by GPT found that the comments of its AI edit loop retell the history of decisions and hide the current behaviour).
  New marked rule `comments` in `rules/multi-agent.md` (Roles, under Programmer), in `RULE_LIST` of
  `workflows/role-chain.js` and so in every role prompt, and in `agents/programmer.md` and `agents/reviewer.md`: a
  comment says what the code does now and why (the invariant, a non-obvious constraint, the source of a rule); the
  history of decisions goes into the commit message, the brief and the reports; a change of behaviour rewrites the
  comments next to it instead of appending a paragraph; the reviewer rejects a comment the code contradicts (docs the
  code contradicts) and lists a history-only comment under "Tails".

## 0.4.25 - 2026-11-05

- **The role adapter, part A1a: its contract and data** (p-codex-A1a; owner 2026-11-05 "p-codex: 1-5 as recommended"
  and "9 questions on p-codex-A1 as recommended"). New `scripts/role-exec.js`: `createAgent(cfg)` returns
  `agent(prompt, opts)` with the contract of the Workflow `agent()` (an object of the schema or `null`, never an
  exception) for the hosts `codex` and `claude`. The task comes from the label and the role from its kind (`agentType`
  only picks the body and must match it); `strict()` and `unstrict()` are pure functions that turn the twelve schemas
  of `role-chain.js` into the strict form the OpenAI API requires (`additionalProperties: false`, every key required,
  optional fields nullable; the live check accepted all twelve) and back (a `null` is removed only from a field that was
  optional and not nullable, so `RUN.rc: null` stays); the answer is checked against the original schema; refusals
  before any process (unknown task or kind, a foreign or mismatched `agentType`, a missing role file, an unknown schema
  keyword, a model outside the table or the catalog, an effort the model lacks, `pre`, service steps and
  programmer/tester on codex); the codex model table `opus -> gpt-6-astra`, effort `high` (owner, question 8); the codex
  prompt `body.trim() + "\n\n" + prompt` saved as `prompt.txt`; one line of `calls.jsonl` per call; `role-exec.js check`
  for both hosts without a model. The process of the role (A1b) and the chain on the adapter (B) come later;
  `role-chain.js` is unchanged. `createAgent` on codex refuses a config without an absolute `codex.home` (the run home
  with its own login, owner decision 6): the child never runs in the parent's `CODEX_HOME` or the personal `~/.codex`,
  also when the catalog comes from `codex.catalog` (review 1).

## 0.4.24 - 2026-11-05

- **The reviewer's rejection bar** (p-codex experiment X0: a GPT reviewer through Codex rejected a task whose truth was
  "done" over minor points; owner 2026-11-05 "1 yes"). `agents/reviewer.md`, `rules/multi-agent.md` and the README now say
  what a rejection is for - a broken cell of the acceptance or the matrix, a changed path without a guard or mutation, a
  regression, a security hole, docs the code contradicts - and that a minor point or a risk outside the task's cells goes
  under "Tails" in `review.md` instead.

## 0.4.23 - 2026-11-04

- **A role does not end its turn to wait** (p-tester-drop; diagnosis of two cut-off testers in wave 5, owner
  2026-11-04 "everything as recommended"). In a workflow agent a turn without a tool call is the end of the role: the
  harness then forces the final output (`[structured-output-enforce]`), the verdict is given with the role's own work
  (a held stand ticket, an acceptance, a full run) killed, and Monitor never wakes it - its events arrive only as an
  attachment to a next request, and a turn of text makes none. The seven waiting places now say how to wait: start the
  heavy command with Bash `run_in_background`, then wait for it with a *separate* blocking Bash loop
  (`until <its final log line, or the process has died>; do sleep 3; done`, timeout 270000) repeated while the process
  is alive, not with Monitor. Rules `pauses` and `slots` of `role-chain.js` and `rules/multi-agent.md`, the
  `standSteps` and the tester's environment line, `agents/tester.md` and `agents/programmer.md`, and the README carry
  the new wording; the H1 guard no longer keeps "never a blocking Bash call" next to "wait with a blocking loop" (G3),
  so the rule stops contradicting itself (the heavy command itself is never a blocking call; its wait is one).
- **`wait-step.js watch`**: a deterministic wait for a command a role started with `run_in_background` whose pid it does
  not own (a stand `take` that holds the ticket and never ends). `watch --log <file> --until <regex> [--pid-file <file>]
  [--max <s>]` prints `{matched, alive, max, log, tail}` and returns on the matched line, not on the process's end; with
  `--pid-file` a process that dies before the line ends the wait with `matched:false, alive:false`. `--max` is clipped
  to 270; no `--deadline` and no kill (a stand queue in the hour is normal).
- **Role agents disallow Monitor** (`disallowedTools: ... Monitor` in the frontmatter of `tester`, `programmer`,
  `reviewer`, `security-reviewer`, `analyst`): the harness suggests Monitor at every blocked `sleep`, and one rule
  text alone could not always win against it. The coordinator's own session keeps Monitor (it has a user turn).
- **`chain-cost.js` counts "waiting drops"**: an `end_turn` followed by `[structured-output-enforce]` while a
  background job the agent started is still alive. Live jobs are tracked by id: a start is a tool_result that begins
  with the harness echo `Command running in background with ID: X` or `Monitor started (task X`, or whose last
  paragraph is the echo `Command did not complete within its Ns timeout and was moved to the background (ID: X).
  Output is being written to: .../tasks/X.output. ...` - a blocking-loop wait that overran its timeout keeps running,
  is notified by its own id and is killed at the final response, as the echo itself says (analyst of the second
  rejection: 360 such echoes in a real session, 322 notified by their id, 16 after partial stdout; the earlier reading
  "the timeout line is the correct wait, no start" missed the main remaining drop under the new rule - a moved loop,
  then "Waiting."). The job ends with a notification `<task-id>X</task-id> ... <status>completed|failed|killed</status>`
  (repeats of one notification remove the same id) or with a TaskStop result `Successfully stopped task: X` /
  `Task X is not running` (150 stops, none followed by a notification). Only lines with a message mark or clear the
  turn boundary, so an attachment line between the `end_turn` and the enforce hides no drop; `api-request-blob` lines
  are a copy of the request, not events, and are not read. Patterns on the raw transcript line are not used: they
  matched the instruction text in every agent's first lines and counted one notification several times (tester round
  2: 44 of 56 drops of a real session were false `run:` steps, and a hidden green was lost). Deterministic, no
  threshold; printed next to the IE with a WARNING, so the green/ready verdicts whose own checks were cut off mid-wait
  (which leave no other signal) are seen by the coordinator. On that session it gives 13 drops (the diagnosis's 17
  are these 13 plus 4 turns cut off mid-stream with no enforce, which are not drops).

## 0.4.22 - 2026-11-04

- **A train verdict for a stopped chain is not lost** (p-verdict-orphan-a; the owner 2026-11-03, translated: "take the
  verdict without an addressee into wave 5"; "1-13 as recommended": the waiter registry - yes, a ride that does not
  leave under a halt - no, the dispatcher that drives a foreign train - a separate task). A `ride` or an `await` of its
  own entry writes `<sharedDir>/train/waiters/<task>-<head>-<pid>.json` `{pid, procStart, state, at}` and marks it
  `claimed` or `left` on its exit (procStart from `LC_ALL=C ps -o etime=`, so neither a reused pid nor the locale fools
  it); the result it returns as its own is taken (`claimedAt`, written before the mark); `finish` copies the entry's
  `enqueuedAt` into the result. A result not taken, with waiter files and no live waiting process among them, not
  superseded by a later head of the task, is a verdict without an addressee: `train.js status` names it after its
  unchanged `halt:`/`lock:`/`queue:` lines and marks the queue entries `waiter pid N alive` or `no live waiter`;
  `train.js resume` names the entries without a live waiter; new `train.js ack --task <t> --head <sha>` takes a verdict
  by hand; new `train.js watch` is the coordinator's background wait - it dispatches like any waiter and exits on a new
  verdict without an addressee, or on a new halt that leaves an entry whose waiters are gone without reporting it.
  Results and entries of older versions have no waiter files and are never orphans. The stops 75, 14, 15 and 124 of
  the chain name `train.js status`, `train.js watch` and `train.js ack` instead of "a relaunch attaches", and so does a train step that could not run (the ride killed from outside, the Mac
  asleep or rebooted) when `train.js status` lists its entry; 78 (no project config) says, like 74, that nothing was
  queued. `status` prints the lock of `watch` as `by watch pid N` (owner file field `by`), the line of a ride or a run
  as before; the train
  rule, the coordinator skill (6. Route: `watch` in the background; the session is not ended while a live lock of
  `watch` shows; the version moves between waves with the plugin of the remote runner), the role-chain skill and README
  say the same. Exit codes do not change. Why: cvy-text-reader-1 2026-11-03 - its ride left with 75 under a halt 8 s
  before `resume`, the verdict red came at 15:17 with nobody waiting, the relaunch came at 15:41.

## 0.4.21 - 2026-11-03

- **README for the next user** (p-readme-3; the owner 2026-11-03, translated: "take 1, measuring the benefit of the
  roles, and 3, separating the process from the runtime. Everything is done for the convenience of the next user.
  And let us throw everything about our Mac and stack out of the README. The structure and logic itself we do not
  touch - it works. Also 5, the entry threshold by terms"; on the approved page: "yes, move it into the plugin 0.4.21,
  now it looks great!"). "Do the roles pay off?" with a funnel and a cost chart from a measurement of 249 runs
  (2026-10-24..11-03); the process apart from the optional local runtime; glossary; an end-to-end example; no owner's
  machine or stack; the analysis-check row corrected to IE (1.9M, was raw tokens 0.46M). The charts come in a light
  and a dark variant (`assets/roles-*-light.svg`, `assets/roles-*-dark.svg`). No behaviour change.

## 0.4.20 - 2026-11-03

- **README: banner, badges, role cycle line, "Why codis-agents?" table with measured before/after and sources, Quick
  start table, What's inside tree, GitHub callouts** (p-readme-2; the owner 2026-11-03, translated: "yes, let's try it
  loud. it matters that others notice it, and that it helps them"). The banner comes in a light and a dark variant
  (`assets/banner-light.svg`, `assets/banner-dark.svg`); "Start here - no plugin needed" is now a tip callout in the
  plain part. No behaviour change.

## 0.4.19 - 2026-11-02

- **README for a first-time reader; the history moves here** (p-readme; the owner 2026-11-02, translated: "make the
  plugin's README readable and interesting for a simple user, and move the technical part for professionals into a
  separate block"; on "the version history into CHANGELOG.md?": "yes, into CHANGELOG.md"). The top of README now
  says in plain words what the plugin is, why a team of role agents instead of one, what a working day looks like
  (waves, the digest, the train), a quick start, what the owner gets and a short example. Everything technical stays,
  unchanged, in one block below the heading "Technical reference": every earlier section and every key of both
  config files. The sections "Changes in 0.4.x" moved from README into this file, newest first. A change of the
  plugin now updates the Technical reference (behaviour) and adds its entry here (the version); the tests that read
  the version entries read this file.

## 0.4.18 - 2026-11-02

- **The analysis is checked before the start** (p-analysis-check-a; the owner 2026-11-02, translated: "our approach of
  checking the analysis of cases beforehand seems to have paid off? let us formalize it in the plugin, so that wave 3
  starts on the new plugin"). A new agent `analysis-checker` (frontmatter like the reviewer's) reads an analysis before
  its task's chain starts and writes one report per analysis next to it, `<name of the analysis>.check.md` (a repeated
  check appends a run): a header (`Analysis`, `Analysis-sha256`, `Tasks`, `Verdict: ready | changes-needed`,
  `Significant gaps`), sections Premises, Missing sources and consumers, Guards: red without the fix?, Acceptance on the owner's real data, Coordinator's decisions, Gaps (G-n) and Closure,
  written by the coordinator. A refused write returns the text, saved by the coordinator with `Saved-by: coordinator`.
  The rule "Waves" gains the preparation step (product and plugin tasks; none for `noAnalysis`; every significant gap
  closed in the brief or sent into the owner's questions of the preparation), the coordinator skill the step itself
  (model never above `opus`, a snapshot before and after, `role-diff-check.js --role reviewer`, Closure). A coordinator
  rule only: the workflow does not check for the report yet (a precondition, a project key and a task field are a later
  part).
- **A red train is attributed by every rerun section of its log** (p-train-attr; the owner 2026-11-02). A full run on
  the remote runner leaves two rerun sections in one log, the runner's and the part here's; `repeatedInLog` and
  `flakyInLog` (`scripts/guards-result.js`) read only the last, so a red repeated on the runner was lost when the part
  here had only flaky guards, and the train stopped for the coordinator instead of giving its passenger red (train
  20261102-133002999-28977). Both now take the names of every section (from its header to the first empty line, the
  next `==== ` line or the end; a guard's own output outside the sections never counts), once each: the train's red
  verdict and its attribution on the selection logs. The quarantine of a remote run is unchanged: it reads the
  runner's log alone, before the part here is appended (one section).

## 0.4.17 - 2026-11-01

- **The counters of a task survive a relaunch: the task field `prior`** (p-testerred-route; the owner's request
  2026-11-01: "fix the failure in the plugin"). The rules count red tester rounds, red trains, the one analyst of a
  second red or rejection and the one pass "Mechanism" per task, but the workflow kept them for one run: a relaunch
  with `start` began from zero. In cvm-wheel-c (run wf_68338028-44b) the first red tester round of the relaunch was the
  second of the task and went to the programmer; the analyst came one red later. Now a relaunch passes
  `prior: {testerReds?, trainReds?, rejections?, analyst?: "tester-red" | "rejection" | "train-red", mechanism?: true}`,
  a copy of the field `counts` of its earlier run's result; the workflow checks it before any agent (a wrong value or key, or
  `testerReds` above 0 in the light mode, stops the task on preconditions), starts its counters from it and logs it.
  With a seeded `analyst` a red tester round (or, for `train-red`, a red train) stops the task as after the analyst of
  the same run, and a second rejection for code stops it without a second analyst; with `mechanism: true` a status
  `mechanism` goes to the coordinator. The analyst of the second red names the reds of earlier runs. `start` stays text
  for the programmer; the line "say in `start` that a pass was made" of 0.4.16 is replaced by `prior.mechanism`.
  Every task result carries `counts` in the shape of `prior`, the seed included (a refusal after a valid `prior` carries
  the seed, a refused `prior` none): the coordinator copies it into the next `prior` and recounts nothing from `test.md`
  (review 1: a hand count lost a red in cvm-wheel-c, and would count an environment round). `prior.rejections` carries
  the review rejections since the last analyst of the task: after a run stopped past rejection 1, the relaunch's first
  rejection is the second (analyst, or a stop after an analyst, or the coordinator in the light mode).
- **Waves** (owner 2026-11-01): at most three product chains at once, prepared (brief, use cases and matrix,
  "Mechanism", mockup, experiments) and answered by the owner before they start together; no question to the owner
  while a wave runs - a layer 3 question stops only its task; one digest per wave (results, what to check on the
  screen, questions with recommendations and the principle each may contradict, candidate decisions, tails) when every
  task is done or waits. A coordinator rule only: the workflow does not count chains.

## 0.4.16 - 2026-11-01

- **A mechanism is challenged before cells** (p-mechanism; owner 2026-11-01: "yes to the step 'challenge the
  mechanism'"; diagnosis mechanism-gap: four tasks of one window, about 75-85M above their price, no new role). The
  analyst's section "Mechanism" for a task with a new channel, protocol, timing or state, with a choice seen on the
  screen or resting on time as a question to the owner (an exception from layer 2); the programmer's status
  `mechanism` -> one analyst pass inside the run -> the programmer again, a second one to the coordinator; "mechanism
  or cells?" first for the analyst of a second red tester round, a second rejection or a second red train, with the
  right to replace the mechanism (`mechanismOrCells` in its answer); one line "Mechanism:" in the reviewer's report.
  The run records by whom the section "Mechanism" was written last (the pass or a later analyst that answered
  "mechanism"), and every later programmer, programmer-checker, tester and analyst prompt names that author; an answer "cells" keeps
  every section "Mechanism" (the matrix is added to the earlier sections), and the pass keeps the other sections. The
  rule is marked `role:mechanism` and reaches every role prompt.
- **The analyst before the first programmer can be the author of the mechanism** (review of p-mechanism). The
  analystFirst analyst says in its answer whether it wrote a section "Mechanism" (`mechanismSection`); when it did, the
  run records it as the section's author, so the pass after a later status `mechanism` names the section it replaces
  and every later round and analyst names that author. Before, the pass added a second section without naming the first.
- **A pass made in an earlier run is said in `start`** (review of p-mechanism). The limit of one pass is per run, so a
  relaunch with `start` begins a new count; the coordinator names a pass already made in `start`. The line is now in
  the rule `role:mechanism`, the coordinator skill and the role-chain skill (field `start`), not only in README.

## 0.4.15 - 2026-11-01

- **Only the train: no selection inside the task** (p-train-only; owner 2026-11-01, translated: "1. Only the train, plus a short
  tester round after a red train"). New project key `innerSelect` (default `true`: as before). With `false` the
  workflow runs no selection after a programmer round and the tester none of its own; both run only their new or
  changed guards and mutations, and the integration train is the first run of all guards. A red train fixed in the
  product gets a short tester round (the acceptance of the cells the fix touches, the tester's guards over them) before
  the second review; a fix of guards or docs only does not, and the light mode has no tester (its programmer-checker
  runs that acceptance). A short tester round still red after one fix round stops the task for the coordinator; the
  second red tester round of the task sends it to the analyst, whose round goes on in the same ride loop (the rides of
  a run are numbered once, at most four). The second red train still sends the task to the analyst,
  counting only `red` (the task's own finding). Measured (diagnosis train-only, 80 tasks): a selection found a real
  finding in 21 % of tasks while every task waited for it, a median of 32 min.
- **The attribution of a red train runs a guard only where it exists** (p-train-only). A red guard that is a file of
  the train's tree and is absent from the bare arc head (a new guard a passenger brought) is not run there and is not
  the arc's red; it runs on "arc + X" only for the passengers whose tree holds it, so the passenger who brought it gets
  `red`. Before, the bare arc head "accounted for 0 of N" (exit 69) and the queue halted as the environment (train
  20261101-132215552-80147). The guard names must be paths from the repository root (as `git cat-file -e <tree>:<name>`
  reads them); a name that is not such a file is run on every tree, as before.

## 0.4.14 - 2026-11-01

- **The tester selects only its own diff** (p-tester-select). With `guardSubsetCommand` the tester, after its own
  commits, runs `guards-all.sh --select <the programmer's HEAD of its round>`: its guards, the guards that import or
  name a fixture it changed, and `guardAlways`; no commit of the tester - no selection of its own. The workflow's
  selection from the task's `base` after every programmer round, the train and the light mode are unchanged
  (measured 2026-11-01: the tester's repeat of the whole selection took a median of 17.9 min of a task's path).
- **A docs-only merge after a train conflict skips the selection** (p-merge-docs). New project key `mergeOnlyFiles`
  (globs of docs files, default `[]`: off) and `scripts/merge-only.js`: a fix round after a train `conflict` that is
  one merge of the arc, with every conflicted or hand-edited file matching those globs, goes straight to the second
  review and the train. A file that also matches `guardFiles` is a guard, not docs, and keeps the selection
  (`merge-only.js --guards`, passed by the workflow; a tail of the review of p-merge-docs).
- **The train goes first in the worker budget and on the remote runner** (p-runner-share). A run with `--priority`
  never shares its workers with a full run without it: a selection that comes waits or takes what a fixed-worker train
  leaves, a running selection drops to one worker while its guards finish; the flag travels with a remote run
  (`guards-remote.js --priority`), so the runner's own run is first in the runner's queue and budget.

