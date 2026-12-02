/**
 * Unit tests for stage 5's pure logic in the page: the sixth step of the stepper, the chip and "Retomar", which screen shows,
 * gate 4's choices (scope, commands), the run view (tasks by spec, the current task's steps, the gate it stopped at) and the
 * sidebar chip. Views are built from real states made by core's own store, over the golden backlog.
 * Run from desktop/: `npm run test:impl-logic`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EMBRAPII_FLOW, PipelineStateStore, buildReport, getPipelineStatus, orderedTasks, slicesOf } from 'alia-harness/core';
import type { PipelineBrief, PipelineView } from '../src/shared/ipc';
import { canResume, runChip, stepperFor } from '../src/renderer/src/lib/pipelineRun';
import { canStart, commandsToSend, implScreenFor, implementationRun, initialCommands, rowStatusText, scopeChoices, scopeText, stepsOf } from '../src/renderer/src/lib/implementation';
import { chipFor } from '../src/renderer/src/lib/pipelineChip';

let failures = 0;
function check(name: string, cond: boolean, extra = '') {
  if (cond) console.log(`  ✔ ${name}`);
  else {
    failures++;
    console.log(`  ✘ ${name} ${extra}`);
  }
}

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'alia-impl-ui-'));
fs.cpSync(path.resolve('..', 'scripts', 'fixtures', 'pipeline', 'docs'), path.join(ws, 'docs'), { recursive: true });
const store = new PipelineStateStore(ws);
const apply = (ops: unknown[]) => {
  const r = store.apply(ops);
  if (!r.ok) throw new Error(r.error);
};
const view = (): PipelineView => {
  const state = store.load();
  const stats = store.tasks();
  const tasks = orderedTasks(stats);
  return { flow: EMBRAPII_FLOW, status: getPipelineStatus(ws), state, artifacts: [], markdownExists: true, ...(state ? { report: buildReport(state, stats) } : {}), backlog: { tasks, slices: slicesOf(tasks) } };
};
const step5 = (running = false) => stepperFor(view(), running).find((s) => s.id === '5')!;
const brief = (): PipelineBrief => {
  const s = getPipelineStatus(ws);
  const i = s.implementation;
  return { exists: true, summary: s.summary, state: 'complete', ...(i ? { implementation: { status: i.status, waiting: i.waiting, ...(i.openGate ? { gate: i.openGate.gate } : {}), done: i.done.tasks, total: i.scope.tasks } } : {}) };
};
const evidence = [{ criterion: 'c', proof: 'tests/x.spec.ts' }];

console.log('\n=== the sixth step: optional until asked for ===');
{
  apply([{ op: 'add_input', name: 'brd.pdf' }, { op: 'set_stage', stage: 1, status: 'running' }]);
  const s = step5();
  check('while the pipeline runs: optional, on demand', s.state === 'optional' && s.detail === 'Opcional · sob demanda' && s.label === 'Implementação', JSON.stringify(s));
  check('the stepper has six steps', stepperFor(view(), false).length === 6);
  apply([
    { op: 'set_stage', stage: 1, status: 'done' },
    { op: 'set_gate', gate: 'G1', status: 'passed' },
    { op: 'set_stage', stage: 2, status: 'done' },
    { op: 'set_gate', gate: 'G2', status: 'passed' },
    { op: 'set_stage', stage: 3, status: 'done' },
    { op: 'set_gate', gate: 'G3', status: 'passed' },
    { op: 'set_stage', stage: 4, status: 'done' },
  ]);
  check('backlog complete: ready to start, and the report shows (no stage 5 screen)', step5().detail === 'Opcional · pronto para iniciar' && step5().state === 'optional' && implScreenFor(view()) === null);
  check('the chip and the sidebar still say the pipeline is done', runChip(view(), false)?.label === 'Pipeline concluído' && chipFor(brief())?.label === 'Concluído' && !canResume(view(), false));
}

console.log('\n=== gate 4: the configuration ===');
{
  apply([{ op: 'request_implementation', by: 'Ana' }]);
  check('requested: gate 4 shows, and the step waits on it', implScreenFor(view()) === 'setup' && step5().state === 'waiting' && step5().detail === 'Gate 4: configurar');
  check('the chip waits for the configuration; the sidebar says "Gate 4"; nothing to resume', runChip(view(), false)?.label === 'Aguardando sua configuração' && runChip(view(), false)?.tone === 'waiting' && chipFor(brief())?.label === 'Gate 4' && chipFor(brief())?.tone === 'waiting' && !canResume(view(), false));
  const c = scopeChoices(view());
  check('the default scope is the next slice, named with its tasks', c.slice?.target === '01-login-sso#Slice 1 — login corporativo ponta a ponta' && c.slice.hint === 'login-sso · Slice 1: tarefas 1.1 e 1.2', JSON.stringify(c.slice));
  check('one task, one spec, or everything not done yet', c.next?.task === '1.1' && c.tasks.length === 11 && c.tasks[3].target === 'T2.1' && c.specs.length === 4 && c.specs[0].hint === 'login-sso inteira (3 tarefas · 11 pontos)' && c.backlog.hint === '11 tarefas · 45 pontos, na ordem de dependência', JSON.stringify({ t: c.tasks[3], s: c.specs[0], b: c.backlog }));
  const pre = { checks: [], ready: true, detected: { commands: { test: 'npm test', build: 'npm run build' }, sources: ['package.json'] }, git: { repo: true } };
  const cmds = initialCommands(pre);
  check('commands start from what was found; a missing one is empty, and is not sent', cmds.test === 'npm test' && cmds.lint === '' && JSON.stringify(commandsToSend({ ...cmds, lint: '  ' })) === JSON.stringify({ test: 'npm test', build: 'npm run build' }));
  check('what the user chose before wins over what was found', initialCommands(pre, { test: 'pnpm test' }).test === 'pnpm test');
  check('start needs every precondition, and a target for a scope that names one', canStart(pre, c, { scope: 'slice', target: 'x' }) && canStart(pre, c, { scope: 'backlog' }) && !canStart(pre, c, { scope: 'task' }) && !canStart({ ...pre, ready: false }, c, { scope: 'backlog' }));
}

console.log('\n=== the run ===');
{
  apply([
    { op: 'set_implementation', scope: 'backlog', commits: true, branching: 'per_slice', commands: { test: 'npm test' }, status: 'running' },
    { op: 'set_impl_task', task: '1.1', spec: '01-login-sso', status: 'done', evidence, checks: [{ key: 'task_tests', status: 'pass' }], commit: 'abc1234' },
    { op: 'set_impl_task', task: '1.2', spec: '01-login-sso', status: 'in_progress', step: 'tests', plan: ['src/a.ts novo -> critério 1'] },
  ]);
  check('running: the run shows, the step is active while the model works and counts what is done', implScreenFor(view()) === 'run' && step5(true).state === 'active' && step5(true).detail === '1 de 11' && step5(false).state === 'pending');
  check('the chip names the task while it works; paused, it can be resumed', runChip(view(), true)?.label === 'Implementando a tarefa 1.2' && runChip(view(), false)?.label === 'Implementação pausada' && canResume(view(), false) && !canResume(view(), true));
  check('the sidebar shows the progress', chipFor(brief())?.label === 'Etapa 5 · 1/11' && chipFor(brief())?.tone === 'running');
  const run = implementationRun(view())!;
  check('the closed task, with its record', run.closed.length === 1 && run.closed[0].task.task === '1.1' && run.closed[0].record?.commit === 'abc1234');
  check('a done task with unticked criteria says how many lack evidence', rowStatusText(run.closed[0]) === 'Concluída · 2 critérios sem evidência', rowStatusText(run.closed[0]));
  check('the current task, at its step: earlier steps done, later ones waiting', run.current?.row.task.task === '1.2' && run.current.steps.map((s) => s.state).join() === 'done,done,active,waiting,waiting,waiting,waiting', JSON.stringify(run.current?.steps));
  check('the tasks are grouped by spec', run.groups.map((g) => g.label).join() === 'login-sso,consultar-pedidos,abrir-chamado,acesso-parceiros' && run.groups[0].rows.map((r) => r.status).join() === 'done,in_progress,todo');
  check('the scope reads in words', scopeText(run.config) === 'todo o backlog' && scopeText({ scope: 'slice', target: '01-login-sso#Slice 1 — x', commits: false, branching: 'current', commands: {} }) === 'uma fatia (login-sso · Slice 1)');
  check('every step done for a done task', stepsOf(run.closed[0].record, false).every((s) => s.state === 'done'));
}

console.log('\n=== a gate stops it ===');
{
  apply([
    { op: 'set_impl_task', task: '1.2', spec: '01-login-sso', status: 'done', evidence },
    { op: 'set_impl_task', task: 'Perfis e permissões de parceiro', spec: '04-acesso-parceiros', status: 'blocked', step: 'plan', reason: 'O plano passa do tamanho da tarefa' },
    {
      op: 'raise_impl_gate',
      id: 'c-4.1',
      gate: 'C',
      task: 'Perfis e permissões de parceiro',
      spec: '04-acesso-parceiros',
      prompt: 'O filtro precisa entrar na camada anticorrupção do CRM.',
      options: [
        { id: 'split', label: 'Dividir a tarefa', route: 'tasks', recommended: true },
        { id: 'stop', label: 'Parar aqui', route: 'stop' },
      ],
    },
  ]);
  const v = view();
  check('the step and the chip wait for the decision', step5().state === 'waiting' && step5().detail === '2 de 11 · Gate C' && runChip(v, false)?.label === 'Aguardando sua decisão' && !canResume(v, false));
  check('the sidebar says which gate', chipFor(brief())?.label === 'Gate C' && chipFor(brief())?.tone === 'waiting');
  const run = implementationRun(v)!;
  check('the run shows the gate, and the task stopped at it', run.gate?.id === 'c-4.1' && run.current?.row.task.title === 'Perfis e permissões de parceiro' && run.current.row.status === 'gate' && run.current.steps.map((s) => s.state).slice(0, 3).join() === 'done,stopped,waiting');
  const rows = run.groups[3].rows;
  check('in the list: stopped at the gate, and the task that depends on it waits for it', rowStatusText(rows[0]) === 'Parada no Gate C' && rows[1].status === 'waiting' && rowStatusText(rows[1]) === 'Aguardando a Perfis e permissões de parceiro', JSON.stringify(rows.map(rowStatusText)));
  apply([{ op: 'resolve_impl_gate', id: 'c-4.1', answer: 'stop', by: 'Ana' }]);
  check('stopped: the report shows again, and the step says it stopped', implScreenFor(view()) === null && step5().state === 'optional' && step5().detail === 'Parada · 2 de 11' && runChip(view(), false)?.label === 'Pipeline concluído');
}

console.log('\n=== stage 4 sent back: the step waits for the backlog ===');
{
  apply([{ op: 'request_implementation' }, { op: 'set_implementation', status: 'running' }, { op: 'set_stage', stage: 4, status: 'stale', reason: 'Gate C: dividir a 4.1' }]);
  check('with the backlog to redo, stage 5 waits for it, and no stage 5 screen shows', step5().state === 'pending' && step5().detail === '2 de 11 · aguarda as etapas' && implScreenFor(view()) === null);
}

fs.rmSync(ws, { recursive: true, force: true });
if (failures > 0) {
  console.log(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll stage 5 logic checks passed.');
