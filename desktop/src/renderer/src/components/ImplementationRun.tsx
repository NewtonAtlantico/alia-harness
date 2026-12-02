import { useId, useState } from 'react';
import type { ImplementationGate, PipelineView } from '../../../shared/ipc';
import { t } from '../i18n/pt-BR';
import { implementationRun, scopeText, specName, taskId, type TaskRow } from '../lib/implementation';

const errorText = (err: unknown) => String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
const STEP_MARK: Record<string, string> = { done: '✓', active: '●', stopped: '!', waiting: '' };

/** A closed task in one line, with its evidence on demand: the verification in order, criterion → evidence, reviews, commit. */
function ClosedTask({ row }: { row: TaskRow }) {
  const r = row.record;
  return (
    <details className="impl-closed" data-closed={row.task.task}>
      <summary>
        <span className="mark-inline ok" aria-hidden="true">
          ✓
        </span>{' '}
        {taskId(row.task) && <span className="mono hint">{taskId(row.task)}</span>} <strong>{row.task.title}</strong> {t.run.impl.closed}
        <span className="grow" />
        <span className="link-btn">{t.run.impl.seeEvidence}</span>
      </summary>
      {r && (
        <div className="impl-evidence">
          {r.checks.length > 0 && (
            <>
              <h4>{t.run.impl.verification}</h4>
              <ul className="inline-checks">
                {r.checks.map((c) => (
                  <li key={c.key} className={`ic ${c.status}`}>
                    {t.run.impl.checkKeys[c.key] ?? c.key} {t.run.impl.checkState[c.status]}
                    {c.detail && <span className="hint"> · {c.detail}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {r.evidence.length > 0 && (
            <>
              <h4>{t.run.impl.evidence}</h4>
              <ul>
                {r.evidence.map((e, i) => (
                  <li key={i}>
                    {e.criterion} <span className="mono hint">→ {e.proof}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {(r.reviews.length > 0 || r.commit) && (
            <ul className="inline-checks">
              {r.reviews.map((v) => (
                <li key={v.skill}>
                  <span className="mono">{v.skill}</span>: {v.result}
                </li>
              ))}
              <li>{r.commit ? t.run.impl.commit(r.commit) : t.run.impl.noCommit}</li>
            </ul>
          )}
          {r.flags.length > 0 && (
            <>
              <h4>{t.run.impl.flags}</h4>
              <ul>
                {r.flags.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </details>
  );
}

/** The decision at one of the skill's gates: what happened, what was (not) done, and the options with where each leads. */
function ImplementationGateCard({ gate, sessionId, by, onChanged, onStarted }: { gate: ImplementationGate; sessionId: string; by: string; onChanged: () => Promise<void> | void; onStarted: () => void }) {
  const titleId = useId();
  const recommended = gate.options.find((o) => o.recommended)?.id;
  const [choice, setChoice] = useState<string | undefined>(recommended);
  const [later, setLater] = useState(false);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const routes = gate.options.some((o) => o.route === 'tasks' || o.route === 'specs');

  const send = async () => {
    if (!choice) return;
    setWorking(true);
    setError(undefined);
    try {
      const r = await window.alia.request('pipeline.implementation.decide', { sessionId, gate: gate.id, answer: choice, by });
      setMessage(t.run.impl.decided(gate.options.find((o) => o.id === choice)?.label ?? choice));
      if (r.started) onStarted();
      await onChanged();
    } catch (err) {
      setError(t.run.impl.failed(errorText(err)));
    } finally {
      setWorking(false);
    }
  };

  if (later) {
    return (
      <div className="notice waiting impl-later" role="status" data-testid="impl-gate-later">
        <span>
          <strong>
            {t.run.impl.gateLabel(gate.gate)} · {t.run.impl.gateKinds[gate.gate]}
          </strong>{' '}
          {t.run.impl.laterSaved}
        </span>{' '}
        <button type="button" className="link-btn" onClick={() => setLater(false)}>
          {t.approval.goTo}
        </button>
      </div>
    );
  }

  return (
    <section className="interaction-card gate-card impl-gate" role="group" aria-labelledby={titleId} aria-busy={working} data-testid="impl-gate" data-gate={gate.gate}>
      <h2 id={titleId}>
        <span className="chip small gate-tag">{t.run.impl.gateTag(gate.gate)}</span> {t.run.impl.gateKinds[gate.gate] ?? gate.gate}
        <span className="grow" />
        <span className="hint">{t.run.impl.taskRef(gate.task)}</span>
      </h2>
      <p>{gate.prompt}</p>
      {gate.detail && <p className="hint">{gate.detail}</p>}
      <h3>{t.run.impl.howToGo}</h3>
      <div className="options" role="radiogroup" aria-label={t.run.impl.howToGo}>
        {gate.options.map((o) => {
          const where = o.route ? t.run.impl.routes[o.route] : '';
          const tail = [o.recommended ? t.run.impl.recommended.replace(/[()]/g, '') : '', where].filter(Boolean).join(', ');
          return (
            <label key={o.id} className={`option ${choice === o.id ? 'selected' : ''}`} data-option={o.id}>
              <input type="radio" name={`impl-gate-${gate.id}`} checked={choice === o.id} onChange={() => setChoice(o.id)} />
              <span>
                <strong>
                  {o.label}
                  {tail && ` (${tail})`}
                </strong>
                {o.detail && <span className="hint">{o.detail}</span>}
              </span>
            </label>
          );
        })}
      </div>
      <div className="actions impl-footer">
        {routes && <p className="hint grow">{t.run.impl.staleNote}</p>}
        {!routes && <span className="grow" />}
        <button type="button" className="btn" disabled={working} onClick={() => setLater(true)} data-testid="impl-gate-later-btn">
          {t.run.impl.later}
        </button>
        <button type="button" className="btn primary" disabled={working || !choice} onClick={() => void send()} data-testid="impl-gate-send">
          {working ? t.run.impl.sending : t.run.impl.send}
        </button>
      </div>
      {message && (
        <p className="hint" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * Stage 5 while it runs or waits for a decision: the scope and how far it is, the tasks closed (each with its evidence), the task
 * being worked on with the skill's seven steps and its plan, and the gate it stopped at, which only the user decides.
 */
export function ImplementationRun({ view, sessionId, by, onChanged, onStarted }: { view: PipelineView; sessionId: string; by: string; onChanged: () => Promise<void> | void; onStarted: () => void }) {
  const data = implementationRun(view);
  if (!data) return null;
  const { summary, config, closed, current, gate } = data;
  const recent = closed.slice(0, 3);
  return (
    <section className="stage-panel impl-run" aria-label={t.run.impl.title} data-testid="impl-run">
      {config && summary && (
        <p className="lead" data-testid="impl-summary">
          {t.run.impl.summary(scopeText(config), config.commits, config.branching)} {t.run.impl.closedCount(summary.done.tasks, summary.scope.tasks, summary.criteriaWithoutEvidence)}
        </p>
      )}
      {recent.length > 0 && (
        <div className="impl-closed-list" data-testid="impl-closed">
          {recent.map((row) => (
            <ClosedTask key={`${row.task.spec}:${row.task.task}`} row={row} />
          ))}
        </div>
      )}
      {data.notes.length > 0 && (
        <ul className="impl-notes" aria-label={t.run.impl.notes}>
          {data.notes.slice(-2).map((n, i) => (
            <li key={i} className="hint">
              {n}
            </li>
          ))}
        </ul>
      )}

      {current && (
        <>
          <p>{gate || current.row.status === 'blocked' ? t.run.impl.stoppedAt(current.row.task.task) : t.run.impl.working(current.row.task.task)}</p>
          <div className="card impl-task" data-testid="impl-current" data-task={current.row.task.task}>
            <div className="row">
              {current.row.task.points !== undefined && <span className="points">{current.row.task.points}</span>}
              <span className="grow">
                {taskId(current.row.task) && <span className="mono hint">{taskId(current.row.task)}</span>} <strong>{current.row.task.title}</strong>
                <br />
                <span className="hint">
                  {specName(current.row.task.spec)}
                  {current.row.task.slice ? ` · ${current.row.task.slice.split(/\s+[—–-]\s+/)[0]}` : ''}
                </span>
              </span>
              {(gate || current.row.status === 'blocked') && <span className="chip waiting">{gate ? t.run.impl.taskStatus.blockedGate(gate.gate) : t.run.impl.taskStatus.blocked}</span>}
            </div>
            <ol className="impl-steps">
              {current.steps.map((s) => (
                <li key={s.key} className={`impl-step ${s.state}`} data-step={s.key} data-state={s.state}>
                  <span className="step-mark" aria-hidden="true">
                    {STEP_MARK[s.state]}
                  </span>
                  <div>
                    <strong>{t.run.impl.steps[s.key]}</strong>
                    <span className="sr-only">, {t.run.impl.stepState[s.state]}</span>
                    {s.state === 'waiting' && <p className="hint">{t.run.impl.stepState.waiting}</p>}
                    {s.state === 'stopped' && current.row.record?.blockedReason && <p className="hint">{current.row.record.blockedReason}</p>}
                    {s.key === 'plan' && s.state !== 'waiting' && (current.row.record?.plan.length ?? 0) > 0 && <pre className="impl-plan">{current.row.record!.plan.join('\n')}</pre>}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </>
      )}

      {gate && <ImplementationGateCard key={gate.id} gate={gate} sessionId={sessionId} by={by} onChanged={onChanged} onStarted={onStarted} />}
    </section>
  );
}
