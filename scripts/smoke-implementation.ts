/**
 * Stage 5 (optional): implementing the backlog with tasks-to-implementation. The state's rules (it is requested only after
 * stage 4 and every gate, configured before it runs, a task is done only with evidence, commits only when opted in, gates with
 * options and routes), the order and scope of the tasks, the summary the app shows, the commands detected from a project, the
 * preconditions of gate 4, and what the model is told.
 * Run: `npm run test:implementation`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PipelineStateStore, renderStateMd } from '../src/core/pipeline/pipelineState.js';
import { getPipelineStatus } from '../src/core/pipeline/pipelineStatus.js';
import { summarizeTasks } from '../src/core/pipeline/taskStats.js';
import { implementationDecisionPrompt, implementationStartPrompt, implementationSummary, orderedTasks, shortSlice, slicesOf, tasksInScope } from '../src/core/pipeline/implementation.js';
import { detectProjectCommands, implementationPreflight } from '../src/core/pipeline/implementationPreflight.js';

let failures = 0;
function check(name: string, cond: boolean, extra = '') {
  if (cond) console.log(`  ✔ ${name}`);
  else {
    failures++;
    console.log(`  ✘ ${name} ${extra}`);
  }
}

const FIXTURES = path.resolve('scripts', 'fixtures', 'pipeline');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alia-impl-'));
let n = 0;
const mk = () => {
  const dir = path.join(tmp, `ws-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const withTasks = () => {
  const dir = mk();
  fs.cpSync(path.join(FIXTURES, 'docs'), path.join(dir, 'docs'), { recursive: true });
  return dir;
};
const NOW = new Date('2026-12-01T12:00:00.000Z');
const store = (ws: string) => new PipelineStateStore(ws, { now: () => NOW });
const ok = (ws: string, ops: unknown[]) => {
  const r = store(ws).apply(ops);
  if (!r.ok) throw new Error(r.error);
  return r.state;
};
const err = (ws: string, ops: unknown[]): string => {
  const r = store(ws).apply(ops);
  return r.ok ? '' : r.error;
};
/** Every stage done and every gate passed: the backlog is ready for stage 5. */
const COMPLETE = [
  { op: 'set_stage', stage: 1, status: 'done' },
  { op: 'set_gate', gate: 'G1', status: 'passed' },
  { op: 'set_stage', stage: 2, status: 'done' },
  { op: 'set_gate', gate: 'G2', status: 'passed' },
  { op: 'set_stage', stage: 3, status: 'done' },
  { op: 'set_gate', gate: 'G3', status: 'passed' },
  { op: 'set_stage', stage: 4, status: 'done' },
];
const CONFIG = { op: 'set_implementation', scope: 'backlog', commits: false, branching: 'current', commands: { test: 'npm test', lint: 'npm run lint', build: 'npm run build' }, by: 'Newton' };
const evidence = [{ criterion: 'O cliente é registrado', proof: 'tests/oidc.spec.ts' }];

console.log('\n=== stage 5 is requested only after the backlog is ready ===');
{
  const ws = withTasks();
  ok(ws, [{ op: 'set_stage', stage: 1, status: 'running' }]);
  check('it cannot be requested before stage 4 is done', /stage 1 is running, not done/.test(err(ws, [{ op: 'request_implementation' }])), err(ws, [{ op: 'request_implementation' }]));
  ok(ws, COMPLETE.slice(0, 6));
  ok(ws, [{ op: 'set_stage', stage: 4, status: 'done' }]);
  const before = store(ws).load()!;
  check('a complete pipeline has no implementation, and its STATE.md has no stage 5', !before.implementation && !renderStateMd(before).includes('stage 5') && !renderStateMd(before).includes('5 (optional)'));
  const s = ok(ws, [{ op: 'request_implementation', by: 'Newton' }]);
  check('requested: stage 5 waits for its configuration (gate 4)', s.implementation?.status === 'configuring' && s.implementation.requestedBy === 'Newton' && s.implementation.tasks.length === 0);
  check('nothing runs before it is configured', /before it is configured/.test(err(ws, [{ op: 'set_implementation', status: 'running' }])));
  check('a task is not recorded while it is being configured', /not running/.test(err(ws, [{ op: 'set_impl_task', task: '1.1', status: 'in_progress' }])));
  check('the pipeline is still complete: stage 5 does not change what comes next', getPipelineStatus(ws).next.kind === 'complete');
  const st = getPipelineStatus(ws);
  check('the status says stage 5 waits for the configuration', st.implementation?.waiting === 'configure' && st.implementation.status === 'configuring' && /waits for its configuration/.test(st.summary), st.summary);
  check('the resume prompt tells the model not to start it', /configuring stage 5 in the app/.test(st.resumePrompt) && /Do not start it/.test(st.resumePrompt));
  ok(ws, [{ op: 'cancel_implementation' }]);
  check('cancelled before anything was done: the request is gone', store(ws).load()!.implementation === undefined);
}

console.log('\n=== the configuration (gate 4) ===');
{
  const ws = withTasks();
  ok(ws, [...COMPLETE, { op: 'request_implementation' }]);
  check('a slice scope needs a target', /needs a "target"/.test(err(ws, [{ op: 'set_implementation', scope: 'slice' }])));
  check('scope, commits and branching are checked', /"scope" must be/.test(err(ws, [{ op: 'set_implementation', scope: 'everything' }])) && /"commits" must be/.test(err(ws, [{ op: 'set_implementation', scope: 'backlog', commits: 'yes' }])) && /"branching" must be/.test(err(ws, [{ op: 'set_implementation', scope: 'backlog', branching: 'feature' }])));
  const s = ok(ws, [{ ...CONFIG, status: 'running' }]);
  check('configured and running, with the commands it was given (a missing one stays absent)', s.implementation?.status === 'running' && s.implementation.config?.scope === 'backlog' && s.implementation.config.commits === false && s.implementation.config.commands.test === 'npm test' && s.implementation.config.commands.typecheck === undefined && s.implementation.config.by === 'Newton');
  const s2 = ok(ws, [{ op: 'set_implementation', commands: { typecheck: 'npx tsc --noEmit', lint: '' } }]);
  check('a command can be added, or cleared with an empty string', s2.implementation?.config?.commands.typecheck === 'npx tsc --noEmit' && s2.implementation.config.commands.lint === undefined && s2.implementation.config.commands.test === 'npm test');
  check('a running stage 5 cannot be requested again', /already running/.test(err(ws, [{ op: 'request_implementation' }])));
  const md = renderStateMd(store(ws).load()!);
  check('STATE.md gets a stage 5 row and its section', md.includes('| 5 (optional) | tasks-to-implementation | running |') && md.includes('## Implementation (stage 5)') && md.includes('**Scope:** backlog') && md.includes('typecheck `npx tsc --noEmit`'), md);
}

console.log('\n=== tasks: evidence before done, commits only when opted in ===');
{
  const ws = withTasks();
  ok(ws, [...COMPLETE, { op: 'request_implementation' }, { ...CONFIG, status: 'running' }]);
  ok(ws, [{ op: 'set_impl_task', task: '1.1', spec: '01-login-sso', title: 'Configurar cliente OIDC', status: 'in_progress', step: 'plan', plan: ['src/oidc.ts novo -> critério 1'] }]);
  check('a task moves through the steps, keeping what it already had', (() => {
    const s = ok(ws, [{ op: 'set_impl_task', task: '1.1', step: 'verify', checks: [{ key: 'task_tests', status: 'pass' }, { key: 'lint', status: 'pass' }] }]);
    const t = s.implementation!.tasks[0];
    return t.step === 'verify' && t.plan.length === 1 && t.checks.length === 2 && t.spec === '01-login-sso' && t.title === 'Configurar cliente OIDC';
  })());
  check('a task is not done without evidence', /only with evidence/.test(err(ws, [{ op: 'set_impl_task', task: '1.1', status: 'done' }])));
  check('nor with a failing check', /failing check/.test(err(ws, [{ op: 'set_impl_task', task: '1.1', status: 'done', evidence, checks: [{ key: 'build', status: 'fail' }] }])));
  check('a commit is refused when the user did not opt in', /did not opt in to commits/.test(err(ws, [{ op: 'set_impl_task', task: '1.1', commit: 'abc123' }])));
  check('malformed evidence or checks are refused', /"evidence" must be/.test(err(ws, [{ op: 'set_impl_task', task: '1.1', evidence: [{ criterion: 'x' }] }])) && /"checks" must be/.test(err(ws, [{ op: 'set_impl_task', task: '1.1', checks: [{ key: 'lint', status: 'ok' }] }])));
  const done = ok(ws, [{ op: 'set_impl_task', task: '1.1', status: 'done', evidence }]);
  check('with evidence it is done, at the closing step', done.implementation!.tasks[0].status === 'done' && done.implementation!.tasks[0].step === 'close');
  check('a blocked task needs a reason', /needs a "reason"/.test(err(ws, [{ op: 'set_impl_task', task: '1.2', status: 'blocked' }])));
  ok(ws, [{ op: 'set_implementation', commits: true }]);
  check('after opting in, the commit is recorded', ok(ws, [{ op: 'set_impl_task', task: '1.1', commit: 'abc123' }]).implementation!.tasks[0].commit === 'abc123');
}

console.log('\n=== gates A-E: the user decides, the app routes ===');
{
  const ws = withTasks();
  ok(ws, [...COMPLETE, { op: 'request_implementation' }, { ...CONFIG, status: 'running' }]);
  const gate = {
    op: 'raise_impl_gate',
    id: 'c-4.1',
    gate: 'C',
    task: 'Perfis e permissões de parceiro',
    spec: '04-acesso-parceiros',
    prompt: 'O filtro precisa entrar também na camada anticorrupção do CRM.',
    detail: 'Nenhum código desta tarefa foi escrito.',
    options: [
      { id: 'split', label: 'Dividir a tarefa', recommended: true, route: 'tasks' },
      { id: 'spec', label: 'Revisar a spec', route: 'specs' },
      { id: 'stop', label: 'Parar aqui', route: 'stop' },
    ],
  };
  check('a gate needs a known kind and at least two options', /"gate" must be one of/.test(err(ws, [{ ...gate, gate: 'Z' }])) && /at least two/.test(err(ws, [{ ...gate, options: [gate.options[0]] }])));
  check('an option back to the specs needs the spec', /needs the gate's "spec"/.test(err(ws, [{ ...gate, spec: undefined }])));
  check('an unknown route is refused', /"route" must be/.test(err(ws, [{ ...gate, options: [{ id: 'a', label: 'A', route: 'elsewhere' }, gate.options[1]] }])));
  ok(ws, [gate, { op: 'set_impl_task', task: 'Perfis e permissões de parceiro', spec: '04-acesso-parceiros', status: 'blocked', step: 'plan', reason: 'Gate C' }]);
  const st = getPipelineStatus(ws);
  check('the status waits for the decision, naming the gate and the task', st.implementation?.waiting === 'gate' && st.implementation.openGate?.gate === 'C' && st.implementation.openGate.id === 'c-4.1' && st.implementation.current?.step === 'plan' && st.implementation.blocked === 1);
  check('the resume prompt tells the model not to decide the gate', /waits for the user's decision in the app/.test(st.resumePrompt) && /do not decide the gate yourself/.test(st.resumePrompt));
  check('stage 5 cannot be done while a gate is open', /while a gate is open/.test(err(ws, [{ op: 'set_implementation', status: 'done' }])));
  check('the blocked task cannot be closed while its gate is open', /open gate/.test(err(ws, [{ op: 'set_impl_task', task: 'Perfis e permissões de parceiro', status: 'done', evidence }])));
  check('STATE.md lists the open gate', renderStateMd(store(ws).load()!).includes('| C (c-4.1) | Perfis e permissões de parceiro |'));
  const s = ok(ws, [{ op: 'resolve_impl_gate', id: 'c-4.1', answer: 'stop', by: 'Newton' }]);
  const g = s.implementation!.gates[0];
  check('the decision is recorded with its label, and "stop" stops stage 5', g.status === 'answered' && g.answerLabel === 'Parar aqui' && g.by === 'Newton' && s.implementation!.status === 'stopped');
  check('a decided gate is not decided again', /already decided/.test(err(ws, [{ op: 'resolve_impl_gate', id: 'c-4.1', answer: 'split' }])));
  const again = ok(ws, [{ op: 'request_implementation' }]);
  check('stopped work can be requested again, keeping what was done and the configuration', again.implementation?.status === 'configuring' && again.implementation.tasks.length === 1 && again.implementation.config?.scope === 'backlog');
  ok(ws, [{ op: 'cancel_implementation' }]);
  check('cancelling a request with work behind it keeps the work, stopped', store(ws).load()!.implementation?.status === 'stopped');
}

console.log('\n=== order, slices and scope ===');
{
  const stats = summarizeTasks(FIXTURES);
  const order = orderedTasks(stats);
  check('every task, in dependency order (which the golden files already follow)', order.map((t) => t.task).join(',') === '1.1,1.2,1.3,T2.1,T2.2,T2.3,3.1,3.2,3.3,Perfis e permissões de parceiro,Convite de parceiro', order.map((t) => t.task).join(','));
  check('a task carries its spec, points, criteria and what it waits for', order[1].spec === '01-login-sso' && order[1].points === 5 && order[1].criteria.total === 1 && order[1].dependsOn[0].task === '1.1');
  const reversed = { ...stats, files: [...stats.files].reverse() };
  const r = orderedTasks(reversed).map((t) => t.task);
  check('files out of order still give a valid order', r.indexOf('1.2') < r.indexOf('Perfis e permissões de parceiro') && r.indexOf('T2.1') < r.indexOf('Perfis e permissões de parceiro') && r.indexOf('1.1') < r.indexOf('1.2'), r.join(','));
  const slices = slicesOf(order);
  check('slices in order, with their tasks', slices[0].target === '01-login-sso#Slice 1 — login corporativo ponta a ponta' && slices[0].tasks.join() === '1.1,1.2' && slices.length === 8, JSON.stringify(slices.map((s) => s.target)));
  check('a slice reads short', shortSlice('Slice 1 — login corporativo ponta a ponta') === 'Slice 1' && shortSlice('Fatia 2') === 'Fatia 2');
  check('scope: a slice, a spec, a task, the backlog', tasksInScope(order, { scope: 'slice', target: slices[0].target }).length === 2 && tasksInScope(order, { scope: 'spec', target: '04-acesso-parceiros' }).length === 2 && tasksInScope(order, { scope: 'task', target: '2.1' }).map((t) => t.task).join() === 'T2.1' && tasksInScope(order, { scope: 'backlog' }).length === 11);
}

console.log('\n=== the summary the app shows ===');
{
  const ws = withTasks();
  ok(ws, [...COMPLETE, { op: 'request_implementation' }, { ...CONFIG, status: 'running' }]);
  ok(ws, [
    { op: 'set_impl_task', task: '1.1', spec: '01-login-sso', status: 'done', evidence },
    { op: 'set_impl_task', task: '1.2', spec: '01-login-sso', status: 'done', evidence },
    { op: 'set_impl_task', task: '2.1', status: 'in_progress', step: 'tests' },
  ]);
  const s = implementationSummary(store(ws).load()!, summarizeTasks(ws))!;
  check('done and in scope, in tasks and points', s.done.tasks === 2 && s.done.points === 8 && s.scope.tasks === 11 && s.scope.points === 45, JSON.stringify(s));
  check('criteria of done tasks still unticked in the files count as without evidence', s.criteriaWithoutEvidence === 3, String(s.criteriaWithoutEvidence));
  const file = path.join(ws, 'docs', 'tasks', '01-login-sso-tasks.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/- \[ \]/g, '- [x]'));
  check('ticked by the skill: no criterion without evidence', implementationSummary(store(ws).load()!, summarizeTasks(ws))!.criteriaWithoutEvidence === 0);
  check('the current task is the one in progress ("2.1" is "T2.1")', s.current?.task === '2.1' && s.current.step === 'tests');
  ok(ws, [{ op: 'set_implementation', scope: 'slice', target: '01-login-sso#Slice 1 — login corporativo ponta a ponta' }]);
  const sl = implementationSummary(store(ws).load()!, summarizeTasks(ws))!;
  check('a slice scope counts only its tasks', sl.scope.tasks === 2 && sl.scope.points === 8 && sl.done.tasks === 2);
  const st = getPipelineStatus(ws);
  check('the status summary carries stage 5', /stage 5 is running, 2 of 2 tasks done/.test(st.summary), st.summary);
  check('a running stage 5 is resumed with its configuration and how to record it', /Stage 5 \(implementation, optional\) is running/.test(st.resumePrompt) && /set_impl_task/.test(st.resumePrompt) && /Commits: no/.test(st.resumePrompt));
}

console.log('\n=== what the model is told ===');
{
  const ws = withTasks();
  ok(ws, [...COMPLETE, { op: 'request_implementation' }, { ...CONFIG, scope: 'spec', target: '01-login-sso', commits: true, branching: 'per_slice', status: 'running' }, { op: 'set_impl_task', task: '1.1', spec: '01-login-sso', status: 'done', evidence }]);
  const state = store(ws).load()!;
  const p = implementationStartPrompt(state, summarizeTasks(ws));
  check('the skill, the scope, commits, branch and commands', p.includes('`tasks-to-implementation`') && p.includes('every task of the spec "01-login-sso"') && p.includes('one commit per finished task') && p.includes('a new branch for each slice') && p.includes('test `npm test`'));
  check('a missing command is to be asked, never invented', /typecheck not found in the project \(ask the user/.test(p));
  check('what is done is not redone; how to record and when to stop', p.includes('Already done, with evidence (do not redo): 1.1 (01-login-sso)') && p.includes('raise_impl_gate') && p.includes('Never decide a gate yourself'));
  ok(ws, [{ op: 'raise_impl_gate', id: 'd-1.2', gate: 'D', task: '1.2', prompt: 'Travou', options: [{ id: 'go', label: 'Tentar outra abordagem', route: 'continue' }, { id: 'stop', label: 'Parar', route: 'stop' }] }, { op: 'resolve_impl_gate', id: 'd-1.2', answer: 'go', by: 'Ana' }]);
  const gate = store(ws).load()!.implementation!.gates[0];
  check('a decision is passed on with the rest', /decided gate D \(d-1.2\) at task 1.2: "Tentar outra abordagem", by Ana/.test(implementationDecisionPrompt(store(ws).load()!, summarizeTasks(ws), gate)));
}

console.log('\n=== the project commands ===');
{
  const node = mk();
  fs.writeFileSync(path.join(node, 'package.json'), JSON.stringify({ scripts: { test: 'vitest', lint: 'eslint .', build: 'vite build' }, devDependencies: { typescript: '5' } }));
  fs.writeFileSync(path.join(node, 'tsconfig.json'), '{}');
  fs.writeFileSync(path.join(node, 'package-lock.json'), '{}');
  const d = detectProjectCommands(node);
  check('npm: from package.json and the lockfile; typecheck from tsconfig and typescript', d.commands.test === 'npm test' && d.commands.lint === 'npm run lint' && d.commands.build === 'npm run build' && d.commands.typecheck === 'npx tsc --noEmit' && d.sources.join() === 'package.json,package-lock.json', JSON.stringify(d));
  fs.rmSync(path.join(node, 'package-lock.json'));
  fs.writeFileSync(path.join(node, 'pnpm-lock.yaml'), '');
  fs.writeFileSync(path.join(node, 'package.json'), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1', typecheck: 'tsc' } }));
  const p = detectProjectCommands(node);
  check('pnpm, and the npm init placeholder is not a test command', p.commands.test === undefined && p.commands.typecheck === 'pnpm typecheck' && p.commands.lint === undefined, JSON.stringify(p));
  const py = mk();
  fs.writeFileSync(path.join(py, 'pyproject.toml'), '[tool.pytest.ini_options]\n[tool.ruff]\n[tool.mypy]\n');
  check('python', JSON.stringify(detectProjectCommands(py).commands) === JSON.stringify({ test: 'pytest', lint: 'ruff check .', typecheck: 'mypy .' }));
  const go = mk();
  fs.writeFileSync(path.join(go, 'go.mod'), 'module x');
  check('go', detectProjectCommands(go).commands.test === 'go test ./...');
  check('nothing recognised: no commands, nothing guessed', JSON.stringify(detectProjectCommands(mk())) === JSON.stringify({ commands: {}, sources: [] }));
}

console.log('\n=== gate 4 preconditions ===');
{
  const ws = withTasks();
  ok(ws, [{ op: 'set_stage', stage: 1, status: 'running' }]);
  const early = implementationPreflight(ws);
  check('before stage 4: it fails, saying why', early.checks.find((c) => c.key === 'stage4')?.state === 'fail' && !early.ready);
  ok(ws, [{ op: 'set_stage', stage: 1, status: 'done' }, ...COMPLETE.slice(1), { op: 'set_check', key: 'coverage', status: 'pass' }]);
  const noGit = implementationPreflight(ws);
  check('without git: the tree is a warning, not a failure; the rest passes', noGit.checks.find((c) => c.key === 'tree')?.state === 'warn' && noGit.ready && !noGit.git.repo, JSON.stringify(noGit.checks));
  check('a cross-spec check nobody could judge (no spec summaries) is a warning, and an order exists', noGit.checks.find((c) => c.key === 'checks')?.state === 'warn' && noGit.checks.find((c) => c.key === 'checks')!.items.join() === 'story_dependencies' && noGit.checks.find((c) => c.key === 'order')?.state === 'ok', JSON.stringify(noGit.checks));
  let hasGit = true;
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
  } catch {
    hasGit = false;
  }
  if (hasGit) {
    const g = (...args: string[]) => execFileSync('git', args, { cwd: ws, stdio: 'ignore' });
    g('init', '-q');
    const clean = implementationPreflight(ws);
    check('in git, the pipeline\'s own files do not make the tree dirty', clean.git.repo && clean.checks.find((c) => c.key === 'tree')?.state === 'ok', JSON.stringify(clean.checks));
    fs.mkdirSync(path.join(ws, 'src'));
    fs.writeFileSync(path.join(ws, 'src', 'app.ts'), 'x');
    const dirty = implementationPreflight(ws);
    check('a change to the code does, and is named', dirty.checks.find((c) => c.key === 'tree')?.state === 'fail' && dirty.checks.find((c) => c.key === 'tree')!.items.includes('src/app.ts') && !dirty.ready, JSON.stringify(dirty.checks));
  } else console.log('  (git not found: skipped the working tree checks)');
  ok(ws, [{ op: 'set_check', key: 'coverage', status: 'fail', detail: 'critério sem tarefa' }]);
  check('a failed cross-spec check blocks', implementationPreflight(ws).checks.find((c) => c.key === 'checks')?.state === 'fail');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures === 0 ? '\nAll implementation checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
