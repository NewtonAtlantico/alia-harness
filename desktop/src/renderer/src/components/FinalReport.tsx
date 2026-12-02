import { useState } from 'react';
import type { IssuePublishingStatus, PipelineView } from '../../../shared/ipc';
import { t } from '../i18n/pt-BR';
import { blockerText, canPublish, checkRow, totalsLine } from '../lib/finalReport';
import { useJira } from '../hooks/useJira';
import { ConfirmDialog } from './ConfirmDialog';
import { JiraPublish } from './JiraPublish';

const errorText = (err: unknown) => String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
const MARK: Record<string, string> = { pass: '✓', fail: '✗', unknown: '?' };

/**
 * The done screen: the backlog by spec (ids, points, dependencies), the checks across specs with each failure explained, the
 * final report (specs, tasks, points, ADRs), "Nada bloqueado" or what blocks, the assumptions with their owners, the way to
 * docs/tasks/, and "Publicar issues". Publishing asks core at every attempt; without a tracker connection it shows the warning
 * and writes drafts only after the user confirms. With Jira connected (an MCP server and a project chosen for this project) the
 * primary action is "Publicar no Jira", which asks first and then runs the same publish with the Jira destination.
 */
export function FinalReport({
  view,
  sessionId,
  project,
  by,
  onOpen,
  onStarted,
  onChanged,
}: {
  view: PipelineView;
  sessionId: string;
  project: string;
  /** Who asks for stage 5 (the user's name). */
  by: string;
  onOpen: (path: string) => void;
  onStarted: () => void;
  onChanged: () => Promise<void> | void;
}) {
  const [asking, setAsking] = useState<IssuePublishingStatus>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  const jira = useJira(project);
  const report = view.report;
  const state = view.state;
  if (!report || !state) return null;
  const rows = report.checks.map(checkRow);
  const blocked = report.blockers.length > 0;

  const publish = async (confirmDrafts: boolean, destination?: 'jira') => {
    setWorking(true);
    setError(undefined);
    try {
      const r = await window.alia.request('issues.publish', { sessionId, ...(confirmDrafts ? { confirmDrafts: true } : {}), ...(destination ? { destination } : {}) });
      setAsking(undefined);
      if (!r.started) return setAsking(r.status);
      onStarted();
    } catch (err) {
      setAsking(undefined);
      setError(t.run.report.failed(errorText(err)));
    } finally {
      setWorking(false);
    }
  };

  const impl = view.status.implementation;
  /** "Implementar": stage 5 is asked for in the user's name, and gate 4 (its configuration) takes this screen's place. */
  const implement = async () => {
    setWorking(true);
    setError(undefined);
    try {
      await window.alia.request('pipeline.implementation.request', { sessionId, by });
      await onChanged();
    } catch (err) {
      setError(t.run.impl.failed(errorText(err)));
    } finally {
      setWorking(false);
    }
  };

  return (
    <section className="stage-panel final-report" aria-labelledby="report-title" data-testid="final-report">
      <h2 id="report-title">
        {t.run.report.title} <span className="hint" data-testid="report-totals">{totalsLine(report)}</span>
      </h2>

      {blocked ? (
        <div className="notice blocked" data-testid="report-blocked">
          <strong>{t.run.report.blockedTitle}</strong>
          <ul>
            {report.blockers.map((b, i) => (
              <li key={`${b.kind}:${b.ref}:${i}`}>{blockerText(b)}</li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="notice ok" role="status" data-testid="report-clear">
          <strong>{t.run.report.allClear}</strong> <span>{t.run.report.allClearHint}</span>
        </div>
      )}

      <h3>{t.run.report.backlog}</h3>
      {report.backlog.length === 0 && <p className="hint">{t.run.report.noBacklog}</p>}
      {report.backlog.map((spec) => (
        <details key={spec.slug} className="backlog-spec" data-backlog={spec.slug}>
          <summary>
            <strong>{spec.title}</strong> <span className="hint">{t.run.report.taskCount(spec.taskCount, spec.points)}</span>
            {spec.dependsOn.length > 0 && <span className="hint"> · {t.run.report.dependsOnSpecs(spec.dependsOn.join(', '))}</span>}
          </summary>
          <table className="spec-table">
            <thead>
              <tr>
                <th scope="col">{t.run.report.columns.id}</th>
                <th scope="col">{t.run.report.columns.task}</th>
                <th scope="col">{t.run.report.columns.points}</th>
                <th scope="col">{t.run.report.columns.dependsOn}</th>
              </tr>
            </thead>
            <tbody>
              {spec.tasks.map((task, i) => (
                <tr key={`${task.id ?? task.title}:${i}`} data-task={task.id ?? task.title}>
                  <td>{task.id ?? '—'}</td>
                  <th scope="row">{task.title}</th>
                  <td>{task.points ?? '?'}</td>
                  <td>{task.dependsOn.length > 0 ? task.dependsOn.join(', ') : t.run.report.noDeps}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ))}

      <h3>{t.run.report.checksTitle}</h3>
      <ul className="checks" data-testid="checks">
        {rows.map((c) => (
          <li key={c.key} className={`check ${c.state}`} data-check={c.key} data-state={c.state}>
            <span className="mark" aria-hidden="true">
              {MARK[c.state]}
            </span>
            <div>
              <strong>{c.label}</strong> <span className="chip small">{t.run.report.checks.state[c.state]}</span>
              <p className="hint">{c.explanation}</p>
              {c.items.length > 0 && (
                <ul className="items">
                  {c.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ul>

      <h3>{t.run.report.assumptions}</h3>
      {state.assumptions.length === 0 && <p className="hint">{t.run.report.noAssumptions}</p>}
      <ul className="assumptions">
        {state.assumptions.map((a, n) => (
          <li key={`${a.text}:${n}`} data-assumption>
            {a.text} <span className="hint">· {t.run.panel.ownerOf(a.owner)}</span>
          </li>
        ))}
      </ul>

      {state.adrs.length > 0 && (
        <>
          <h3>{t.run.report.adrs}</h3>
          <ul className="adrs">
            {state.adrs.map((a) => (
              <li key={a.id} data-adr={a.id}>
                <strong>{a.id}</strong> {a.title} <span className="chip small">{a.status}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="next-steps" data-testid="next-steps">
        <div className="row">
          <h3 className="grow">{t.run.report.nextSteps}</h3>
          <button type="button" className="link-btn" onClick={() => onOpen('docs/tasks')} disabled={!view.artifacts.some((a) => a.stage === 4 && a.exists)}>
            {t.run.report.viewTasks}
          </button>
        </div>
        <div className="next-step">
          <div className="grow">
            <strong>{t.run.report.publishTitle}</strong>
            <p id="publish-why" className="hint">
              {!canPublish(report) ? t.run.report.publishBlocked : jira.ready ? t.jira.hintConnected(jira.target?.projectKey ?? '') : jira.loaded ? t.jira.hint : t.run.report.publishText}
            </p>
          </div>
          <div className="actions">
            <JiraPublish projectPath={project} jira={jira} tasks={report.tasks} points={report.points} working={working} disabled={!canPublish(report)} onPublish={() => void publish(false, 'jira')} onError={setError}>
              <button type="button" className="btn primary" disabled={working || !canPublish(report)} aria-describedby="publish-why" onClick={() => void publish(false)} data-testid="publish-issues">
                {working ? t.run.report.publishing : t.run.report.publish}
              </button>
            </JiraPublish>
          </div>
        </div>
        <div className="next-step" data-testid="implement-row">
          <div className="grow">
            <strong>{t.run.report.implementTitle}</strong> <span className="chip small">{t.run.report.implementTag}</span>
            <p id="implement-why" className="hint">
              {!canPublish(report) ? t.run.report.implementBlocked : t.run.report.implementText(view.flow?.implementation?.skill ?? 'tasks-to-implementation')}
            </p>
            {impl && <p className="hint" data-testid="implement-status">{t.run.report.implementStatus(impl.done.tasks, impl.scope.tasks, impl.status)}</p>}
          </div>
          <div className="actions">
            <button type="button" className="btn" disabled={working || !canPublish(report)} aria-describedby="implement-why" onClick={() => void implement()} data-testid="implement">
              {working ? t.run.report.implementing : impl ? t.run.report.implementAgain : t.run.report.implement}
            </button>
          </div>
        </div>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {asking && (
        <ConfirmDialog
          title={t.run.report.draftsTitle}
          body={`${t.run.report.draftsLead} ${t.run.report.draftsWhy} ${asking.warning ?? ''}`.trim()}
          confirmLabel={t.run.report.draftsConfirm}
          cancelLabel={t.run.report.draftsCancel}
          onConfirm={() => void publish(true)}
          onCancel={() => setAsking(undefined)}
        />
      )}
    </section>
  );
}

