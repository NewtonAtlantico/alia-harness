/**
 * What the stage 5 screens show, worked out from the pipeline view alone: which screen goes with where it stands, the choices of
 * gate 4 (scope, commands), and the run view (the tasks by spec with their status, the task being worked on and its steps, the
 * gate it stopped at). No React, no DOM; tested against states made by core.
 */
import type { BacklogTask, ImplementationConfigInput, ImplementationGate, ImplementationPreflight, ImplementationSummary, ImplementationTask, ImplStep, PipelineView } from '../../../shared/ipc';
import { t } from '../i18n/pt-BR';

type Impl = NonNullable<NonNullable<PipelineView['state']>['implementation']>;

export const STEPS: ImplStep[] = ['pick', 'plan', 'tests', 'implement', 'verify', 'review', 'close'];
export const COMMANDS = ['test', 'lint', 'typecheck', 'build'] as const;
export type CommandKey = (typeof COMMANDS)[number];

const idKey = (s: string) => s.trim().toLowerCase().replace(/^t(?=\d)/, '');
/** A recorded task is this backlog task ("T2.1" and "2.1" are the same; a record without a spec matches any). */
export const sameTask = (rec: { task: string; spec?: string }, task: BacklogTask): boolean => idKey(rec.task) === idKey(task.task) && (!rec.spec || rec.spec === task.spec);
export const recordOf = (impl: Impl | undefined, task: BacklogTask): ImplementationTask | undefined => impl?.tasks.find((r) => sameTask(r, task));
/** "01-login-sso" reads as "login-sso". */
export const specName = (slug: string): string => slug.replace(/^\d+-/, '');
/** "Slice 1 — login corporativo ponta a ponta" reads as "Slice 1". */
export const shortSlice = (slice: string): string => slice.split(/\s+[—–-]\s+/)[0].trim() || slice;

const openGate = (impl?: Impl): ImplementationGate | undefined => impl?.gates.find((g) => g.status === 'open');

/** Which stage 5 screen goes with where the pipeline stands: gate 4 (`setup`), the run (`run`), or none (the final report shows). */
export function implScreenFor(view: PipelineView): 'setup' | 'run' | null {
  const impl = view.state?.implementation;
  if (!impl || view.status.next.kind !== 'complete') return null;
  if (openGate(impl) || impl.status === 'running') return 'run';
  if (impl.status === 'configuring') return 'setup';
  return null;
}

// ------------------------------------------------------------------------------------ gate 4

export interface ScopeOption {
  target: string;
  label: string;
}

export interface ScopeChoices {
  /** The tasks not done yet, in implementation order. */
  pending: BacklogTask[];
  /** The next task: the first not done whose dependencies are done. */
  next?: BacklogTask;
  slice?: { target: string; hint: string };
  tasks: ScopeOption[];
  specs: Array<ScopeOption & { hint: string }>;
  backlog: { hint: string };
}

/** What gate 4 offers for the scope: the next slice (the default), one task, one spec, or the whole backlog. Only tasks not done yet count. */
export function scopeChoices(view: PipelineView): ScopeChoices {
  const impl = view.state?.implementation;
  const all = view.backlog?.tasks ?? [];
  const done = (task: BacklogTask) => recordOf(impl, task)?.status === 'done';
  const pending = all.filter((task) => !done(task));
  const next = pending.find((task) => task.dependsOn.every((d) => all.filter((x) => sameTask(d, x)).every(done))) ?? pending[0];
  // A task id may repeat across specs: then it is named with its spec.
  const unique = (task: BacklogTask) => all.filter((x) => idKey(x.task) === idKey(task.task)).length === 1;
  const taskTarget = (task: BacklogTask) => (unique(task) ? task.task : `${task.spec}::${task.task}`);
  const points = (list: BacklogTask[]) => list.reduce((n, x) => n + (x.points ?? 0), 0);

  const slice = next && view.backlog?.slices.find((s) => s.spec === next.spec && s.tasks.includes(next.task));
  const sliceTasks = slice ? pending.filter((x) => x.spec === slice.spec && (x.slice ?? '') === slice.slice) : [];
  const specs = [...new Set(pending.map((x) => x.spec))];
  return {
    pending,
    ...(next ? { next } : {}),
    ...(slice && sliceTasks.length > 0 ? { slice: { target: slice.target, hint: t.run.impl.sliceHint(specName(slice.spec), slice.slice ? shortSlice(slice.slice) : '—', t.run.impl.tasksList(sliceTasks.map((x) => x.task))) } } : {}),
    tasks: pending.map((x) => ({ target: taskTarget(x), label: `${x.task} · ${x.title}` })),
    specs: specs.map((spec) => {
      const list = pending.filter((x) => x.spec === spec);
      return { target: spec, label: specName(spec), hint: t.run.impl.specHint(specName(spec), list.length, points(list)) };
    }),
    backlog: { hint: t.run.impl.backlogHint(pending.length, points(pending)) },
  };
}

/** The commands gate 4 starts with: what the user chose before, otherwise what was found in the project. */
export function initialCommands(preflight: ImplementationPreflight | undefined, previous?: ImplementationConfigInput['commands']): Record<CommandKey, string> {
  const out = {} as Record<CommandKey, string>;
  for (const k of COMMANDS) out[k] = previous?.[k] ?? preflight?.detected.commands[k] ?? '';
  return out;
}

/** The commands as they are sent: only the ones with something typed in. */
export function commandsToSend(commands: Record<CommandKey, string>): ImplementationConfigInput['commands'] {
  const out: ImplementationConfigInput['commands'] = {};
  for (const k of COMMANDS) if (commands[k].trim()) out[k] = commands[k].trim();
  return out;
}

/** Whether "Iniciar implementação" can be pressed: nothing failed, there is something to implement, and the scope names it. */
export function canStart(preflight: ImplementationPreflight | undefined, choices: ScopeChoices, config: Pick<ImplementationConfigInput, 'scope' | 'target'>): boolean {
  if (!preflight?.ready || choices.pending.length === 0) return false;
  return config.scope === 'backlog' || !!config.target;
}

// ------------------------------------------------------------------------------------ the run

export type RowStatus = 'done' | 'in_progress' | 'blocked' | 'gate' | 'waiting' | 'todo' | 'out';

export interface TaskRow {
  task: BacklogTask;
  record?: ImplementationTask;
  status: RowStatus;
  /** Acceptance criteria of a done task still unticked (without evidence). */
  missing: number;
  /** The task it waits for, when one of its dependencies stopped. */
  waitingFor?: string;
  gate?: string;
}

export type StepState = 'done' | 'active' | 'stopped' | 'waiting';

export interface RunData {
  summary?: ImplementationSummary;
  config?: Impl['config'];
  groups: Array<{ spec: string; label: string; rows: TaskRow[] }>;
  /** The tasks closed in this scope, the most recent first. */
  closed: TaskRow[];
  current?: { row: TaskRow; steps: Array<{ key: ImplStep; state: StepState }> };
  gate?: ImplementationGate;
  notes: string[];
  inScope: (task: BacklogTask) => boolean;
}

/** The steps of a task, from the step it is at and whether it stopped there. */
export function stepsOf(record: ImplementationTask | undefined, stopped: boolean): Array<{ key: ImplStep; state: StepState }> {
  if (record?.status === 'done') return STEPS.map((key) => ({ key, state: 'done' }));
  const at = record?.step ? STEPS.indexOf(record.step) : -1;
  return STEPS.map((key, i) => ({ key, state: i < at ? 'done' : i === at ? (stopped ? 'stopped' : 'active') : 'waiting' }));
}

function inScopeOf(config: Impl['config'] | undefined): (task: BacklogTask) => boolean {
  if (!config || config.scope === 'backlog') return () => true;
  const target = config.target ?? '';
  if (config.scope === 'spec') return (task) => task.spec === target;
  if (config.scope === 'task') {
    const [spec, id] = target.includes('::') ? target.split('::') : [undefined, target];
    return (task) => sameTask({ task: id, ...(spec ? { spec } : {}) }, task);
  }
  const at = target.indexOf('#');
  const spec = at >= 0 ? target.slice(0, at) : target;
  const slice = at >= 0 ? target.slice(at + 1) : '';
  return (task) => task.spec === spec && (task.slice ?? '') === slice;
}

export function implementationRun(view: PipelineView): RunData | null {
  const impl = view.state?.implementation;
  if (!impl) return null;
  const all = view.backlog?.tasks ?? [];
  const gate = openGate(impl);
  const inScope = inScopeOf(impl.config);
  const stoppedAt = new Set<string>();
  const rows: TaskRow[] = all.map((task) => {
    const record = recordOf(impl, task);
    const myGate = gate && sameTask({ task: gate.task, ...(gate.spec ? { spec: gate.spec } : {}) }, task) ? gate : undefined;
    let status: RowStatus;
    if (record?.status === 'done') status = 'done';
    else if (myGate) status = 'gate';
    else if (record?.status === 'blocked') status = 'blocked';
    else if (record?.status === 'in_progress') status = 'in_progress';
    else status = inScope(task) ? 'todo' : 'out';
    if (status === 'gate' || status === 'blocked') stoppedAt.add(`${task.spec}::${idKey(task.task)}`);
    return { task, ...(record ? { record } : {}), status, missing: status === 'done' ? Math.max(0, task.criteria.total - task.criteria.checked) : 0, ...(myGate ? { gate: myGate.gate } : {}) };
  });
  // A task waiting on one that stopped waits too, and says for which.
  for (const row of rows) {
    if (row.status !== 'todo') continue;
    const dep = row.task.dependsOn.find((d) => stoppedAt.has(`${d.spec}::${idKey(d.task)}`));
    if (dep) {
      row.status = 'waiting';
      row.waitingFor = dep.task;
    }
  }
  const specs = [...new Set(all.map((x) => x.spec))];
  const groups = specs.map((spec) => ({ spec, label: specName(spec), rows: rows.filter((r) => r.task.spec === spec) }));
  const closed = rows.filter((r) => r.status === 'done' && inScope(r.task)).sort((a, b) => (b.record?.updatedAt ?? '').localeCompare(a.record?.updatedAt ?? ''));
  const currentRow = rows.find((r) => r.status === 'gate') ?? rows.find((r) => r.status === 'blocked') ?? rows.find((r) => r.status === 'in_progress');
  return {
    ...(view.status.implementation ? { summary: view.status.implementation } : {}),
    ...(impl.config ? { config: impl.config } : {}),
    groups,
    closed,
    ...(currentRow ? { current: { row: currentRow, steps: stepsOf(currentRow.record, currentRow.status === 'gate' || currentRow.status === 'blocked') } } : {}),
    ...(gate ? { gate } : {}),
    notes: impl.notes,
    inScope,
  };
}

/** A row's status as a short line in the task list. */
export function rowStatusText(row: TaskRow): string {
  const s = t.run.impl.taskStatus;
  switch (row.status) {
    case 'done':
      return row.missing > 0 ? s.doneMissing(row.missing) : s.done;
    case 'gate':
      return s.blockedGate(row.gate ?? '');
    case 'blocked':
      return row.record?.blockedReason ? `${s.blocked} · ${row.record.blockedReason}` : s.blocked;
    case 'in_progress':
      return row.record?.step ? `${s.in_progress} · ${t.run.impl.steps[row.record.step]}` : s.in_progress;
    case 'waiting':
      return s.waitingFor(row.waitingFor ?? '');
    case 'out':
      return s.outOfScope;
    default:
      return s.todo;
  }
}

/** "todo o backlog", "uma fatia (login-sso · Slice 1)"… for the run's summary line. */
export function scopeText(config: Impl['config']): string {
  if (!config) return '';
  const words = t.run.impl.scopeWords[config.scope] ?? config.scope;
  if (config.scope === 'backlog' || !config.target) return words;
  if (config.scope === 'slice') {
    const [spec, slice] = config.target.split('#');
    return `${words} (${specName(spec)} · ${slice ? shortSlice(slice) : '—'})`;
  }
  if (config.scope === 'spec') return `${words} (${specName(config.target)})`;
  return `${words} (${config.target.includes('::') ? config.target.split('::')[1] : config.target})`;
}

/** A task's id to show beside its title, or nothing when it has no id of its own (the title stands in for it). */
export const taskId = (task: BacklogTask): string | undefined => (task.task !== task.title ? task.task : undefined);
