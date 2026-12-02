# e2e-pipeline-agent

Custom agents that orchestrate several hub skills end to end, instead of applying one skill at a
time. Each agent lives in `agents/<agent-name>.md` (Claude Code subagent format: YAML frontmatter
+ system prompt).

## Agents

| Agent | What it does | Use when |
|---|---|---|
| [`requirements-to-tasks-pipeline`](agents/requirements-to-tasks-pipeline.md) | Sequential, gated pipeline: business docs / transcripts → requirements → architecture → specs → estimated tasks | Raw business input (BRD, SOW, deck, PDF, transcript) exists and a task backlog is needed |

## Skills

| Skill | What it does | Use when |
|---|---|---|
| [`tasks-to-implementation`](skills/tasks-to-implementation/SKILL.md) | Implements `docs/tasks/*.md` one task at a time: tests from acceptance criteria, minimal code, independent verification, review, evidence-backed closing, resumable `docs/implementation/PROGRESS.md` | A reviewed task backlog exists and the goal is verified, working code |

### requirements-to-tasks-pipeline

| Stage | Skill | Gate before next stage |
|---|---|---|
| 1. Requirements | `requirement-extraction-from-documents` (+ `requirement-extraction-from-threads` for transcripts, `ticket-to-brief` for thin asks) | All open questions answered |
| 2. Architecture | `architecture-from-requirements` | No blocking open questions / ADR conflicts |
| 3. Specs | `constitution-to-specs` (fed architecture + requirements) | Constraint/persona gaps resolved; specs reviewed |
| 4. Tasks | `spec-to-tasks` (once per spec) | — hands off to `issue-writer` or stage 5 |
| 5. Implementation (optional) | `tasks-to-implementation` (reads `docs/tasks/`) | Per-task gates: task not ready, spec conflict, task bigger than estimated, stuck, dependency drift |

Artifacts go to the target project (`docs/requirements/`, `docs/architecture/`, `adr/`,
`docs/specs/`, `docs/tasks/`) with a resumable `docs/pipeline/STATE.md`. Stage 5 adds
`docs/implementation/PROGRESS.md` (status and evidence per task).

`tasks-to-implementation` also works standalone on an existing `docs/tasks/` folder. It calls
skills from other stages when relevant (`stack-version-guardrails`, `eng-testing-strategy`,
`test-generation-with-independent-verification`, `code-review`, `eng-security-review`,
`playwright-mcp-verification`, ...), so make the hub's `coding/` and `testing/` skills available
alongside the pipeline's.

**Install:** copy or symlink `agents/*.md` into the target project's `.claude/agents/` (or
`~/.claude/agents/`), and make the hub's skills available (`.claude/skills/` or
`~/.claude/skills/`). **Run:** ask Claude to use `requirements-to-tasks-pipeline` on your input
files, or start a session with `claude --agent requirements-to-tasks-pipeline` — the latter lets
the agent ask the gate questions interactively; as a background subagent it stops at each gate and
returns the questions, then resumes from `STATE.md`.

**Limits:** audio/video recordings must be transcribed first — the agent cannot read them.
