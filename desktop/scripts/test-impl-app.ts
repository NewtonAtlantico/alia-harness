/**
 * Stage 5 (optional implementation) in the REAL built app, against a fake model endpoint: from the final report, "Implementar"
 * opens gate 4 with the preconditions checked in the project (a git repository), the commands found in package.json (the
 * missing one typed in), and the scope, commits and branch; "Iniciar implementação" starts tasks-to-implementation with that
 * configuration; the model records two tasks and stops at gate C; the run view and the side panel show it; the decision sends
 * the pipeline back to stage 4. Run from desktop/: `npm run test:impl-app` (builds first).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PipelineStateStore } from 'alia-harness/core';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { makePdf } from '../../scripts/lib/pdfFixture';
import { startFakeServer } from './lib/fakeServer';

let failures = 0;
function check(name: string, cond: boolean, extra = '') {
  if (cond) console.log(`  ✔ ${name}`);
  else {
    failures++;
    console.log(`  ✘ ${name} ${extra}`);
  }
}

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!fs.existsSync(path.join(desktop, 'out', 'main', 'index.js'))) {
  console.error('The app is not built. Run `npm run build` in desktop/ first.');
  process.exit(2);
}

const KEY = 'sk-test-IMPLKEY-12345678';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alia-impl-app-'));
const project = path.join(tmp, 'projeto');
fs.mkdirSync(project, { recursive: true });
fs.cpSync(path.resolve(desktop, '..', 'scripts', 'fixtures', 'pipeline', 'docs'), path.join(project, 'docs'), { recursive: true });
// A project with its own commands (no typecheck) and a lockfile, committed: the working tree is clean for stage 5.
fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'portal', scripts: { test: 'vitest run', lint: 'eslint .', build: 'vite build' } }, null, 2));
fs.writeFileSync(path.join(project, 'package-lock.json'), '{}');
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', ...args], { cwd: project, stdio: 'ignore' });
git('init', '-q');
git('add', 'package.json', 'package-lock.json');
git('commit', '-q', '-m', 'init');
const outside = path.join(tmp, 'downloads');
fs.mkdirSync(outside);
const brd = path.join(outside, 'BRD.pdf');
fs.writeFileSync(brd, makePdf([['Requisitos do portal']]));
const store = () => new PipelineStateStore(project);

const slugs = ['01-login-sso', '02-consultar-pedidos', '03-abrir-chamado', '04-acesso-parceiros'];
const doneOps = [
  ...[1, 2, 3, 4].flatMap((n) => [{ op: 'set_stage', stage: n, status: 'running' }, { op: 'set_stage', stage: n, status: 'done' }, ...(n < 4 ? [{ op: 'set_gate', gate: `G${n}`, status: 'passed' }] : [])]),
  ...slugs.map((slug, i) => ({ op: 'set_spec', slug, title: ['Login com SSO', 'Consultar pedidos', 'Abrir chamado', 'Acesso de parceiros'][i], persona: 'Cliente', depends_on: i === 0 ? [] : i === 3 ? ['01-login-sso', '02-consultar-pedidos'] : ['01-login-sso'] })),
  ...slugs.map((spec) => ({ op: 'set_spec_review', spec, status: 'reviewed', by: 'Ana', date: '2026-11-18' })),
  { op: 'set_gate', gate: 'G3', status: 'passed' },
  { op: 'set_check', key: 'coverage', status: 'pass' },
];
const evidence = [{ criterion: 'O cliente é registrado', proof: 'tests/oidc.spec.ts' }];
const implOps = [
  { op: 'set_impl_task', task: '1.1', spec: '01-login-sso', title: 'Configurar cliente OIDC', status: 'done', evidence, checks: [{ key: 'task_tests', status: 'pass' }, { key: 'lint', status: 'pass' }, { key: 'build', status: 'pass' }], reviews: [{ skill: 'code-review', result: 'aprovado' }], commit: 'a1b2c3d' },
  { op: 'set_impl_task', task: '1.2', spec: '01-login-sso', title: 'Fluxo de login e callback', status: 'done', evidence, commit: 'b2c3d4e' },
  { op: 'set_impl_task', task: 'Perfis e permissões de parceiro', spec: '04-acesso-parceiros', status: 'blocked', step: 'plan', reason: 'O plano passa do tamanho da tarefa', plan: ['src/partners/profile.ts novo -> critério 1', 'src/crm/acl/customers.ts alterar -> critério 1'] },
  {
    op: 'raise_impl_gate',
    id: 'c-4.1',
    gate: 'C',
    task: 'Perfis e permissões de parceiro',
    spec: '04-acesso-parceiros',
    prompt: 'Para o parceiro ver só os clientes vinculados, o filtro precisa entrar também na camada anticorrupção do CRM.',
    detail: 'Nenhum código desta tarefa foi escrito.',
    options: [
      { id: 'split', label: 'Dividir a tarefa', detail: 'spec-to-tasks divide a tarefa', recommended: true, route: 'tasks' },
      { id: 'spec', label: 'Revisar a spec acesso-parceiros', route: 'specs' },
      { id: 'stop', label: 'Parar a implementação aqui', route: 'stop' },
    ],
  },
];

const server = await startFakeServer(
  [
    /* 1 */ { toolCalls: [{ name: 'pipeline_state', id: 'p1', args: { action: 'update', ops: doneOps } }] },
    /* 2 */ { content: 'Pipeline concluído: 4 specs, 11 tarefas.' },
    /* 3 (stage 5) */ { toolCalls: [{ name: 'pipeline_state', id: 'p2', args: { action: 'update', ops: implOps } }] },
    /* 4 */ { content: 'Na tarefa 4.1 parei no Gate C.' },
    /* 5 (back to stage 4) */ { content: 'Refazendo as tarefas de acesso-parceiros.' },
  ],
  { apiKey: KEY }
);
const config = path.join(tmp, 'alia-config.json');
fs.writeFileSync(config, JSON.stringify({ apiKey: KEY, apiType: 'chat-completions', models: [{ id: 'fake-model', name: 'fake', url: server.url, toolCalling: true, maxInputTokens: 128000 }] }));
const electronBinary: string = createRequire(path.join(desktop, 'package.json'))('electron');
const env = { ...process.env, ALIA_DESKTOP_DATA_DIR: path.join(tmp, 'data'), ALIA_DESKTOP_TEST: '1', ALIA_CONFIG: config, ALIA_TEST_PICK_FOLDER: project } as NodeJS.ProcessEnv;
for (const k of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'ALIA_API_KEY', 'OPENAI_API_KEY']) delete env[k];

const app: ElectronApplication = await electron.launch({ executablePath: electronBinary, args: ['.'], cwd: desktop, env });
const page: Page = await app.firstWindow();
await page.waitForLoadState('domcontentloaded');
await page.waitForSelector('.sidebar');

const call = (name: string, payload: object = {}) =>
  page.evaluate(([n, p]) => (window as any).alia.request(n, p).then((result: unknown) => ({ ok: true, result }), (err: Error) => ({ ok: false, error: String(err.message) })), [name, payload] as const) as Promise<any>;
const ok = async (name: string, payload: object = {}) => {
  const r = await call(name, payload);
  if (!r.ok) throw new Error(`${name}: ${r.error}`);
  return r.result;
};
const drop = (...files: string[]) => app.evaluate(({ BrowserWindow }, f) => (globalThis as any).__aliaTest.handleDropped(BrowserWindow.getAllWindows()[0].webContents, f), files);
const finals = (n: number) => page.waitForFunction((count) => document.querySelectorAll('.turn.assistant.final').length >= count, n, { timeout: 25000 });
const step5 = () => page.locator('[data-step="5"]');
const setup = () => page.getByTestId('impl-setup');
const chip = () => page.getByTestId('run-chip');
/** With ALIA_SHOTS set, the screens are saved there (to look at the layout). */
const shot = async (name: string, locator?: ReturnType<Page['locator']>) => {
  if (!process.env.ALIA_SHOTS) return;
  if (locator) await locator.screenshot({ path: path.join(process.env.ALIA_SHOTS, `${name}.png`) });
  else await page.screenshot({ path: path.join(process.env.ALIA_SHOTS, `${name}.png`) });
};

try {
  await ok('settings.update', { permissionMode: 'auto', displayName: 'Newton' });
  await ok('projects.pick');
  await page.getByRole('button', { name: 'Abrir pasta…' }).click();
  await page.getByRole('combobox', { name: 'Mensagem' }).waitFor({ timeout: 15000 });
  await page.getByTestId('new-pipeline').click();
  await drop(brd);
  await page.waitForFunction(() => !!document.querySelector('.input[data-state="ok"]'), undefined, { timeout: 15000 });
  await page.getByRole('button', { name: 'Iniciar pipeline' }).click();
  await finals(1);
  await page.getByTestId('final-report').waitFor({ timeout: 10000 });

  await shot('impl-0-report-next-steps', page.getByTestId('next-steps'));
  console.log('\n=== the report offers stage 5 ===');
  check('the sixth step is optional and ready to start', (await step5().getAttribute('data-state')) === 'optional' && (await step5().innerText()).includes('pronto para iniciar'));
  await page.getByTestId('implement').click();
  await setup().waitFor({ timeout: 10000 });
  check('"Implementar" opens gate 4 in place of the report', (await page.getByTestId('final-report').count()) === 0 && (await setup().innerText()).includes('Você pediu para implementar o backlog'));
  check('the chip and the step wait for the configuration', (await chip().innerText()) === 'Aguardando sua configuração' && (await step5().getAttribute('data-state')) === 'waiting' && (await step5().innerText()).includes('Gate 4: configurar'));

  console.log('\n=== gate 4 ===');
  await page.waitForFunction(() => document.querySelectorAll('[data-pre]').length === 4, undefined, { timeout: 10000 });
  const states = await page.locator('[data-pre]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-pre')}:${e.getAttribute('data-state')}`).join(' '));
  check('every precondition holds: stage 4, the cross-spec check, a clean git tree (the pipeline files do not count), the order', states === 'stage4:ok checks:ok tree:ok order:ok', states);
  const command = (k: string) => page.locator(`[data-command="${k}"] input`);
  check('the commands come from package.json and the lockfile; typecheck was not found and waits for the user', (await command('test').inputValue()) === 'npm test' && (await command('lint').inputValue()) === 'npm run lint' && (await command('build').inputValue()) === 'npm run build' && (await command('typecheck').inputValue()) === '' && (await page.locator('[data-command="typecheck"]').getAttribute('class'))!.includes('missing'));
  check('it says one is missing', (await setup().innerText()).includes('Falta um, e preciso de três escolhas suas.'));
  const scope = page.getByTestId('impl-scope');
  check('the default scope is the next slice, with its tasks', (await scope.getByRole('radio', { name: /Uma fatia/ }).isChecked()) && (await scope.innerText()).includes('login-sso · Slice 1: tarefas 1.1 e 1.2'));
  check('no commit is the default', await page.getByTestId('impl-commits').getByRole('radio', { name: /Não fazer commit/ }).isChecked());
  await shot('impl-1-gate4', setup());
  await shot('impl-1-header', page.getByTestId('pipeline-header'));
  await command('typecheck').fill('npx tsc --noEmit');
  await scope.getByRole('radio', { name: /Todo o backlog/ }).check();
  await page.getByTestId('impl-commits').getByRole('radio', { name: /Um commit por tarefa/ }).check();
  const before = server.requests.length;
  await page.getByTestId('impl-start').click();
  await finals(2);
  const sent = JSON.stringify(server.requests[before]);
  check('"Iniciar implementação" starts the skill with the configuration, and says so in the conversation', (await page.locator('.turn.user').last().innerText()).includes('Iniciar a implementação (etapa 5): todo o backlog') && sent.includes('tasks-to-implementation') && sent.includes('Scope: the whole backlog') && sent.includes('one commit per finished task') && sent.includes('typecheck `npx tsc --noEmit`'), sent.slice(0, 400));
  const config5 = store().load()!.implementation!.config!;
  check('the configuration is recorded in the user\'s name', config5.scope === 'backlog' && config5.commits && config5.commands.typecheck === 'npx tsc --noEmit' && !!config5.by && config5.by !== 'Usuário', JSON.stringify(config5));

  console.log('\n=== the run stops at gate C ===');
  const gate = page.getByTestId('impl-gate');
  await gate.waitFor({ timeout: 15000 });
  check('the step and the chip wait for the decision, with the progress', (await step5().innerText()).includes('2 de 11 · Gate C') && (await chip().innerText()) === 'Aguardando sua decisão');
  const run = page.getByTestId('impl-run');
  check('the summary and the closed tasks, the last one first', (await page.getByTestId('impl-summary').innerText()).includes('Escopo: todo o backlog, com um commit por tarefa') && (await page.getByTestId('impl-summary').innerText()).includes('2 de 11 tarefas fechadas') && (await run.locator('[data-closed]').count()) === 2);
  await run.locator('[data-closed="1.1"] summary').click();
  check('a closed task shows its evidence: the checks, criterion → proof, the review and the commit', (await run.locator('[data-closed="1.1"]').innerText()).includes('testes da tarefa ✓') && (await run.locator('[data-closed="1.1"]').innerText()).includes('tests/oidc.spec.ts') && (await run.locator('[data-closed="1.1"]').innerText()).includes('commit a1b2c3d'));
  const current = page.getByTestId('impl-current');
  check('the task it stopped at, with its plan and the step it stopped at', (await current.innerText()).includes('Perfis e permissões de parceiro') && (await current.locator('[data-step="plan"]').getAttribute('data-state')) === 'stopped' && (await current.innerText()).includes('src/crm/acl/customers.ts') && (await current.locator('[data-step="tests"]').getAttribute('data-state')) === 'waiting');
  check('the gate card: what happened, and the recommended option chosen', (await gate.innerText()).includes('Tarefa maior que o estimado') && (await gate.innerText()).includes('camada anticorrupção') && (await gate.getByRole('radio', { name: /Dividir a tarefa/ }).isChecked()) && (await gate.innerText()).includes('volta para a etapa 4'));

  await shot('impl-2-run', run);
  await page.getByTestId('panel-toggle').click();
  await page.getByRole('tab', { name: 'Pipeline' }).click();
  const progress = page.getByTestId('impl-progress');
  await progress.waitFor({ timeout: 5000 });
  check('the side panel shows the progress and every task by spec', (await progress.innerText()).includes('2 de 11 tarefas') && (await progress.innerText()).includes('1 pergunta em aberto') && (await page.getByTestId('impl-tasks').locator('[data-status="gate"]').count()) === 1 && (await page.getByTestId('impl-tasks').locator('[data-status="waiting"]').count()) === 1);

  await shot('impl-3-panel', page.getByTestId('side-panel'));
  await shot('impl-3-window');
  console.log('\n=== the decision goes back to stage 4 ===');
  const mid = server.requests.length;
  await page.getByTestId('impl-gate-send').click();
  await finals(3);
  const back = JSON.stringify(server.requests[mid]);
  const state = store().load()!;
  check('the gate is decided in the user\'s name, and stage 4 is marked to redo', state.implementation!.gates[0].status === 'answered' && state.implementation!.gates[0].by === config5.by && state.stages[3].status === 'stale', JSON.stringify({ g: state.implementation!.gates[0], s: state.stages[3] }));
  check('the model is told to redo only that spec\'s tasks, and that stage 5 continues afterwards', back.includes('Redo stage 4 only for the task file of the spec') && back.includes('04-acesso-parceiros') && back.includes('Stage 5 stays as it is'), back.slice(0, 300));
  check('the tasks already done stay done', state.implementation!.tasks.filter((x) => x.status === 'done').length === 2 && state.implementation!.status === 'running');
} catch (err: any) {
  failures++;
  console.log(`  ✘ ${err?.stack ?? err}`);
  await page.screenshot({ path: path.join(tmp, 'failure.png') }).catch(() => {});
  console.log(`  (screenshot of the failure: ${path.join(tmp, 'failure.png')})`);
} finally {
  await app.close().catch(() => {});
  await server.close();
  if (failures === 0) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* ignore */
    }
  }
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll stage 5 app checks passed.');
