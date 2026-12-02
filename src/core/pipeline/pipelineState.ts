import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { TaskStats, summarizeTasks } from './taskStats.js';
import { EMBRAPII_FLOW, PipelineFlow, findFlow, getFlow } from './flows.js';
import type { QuestionKind, QuestionOption } from '../tools/askUser.js';

/**
 * The state of the requirements-to-tasks pipeline, kept as data.
 *
 * `docs/pipeline/state.json` is the source of truth; `docs/pipeline/STATE.md` is rendered from it,
 * the same way every time, so a UI can read the state without parsing prose a model wrote freely.
 * The pipeline skill's rules are enforced here: a stage cannot start until the previous one is done
 * and its gate has passed, and a gate cannot pass while it has open questions.
 */

export const STATE_VERSION = 1;
export const STATE_FILE = 'docs/pipeline/state.json';
export const STATE_MD_FILE = 'docs/pipeline/STATE.md';

export type StageNumber = 1 | 2 | 3 | 4;
export type GateId = 'G1' | 'G2' | 'G3';
export type StageStatus = 'pending' | 'running' | 'done' | 'blocked' | 'stale';
export type GateStatus = 'pending' | 'open' | 'passed';
export type QuestionStatus = 'open' | 'answered' | 'deferred';
export type QuestionCategory = 'open_question' | 'contradiction' | 'low_confidence' | 'blocker';
export type InputKind = 'document' | 'transcript' | 'brief' | 'recording' | 'other';
export type SpecReviewStatus = 'draft' | 'in_review' | 'reviewed';

/**
 * The four stages of the default flow, their skills and default artifacts, and the gate that follows each (stage 4 has none).
 * What a project runs is the stages of its own flow (`flowStages`); this is the default flow's list.
 */
export const STAGES: ReadonlyArray<{ stage: StageNumber; key: string; skill: string; artifact: string; gate?: GateId }> = EMBRAPII_FLOW.stages.map((s) => ({
  stage: s.stage,
  key: s.key,
  skill: s.skill,
  artifact: s.artifact,
  ...(s.gate ? { gate: s.gate } : {}),
}));

/** The stages a flow runs, in the shape the state keeps them. */
const flowStages = (flow: PipelineFlow): PipelineStage[] =>
  flow.stages.map((s) => ({ stage: s.stage, skill: s.skill, status: 'pending', artifact: s.artifact, ...(s.gate ? { gate: s.gate } : {}) }));
const GATES: GateId[] = ['G1', 'G2', 'G3'];
const gateStage = (g: GateId): StageNumber => (GATES.indexOf(g) + 1) as StageNumber;

export interface PipelineInput {
  name: string;
  version?: string;
  kind: InputKind;
  /** The skill that reads it (e.g. `requirement-extraction-from-documents`). */
  handledBy?: string;
  notes?: string;
  /** Where the file is, and what it contained when it was inventoried (to notice later changes). */
  path?: string;
  hash?: string;
  size?: number;
}

export interface GateQuestion {
  id: string;
  prompt: string;
  kind: QuestionKind;
  category: QuestionCategory;
  options?: QuestionOption[];
  /** Where the question comes from ("BRD_v2.pdf · p. 14"). */
  source?: string;
  confidence?: 'low' | 'medium' | 'high';
  status: QuestionStatus;
  answer?: string;
  answerLabel?: string;
  /** Who answered or deferred it, and when. */
  by?: string;
  date?: string;
  /** Who owns the assumption, when deferred. */
  owner?: string;
}

export interface Gate {
  id: GateId;
  status: GateStatus;
  questions: GateQuestion[];
}

export interface PipelineStage {
  stage: StageNumber;
  skill: string;
  status: StageStatus;
  artifact: string;
  gate?: GateId;
  completedAt?: string;
  blockedReason?: string;
  staleReason?: string;
}

export interface Decision {
  question: string;
  answer: string;
  by?: string;
  date?: string;
  stage?: StageNumber;
  adr?: string;
}

export interface Assumption {
  text: string;
  owner: string;
  stage?: StageNumber;
  /** The gate question this assumption came from, if any. */
  questionId?: string;
}

export interface AdrRef {
  id: string;
  title: string;
  status: string;
  path?: string;
}

export interface SpecReview {
  spec: string;
  status: SpecReviewStatus;
  by?: string;
  date?: string;
}

export type ArchitectureRecommendation = 'approve' | 'approve_with_notes' | 'request_changes';
export type AdrAlignmentStatus = 'aligned' | 'misaligned';

export interface ArchitectureContext {
  name: string;
  /** What the context is responsible for, in a few words. */
  role?: string;
}

/** The architecture proposal in a few fields (what the gate 2 screen shows), recorded by the model. */
export interface ArchitectureSummary {
  style: string;
  /** What drove the choice of style. */
  driver?: string;
  contexts: ArchitectureContext[];
  recommendation?: ArchitectureRecommendation;
  notes?: string;
}

/** Whether the proposal agrees with an existing ADR. */
export interface AdrAlignment {
  adr: string;
  status: AdrAlignmentStatus;
  note?: string;
}

/** What gate 3 shows about a spec (the spec file itself holds the rest). */
export interface SpecSummary {
  slug: string;
  title: string;
  persona?: string;
  /** Slugs of the specs this one depends on. */
  dependsOn: string[];
  constraints: string[];
  path?: string;
}

export type CheckStatus = 'pass' | 'fail';

/** A check the model made and recorded (the cross-spec checks that need reading: does every acceptance criterion have a task?). */
export interface PipelineCheck {
  key: string;
  status: CheckStatus;
  detail?: string;
  date?: string;
}

// ------------------------------------------------------------------------------------ stage 5 (optional)

/** What one run of the implementation covers: a task, a slice, a spec or the whole backlog. */
export type ImplScope = 'task' | 'slice' | 'spec' | 'backlog';
/** Work on the branch the project is on, or open one branch per slice. */
export type ImplBranching = 'current' | 'per_slice';
/**
 * `configuring`: the user asked to implement and gate 4 (scope, commits, branch, commands) is waiting for them.
 * `running`: the skill works through the scope. `stopped`: the user stopped it (it can be started again). `done`: the scope is finished.
 */
export type ImplStatus = 'configuring' | 'running' | 'stopped' | 'done';
export type ImplTaskStatus = 'todo' | 'in_progress' | 'done' | 'blocked';
/** The skill's steps for each task, in order. */
export const IMPL_STEPS = ['pick', 'plan', 'tests', 'implement', 'verify', 'review', 'close'] as const;
export type ImplStep = (typeof IMPL_STEPS)[number];
/** The skill's own gates: A task not ready, B spec conflict, C bigger than estimated, D stuck, E dependency drift. */
export const IMPL_GATES = ['A', 'B', 'C', 'D', 'E'] as const;
export type ImplGateKind = (typeof IMPL_GATES)[number];
/** Where a decision at an implementation gate sends the pipeline: back to the tasks, back to the specs, a stop, or on. */
export type ImplRoute = 'tasks' | 'specs' | 'stop' | 'continue';
export type ImplCheckStatus = 'pass' | 'fail' | 'skipped';

export interface ImplementationConfig {
  scope: ImplScope;
  /** What the scope names: a task id, a slice (`<spec slug>#<slice>`) or a spec slug. Absent for the whole backlog. */
  target?: string;
  /** Commit after each finished task (never without the user opting in). */
  commits: boolean;
  branching: ImplBranching;
  /** The project's own commands, read from the repository or typed by the user. A command nobody could find is absent. */
  commands: { test?: string; lint?: string; typecheck?: string; build?: string };
  by?: string;
  date?: string;
}

export interface ImplementationTask {
  /** The task's id in its file ("4.1"), or its title when it has none. */
  task: string;
  /** The spec (task file slug) it belongs to. */
  spec?: string;
  title?: string;
  status: ImplTaskStatus;
  /** The step it is at (in progress) or stopped at (blocked). */
  step?: ImplStep;
  /** The 3-7 line plan: files to create or change and the criterion each serves. */
  plan: string[];
  /** Verification, in the skill's order (task tests, affected suite, lint, typecheck, build, independent verification). */
  checks: Array<{ key: string; status: ImplCheckStatus; detail?: string }>;
  /** Acceptance criterion -> the test or check that proves it. */
  evidence: Array<{ criterion: string; proof: string }>;
  /** Reviews run on the diff (`code-review`, `eng-security-review`...) and what they found. */
  reviews: Array<{ skill: string; result: string }>;
  /** Flags raised (independent verification, findings not fixed, deviations from the plan). */
  flags: string[];
  commit?: string;
  blockedReason?: string;
  updatedAt?: string;
}

export interface ImplementationGateOption {
  id: string;
  label: string;
  detail?: string;
  recommended?: boolean;
  route?: ImplRoute;
}

export interface ImplementationGate {
  id: string;
  gate: ImplGateKind;
  /** The task it stopped at. */
  task: string;
  spec?: string;
  /** What happened, in a sentence or two. */
  prompt: string;
  /** What was (and was not) done because of it. */
  detail?: string;
  options: ImplementationGateOption[];
  status: 'open' | 'answered';
  answer?: string;
  answerLabel?: string;
  by?: string;
  date?: string;
}

/** Stage 5, absent until the user asks to implement the backlog. */
export interface ImplementationState {
  status: ImplStatus;
  config?: ImplementationConfig;
  tasks: ImplementationTask[];
  gates: ImplementationGate[];
  /** End-of-slice and end-of-spec findings ("the slice 2 demo worked end to end"). */
  notes: string[];
  requestedBy?: string;
  requestedAt?: string;
}

export interface PipelineState {
  version: 1;
  updatedAt: string;
  project?: string;
  /** The flow this pipeline runs (`embrapii`). Absent in a state written before flows existed: it is the default flow. */
  flow?: string;
  inputs: PipelineInput[];
  stages: PipelineStage[];
  gates: Gate[];
  /** Human review of each spec (gate 3). */
  specReviews: SpecReview[];
  decisions: Decision[];
  assumptions: Assumption[];
  adrs: AdrRef[];
  notes: string[];
  /** Structured summaries (absent in states written before they existed, or when the model did not record them). */
  architecture?: ArchitectureSummary;
  adrAlignment: AdrAlignment[];
  specs: SpecSummary[];
  /** Checks recorded with `set_check`, by key. */
  checks: PipelineCheck[];
  /** Stage 5 (optional): present once the user asked to implement the backlog. */
  implementation?: ImplementationState;
}

export class PipelineStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PipelineStateError';
  }
}

// ------------------------------------------------------------------------------------ creation

export function newState(now: Date = new Date(), flow?: PipelineFlow): PipelineState {
  return {
    version: STATE_VERSION,
    updatedAt: now.toISOString(),
    ...(flow ? { flow: flow.id } : {}),
    inputs: [],
    stages: flowStages(flow ?? EMBRAPII_FLOW),
    gates: GATES.map((id) => ({ id, status: 'pending', questions: [] })),
    specReviews: [],
    decisions: [],
    assumptions: [],
    adrs: [],
    notes: [],
    adrAlignment: [],
    specs: [],
    checks: [],
  };
}

const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Checks a parsed `state.json`. Missing lists become empty; anything structurally wrong is an error. */
export function normalizeState(raw: unknown): PipelineState {
  if (!isObject(raw)) throw new PipelineStateError('state.json must contain an object');
  if (raw.version !== STATE_VERSION) throw new PipelineStateError(`state.json has version ${JSON.stringify(raw.version)}; this harness understands version ${STATE_VERSION}`);
  const flowId = typeof raw.flow === 'string' && raw.flow.trim() ? raw.flow.trim() : undefined;
  const base = newState(new Date(0), getFlow(flowId));
  const list = (v: unknown, name: string): any[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) throw new PipelineStateError(`state.json: "${name}" must be a list`);
    return v;
  };
  const stages = list(raw.stages, 'stages');
  const gates = list(raw.gates, 'gates');
  const state: PipelineState = {
    version: STATE_VERSION,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : base.updatedAt,
    ...(typeof raw.project === 'string' ? { project: raw.project } : {}),
    ...(flowId ? { flow: flowId } : {}),
    inputs: list(raw.inputs, 'inputs'),
    stages: base.stages.map((d) => ({ ...d, ...(stages.find((s) => s?.stage === d.stage) ?? {}) })),
    gates: base.gates.map((d) => {
      const found = gates.find((g) => g?.id === d.id);
      return { ...d, ...(found ?? {}), questions: Array.isArray(found?.questions) ? found.questions : [] };
    }),
    specReviews: list(raw.specReviews, 'specReviews'),
    decisions: list(raw.decisions, 'decisions'),
    assumptions: list(raw.assumptions, 'assumptions'),
    adrs: list(raw.adrs, 'adrs'),
    notes: list(raw.notes, 'notes'),
    ...(isObject(raw.architecture)
      ? { architecture: { ...raw.architecture, contexts: Array.isArray(raw.architecture.contexts) ? raw.architecture.contexts : [] } as ArchitectureSummary }
      : {}),
    adrAlignment: list(raw.adrAlignment, 'adrAlignment'),
    specs: list(raw.specs, 'specs').map((x) => ({
      ...x,
      dependsOn: Array.isArray(x?.dependsOn) ? x.dependsOn : [],
      constraints: Array.isArray(x?.constraints) ? x.constraints : [],
    })),
    checks: list(raw.checks, 'checks'),
    ...(isObject(raw.implementation) ? { implementation: normalizeImplementation(raw.implementation) } : {}),
  };
  return state;
}

const IMPL_STATUSES: ImplStatus[] = ['configuring', 'running', 'stopped', 'done'];
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

function normalizeImplementation(raw: Record<string, any>): ImplementationState {
  return {
    status: IMPL_STATUSES.includes(raw.status) ? raw.status : 'configuring',
    ...(isObject(raw.config) ? { config: { ...raw.config, commands: isObject(raw.config.commands) ? raw.config.commands : {} } as ImplementationConfig } : {}),
    tasks: arr(raw.tasks)
      .filter(isObject)
      .map((t) => ({ ...t, plan: arr(t.plan), checks: arr(t.checks), evidence: arr(t.evidence), reviews: arr(t.reviews), flags: arr(t.flags) }) as ImplementationTask),
    gates: arr(raw.gates)
      .filter(isObject)
      .map((g) => ({ ...g, options: arr(g.options) }) as ImplementationGate),
    notes: arr(raw.notes).filter((n) => typeof n === 'string'),
    ...(typeof raw.requestedBy === 'string' ? { requestedBy: raw.requestedBy } : {}),
    ...(typeof raw.requestedAt === 'string' ? { requestedAt: raw.requestedAt } : {}),
  };
}

// ------------------------------------------------------------------------------------ progress

export interface GateProgress {
  gate: GateId;
  status: GateStatus;
  total: number;
  answered: number;
  deferred: number;
  open: number;
}

export function gateProgress(state: PipelineState, id: GateId): GateProgress {
  const gate = state.gates.find((g) => g.id === id)!;
  const count = (s: QuestionStatus) => gate.questions.filter((q) => q.status === s).length;
  return { gate: id, status: gate.status, total: gate.questions.length, answered: count('answered'), deferred: count('deferred'), open: count('open') };
}

const findQuestion = (state: PipelineState, id: string): { gate: Gate; question: GateQuestion } | undefined => {
  for (const gate of state.gates) {
    const question = gate.questions.find((q) => q.id === id);
    if (question) return { gate, question };
  }
  return undefined;
};

// ------------------------------------------------------------------------------------ operations

export type PipelineOp = Record<string, any> & { op: string };

export interface ApplyContext {
  now: Date;
  /** Describes a file for `add_input` (hash and size), or undefined if it cannot be read. */
  inspectFile?: (relativePath: string) => { hash: string; size: number } | undefined;
}

const OP_NAMES = [
  'set_project', 'set_flow', 'add_input', 'set_stage', 'add_question', 'answer_question', 'defer_question', 'reopen_question',
  'set_gate', 'set_spec_review', 'add_assumption', 'add_decision', 'add_adr', 'add_note', 'mark_stale',
  'set_architecture', 'set_adr_alignment', 'set_spec', 'set_check',
  'request_implementation', 'set_implementation', 'cancel_implementation', 'set_impl_task', 'raise_impl_gate', 'resolve_impl_gate', 'add_impl_note',
];
const RECOMMENDATIONS: ArchitectureRecommendation[] = ['approve', 'approve_with_notes', 'request_changes'];
const ALIGNMENTS: AdrAlignmentStatus[] = ['aligned', 'misaligned'];
const INPUT_KINDS: InputKind[] = ['document', 'transcript', 'brief', 'recording', 'other'];
const STAGE_STATUSES: StageStatus[] = ['pending', 'running', 'done', 'blocked', 'stale'];
const QUESTION_KINDS: QuestionKind[] = ['choice', 'text', 'confirm'];
const CATEGORIES: QuestionCategory[] = ['open_question', 'contradiction', 'low_confidence', 'blocker'];
const REVIEW_STATUSES: SpecReviewStatus[] = ['draft', 'in_review', 'reviewed'];
const IMPL_SCOPES: ImplScope[] = ['task', 'slice', 'spec', 'backlog'];
const IMPL_BRANCHING: ImplBranching[] = ['current', 'per_slice'];
const IMPL_COMMANDS = ['test', 'lint', 'typecheck', 'build'] as const;
const IMPL_TASK_STATUSES: ImplTaskStatus[] = ['todo', 'in_progress', 'done', 'blocked'];
const IMPL_CHECK_STATUSES: ImplCheckStatus[] = ['pass', 'fail', 'skipped'];
const IMPL_ROUTES: ImplRoute[] = ['tasks', 'specs', 'stop', 'continue'];

/** Why the backlog cannot go to stage 5 yet (a stage not done, a gate not passed), or undefined when it can. */
export function backlogNotReady(state: PipelineState): string | undefined {
  for (const s of state.stages) {
    if (s.status !== 'done') return `stage ${s.stage} is ${s.status}, not done`;
    if (s.gate && gateProgress(state, s.gate).status !== 'passed') return `gate ${s.gate} has not passed`;
  }
  return undefined;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** A list of strings, from an array or from a comma-separated string; undefined if it is neither. */
function strList(v: unknown): string[] | undefined {
  const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : undefined;
  if (!items || items.some((x) => typeof x !== 'string')) return undefined;
  const out: string[] = [];
  for (const x of items) {
    const t = str(x);
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}
const day = (now: Date) => now.toISOString().slice(0, 10);

function stageNumber(v: unknown): StageNumber | undefined {
  if (typeof v === 'number' && [1, 2, 3, 4].includes(v)) return v as StageNumber;
  if (typeof v === 'string') {
    if (/^[1-4]$/.test(v.trim())) return Number(v.trim()) as StageNumber;
    return STAGES.find((s) => s.key === v.trim().toLowerCase())?.stage;
  }
  return undefined;
}

function gateId(v: unknown): GateId | undefined {
  const g = typeof v === 'string' ? v.trim().toUpperCase() : '';
  return (GATES as string[]).includes(g) ? (g as GateId) : g.match(/^[1-3]$/) ? (`G${g}` as GateId) : undefined;
}

/**
 * Applies operations in order to a copy of the state. All or nothing: the first invalid operation
 * stops everything and nothing is changed.
 */
export function applyOps(
  current: PipelineState,
  ops: unknown,
  ctx: ApplyContext
): { ok: true; state: PipelineState } | { ok: false; error: string } {
  if (!Array.isArray(ops) || ops.length === 0) return { ok: false, error: 'Parameter "ops" must be a non-empty list of operations.' };
  const state: PipelineState = structuredClone(current);

  for (const [i, raw] of ops.entries()) {
    const fail = (message: string) => ({ ok: false as const, error: `ops[${i}]${isObject(raw) && raw.op ? ` (${raw.op})` : ''}: ${message}. Nothing was changed.` });
    if (!isObject(raw) || typeof raw.op !== 'string') return fail('each operation must be an object with an "op" field');
    if (!OP_NAMES.includes(raw.op)) return fail(`unknown operation. Known operations: ${OP_NAMES.join(', ')}`);
    const op = raw;

    switch (op.op) {
      case 'set_project': {
        const name = str(op.name);
        if (!name) return fail('"name" is required');
        state.project = name;
        break;
      }

      case 'set_flow': {
        const flow = findFlow(str(op.flow));
        if (!flow || !str(op.flow)) return fail('"flow" must be the id of a known flow');
        // The stages of a flow are fixed once work has started: switching then would orphan what the stages already wrote.
        const was = getFlow(state.flow).id;
        if (was !== flow.id) {
          if (state.stages.some((s) => s.status !== 'pending')) return fail(`the flow cannot change from "${was}" once a stage has started`);
          state.stages = flowStages(flow);
        }
        state.flow = flow.id;
        break;
      }

      case 'add_input': {
        const name = str(op.name);
        if (!name) return fail('"name" is required (the file name, or a short label)');
        const kind = op.input_kind ?? 'document';
        if (!INPUT_KINDS.includes(kind)) return fail(`"input_kind" must be one of: ${INPUT_KINDS.join(', ')}`);
        const input: PipelineInput = { name, kind };
        for (const [from, to] of [['version', 'version'], ['handled_by', 'handledBy'], ['notes', 'notes'], ['path', 'path']] as const) {
          const v = str(op[from]);
          if (v) (input as any)[to] = v;
        }
        if (input.path) {
          const info = ctx.inspectFile?.(input.path);
          if (info) Object.assign(input, info);
        }
        const at = state.inputs.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
        if (at >= 0) state.inputs[at] = input;
        else state.inputs.push(input);
        break;
      }

      case 'set_stage': {
        const n = stageNumber(op.stage);
        if (!n) return fail('"stage" must be 1-4 (or requirements, architecture, specs, tasks)');
        if (!STAGE_STATUSES.includes(op.status)) return fail(`"status" must be one of: ${STAGE_STATUSES.join(', ')}`);
        const stage = state.stages.find((s) => s.stage === n)!;
        const reason = str(op.reason);
        if ((op.status === 'blocked' || op.status === 'stale') && !reason) return fail(`a "${op.status}" stage needs a "reason"`);

        if ((op.status === 'running' || op.status === 'done') && n > 1) {
          const prev = state.stages.find((s) => s.stage === n - 1)!;
          if (prev.status !== 'done') return fail(`stage ${n} cannot ${op.status === 'running' ? 'start' : 'finish'}: stage ${n - 1} is ${prev.status}, not done`);
          if (prev.gate) {
            const p = gateProgress(state, prev.gate);
            if (p.status !== 'passed') {
              return fail(`stage ${n} cannot ${op.status === 'running' ? 'start' : 'finish'}: gate ${prev.gate} has not passed (${p.open} open question${p.open === 1 ? '' : 's'}). Resolve it with the user first`);
            }
          }
        }
        stage.status = op.status;
        const artifact = str(op.artifact);
        if (artifact) stage.artifact = artifact;
        delete stage.blockedReason;
        delete stage.staleReason;
        delete stage.completedAt;
        if (op.status === 'blocked') stage.blockedReason = reason;
        if (op.status === 'stale') stage.staleReason = reason;
        if (op.status === 'done') stage.completedAt = ctx.now.toISOString();
        break;
      }

      case 'add_question': {
        const gate = gateId(op.gate);
        if (!gate) return fail('"gate" must be G1, G2 or G3');
        const id = str(op.id);
        const prompt = str(op.prompt);
        if (!id) return fail('"id" is required (a short unique id such as "q1")');
        if (!prompt) return fail('"prompt" is required');
        const kind = op.kind ?? 'text';
        if (!QUESTION_KINDS.includes(kind)) return fail(`"kind" must be one of: ${QUESTION_KINDS.join(', ')}`);
        const category = op.category ?? 'open_question';
        if (!CATEGORIES.includes(category)) return fail(`"category" must be one of: ${CATEGORIES.join(', ')}`);
        let options: QuestionOption[] | undefined;
        if (kind === 'choice') {
          if (!Array.isArray(op.options) || op.options.length < 2) return fail('a choice question needs at least two "options"');
          options = [];
          for (const o of op.options) {
            const oid = str(o?.id);
            const label = str(o?.label);
            if (!oid || !label) return fail('every option needs an "id" and a "label"');
            options.push({ id: oid, label, ...(str(o.detail) ? { detail: str(o.detail) } : {}), ...(str(o.source) ? { source: str(o.source) } : {}) });
          }
        }
        if (op.confidence !== undefined && !['low', 'medium', 'high'].includes(op.confidence)) return fail('"confidence" must be low, medium or high');

        const existing = findQuestion(state, id);
        if (existing && existing.question.status !== 'open') return fail(`question "${id}" already exists and is ${existing.question.status}; use reopen_question to ask it again`);
        if (existing && existing.gate.id !== gate) return fail(`question "${id}" already exists in gate ${existing.gate.id}`);
        const question: GateQuestion = {
          id,
          prompt,
          kind,
          category,
          ...(options ? { options } : {}),
          ...(str(op.source) ? { source: str(op.source) } : {}),
          ...(op.confidence ? { confidence: op.confidence } : {}),
          status: 'open',
        };
        const g = state.gates.find((x) => x.id === gate)!;
        if (existing) g.questions[g.questions.findIndex((q) => q.id === id)] = question;
        else g.questions.push(question);
        g.status = 'open'; // a new question reopens a gate that had passed
        break;
      }

      case 'answer_question': {
        const id = str(op.id);
        if (!id) return fail('"id" is required');
        const found = findQuestion(state, id);
        if (!found) return fail(`there is no question "${id}"`);
        const answer = typeof op.answer === 'boolean' ? (op.answer ? 'yes' : 'no') : str(op.answer);
        if (!answer) return fail('"answer" is required');
        const q = found.question;
        q.status = 'answered';
        q.answer = answer;
        const option = q.options?.find((o) => o.id === answer);
        if (option) q.answerLabel = option.label;
        else delete q.answerLabel;
        q.by = str(op.by) ?? q.by;
        q.date = str(op.date) ?? day(ctx.now);
        delete q.owner;
        state.assumptions = state.assumptions.filter((a) => a.questionId !== id); // no longer an assumption
        break;
      }

      case 'defer_question': {
        const id = str(op.id);
        if (!id) return fail('"id" is required');
        const found = findQuestion(state, id);
        if (!found) return fail(`there is no question "${id}"`);
        const owner = str(op.owner);
        if (!owner) return fail('"owner" is required: a deferred question is carried forward as an assumption, and an assumption needs an owner');
        const q = found.question;
        q.status = 'deferred';
        q.owner = owner;
        q.by = str(op.by) ?? q.by;
        q.date = str(op.date) ?? day(ctx.now);
        delete q.answer;
        delete q.answerLabel;
        const assumption: Assumption = { text: str(op.assumption) ?? `Not yet decided: ${q.prompt}`, owner, stage: gateStage(found.gate.id), questionId: id };
        const at = state.assumptions.findIndex((a) => a.questionId === id);
        if (at >= 0) state.assumptions[at] = assumption;
        else state.assumptions.push(assumption);
        break;
      }

      case 'reopen_question': {
        const id = str(op.id);
        if (!id) return fail('"id" is required');
        const found = findQuestion(state, id);
        if (!found) return fail(`there is no question "${id}"`);
        const q = found.question;
        q.status = 'open';
        for (const k of ['answer', 'answerLabel', 'owner', 'by', 'date'] as const) delete q[k];
        state.assumptions = state.assumptions.filter((a) => a.questionId !== id);
        found.gate.status = 'open';
        break;
      }

      case 'set_gate': {
        const id = gateId(op.gate);
        if (!id) return fail('"gate" must be G1, G2 or G3');
        if (op.status !== 'passed' && op.status !== 'open') return fail('"status" must be passed or open');
        const gate = state.gates.find((g) => g.id === id)!;
        if (op.status === 'passed') {
          const open = gate.questions.filter((q) => q.status === 'open').map((q) => q.id);
          if (open.length > 0) return fail(`gate ${id} cannot pass: ${open.length} question${open.length === 1 ? ' is' : 's are'} still open (${open.join(', ')}). Answer or defer ${open.length === 1 ? 'it' : 'them'} first`);
          if (id === 'G3') {
            const unreviewed = state.specReviews.filter((r) => r.status !== 'reviewed').map((r) => r.spec);
            if (unreviewed.length > 0) return fail(`gate G3 cannot pass: these specs are not reviewed yet (${unreviewed.join(', ')})`);
          }
        }
        gate.status = op.status;
        break;
      }

      case 'set_spec_review': {
        const spec = str(op.spec);
        if (!spec) return fail('"spec" is required (the spec\'s slug)');
        if (!REVIEW_STATUSES.includes(op.status)) return fail(`"status" must be one of: ${REVIEW_STATUSES.join(', ')}`);
        const review: SpecReview = { spec, status: op.status, ...(str(op.by) ? { by: str(op.by) } : {}), date: str(op.date) ?? day(ctx.now) };
        const at = state.specReviews.findIndex((r) => r.spec === spec);
        if (at >= 0) state.specReviews[at] = review;
        else state.specReviews.push(review);
        const g3 = state.gates.find((g) => g.id === 'G3')!;
        if (op.status !== 'reviewed' && g3.status === 'passed') g3.status = 'open';
        break;
      }

      case 'add_assumption': {
        const text = str(op.text);
        const owner = str(op.owner);
        if (!text) return fail('"text" is required');
        if (!owner) return fail('"owner" is required: an assumption without an owner is a dropped question');
        const stage = op.stage === undefined ? undefined : stageNumber(op.stage);
        if (op.stage !== undefined && !stage) return fail('"stage" must be 1-4');
        if (!state.assumptions.some((a) => a.text === text && a.owner === owner)) {
          state.assumptions.push({ text, owner, ...(stage ? { stage } : {}), ...(str(op.question_id) ? { questionId: str(op.question_id) } : {}) });
        }
        break;
      }

      case 'add_decision': {
        const question = str(op.question);
        const answer = str(op.answer);
        if (!question || !answer) return fail('"question" and "answer" are required');
        const stage = op.stage === undefined ? undefined : stageNumber(op.stage);
        if (op.stage !== undefined && !stage) return fail('"stage" must be 1-4');
        state.decisions.push({ question, answer, ...(str(op.by) ? { by: str(op.by) } : {}), date: str(op.date) ?? day(ctx.now), ...(stage ? { stage } : {}), ...(str(op.adr) ? { adr: str(op.adr) } : {}) });
        break;
      }

      case 'add_adr': {
        const id = str(op.id);
        const title = str(op.title);
        if (!id || !title) return fail('"id" and "title" are required');
        const adr: AdrRef = { id, title, status: str(op.status) ?? 'Proposed', ...(str(op.path) ? { path: str(op.path) } : {}) };
        const at = state.adrs.findIndex((a) => a.id === id);
        if (at >= 0) state.adrs[at] = adr;
        else state.adrs.push(adr);
        break;
      }

      case 'add_note': {
        const text = str(op.text);
        if (!text) return fail('"text" is required');
        state.notes.push(text);
        break;
      }

      case 'set_architecture': {
        const style = str(op.style);
        if (!style) return fail('"style" is required (for example "modular monolith")');
        if (op.recommendation !== undefined && !RECOMMENDATIONS.includes(op.recommendation)) return fail(`"recommendation" must be one of: ${RECOMMENDATIONS.join(', ')}`);
        const contexts: ArchitectureContext[] = [];
        if (op.contexts !== undefined) {
          if (!Array.isArray(op.contexts)) return fail('"contexts" must be a list of names, or of { name, role } objects');
          for (const c of op.contexts) {
            const name = typeof c === 'string' ? str(c) : str(c?.name);
            if (!name) return fail('every context needs a "name"');
            const role = typeof c === 'string' ? undefined : str(c?.role);
            if (!contexts.some((x) => x.name === name)) contexts.push({ name, ...(role ? { role } : {}) });
          }
        }
        state.architecture = {
          style,
          ...(str(op.driver) ? { driver: str(op.driver) } : {}),
          contexts,
          ...(op.recommendation ? { recommendation: op.recommendation } : {}),
          ...(str(op.notes) ? { notes: str(op.notes) } : {}),
        };
        break;
      }

      case 'set_adr_alignment': {
        const adr = str(op.adr);
        if (!adr) return fail('"adr" is required (the ADR id, for example ADR-0003)');
        const status = op.alignment ?? op.status;
        if (!ALIGNMENTS.includes(status)) return fail(`"alignment" must be one of: ${ALIGNMENTS.join(', ')}`);
        const note = str(op.note);
        if (status === 'misaligned' && !note) return fail('a misaligned ADR needs a "note" saying where the proposal departs from it');
        const row: AdrAlignment = { adr, status, ...(note ? { note } : {}) };
        const at = state.adrAlignment.findIndex((a) => a.adr === adr);
        if (at >= 0) state.adrAlignment[at] = row;
        else state.adrAlignment.push(row);
        break;
      }

      case 'set_spec': {
        const slug = str(op.slug);
        const title = str(op.title);
        if (!slug || !/^[\w.-]+$/.test(slug)) return fail('"slug" is required and must be a short name without spaces (for example "login-sso")');
        if (!title) return fail('"title" is required');
        const dependsOn = op.depends_on === undefined ? [] : strList(op.depends_on);
        if (!dependsOn) return fail('"depends_on" must be a list of spec slugs (or a comma-separated string)');
        if (dependsOn.includes(slug)) return fail('a spec cannot depend on itself');
        const constraints = op.constraints === undefined ? [] : strList(op.constraints);
        if (!constraints) return fail('"constraints" must be a list of short texts');
        const spec: SpecSummary = { slug, title, ...(str(op.persona) ? { persona: str(op.persona) } : {}), dependsOn, constraints, ...(str(op.path) ? { path: str(op.path) } : {}) };
        const at = state.specs.findIndex((x) => x.slug === slug);
        if (at >= 0) state.specs[at] = spec;
        else state.specs.push(spec);
        // A spec nobody has reviewed yet must be reviewed before gate 3 can pass.
        if (!state.specReviews.some((r) => r.spec === slug)) {
          state.specReviews.push({ spec: slug, status: 'draft' });
          const g3 = state.gates.find((g) => g.id === 'G3')!;
          if (g3.status === 'passed') g3.status = 'open';
        }
        break;
      }

      case 'set_check': {
        const key = str(op.key);
        if (!key || !/^[\w.-]+$/.test(key)) return fail('"key" is required and must be a short name without spaces (for example "coverage")');
        if (op.status !== 'pass' && op.status !== 'fail') return fail('"status" must be pass or fail');
        if (op.status === 'fail' && !str(op.detail)) return fail('a failing check needs a "detail": what is wrong, so the person can fix it');
        const check: PipelineCheck = { key, status: op.status, ...(str(op.detail) ? { detail: str(op.detail) } : {}), date: str(op.date) ?? day(ctx.now) };
        const at = state.checks.findIndex((c) => c.key === key);
        if (at >= 0) state.checks[at] = check;
        else state.checks.push(check);
        break;
      }

      case 'request_implementation': {
        const why = backlogNotReady(state);
        if (why) return fail(`stage 5 cannot be requested: ${why}`);
        const impl = state.implementation;
        if (impl?.status === 'running') return fail('the implementation is already running');
        if (impl && impl.gates.some((g) => g.status === 'open')) return fail('the implementation has an open gate; decide it first');
        state.implementation = {
          status: 'configuring',
          ...(impl?.config ? { config: impl.config } : {}),
          tasks: impl?.tasks ?? [],
          gates: impl?.gates ?? [],
          notes: impl?.notes ?? [],
          ...(str(op.by) ? { requestedBy: str(op.by) } : {}),
          requestedAt: ctx.now.toISOString(),
        };
        break;
      }

      case 'set_implementation': {
        const impl = state.implementation;
        if (!impl) return fail('stage 5 was not requested: the user asks for it first (request_implementation)');
        const touchesConfig = ['scope', 'target', 'commits', 'branching', 'commands'].some((k) => op[k] !== undefined);
        if (touchesConfig) {
          const config = impl.config;
          const scope = op.scope ?? config?.scope ?? 'slice';
          if (!IMPL_SCOPES.includes(scope)) return fail(`"scope" must be one of: ${IMPL_SCOPES.join(', ')}`);
          const target = op.target === undefined ? config?.target : str(op.target);
          if (scope !== 'backlog' && !target) return fail(`a "${scope}" scope needs a "target" (${scope === 'task' ? 'the task id' : scope === 'spec' ? 'the spec slug' : '"<spec slug>#<slice>"'})`);
          const commits = op.commits === undefined ? (config?.commits ?? false) : op.commits;
          if (typeof commits !== 'boolean') return fail('"commits" must be true or false');
          const branching = op.branching ?? config?.branching ?? 'current';
          if (!IMPL_BRANCHING.includes(branching)) return fail(`"branching" must be one of: ${IMPL_BRANCHING.join(', ')}`);
          const commands: ImplementationConfig['commands'] = { ...(config?.commands ?? {}) };
          if (op.commands !== undefined) {
            if (!isObject(op.commands)) return fail('"commands" must be an object with test, lint, typecheck and build');
            for (const k of IMPL_COMMANDS) {
              if (!(k in op.commands)) continue;
              const v = str(op.commands[k]);
              if (v) commands[k] = v;
              else delete commands[k];
            }
          }
          const by = str(op.by) ?? config?.by;
          impl.config = { scope, ...(scope !== 'backlog' && target ? { target } : {}), commits, branching, commands, ...(by ? { by } : {}), date: str(op.date) ?? day(ctx.now) };
        }
        if (op.status !== undefined) {
          if (!IMPL_STATUSES.includes(op.status)) return fail(`"status" must be one of: ${IMPL_STATUSES.join(', ')}`);
          if (op.status === 'running') {
            const why = backlogNotReady(state);
            if (why) return fail(`stage 5 cannot run: ${why}`);
            if (!impl.config) return fail('stage 5 cannot run before it is configured (scope, commits, branching, commands)');
          }
          if (op.status === 'done' && impl.gates.some((g) => g.status === 'open')) return fail('stage 5 cannot be done while a gate is open');
          impl.status = op.status;
        }
        break;
      }

      case 'cancel_implementation': {
        const impl = state.implementation;
        if (!impl) break;
        if (impl.status !== 'configuring') return fail(`only a request that is still being configured can be cancelled (it is ${impl.status}); stop it with set_implementation status "stopped"`);
        // Nothing was implemented: the request is forgotten. Otherwise the work done is kept, and the stage is stopped.
        if (impl.tasks.length === 0 && impl.gates.length === 0 && impl.notes.length === 0) delete state.implementation;
        else impl.status = 'stopped';
        break;
      }

      case 'set_impl_task': {
        const impl = state.implementation;
        if (!impl || impl.status !== 'running') return fail('stage 5 is not running: tasks are recorded only while it runs');
        const id = str(op.task);
        if (!id) return fail('"task" is required (the task id, such as "1.2", or its title)');
        const spec = str(op.spec);
        const at = impl.tasks.findIndex((x) => x.task === id && (!spec || !x.spec || x.spec === spec));
        const prev = at >= 0 ? impl.tasks[at] : undefined;
        const status = op.status ?? prev?.status ?? 'in_progress';
        if (!IMPL_TASK_STATUSES.includes(status)) return fail(`"status" must be one of: ${IMPL_TASK_STATUSES.join(', ')}`);
        if (op.step !== undefined && !(IMPL_STEPS as readonly string[]).includes(op.step)) return fail(`"step" must be one of: ${IMPL_STEPS.join(', ')}`);
        const reason = str(op.reason) ?? prev?.blockedReason;
        if (status === 'blocked' && !reason) return fail('a "blocked" task needs a "reason"');
        const listOf = <T>(v: unknown, item: (x: any) => T | undefined): T[] | undefined => {
          if (!Array.isArray(v)) return undefined;
          const out: T[] = [];
          for (const x of v) {
            const it = item(x);
            if (it === undefined) return undefined;
            out.push(it);
          }
          return out;
        };
        const specOf = spec ?? prev?.spec;
        const titleOf = str(op.title) ?? prev?.title;
        const task: ImplementationTask = {
          task: id,
          ...(specOf ? { spec: specOf } : {}),
          ...(titleOf ? { title: titleOf } : {}),
          status,
          plan: prev?.plan ?? [],
          checks: prev?.checks ?? [],
          evidence: prev?.evidence ?? [],
          reviews: prev?.reviews ?? [],
          flags: prev?.flags ?? [],
          ...(prev?.commit ? { commit: prev.commit } : {}),
          updatedAt: ctx.now.toISOString(),
        };
        const step = status === 'done' ? 'close' : (op.step ?? prev?.step);
        if (step) task.step = step;
        if (op.plan !== undefined) {
          const plan = strList(op.plan);
          if (!plan) return fail('"plan" must be a list of lines');
          task.plan = plan;
        }
        if (op.checks !== undefined) {
          const checks = listOf(op.checks, (x) => (str(x?.key) && IMPL_CHECK_STATUSES.includes(x?.status) ? { key: str(x.key)!, status: x.status as ImplCheckStatus, ...(str(x.detail) ? { detail: str(x.detail) } : {}) } : undefined));
          if (!checks) return fail('"checks" must be a list of { key, status: pass|fail|skipped, detail }');
          task.checks = checks;
        }
        if (op.evidence !== undefined) {
          const evidence = listOf(op.evidence, (x) => (str(x?.criterion) && str(x?.proof) ? { criterion: str(x.criterion)!, proof: str(x.proof)! } : undefined));
          if (!evidence) return fail('"evidence" must be a list of { criterion, proof }: the acceptance criterion and the test or check that proves it');
          task.evidence = evidence;
        }
        if (op.reviews !== undefined) {
          const reviews = listOf(op.reviews, (x) => (str(x?.skill) && str(x?.result) ? { skill: str(x.skill)!, result: str(x.result)! } : undefined));
          if (!reviews) return fail('"reviews" must be a list of { skill, result }');
          task.reviews = reviews;
        }
        if (op.flags !== undefined) {
          const flags = strList(op.flags);
          if (!flags) return fail('"flags" must be a list of short texts');
          task.flags = flags;
        }
        if (op.commit !== undefined) {
          const commit = str(op.commit);
          if (commit && !impl.config?.commits) return fail('the user did not opt in to commits: do not commit, and record no commit');
          if (commit) task.commit = commit;
          else delete task.commit;
        }
        if (status === 'done') {
          if (task.evidence.length === 0) return fail('a task is done only with evidence: record which test or check proves each acceptance criterion ("evidence")');
          if (impl.gates.some((g) => g.status === 'open' && g.task === id)) return fail(`task ${id} has an open gate; it cannot be done before the user decides`);
          if (task.checks.some((c) => c.status === 'fail')) return fail('a task with a failing check is not done');
        }
        if (status === 'blocked') task.blockedReason = reason;
        if (at >= 0) impl.tasks[at] = task;
        else impl.tasks.push(task);
        break;
      }

      case 'raise_impl_gate': {
        const impl = state.implementation;
        if (!impl || impl.status !== 'running') return fail('stage 5 is not running');
        const id = str(op.id);
        const gate = typeof op.gate === 'string' ? op.gate.trim().toUpperCase() : '';
        const task = str(op.task);
        const prompt = str(op.prompt);
        if (!id) return fail('"id" is required (a short unique id such as "c-4.1")');
        if (!(IMPL_GATES as readonly string[]).includes(gate)) return fail(`"gate" must be one of: ${IMPL_GATES.join(', ')} (A task not ready, B spec conflict, C bigger than estimated, D stuck, E dependency drift)`);
        if (!task) return fail('"task" is required: the task it stopped at');
        if (!prompt) return fail('"prompt" is required: what happened, for the user');
        if (!Array.isArray(op.options) || op.options.length < 2) return fail('a gate needs at least two "options" for the user to choose from');
        const options: ImplementationGateOption[] = [];
        for (const o of op.options) {
          const oid = str(o?.id);
          const label = str(o?.label);
          if (!oid || !label) return fail('every option needs an "id" and a "label"');
          if (o.route !== undefined && !IMPL_ROUTES.includes(o.route)) return fail(`an option's "route" must be one of: ${IMPL_ROUTES.join(', ')}`);
          if (options.some((x) => x.id === oid)) return fail(`two options have the id "${oid}"`);
          options.push({ id: oid, label, ...(str(o.detail) ? { detail: str(o.detail) } : {}), ...(o.recommended === true ? { recommended: true } : {}), ...(o.route ? { route: o.route } : {}) });
        }
        const spec = str(op.spec);
        if (options.some((o) => o.route === 'specs') && !spec) return fail('an option that goes back to the specs needs the gate\'s "spec" (its slug)');
        const existing = impl.gates.findIndex((g) => g.id === id);
        if (existing >= 0 && impl.gates[existing].status !== 'open') return fail(`gate "${id}" was already decided; raise a new one with another id`);
        const row: ImplementationGate = { id, gate: gate as ImplGateKind, task, ...(spec ? { spec } : {}), prompt, ...(str(op.detail) ? { detail: str(op.detail) } : {}), options, status: 'open' };
        if (existing >= 0) impl.gates[existing] = row;
        else impl.gates.push(row);
        break;
      }

      case 'resolve_impl_gate': {
        const impl = state.implementation;
        const id = str(op.id);
        if (!id) return fail('"id" is required');
        const gate = impl?.gates.find((g) => g.id === id);
        if (!impl || !gate) return fail(`there is no implementation gate "${id}"`);
        if (gate.status !== 'open') return fail(`gate "${id}" was already decided`);
        const answer = str(op.answer);
        if (!answer) return fail('"answer" is required: an option id, or the user\'s own words');
        const option = gate.options.find((o) => o.id === answer);
        gate.status = 'answered';
        gate.answer = answer;
        if (option) gate.answerLabel = option.label;
        const by = str(op.by);
        if (by) gate.by = by;
        gate.date = str(op.date) ?? day(ctx.now);
        if (option?.route === 'stop') impl.status = 'stopped';
        break;
      }

      case 'add_impl_note': {
        const text = str(op.text);
        if (!text) return fail('"text" is required');
        if (!state.implementation) return fail('stage 5 was not requested');
        state.implementation.notes.push(text);
        break;
      }

      case 'mark_stale': {
        const after = stageNumber(op.after_stage);
        const reason = str(op.reason);
        if (!after || after > 3) return fail('"after_stage" must be 1, 2 or 3: the stage whose artifact changed');
        if (!reason) return fail('"reason" is required');
        for (const stage of state.stages.filter((s) => s.stage > after && (s.status === 'done' || s.status === 'running'))) {
          stage.status = 'stale';
          stage.staleReason = reason;
          delete stage.completedAt;
          // A stage that will be redone has to pass its gate again.
          const gate = stage.gate && state.gates.find((g) => g.id === stage.gate);
          if (gate && gate.status === 'passed') gate.status = 'pending';
        }
        break;
      }
    }
  }

  state.updatedAt = ctx.now.toISOString();
  return { ok: true, state };
}

// ------------------------------------------------------------------------------------ rendering

const cell = (v: unknown) => String(v ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim();

function gateCell(state: PipelineState, gate: GateId | undefined): string {
  if (!gate) return '—';
  const p = gateProgress(state, gate);
  if (p.total === 0) return `${gate}: ${p.status}`;
  const done = p.answered + p.deferred;
  return `${gate}: ${p.status} (${done} of ${p.total} answered${p.deferred ? `, ${p.deferred} deferred` : ''})`;
}

/** The human-readable view of the state. Pure and deterministic: the same state always gives the same text. */
export function renderStateMd(state: PipelineState, tasks?: TaskStats): string {
  const out: string[] = ['# Pipeline state', `**Last updated:** ${state.updatedAt.slice(0, 10)}`];
  if (state.project) out.push(`**Project:** ${cell(state.project)}`);
  out.push('', '_Generated from `docs/pipeline/state.json`. Change the state through the `pipeline_state` tool, not by editing this file._', '');

  out.push('## Inputs', '| # | Name / version | Kind | Handled by | Notes |', '|---|---|---|---|---|');
  state.inputs.forEach((i, n) => out.push(`| ${n + 1} | ${cell(i.name)}${i.version ? ` (${cell(i.version)})` : ''} | ${i.kind} | ${cell(i.handledBy ?? '')} | ${cell(i.notes ?? '')} |`));
  if (state.inputs.length === 0) out.push('| | _none recorded_ | | | |');

  out.push('', '## Stages', '| Stage | Skill | Status | Artifact | Gate |', '|---|---|---|---|---|');
  for (const s of state.stages) {
    const status = s.status === 'blocked' ? `blocked: ${cell(s.blockedReason)}` : s.status === 'stale' ? `stale: ${cell(s.staleReason)}` : s.status;
    const derived = s.stage === 4 && tasks && tasks.taskCount > 0 ? ` (${tasks.taskCount} tasks, ${tasks.points} points)` : '';
    out.push(`| ${s.stage} | ${s.skill} | ${status} | ${cell(s.artifact)}${derived} | ${gateCell(state, s.gate)} |`);
  }
  const impl = state.implementation;
  if (impl) {
    const flow = getFlow(state.flow);
    const open = impl.gates.filter((g) => g.status === 'open').length;
    const done = impl.tasks.filter((x) => x.status === 'done').length;
    const status = `${impl.status}${impl.tasks.length > 0 ? ` (${done} task${done === 1 ? '' : 's'} done)` : ''}`;
    out.push(`| 5 (optional) | ${flow.implementation.skill} | ${status} | ${cell(flow.implementation.artifact)} | G4: ${impl.config ? 'configured' : 'open'}; gates A–E: ${open} open |`);
  }

  const open = state.gates.flatMap((g) => g.questions.filter((q) => q.status === 'open').map((q) => ({ g, q })));
  if (open.length > 0) {
    out.push('', '## Open questions', '| Gate | Id | Question | Source |', '|---|---|---|---|');
    for (const { g, q } of open) out.push(`| ${g.id} | ${q.id} | ${cell(q.prompt)} | ${cell(q.source ?? '')} |`);
  }

  out.push('', '## Decisions & answered questions', '| Question | Answer | By | Date |', '|---|---|---|---|');
  const rows: string[] = [];
  for (const g of state.gates) {
    for (const q of g.questions.filter((x) => x.status === 'answered')) rows.push(`| ${cell(q.prompt)} | ${cell(q.answerLabel ?? q.answer)} | ${cell(q.by ?? '')} | ${cell(q.date ?? '')} |`);
  }
  for (const d of state.decisions) rows.push(`| ${cell(d.question)} | ${cell(d.answer)}${d.adr ? ` (${cell(d.adr)})` : ''} | ${cell(d.by ?? '')} | ${cell(d.date ?? '')} |`);
  out.push(...(rows.length > 0 ? rows : ['| _none yet_ | | | |']));

  out.push('', '## Assumptions carried forward', '| Assumption | Owner | Stage introduced |', '|---|---|---|');
  state.assumptions.forEach((a) => out.push(`| ${cell(a.text)} | ${cell(a.owner)} | ${a.stage ?? ''} |`));
  if (state.assumptions.length === 0) out.push('| _none_ | | |');

  if (state.architecture) {
    const a = state.architecture;
    const labels: Record<ArchitectureRecommendation, string> = { approve: 'approve', approve_with_notes: 'approve with notes', request_changes: 'request changes' };
    out.push('', '## Architecture', `**Style:** ${cell(a.style)}`);
    if (a.driver) out.push(`**Driver:** ${cell(a.driver)}`);
    if (a.recommendation) out.push(`**Review recommendation:** ${labels[a.recommendation] ?? cell(a.recommendation)}`);
    if (a.notes) out.push(`**Notes:** ${cell(a.notes)}`);
    if (a.contexts.length > 0) out.push('', '| Context | Responsibility |', '|---|---|', ...a.contexts.map((c) => `| ${cell(c.name)} | ${cell(c.role ?? '')} |`));
  }
  if (state.adrAlignment.length > 0) {
    out.push('', '## ADR alignment', '| ADR | Alignment | Note |', '|---|---|---|');
    state.adrAlignment.forEach((a) => out.push(`| ${cell(a.adr)} | ${a.status} | ${cell(a.note ?? '')} |`));
  }
  if (state.specs.length > 0) {
    out.push('', '## Specs', '| Spec | Title | Persona | Depends on | Constraints |', '|---|---|---|---|---|');
    state.specs.forEach((s) => out.push(`| ${cell(s.slug)} | ${cell(s.title)} | ${cell(s.persona ?? '')} | ${cell(s.dependsOn.join(', ') || '—')} | ${cell(s.constraints.join('; '))} |`));
  }
  if (state.specReviews.length > 0) {
    out.push('', '## Spec review (gate 3)', '| Spec | Status | By | Date |', '|---|---|---|---|');
    state.specReviews.forEach((r) => out.push(`| ${cell(r.spec)} | ${r.status} | ${cell(r.by ?? '')} | ${cell(r.date ?? '')} |`));
  }
  if (state.adrs.length > 0) {
    out.push('', '## ADRs', '| Id | Title | Status |', '|---|---|---|');
    state.adrs.forEach((a) => out.push(`| ${cell(a.id)} | ${cell(a.title)} | ${cell(a.status)} |`));
  }
  if (state.checks.length > 0) {
    out.push('', '## Cross-spec checks', '| Check | Result | Detail |', '|---|---|---|');
    state.checks.forEach((c) => out.push(`| ${cell(c.key)} | ${c.status} | ${cell(c.detail ?? '')} |`));
  }
  if (tasks && tasks.problems.length > 0) {
    out.push('', '## Backlog problems', ...tasks.problems.map((p) => `- ${p}`));
  }
  if (impl) out.push('', ...renderImplementation(impl));
  if (state.notes.length > 0) out.push('', '## Notes', ...state.notes.map((n) => `- ${n.replace(/\s*\n\s*/g, ' ')}`));
  return out.join('\n') + '\n';
}

function renderImplementation(impl: ImplementationState): string[] {
  const out: string[] = ['## Implementation (stage 5)', `**Status:** ${impl.status}${impl.requestedBy ? ` · requested by ${cell(impl.requestedBy)}` : ''}`];
  const c = impl.config;
  if (c) {
    out.push(`**Scope:** ${c.scope}${c.target ? ` (${cell(c.target)})` : ''} · **Commits:** ${c.commits ? 'one per finished task' : 'no'} · **Branch:** ${c.branching === 'per_slice' ? 'one per slice' : 'current'}`);
    const cmds = IMPL_COMMANDS.map((k) => `${k} ${c.commands[k] ? `\`${c.commands[k]}\`` : '—'}`);
    out.push(`**Commands:** ${cmds.join(' · ')}`);
  }
  if (impl.tasks.length > 0) {
    out.push('', '| Task | Spec | Status | Step | Evidence | Commit |', '|---|---|---|---|---|---|');
    for (const x of impl.tasks) {
      const status = x.status === 'blocked' ? `blocked: ${cell(x.blockedReason)}` : x.status;
      out.push(`| ${cell(x.task)}${x.title ? ` ${cell(x.title)}` : ''} | ${cell(x.spec ?? '')} | ${status} | ${x.step ?? ''} | ${x.evidence.length} | ${cell(x.commit ?? '')} |`);
    }
  }
  const open = impl.gates.filter((g) => g.status === 'open');
  if (open.length > 0) {
    out.push('', '| Gate | Task | Question |', '|---|---|---|');
    for (const g of open) out.push(`| ${g.gate} (${cell(g.id)}) | ${cell(g.task)} | ${cell(g.prompt)} |`);
  }
  const decided = impl.gates.filter((g) => g.status === 'answered');
  if (decided.length > 0) {
    out.push('', '| Gate | Task | Decision | By | Date |', '|---|---|---|---|---|');
    for (const g of decided) out.push(`| ${g.gate} (${cell(g.id)}) | ${cell(g.task)} | ${cell(g.answerLabel ?? g.answer)} | ${cell(g.by ?? '')} | ${cell(g.date ?? '')} |`);
  }
  if (impl.notes.length > 0) out.push('', ...impl.notes.map((n) => `- ${n.replace(/\s*\n\s*/g, ' ')}`));
  return out;
}

// ------------------------------------------------------------------------------------ store

function writeAtomic(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, 'utf-8');
  fs.renameSync(tmp, file);
}

export interface PipelineStateStoreOptions {
  now?: () => Date;
}

/** Reads and writes a project's pipeline state (and keeps `STATE.md` in step). */
export class PipelineStateStore {
  readonly workspace: string;
  readonly statePath: string;
  readonly markdownPath: string;
  private now: () => Date;

  constructor(workspace: string, options: PipelineStateStoreOptions = {}) {
    this.workspace = path.resolve(workspace);
    this.statePath = path.join(this.workspace, STATE_FILE);
    this.markdownPath = path.join(this.workspace, STATE_MD_FILE);
    this.now = options.now ?? (() => new Date());
  }

  exists(): boolean {
    return fs.existsSync(this.statePath);
  }

  /** The state, or undefined if there is none yet. A damaged file throws (it is never overwritten silently). */
  load(): PipelineState | undefined {
    let raw: string;
    try {
      raw = fs.readFileSync(this.statePath, 'utf-8');
    } catch {
      return undefined;
    }
    try {
      return normalizeState(JSON.parse(raw));
    } catch (err: any) {
      if (err instanceof PipelineStateError) throw err;
      throw new PipelineStateError(`${STATE_FILE} is damaged (${err.message}). Fix or remove it; it will not be overwritten.`);
    }
  }

  /** Task numbers from `docs/tasks`, computed from the files. */
  tasks(): TaskStats {
    return summarizeTasks(this.workspace);
  }

  render(state: PipelineState): string {
    return renderStateMd(state, this.tasks());
  }

  /** Applies operations (creating the state first if there is none) and writes both files. All or nothing. */
  apply(ops: unknown): { ok: true; state: PipelineState } | { ok: false; error: string } {
    let current: PipelineState | undefined;
    try {
      current = this.load();
    } catch (err: any) {
      return { ok: false, error: err.message };
    }
    const result = applyOps(current ?? newState(this.now()), ops, {
      now: this.now(),
      inspectFile: (rel) => {
        try {
          const file = path.resolve(this.workspace, rel);
          const data = fs.readFileSync(file);
          return { hash: crypto.createHash('sha256').update(data).digest('hex'), size: data.length };
        } catch {
          return undefined;
        }
      },
    });
    if (!result.ok) return result;
    const state = normalizeState(result.state);
    this.write(state);
    return { ok: true, state };
  }

  /**
   * Writes both files. The state goes through `normalizeState` first, so the file's layout is always
   * the same (a committed state.json does not reshuffle between writes).
   */
  write(state: PipelineState): void {
    const canonical = normalizeState(state);
    writeAtomic(this.statePath, JSON.stringify(canonical, null, 2) + '\n');
    writeAtomic(this.markdownPath, this.render(canonical));
  }
}
