import type { PipelineView } from '../../../shared/ipc';
import { t } from '../i18n/pt-BR';
import { COMMANDS, STEPS, implementationRun, rowStatusText, scopeText, taskId } from '../lib/implementation';

const SUPPORT_SKILLS = [
  'stack-version-guardrails',
  'codebase-discovery',
  'eng-testing-strategy',
  'eng-contract-testing',
  'eng-error-handling',
  'test-generation-with-independent-verification',
  'playwright-mcp-verification',
  'code-review',
  'eng-security-review',
  'eng-performance-review',
  'eng-db-migration',
];
const ROW_MARK: Record<string, string> = { done: '✓', gate: '!', blocked: '!', in_progress: '●', waiting: '', todo: '', out: '' };

/** How stage 5 works, beside gate 4: the steps of each task, the gates where it stops, and the skills it leans on. */
function ImplementationGuide() {
  return (
    <>
      <section aria-labelledby="ip-each">
        <h2 id="ip-each">{t.run.impl.eachTask}</h2>
        <ol className="impl-guide">
          {STEPS.map((s, i) => (
            <li key={s}>
              <span className="step-n" aria-hidden="true">
                {i + 1}
              </span>
              <span>
                <strong>{t.run.impl.steps[s]}</strong>
                <span className="hint">{t.run.impl.stepsHint[s]}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>
      <section aria-labelledby="ip-gates">
        <h2 id="ip-gates">{t.run.impl.whenStops}</h2>
        <ul>
          {Object.entries(t.run.impl.gateKinds).map(([k, label]) => (
            <li key={k}>
              <span className="chip small waiting">{k}</span> {label}
            </li>
          ))}
        </ul>
        <p className="hint">{t.run.impl.upstream}</p>
      </section>
      <section aria-labelledby="ip-skills">
        <h2 id="ip-skills">{t.run.impl.supportSkills}</h2>
        <ul className="chips">
          {SUPPORT_SKILLS.map((s) => (
            <li key={s} className="chip small mono">
              {s}
            </li>
          ))}
        </ul>
        <p className="hint">{t.run.impl.guides}</p>
      </section>
    </>
  );
}

/**
 * Stage 5 in the pipeline tab: during gate 4, how it works; afterwards the progress (tasks and points, criteria without evidence,
 * open questions), the way to PROGRESS.md, every task by spec with its status, and the configuration with the commands.
 */
export function ImplementationPanel({ view, onOpen }: { view: PipelineView; onOpen: (path: string) => void }) {
  const impl = view.state?.implementation;
  if (!impl) return null;
  if (impl.status === 'configuring' && !impl.gates.some((g) => g.status === 'open')) return <ImplementationGuide />;
  const data = implementationRun(view);
  const s = data?.summary;
  if (!data || !s) return null;
  const artifact = view.flow?.implementation?.artifact ?? 'docs/implementation/PROGRESS.md';
  const share = s.scope.tasks > 0 ? s.done.tasks / s.scope.tasks : 0;
  const open = impl.gates.filter((g) => g.status === 'open').length;
  return (
    <>
      <section aria-labelledby="ip-progress" data-testid="impl-progress">
        <h2 id="ip-progress">{t.run.impl.progress}</h2>
        <div className="impl-meter">
          <div className="row">
            <span className="grow">{t.run.impl.tasksProgress(s.done.tasks, s.scope.tasks)}</span>
            <span>{t.run.impl.pointsProgress(s.done.points, s.scope.points)}</span>
          </div>
          <span className="bar" aria-hidden="true">
            <span style={{ width: `${Math.round(share * 100)}%` }} />
          </span>
          <div className="row">
            <span className={`chip small ${s.criteriaWithoutEvidence === 0 ? 'done' : 'warn'}`}>{t.run.impl.noEvidence(s.criteriaWithoutEvidence)}</span>
            {open > 0 && <span className="chip small waiting">{t.run.impl.openQuestions(open)}</span>}
          </div>
        </div>
        <button type="button" className="link-btn mono" onClick={() => onOpen(artifact)}>
          {artifact}
        </button>
      </section>
      <section aria-labelledby="ip-tasks" data-testid="impl-tasks">
        <h2 id="ip-tasks">{t.run.impl.tasks}</h2>
        {data.groups.map((g) => (
          <div key={g.spec} className="impl-group-list">
            <h3 className="mono">{g.label}</h3>
            <ul>
              {g.rows.map((row) => (
                <li key={row.task.task} className={`impl-row ${row.status}${row.missing > 0 ? ' missing' : ''}`} data-row={row.task.task} data-status={row.status}>
                  <span className="row-mark" aria-hidden="true">
                    {ROW_MARK[row.status]}
                  </span>
                  <span>
                    {taskId(row.task) && <span className="mono hint">{taskId(row.task)} </span>}{row.task.title}
                    <span className="hint">{rowStatusText(row)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      {data.config && (
        <section aria-labelledby="ip-config">
          <h2 id="ip-config">{t.run.impl.config}</h2>
          <ul>
            <li>{t.run.impl.configScope(scopeText(data.config))}</li>
            <li>{t.run.impl.configCommits(data.config.commits)}</li>
            <li>{t.run.impl.configBranch(data.config.branching)}</li>
          </ul>
          <h2>{t.run.impl.commands}</h2>
          <dl className="commands compact">
            {COMMANDS.map((k) => (
              <div key={k} className="command">
                <dt>{k}</dt>
                <dd className="mono">{data.config!.commands[k] ?? <span className="hint">{t.run.impl.notFound}</span>}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}
