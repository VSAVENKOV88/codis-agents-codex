---
name: brief
description: For the coordinator session; a role of the chain never runs it. Write or update a BRIEF.md for a codis-agents task - the owner's words verbatim, scope, the acceptance scenario in the real environment, the matrix or split, open questions. Use when the owner asks to prepare, write or update a brief, or before starting the role chain on a new task.
---

# Write a task brief

**Plugin root.** `${CLAUDE_PLUGIN_ROOT}` below is the root of this plugin. Claude Code sets it; where it is empty or not
expanded (Codex), the root is the folder two levels above this `SKILL.md` (the installed copy,
`$CODEX_HOME/plugins/cache/<marketplace>/codis-agents/<version>`). On Codex write that absolute path literally into every
command, with no variable: the rules of the coordinator's home match only the literal path.

A brief is the one document every role reads. It lives at `<sharedDir>/<task>/BRIEF.md` (`sharedDir` from
`.claude/codis-agents.json`; `node "${CLAUDE_PLUGIN_ROOT}/scripts/config.js" get sharedDir`). Only the coordinator
writes it.

## Current scope on Codex

Keep one BRIEF.md. Put the active contract first, before dated history and run links. Update it in
place when decisions change. Preserve verbatim owner decisions, old IDs, reports and machine-managed
run lines. Keep superseded decisions in a clearly marked history section or link existing reports.
Use Replaces to name the retired mechanism, its cases and the guarantees that still apply.

State which sources govern disagreements. Explicit current owner decisions govern within their scope.
Identify applicable principles, spec sections and approved exceptions. The brief maps those decisions
to cases. The selected analysis explains the mechanism. An unresolved conflict affecting acceptance
goes to the coordinator before coding. A later log entry alone cannot change a requirement.
For a small task combine these facts in a few lines. No additional file or heading is required.

## Template

```markdown
# <task> - <one line: what changes for the owner>
Owner <date>, verbatim: "<the owner's words>".

## Current scope
Outcome and smallest change: <existing flow, working analogue, reuse, exclusions>.
Diagnosis: <observed failure and control, or obstacle and planned check, if applicable>.
Authority: <current decisions, governing sections, Replaces, surviving guarantees>.
Analysis: <selected path and applicable sections when available, or preparation status>.
Review: <required cases and evidence, accepted limits, deferred work, open findings on return>.

## Where
Worktree <worktreeRoot>/<name>, branch <branch> from <base>. Sources to read: <files, docs, earlier reports>.

## Requirements
1. ...
## Coordinator case matrix
Scope: <axes, applicable combinations, number of distinct cases and subsystems, split decision>.
| ID | Starting state and actor | Action or boundary | Expected result and forbidden effects | Basis | Evidence, environment and responsible role |
| --- | --- | --- | --- | --- | --- |
| B1 | ... | ... | ... | ... | ... |

## Not in the task
- ... (neighbouring work the roles must refuse)

## Acceptance (a scenario in the real environment)
"<owner action> -> <observable result>", where it runs (browser, image, device) and what evidence the tester attaches.

## Open questions
- ❓ <question for the owner> (acceptance depends on it: yes/no)
```

## Coordinator pass on Codex

Before implementation, write the preliminary matrix yourself in BRIEF.md. For a feature, collect use cases
first and derive rows from their agreed main, alternative and error flows. Before use-case discovery list
the known risks and open questions only. For a defect include the observed reproduction and a working
control. A single-path task can use one inline row with the same facts. An existing matrix can be linked
by stable case IDs with a short summary of the expected outcomes and verification responsibilities.

For features require agreed flows before the matrix. Capture actors, triggers, preconditions, steps,
alternatives, errors and open questions. With useCasesFirst and analystFirst stop at use-cases-review,
review with the owner and resume preparation with useCases and analystFirst. Reuse current agreed
flows after checking for unresolved questions, including the standard snapshot for flows in BRIEF.md.
Resolve technical issues locally and send only outstanding product choices to the owner. A matrix
cannot replace the flows. For defects trace the cause to file:line and identify the missed guard,
without inventing flows. Keep existing tail analysis options.

Walk each applicable boundary in both directions. Check who produces the input, who consumes it and what
survives a failure. Consider missing or invalid input, repeated operations, concurrent actors, cancellation,
interruption and recovery, compatibility and cleanup. Pick only relevant cases. Explain excluded combinations
that could change acceptance. Cite an owner decision, specification, observation or code location for each
expectation. Record unknown outcomes as questions. Count distinct cases and subsystems before choosing a split.

Name the evidence and who can collect it in the required environment. When another role needs host access,
plan the handoff and tie the result to the tested revision. A missing result stays unverified. On a return,
update affected rows and their dependencies, keep stable IDs and link the finding to its evidence.
The analyst independently derives cases, reconciles them with the coordinator IDs and reports gaps or
contradictions before coding. Keep decisions in the brief and implementation details in the analysis.

For features trace every agreed step, alternative and error to the independent matrix and back.
Check each cell's use case, step, expected outcome, basis, verification and evidence owner.
After consultation reconcile findings under the coordinator Closure rules. For changed criteria,
sources or mechanisms trace each affected scenario step (or defect reproduction), update dependent
cases, exclusions and evidence, then recount all retained mandatory cases including shared integration
checks and affected subsystems. Apply the current split rule in rules/multi-agent.md and record the
count and decision in BRIEF.md before handoff. Return conflicts to the coordinator.

## Rules

- The owner's decisions go in verbatim, with the date, in the same turn they are given, before the next action.
  Roles never write them; a role's question arrives as "❓ coordinator: ..." in its report.
- Acceptance is a scenario, not a feature name. The reviewer checks the scenario, not the wording.
- Split before the first programmer if the matrix has more than ~30 cells, spans more than two subsystems, depends on
  an unanswered question, or lifts an "inactive while ..." restriction. For a defect, set the analyst first. The chain
  task carries exactly one of `analystFirst`, `analysis` (the path of an analysis of this task it reuses) or `noAnalysis`
  (a written reason; for a defect, why the diagnosis is skipped). The arc specification is not the task's analysis: it
  goes into `spec`.
- When acceptance expands, update the matrix in BRIEF.md before the next programmer handoff. Record the full count, affected subsystems, and the decision to continue or split. On a split, identify which task accepts each case and their shared integration check.
- Mark security work (accounts, login, connectors, OAuth, access passes, host rollout) so the chain adds the security
  reviewer (`security: true`).
- When several branches run in parallel, hand out ranges of any shared numbering (issue ids, version notes) in their
  briefs so they do not collide.
- Create the worktree with `${CLAUDE_PLUGIN_ROOT}/scripts/wt-setup.sh <name> <branch> [base]`: it clones ignored data
  instead of symlinking it.
