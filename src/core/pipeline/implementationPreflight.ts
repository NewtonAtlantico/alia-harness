import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PipelineState, PipelineStateStore, backlogNotReady } from './pipelineState.js';
import { findStaleInputs } from './pipelineStatus.js';
import { computeChecks } from './report.js';
import { getFlow } from './flows.js';

/**
 * What gate 4 shows before stage 5 can start, read from the project: the preconditions the skill states (stage 4 done and not
 * stale, the cross-spec check, a clean working tree, an order for the tasks) and the project's own commands, detected from its
 * files. Reads only; never throws for a project it cannot make sense of (a check then fails or warns, with the reason).
 */

export type CommandKey = 'test' | 'lint' | 'typecheck' | 'build';

export interface DetectedCommands {
  commands: Partial<Record<CommandKey, string>>;
  /** The files the commands were read from ("package.json", "pnpm-lock.yaml"). Empty when nothing was recognised. */
  sources: string[];
}

const read = (file: string): string | undefined => {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch {
    return undefined;
  }
};
const exists = (file: string) => fs.existsSync(file);

/**
 * The project's test, lint, typecheck and build commands, from its manifest and lockfile. A command that is not there is left out:
 * the user types it, or the agent asks. Node (npm, pnpm, yarn, bun), Python, Go and Rust projects are recognised.
 */
export function detectProjectCommands(workspace: string): DetectedCommands {
  const at = (f: string) => path.join(workspace, f);
  const pkgText = read(at('package.json'));
  if (pkgText !== undefined) {
    let pkg: any = {};
    try {
      pkg = JSON.parse(pkgText);
    } catch {
      return { commands: {}, sources: ['package.json'] };
    }
    const lock = ['pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock', 'package-lock.json'].find((f) => exists(at(f)));
    const pm = lock === 'pnpm-lock.yaml' ? 'pnpm' : lock === 'yarn.lock' ? 'yarn' : lock?.startsWith('bun') ? 'bun' : 'npm';
    const scripts: Record<string, string> = typeof pkg.scripts === 'object' && pkg.scripts ? pkg.scripts : {};
    const run = (name: string) => (pm === 'npm' || pm === 'bun' ? `${pm} run ${name}` : `${pm} ${name}`);
    const has = (name: string) => typeof scripts[name] === 'string' && scripts[name].trim() !== '';
    const commands: DetectedCommands['commands'] = {};
    if (has('test') && !/no test specified/i.test(scripts.test)) commands.test = `${pm} test`;
    if (has('lint')) commands.lint = run('lint');
    const tc = ['typecheck', 'type-check', 'tsc', 'check-types'].find(has);
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    if (tc) commands.typecheck = run(tc);
    else if (exists(at('tsconfig.json')) && 'typescript' in deps) commands.typecheck = pm === 'npm' ? 'npx tsc --noEmit' : pm === 'yarn' ? 'yarn tsc --noEmit' : `${pm} exec tsc --noEmit`;
    if (has('build')) commands.build = run('build');
    return { commands, sources: ['package.json', ...(lock ? [lock] : [])] };
  }

  const py = ['pyproject.toml', 'setup.cfg', 'requirements-dev.txt', 'requirements.txt'].filter((f) => exists(at(f)));
  if (py.length > 0) {
    const text = py.map((f) => read(at(f)) ?? '').join('\n');
    const commands: DetectedCommands['commands'] = {};
    if (/\bpytest\b/.test(text) || exists(at('tests'))) commands.test = 'pytest';
    if (/\bruff\b/.test(text)) commands.lint = 'ruff check .';
    else if (/\bflake8\b/.test(text)) commands.lint = 'flake8';
    if (/\bmypy\b/.test(text)) commands.typecheck = 'mypy .';
    else if (/\bpyright\b/.test(text)) commands.typecheck = 'pyright';
    return { commands, sources: py };
  }

  if (exists(at('go.mod'))) return { commands: { test: 'go test ./...', lint: 'go vet ./...', build: 'go build ./...' }, sources: ['go.mod'] };
  if (exists(at('Cargo.toml'))) return { commands: { test: 'cargo test', lint: 'cargo clippy', typecheck: 'cargo check', build: 'cargo build' }, sources: ['Cargo.toml'] };
  return { commands: {}, sources: [] };
}

export type PreflightState = 'ok' | 'warn' | 'fail';

export interface PreflightCheck {
  /** `stage4`: stage 4 done and not stale. `checks`: the cross-spec check. `tree`: a clean working tree. `order`: the task order. */
  key: 'stage4' | 'checks' | 'tree' | 'order';
  state: PreflightState;
  /** What is wrong, as short language-neutral references (files, check keys, reasons). */
  items: string[];
}

export interface ImplementationPreflight {
  checks: PreflightCheck[];
  /** Nothing fails: stage 5 can start. */
  ready: boolean;
  detected: DetectedCommands;
  git: { repo: boolean; branch?: string };
}

function git(workspace: string, args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { cwd: workspace, encoding: 'utf-8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  } catch {
    return undefined;
  }
}

/** The paths the pipeline itself writes (and the inputs it was given): changes there do not make the working tree dirty for stage 5. */
function pipelinePaths(state: PipelineState): string[] {
  const flow = getFlow(state.flow);
  const dirs = new Set<string>(['docs/pipeline/', 'docs/issues/', 'adr/', '.alia/', path.posix.dirname(flow.implementation.artifact) + '/']);
  for (const s of state.stages) dirs.add(s.artifact.endsWith('/') ? s.artifact : path.posix.dirname(s.artifact) + '/');
  for (const i of state.inputs) if (i.path) dirs.add(i.path.replace(/\\/g, '/'));
  return [...dirs];
}

/** Gate 4's preconditions and the detected commands. */
export function implementationPreflight(workspace: string): ImplementationPreflight {
  const store = new PipelineStateStore(workspace);
  let state: PipelineState | undefined;
  let damaged: string | undefined;
  try {
    state = store.load();
  } catch (err: any) {
    damaged = String(err?.message ?? err);
  }
  const stats = store.tasks();
  const checks: PreflightCheck[] = [];

  // Stage 4 done and not stale (and every stage and gate before it), and no input changed since it was inventoried.
  const notReady = !state ? (damaged ?? 'no pipeline state') : backlogNotReady(state);
  const changed = state ? findStaleInputs(store.workspace, state).map((i) => `${i.name}: ${i.reason}`) : [];
  checks.push({ key: 'stage4', state: notReady || changed.length > 0 ? 'fail' : 'ok', items: [...(notReady ? [notReady] : []), ...changed] });

  // The cross-spec check: a failure blocks; a check nobody recorded yet is a warning.
  const cross = computeChecks(stats, state?.specs ?? [], state?.checks ?? []);
  const failed = cross.filter((c) => c.state === 'fail');
  const unknown = cross.filter((c) => c.state === 'unknown');
  checks.push({ key: 'checks', state: failed.length > 0 ? 'fail' : unknown.length > 0 ? 'warn' : 'ok', items: [...failed, ...unknown].map((c) => c.key) });

  // A clean working tree, so each change can be put down to a task. Without git, changes cannot be told apart: a warning.
  const inside = git(workspace, ['rev-parse', '--is-inside-work-tree'])?.trim() === 'true';
  let branch: string | undefined;
  if (!inside) checks.push({ key: 'tree', state: 'warn', items: ['not a git repository'] });
  else {
    branch = git(workspace, ['rev-parse', '--abbrev-ref', 'HEAD'])?.trim() || undefined;
    const ignore = state ? pipelinePaths(state) : [];
    const dirty = (git(workspace, ['status', '--porcelain', '-uall']) ?? '')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop()!)
      .filter((file) => !ignore.some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p)));
    checks.push({ key: 'tree', state: dirty.length > 0 ? 'fail' : 'ok', items: dirty.slice(0, 20) });
  }

  // An order exists: tasks, no cycle, every dependency a task.
  const unresolved = stats.files.flatMap((f) => f.tasks.flatMap((t) => t.unresolvedDependsOn.map((d) => `${f.slug}: ${t.id ?? t.title} -> ${d}`)));
  const orderItems = [...(stats.taskCount === 0 ? ['no tasks in docs/tasks'] : []), ...(stats.cycle.length > 0 ? [stats.cycle.join(' -> ')] : []), ...unresolved];
  checks.push({ key: 'order', state: orderItems.length > 0 ? 'fail' : 'ok', items: orderItems });

  return { checks, ready: checks.every((c) => c.state !== 'fail'), detected: detectProjectCommands(workspace), git: { repo: inside, ...(branch ? { branch } : {}) } };
}
