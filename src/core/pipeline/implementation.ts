import { TaskStats } from './taskStats.js';
import { getFlow } from './flows.js';
import type { ImplementationConfig, ImplementationGate, ImplementationState, ImplementationTask, ImplGateKind, ImplStatus, ImplStep, PipelineState } from './pipelineState.js';

/**
 * Stage 5 (optional), worked out from the task files and `state.implementation`: the order the tasks are implemented in, the
 * slices, what a scope covers, how far the work is, and what the model is told to do. Pure: nothing here reads or writes files.
 */

/** A task of the backlog as the implementation sees it. `task` is its id ("1.2"), or its title when it has none. */
export interface BacklogTask {
  spec: string;
  task: string;
  title: string;
  slice?: string;
  points?: number;
  criteria: { total: number; checked: number };
  /** The tasks it waits for, as `{ spec, task }`. */
  dependsOn: Array<{ spec: string; task: string }>;
}

export interface BacklogSlice {
  /** `<spec slug>#<slice>`: what a `slice` scope names. */
  target: string;
  spec: string;
  slice: string;
  tasks: string[];
}

const idKey = (s: string) => s.trim().toLowerCase().replace(/^t(?=\d)/, '');

/** Whether a recorded task is this backlog task ("T2.1" and "2.1" are the same; a record without a spec matches any). */
export const sameTask = (rec: { task: string; spec?: string }, t: { task: string; spec: string }): boolean => idKey(rec.task) === idKey(t.task) && (!rec.spec || rec.spec === t.spec);

/**
 * Every task, in an order that respects the dependencies: a task comes after the ones it waits for, and otherwise keeps the order
 * of the files (which follow the backlog). A cycle cannot be ordered; its tasks are left at the end in file order (the cross-spec
 * check already reports it).
 */
export function orderedTasks(stats: TaskStats): BacklogTask[] {
  const all: BacklogTask[] = stats.files.flatMap((f) =>
    f.tasks.map((t) => ({
      spec: f.slug,
      task: t.id ?? t.title,
      title: t.title,
      ...(t.slice ? { slice: t.slice } : {}),
      ...(t.points !== undefined ? { points: t.points } : {}),
      criteria: t.criteria ?? { total: 0, checked: 0 },
      dependsOn: t.resolvedDependsOn.map((d) => ({ spec: d.slug, task: d.id ?? d.title })),
    }))
  );
  const key = (t: { spec: string; task: string }) => `${t.spec}::${idKey(t.task)}`;
  const placed = new Set<string>();
  const out: BacklogTask[] = [];
  let progress = true;
  while (out.length < all.length && progress) {
    progress = false;
    for (const t of all) {
      if (placed.has(key(t))) continue;
      if (t.dependsOn.every((d) => placed.has(key(d)) || !all.some((x) => key(x) === key(d)))) {
        out.push(t);
        placed.add(key(t));
        progress = true;
        break; // start over, so the earliest ready task in file order always goes next
      }
    }
  }
  for (const t of all) if (!placed.has(key(t))) out.push(t);
  return out;
}

/** "Slice 1 — login corporativo ponta a ponta" reads as "Slice 1". */
export const shortSlice = (slice: string): string => slice.split(/\s+[—–-]\s+/)[0].trim() || slice;

/** The slices of the backlog, in the order of their first task. Tasks without a slice are their own group per spec. */
export function slicesOf(tasks: BacklogTask[]): BacklogSlice[] {
  const out: BacklogSlice[] = [];
  for (const t of tasks) {
    const slice = t.slice ?? '';
    const target = `${t.spec}#${slice}`;
    const found = out.find((s) => s.target === target);
    if (found) found.tasks.push(t.task);
    else out.push({ target, spec: t.spec, slice, tasks: [t.task] });
  }
  return out;
}

/** The tasks a configuration covers, in implementation order. */
export function tasksInScope(tasks: BacklogTask[], config: Pick<ImplementationConfig, 'scope' | 'target'>): BacklogTask[] {
  const target = config.target ?? '';
  switch (config.scope) {
    case 'backlog':
      return tasks;
    case 'spec':
      return tasks.filter((t) => t.spec === target);
    case 'task':
      return tasks.filter((t) => sameTask({ task: target.includes('::') ? target.split('::')[1] : target, ...(target.includes('::') ? { spec: target.split('::')[0] } : {}) }, t));
    case 'slice': {
      const at = target.indexOf('#');
      const spec = at >= 0 ? target.slice(0, at) : target;
      const slice = at >= 0 ? target.slice(at + 1) : '';
      return tasks.filter((t) => t.spec === spec && (t.slice ?? '') === slice);
    }
  }
}

/** The record of a backlog task, if the implementation has one. */
export const recordOf = (impl: ImplementationState | undefined, t: BacklogTask): ImplementationTask | undefined => impl?.tasks.find((r) => sameTask(r, t));

/** Where stage 5 stands, in the few numbers the app shows. */
export interface ImplementationSummary {
  status: ImplStatus;
  /** What waits for the user: gate 4 (the configuration), or a decision at one of the skill's gates. */
  waiting: 'configure' | 'gate' | null;
  config?: ImplementationConfig;
  scope: { tasks: number; points: number };
  done: { tasks: number; points: number };
  blocked: number;
  /** Criteria of done tasks still unticked in their task file (the skill ticks only criteria with evidence). */
  criteriaWithoutEvidence: number;
  openGate?: { id: string; gate: ImplGateKind; task: string };
  /** The task being worked on, or the one it stopped at. */
  current?: { task: string; spec?: string; step?: ImplStep; status: ImplementationTask['status'] };
}

export function implementationSummary(state: PipelineState, stats: TaskStats): ImplementationSummary | undefined {
  const impl = state.implementation;
  if (!impl) return undefined;
  const ordered = orderedTasks(stats);
  const scope = impl.config ? tasksInScope(ordered, impl.config) : ordered;
  let doneTasks = 0;
  let donePoints = 0;
  let unticked = 0;
  for (const t of scope) {
    if (recordOf(impl, t)?.status !== 'done') continue;
    doneTasks++;
    donePoints += t.points ?? 0;
    unticked += Math.max(0, t.criteria.total - t.criteria.checked);
  }
  const gate: ImplementationGate | undefined = impl.gates.find((g) => g.status === 'open');
  const current = [...impl.tasks].reverse().find((t) => t.status === 'in_progress' || t.status === 'blocked');
  return {
    status: impl.status,
    waiting: gate ? 'gate' : impl.status === 'configuring' ? 'configure' : null,
    ...(impl.config ? { config: impl.config } : {}),
    scope: { tasks: scope.length, points: scope.reduce((n, t) => n + (t.points ?? 0), 0) },
    done: { tasks: doneTasks, points: donePoints },
    blocked: impl.tasks.filter((t) => t.status === 'blocked').length,
    criteriaWithoutEvidence: unticked,
    ...(gate ? { openGate: { id: gate.id, gate: gate.gate, task: gate.task } } : {}),
    ...(current ? { current: { task: current.task, ...(current.spec ? { spec: current.spec } : {}), ...(current.step ? { step: current.step } : {}), status: current.status } } : {}),
  };
}

// ------------------------------------------------------------------------------------ prompts

const scopeText = (c: ImplementationConfig): string => {
  switch (c.scope) {
    case 'backlog':
      return 'the whole backlog, in dependency order';
    case 'spec':
      return `every task of the spec "${c.target}"`;
    case 'task':
      return `only the task "${c.target}"`;
    case 'slice': {
      const [spec, slice] = (c.target ?? '').split('#');
      return `the slice "${slice || '(no slice)'}" of the spec "${spec}"`;
    }
  }
};

/** The configuration the user chose at gate 4, as the model is told it. */
export function configText(c: ImplementationConfig): string {
  const cmd = (k: keyof ImplementationConfig['commands']) => (c.commands[k] ? `\`${c.commands[k]}\`` : 'not found in the project (ask the user before running anything in its place; never invent one)');
  return [
    `- Scope: ${scopeText(c)}.`,
    `- Commits: ${c.commits ? 'yes, one commit per finished task, with a message naming the task title and its slice' : 'no. Never commit; leave the changes on disk for the user to review'}.`,
    `- Branch: ${c.branching === 'per_slice' ? 'a new branch for each slice' : 'the branch the project is on'}.`,
    `- Commands: test ${cmd('test')}; lint ${cmd('lint')}; typecheck ${cmd('typecheck')}; build ${cmd('build')}.`,
  ].join('\n');
}

/** How the model records stage 5 with `pipeline_state`, so the app can show it. */
export const IMPLEMENTATION_RECORDING = [
  'Record the work with `pipeline_state` (action "update") as you go, so the app shows it. It refuses what breaks the skill\'s rules.',
  '- `set_impl_task` every time a task moves: `task` (its id, as in the task file), `spec` (the task file slug), `title`, `status` (in_progress | done | blocked, with a `reason` when blocked), `step` (pick | plan | tests | implement | verify | review | close), and as they become known: `plan` (the 3-7 lines: file -> criterion), `checks` ([{ key: task_tests | suite | lint | typecheck | build | independent, status: pass | fail | skipped, detail }]), `evidence` ([{ criterion, proof }], one per acceptance criterion: the test or check that proves it), `reviews` ([{ skill, result }]), `flags`, and `commit` (only if the user opted in). A task is `done` only with evidence and no failing check.',
  '- `raise_impl_gate` when one of the skill\'s gates (A task not ready, B spec conflict, C bigger than estimated, D stuck, E dependency drift) stops you: `id`, `gate`, `task`, `spec`, `prompt` (what happened), `detail` (what was and was not done), and `options` ([{ id, label, detail, recommended, route }], at least two; `route` is `tasks` to split or fix the task in stage 4, `specs` to revise the spec in stage 3, `stop` to stop here, `continue` to go on). Then stop and end your turn: the user decides in the app. Never decide a gate yourself.',
  '- `add_impl_note` at the end of a slice (did its demo work end to end?) and of a spec (does every criterion trace to evidence?).',
  '- `set_implementation` with `status: "done"` when the scope is finished.',
  'Keep docs/implementation/PROGRESS.md as the skill describes, too. Do not edit specs, constraints or task text to unblock code.',
].join('\n');

/** What the model is told when the user starts (or restarts) stage 5 from the app. */
export function implementationStartPrompt(state: PipelineState, stats: TaskStats): string {
  const impl = state.implementation;
  const flow = getFlow(state.flow);
  const config = impl?.config;
  const ordered = orderedTasks(stats);
  const done = ordered.filter((t) => recordOf(impl, t)?.status === 'done').map((t) => `${t.task} (${t.spec})`);
  return [
    `Run stage 5 of the pipeline (implementation, optional) with the \`${flow.implementation.skill}\` skill, from the task files in docs/tasks/.`,
    'The user configured it in the app (gate 4); it is recorded in docs/pipeline/state.json under `implementation.config`. Do not ask for scope, commits, branching or commands again:',
    config ? configText(config) : '- (no configuration recorded: ask the user)',
    'The app already checked the preconditions (stage 4 done and not stale, cross-spec check, a clean working tree, a valid task order). Check them again only if something changed.',
    done.length > 0 ? `Already done, with evidence (do not redo): ${done.join(', ')}.` : '',
    IMPLEMENTATION_RECORDING,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** What the model is told after the user decided an implementation gate and the work goes on (route `continue`). */
export function implementationDecisionPrompt(state: PipelineState, stats: TaskStats, gate: ImplementationGate): string {
  const option = gate.options.find((o) => o.id === gate.answer);
  const decision = option ? `${option.label}${option.detail ? ` (${option.detail})` : ''}` : gate.answer ?? '';
  return [
    `The user decided gate ${gate.gate} (${gate.id}) at task ${gate.task}: "${decision}"${gate.by ? `, by ${gate.by}` : ''}. It is recorded in the state; act on it.`,
    implementationStartPrompt(state, stats),
  ].join('\n\n');
}
