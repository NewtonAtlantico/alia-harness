---
name: tasks-to-implementation
description: Implements the tasks in docs/tasks/<story-slug>-tasks.md one at a time, in dependency order — tests derived from each task's acceptance criteria, minimal code within the spec's scope and the architecture's constraints, independent verification, review, and evidence-backed closing of each criterion. Use after spec-to-tasks has produced a reviewed task backlog and the goal is working, verified code; not for publishing tasks as issues (issue-writer), decomposing a spec (spec-to-tasks), or an ad-hoc change with no spec/task behind it.
---

# Tasks to Implementation

Turns the task backlog written by `/spec-to-tasks` into working, verified code. The tasks are
already atomic (≤ 8 points, one outcome, checkable acceptance criteria), so the unit of work here
is **one task**: implement it, prove each acceptance criterion, record the evidence, move to the
next. This skill sits after `/spec-to-tasks` and in parallel with `/issue-writer` — issues are
for humans/agents who pick tasks up elsewhere; this skill is for implementing them from disk.

## When to invoke

- `docs/tasks/*.md` exists (output of `/spec-to-tasks`) and the specs behind it passed review
- The user asks to "implement the tasks", "start the backlog", "do task 1.2", or finish a slice
- Resuming a partly implemented backlog (`docs/implementation/PROGRESS.md` exists)
- **Not** when tasks are missing or unreviewed → `/spec-to-tasks` / `/spec-driven-development`
- **Not** to publish tasks as GitHub/GitLab issues → `/issue-writer`
- **Not** for a change with no task, spec or brief behind it — there is nothing to verify against

## Inputs

| Input | Default location | Use |
|---|---|---|
| Task files | `docs/tasks/<story-slug>-tasks.md` | The work: description, points, dependencies, acceptance criteria, out-of-scope |
| Spec per task file | `docs/specs/<story-slug>-spec.md` | Source of truth when a task is ambiguous; slice demo outcome |
| Constraints | `docs/specs/constraints.md` | Non-negotiables every task must respect |
| Architecture + ADRs | `docs/architecture/architecture.md`, `adr/` | Style, boundaries, stack, decisions not to relitigate |
| Backlog order | `docs/specs/INDEX.md` | Cross-spec dependency order |
| Progress file | `docs/implementation/PROGRESS.md` | Created by this skill; resumable state |

If the project uses other paths, follow them and record them in `PROGRESS.md`. Never edit the
spec, constraints or architecture to make a task easier — see *Gates*.

## Process

### 0. Intake (once per run)

1. Read `docs/pipeline/STATE.md` if present; stop if stage 4 is not `done` or is `stale`.
2. Ask (or take from the request) three things and record them in `PROGRESS.md`:
   - **Scope:** one task, one slice, one spec, or the whole backlog (default: one slice)
   - **Commits:** whether to commit after each task (default: **no** — never commit unasked)
   - **Branching:** work on the current branch or one branch per slice
3. Detect the stack and commands from the repo, not from memory: package manifest/lockfile for
   pinned versions, and the real test / lint / typecheck / build commands. If a command can't be
   found, ask — don't guess one.
4. Confirm the working tree is clean enough to attribute changes to a task (`git status`).
5. Parse every task file into an ordered list. Order = `INDEX.md` story dependencies, then each
   task's `Depends on`. A cycle or a dependency on a missing task is a gate (below), not something
   to reorder around.

### 1. Pick and check the next task

Take the first task whose status is `todo` and whose dependencies are all `done`. Preflight:

| Check | If it fails |
|---|---|
| Has description, ≥ 1 checkable acceptance criterion, out-of-scope (own or spec's) | Gate A — route to `/spec-to-tasks` |
| Points are 1, 2, 3, 5 or 8 | Gate A — route to `/spec-to-tasks` |
| All `Depends on` tasks are `done` **and** their evidence exists | Pick another task or stop; never stub a missing dependency |
| Acceptance criteria don't contradict the spec or `constraints.md` | Gate B — ask the user |

### 2. Load context and plan

1. Read the task's spec section, `constraints.md`, and the architecture parts the task touches.
2. Study 2–3 existing files that do something similar (`/codebase-discovery` for a large or
   unfamiliar repo). Match their structure, naming, error handling and test style.
3. Run `/stack-version-guardrails`: check every API/library you intend to use against the
   **pinned** versions, not training memory.
4. Write a 3–7 line plan in `PROGRESS.md` under the task: files to create/change, test files,
   and which acceptance criterion each change serves. If the plan clearly exceeds the task's
   points (many more files than the estimate implies, a new subsystem, a cross-layer redesign),
   stop — Gate C.
5. Route to design guardrails only when the task touches them: `/ca-guide` (boundaries, use
   cases), `/ddd-guide` (aggregates, repositories), `/eng-guide` (errors, API, performance,
   security, LGPD), `/ai-guide` (LLM integration). Do not load a family the task doesn't need.

### 3. Tests from the acceptance criteria

1. Derive test cases from the **acceptance criteria and spec**, one stated intent per test,
   *before* writing the implementation. Tests derived from your own code only mirror it.
2. Choose the level with `/eng-testing-strategy` (`/ca-testing-strategy` for Clean Architecture
   projects); use `/eng-contract-testing` when the task changes an API or event contract.
3. Run them and confirm they **fail for the right reason**. A test that passes before the
   implementation exists is wrong or redundant.

### 4. Implement

1. Smallest change that satisfies the task's acceptance criteria — nothing from the task's or
   spec's *Out of scope*, no drive-by refactors, no speculative abstractions.
2. Respect `constraints.md` and ADRs as written. If one blocks the task, that is Gate B.
3. Handle errors, input validation and logging per `/eng-error-handling` and the repo's own
   conventions. No TODOs standing in for acceptance criteria; no secrets, no hardcoded
   environment values.
4. Keep the diff reviewable. If it balloons well past the plan, stop and re-plan (Gate C).

### 5. Verify

1. Run, in this order, and read the real output: the task's tests → the whole affected test
   suite → lint → typecheck → build. Do not claim a pass you did not observe.
2. Run `/test-generation-with-independent-verification` on the tests written in step 3: a
   separate pass checks each test's intent against the **spec/AC**, not against the new code, and
   flags tests that would still pass if the behavior were subtly wrong. Fix flagged tests or
   record the flag for a human decision — never delete them silently.
3. For user-facing behavior, exercise it in the running app: `/playwright-mcp-verification` for
   an interactive check, `/playwright-e2e-testing` when the task asks for durable e2e coverage.
4. Map evidence to criteria: for **each** acceptance criterion, record which test or manual check
   proves it. A criterion without evidence stays unchecked.

### 6. Review

1. Review your own diff with `/code-review` against the task, spec scope and constraints.
2. Add `/eng-security-review` when the task touches auth, input handling, secrets or PII (plus
   `/eng-lgpd` for personal data), `/eng-performance-review` for queries/hot paths, and
   `/eng-db-migration` when it adds or changes a migration.
3. Fix findings that are real; list the ones deliberately not fixed with a reason.

### 7. Close the task

1. Tick the task's acceptance-criteria checkboxes in `docs/tasks/<story-slug>-tasks.md` **only**
   for criteria with recorded evidence. Do not edit the task's description, points or criteria
   text.
2. Update `docs/implementation/PROGRESS.md`: status `done` (or `blocked` with the reason), files
   changed, tests added, evidence per criterion, flags raised, deviations from the plan.
3. Commit only if the user opted in at intake; one commit per task, message referencing the task
   title and slice.

### 8. Slice and backlog boundaries

- **End of slice:** check the slice's demoable outcome from the spec actually works end to end,
  not just that its tasks are ticked. Report any gap as a new open question, not a silent patch.
- **End of spec:** every acceptance criterion in the spec traces to a ticked task criterion with
  evidence; list any that don't.
- Continue to the next task only within the agreed scope; otherwise stop and report.

## Gates

Stop and ask rather than improvise when:

| Gate | Trigger | Do |
|---|---|---|
| A. Task not ready | Missing/vague acceptance criteria, off-scale points, unreviewed spec | Route to `/spec-to-tasks`; mark task `blocked` |
| B. Spec conflict | Criteria contradict the spec, a constraint or an ADR; spec is silent on behavior the code must pick | Write the question in `PROGRESS.md` → *Open questions*, ask the user; do not edit upstream docs yourself |
| C. Task bigger than estimated | Plan or diff far exceeds the points; needs a new subsystem | Stop; recommend a split via `/spec-to-tasks`; keep any finished work uncommitted unless the user says otherwise |
| D. Stuck | Same failure after 3 distinct fix attempts, or a flaky/environmental failure | Stop; report what was tried, the output, and your hypothesis |
| E. Dependency drift | A `done` dependency's evidence no longer holds (its tests fail) | Stop; fix or reopen that task first |

When running non-interactively (background subagent), a gate means: write the question into
`PROGRESS.md`, set the task `blocked`, and return the questions as the final message.

## PROGRESS.md template

```markdown
# Implementation progress
**Last updated:** <date>   **Scope:** <task | slice | spec | backlog>   **Commits:** <yes/no>
**Commands:** test `<cmd>` · lint `<cmd>` · typecheck `<cmd>` · build `<cmd>`

## Tasks
| Task | Spec | Points | Status (todo / in-progress / done / blocked) | Evidence | Commit |
|---|---|---|---|---|---|

## Per-task log
### <task title>
- Plan: <files, tests, AC mapping>
- Evidence: AC1 → <test/check>; AC2 → <test/check>
- Flags / deviations: <independent-verification flags, findings not fixed, plan changes>

## Open questions
| Question | Task | Raised | Answer (by/date) |
```

## Implementation checklist

- [ ] Task passed preflight (ready, dependencies `done`, no spec conflict)
- [ ] Context loaded: spec, constraints, architecture/ADRs, similar existing code, pinned versions
- [ ] Tests written from the acceptance criteria and seen failing before the implementation
- [ ] Change limited to the task; spec/task out-of-scope respected
- [ ] Task tests, affected suite, lint, typecheck and build all run, with real output read
- [ ] Independent verification pass run on the tests; flags resolved or recorded
- [ ] Review (and security/performance/migration review where applicable) done
- [ ] Every ticked criterion has recorded evidence; unproven ones stay unticked
- [ ] `PROGRESS.md` updated; commit made only if the user opted in

## Common mistakes

- Writing the implementation first and generating tests from it, so tests restate the code
- Ticking acceptance criteria because the code "looks done" instead of from observed evidence
- Quietly editing the spec, task criteria or a constraint to fit what got built
- Stubbing or mocking a missing dependency task instead of stopping or reordering
- Scope creep: refactors, extra features or "while I'm here" fixes outside the task
- Pushing past a task that is really two or three tasks instead of raising Gate C
- Trusting remembered framework APIs instead of the pinned versions
- Reporting a green build without having run lint, typecheck and the wider suite
- Committing, pushing or opening PRs without the user having opted in
