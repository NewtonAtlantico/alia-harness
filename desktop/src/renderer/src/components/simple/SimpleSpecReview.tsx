import { useEffect, useRef, useState } from 'react';
import type { PipelineView, SpecReviewDraft } from '../../../../shared/ipc';
import { useFileText } from '../../hooks/useFileText';
import { t } from '../../i18n/pt-BR';
import { approvePending, countMarks, emptyDraft, firstToReview, hasMarks, markOf, nextToReview, pruneDraft, reviewSummary, sameDraft, submissionFor, withMark, type Mark, type ReviewFilter } from '../../lib/specReview';
import { parseSpec } from '../../lib/specText';
import { specsFor } from '../../lib/stagePanels';
import { ConfirmDialog } from '../ConfirmDialog';

const errorText = (err: unknown) => String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
const FILTERS: ReviewFilter[] = ['all', 'pend', 'ok', 'ch'];
const MARK_GLYPH: Record<Mark, string> = { ok: '✓', ch: '!', pend: '' };

/**
 * Gate 3 for someone who is not technical: the specs as features, to read and answer here. A list on the side (with filters) and
 * the feature in full beside it (the problem, what has to be true for it to be ready, what stays out, how it is delivered, the rules
 * of the project). The person approves a feature or asks for a change with a note; those marks are a draft that is kept in the
 * project, so the review can be left and finished later, and nothing reaches the agent until "Enviar revisão" (which needs every
 * feature marked). What is approved is recorded in their name; what is sent back goes to the agent, all together, and the work
 * starts again on those. With everything approved, sending also hands the plan of deliveries over to be made.
 */
export function SimpleSpecReview({
  view,
  sessionId,
  project,
  by,
  onChanged,
  onResume,
  onStarted,
  onTechnical,
  onOpenFile,
}: {
  view: PipelineView;
  sessionId: string;
  project: string;
  /** Who is reviewing (recorded with what they approve). */
  by: string;
  onChanged: () => Promise<void> | void;
  onResume: () => Promise<void>;
  onStarted: () => void;
  onTechnical: () => void;
  onOpenFile: (file: string) => void;
}) {
  const data = specsFor(view);
  const rows = data?.rows ?? [];
  const [draft, setDraft] = useState<SpecReviewDraft>(emptyDraft());
  const [loaded, setLoaded] = useState(false);
  const [filter, setFilter] = useState<ReviewFilter>('all');
  const [sel, setSel] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const saved = useRef(emptyDraft());

  // What the person left unfinished the last time.
  useEffect(() => {
    let current = true;
    window.alia
      .request('projectMeta.get', { projectPath: project })
      .then((m) => {
        if (!current) return;
        const stored = pruneDraft(m?.specReview ?? emptyDraft(), rows);
        saved.current = stored;
        setDraft(stored);
        setLoaded(true);
      })
      .catch(() => current && setLoaded(true));
    return () => {
      current = false;
    };
    // Read once per project: the draft is this screen's after that.
  }, [project]);

  /** Changes the draft and keeps it in the project, so leaving the screen (or the app) loses nothing. */
  const update = (next: SpecReviewDraft): Promise<unknown> => {
    setDraft(next);
    setMessage(undefined);
    if (!loaded || sameDraft(next, saved.current)) return Promise.resolve();
    saved.current = next;
    return window.alia.request('projectMeta.set', { projectPath: project, patch: { specReview: hasMarks(next) ? next : null } }).catch(() => {});
  };

  const current = rows.some((r) => r.slug === sel) ? sel : firstToReview(rows, draft);
  const index = rows.findIndex((r) => r.slug === current);
  const row = rows[index];
  const spec = view.state?.specs.find((s) => s.slug === current);
  const text = useFileText(sessionId, row?.path, row?.status);
  const details = text.state === 'ready' ? parseSpec(text.text) : undefined;
  const counts = countMarks(rows, draft);
  const mark = row ? markOf(row, draft) : 'pend';
  const title = (slug: string) => rows.find((r) => r.slug === slug)?.title ?? slug;
  const visible = rows.map((r, i) => ({ r, i })).filter(({ r }) => filter === 'all' || markOf(r, draft) === filter);
  const ready = counts.pend === 0 && rows.length > 0;
  const submission = submissionFor(rows, draft);
  // Gaps the skill raised at this gate and that are still open: they are answered in the technical view, and they hold the plan back.
  const canPlan = (data?.openGaps ?? 0) === 0;
  const deps = row ? row.dependsOn.filter((d) => rows.some((r) => r.slug === d)) : [];

  const go = (slug: string | undefined) => {
    if (!slug) return;
    setSel(slug);
    setEditing(false);
    setNote('');
  };

  const approve = () => {
    if (!row) return;
    const next = withMark(draft, row.slug, 'ok');
    update(next);
    go(nextToReview(rows, next, row.slug));
  };

  const saveNote = () => {
    if (!row || !note.trim()) return;
    const next = withMark(draft, row.slug, 'ch', note);
    update(next);
    go(nextToReview(rows, next, row.slug));
  };

  const askChange = () => {
    setNote(draft.notes[row?.slug ?? ''] ?? '');
    setEditing(true);
  };

  const submit = async () => {
    setConfirming(false);
    setWorking(true);
    setError(undefined);
    try {
      if (submission.approved.length + submission.changes.length > 0) {
        const { started } = await window.alia.request('pipeline.submitSpecReview', { sessionId, approved: submission.approved, changes: submission.changes, by });
        await update(emptyDraft());
        if (started) {
          onStarted();
          await onChanged();
          return;
        }
      } else await update(emptyDraft());
      await onChanged();
      // Nothing sent back: the gate is theirs to pass, and the plan of deliveries is the next step.
      if (canPlan) {
        await window.alia.request('pipeline.approveGate', { sessionId, gate: 'G3' });
        await onChanged();
        await onResume();
      } else setError(t.simple.review.gaps);
    } catch (err) {
      setError(t.simple.review.failed(errorText(err)));
      await onChanged();
    } finally {
      setWorking(false);
    }
  };

  const saveForLater = () => {
    update(draft);
    setMessage(t.simple.review.saved);
  };

  const architecture = view.state?.stages.find((s) => s.stage === 2);
  const technical = (view.state?.decisions ?? []).filter((d) => d.stage === 2);
  const architectureLabel = view.flow?.stages.find((s) => s.stage === 2)?.simple.title ?? '';
  const statusChip: Record<Mark, string> = { ok: 'chip ok', ch: 'chip waiting', pend: 'chip idle' };

  return (
    <section className="review" aria-labelledby="review-title" aria-busy={working} data-testid="simple-features">
      {architecture?.status === 'done' && (
        <div className="notice ok solution-done" role="status" data-testid="simple-solution-done">
          <p>
            <strong>{t.simple.review.solutionDone(architectureLabel)}</strong>{' '}
            {technical.length > 0 ? `${t.simple.review.decisions(technical.length)} ${technical[0].answer.replace(/[.\s]+$/, '')}.` : t.simple.review.noDecisions}
          </p>
          <button type="button" className="link-btn" onClick={onTechnical}>
            {t.simple.review.technicalDetails}
          </button>
        </div>
      )}

      <section className="card review-ask" aria-label={t.simple.review.agentAsks}>
        <span className="review-kicker">{t.simple.review.agentAsks}</span>
        <h2 id="review-title">{rows.length > 0 ? t.simple.review.title(rows.length) : t.simple.review.none}</h2>
        <p className="lead">{rows.length > 0 ? t.simple.review.intro : t.simple.review.noneHint}</p>
        {rows.length > 0 && (
          <div className="review-progress" data-testid="review-progress">
            <span className="bar split" aria-hidden="true">
              <span className="ok" style={{ width: `${(counts.ok / rows.length) * 100}%` }} />
              <span className="ch" style={{ width: `${(counts.ch / rows.length) * 100}%` }} />
            </span>
            <span className="ok-text" data-testid="count-ok">
              {t.simple.review.approvedCount(counts.ok)}
            </span>
            <span className="ch-text" data-testid="count-ch">
              {t.simple.review.changesCount(counts.ch)}
            </span>
            <span data-testid="count-pend">{t.simple.review.pendingCount(counts.pend)}</span>
          </div>
        )}
      </section>

      {rows.length > 0 && row && (
        <>
          <section className="card review-main" aria-label={t.simple.review.region}>
            <div className="review-list">
              <div className="review-filters" role="group" aria-label={t.simple.review.filterLabel}>
                {FILTERS.map((f) => (
                  <button key={f} type="button" aria-pressed={filter === f} data-filter={f} onClick={() => setFilter(f)}>
                    {f === 'all' ? t.simple.review.filters.all : t.simple.review.filterCount(t.simple.review.filters[f], counts[f])}
                  </button>
                ))}
              </div>
              <ol aria-label={t.simple.review.listLabel} data-testid="review-list">
                {visible.map(({ r, i }) => {
                  const m = markOf(r, draft);
                  return (
                    <li key={r.slug}>
                      <button type="button" className={`review-item ${r.slug === current ? 'on' : ''}`} aria-current={r.slug === current ? 'true' : undefined} data-feature={r.slug} data-mark={m} onClick={() => go(r.slug)}>
                        <span className={`review-dot ${m}`} aria-hidden="true">
                          {MARK_GLYPH[m] || i + 1}
                        </span>
                        <span className="review-item-text">
                          <span className="review-item-title">{r.title}</span>
                          <span className={`review-item-status ${m}`}>{t.simple.review.status[m]}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
                {visible.length === 0 && <li className="hint review-empty">{t.simple.review.emptyFilter}</li>}
              </ol>
              <div className="review-list-foot">
                <button type="button" className="btn" disabled={counts.pend === 0 || working} data-testid="approve-rest" onClick={() => update(approvePending(rows, draft))}>
                  {t.simple.review.approveRest(counts.pend)}
                </button>
              </div>
            </div>

            <article className="review-detail" aria-label={row.title} data-testid="review-detail" data-feature={row.slug} data-mark={mark}>
              <div className="review-detail-head">
                <div className="review-meta">
                  <span className="hint">{t.simple.review.position(index + 1, rows.length)}</span>
                  <span className={statusChip[mark]} data-testid="detail-status">
                    {t.simple.review.status[mark]}
                  </span>
                  {row.path && (
                    <button type="button" className="link-btn review-original" data-testid="open-original" onClick={() => onOpenFile(row.path!)}>
                      {t.simple.review.openOriginal}
                    </button>
                  )}
                </div>
                <h3>{row.title}</h3>
                <div className="review-tags">
                  {row.persona && <span className="chip">{t.simple.review.forWho(row.persona)}</span>}
                  {deps.length > 0 && <span className="hint">{t.simple.review.after}</span>}
                  {deps.map((d) => (
                    <button key={d} type="button" className="review-dep" data-dep={d} onClick={() => go(d)}>
                      {title(d)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="review-sections">
                {text.state === 'loading' && <p className="hint">{t.simple.review.loading}</p>}
                {details?.summary && (
                  <div>
                    <h4>{t.simple.review.problem}</h4>
                    <p>{details.summary}</p>
                  </div>
                )}
                {details && details.criteria.length > 0 && (
                  <div>
                    <h4>{t.simple.review.readyWhen}</h4>
                    <ul className="criteria">
                      {details.criteria.map((c) => (
                        <li key={c}>
                          <span className="box" aria-hidden="true" />
                          <span>{c}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {details?.later && (
                  <div>
                    <h4>{t.simple.review.left}</h4>
                    <p>{details.later}</p>
                  </div>
                )}
                {details?.slices && (
                  <div>
                    <h4>{t.simple.review.delivery}</h4>
                    <ol className="review-slices">
                      {details.slices.map((s, n) => (
                        <li key={s}>
                          <strong>{t.simple.review.part(n + 1)}</strong>
                          <span>{s}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
                {spec && spec.constraints.length > 0 && (
                  <details className="review-rules">
                    <summary>{t.simple.review.rules}</summary>
                    <ul>
                      {spec.constraints.map((c) => (
                        <li key={c}>{c}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {text.state !== 'loading' && !details?.summary && !details?.criteria.length && !details?.later && !details?.slices && <p className="hint">{t.simple.review.noDetails}</p>}
              </div>

              {mark === 'ch' && draft.notes[row.slug] && !editing && (
                <div className="review-note" data-testid="review-note">
                  <span>
                    <strong>{t.simple.review.yourNote}</strong> {draft.notes[row.slug]}
                  </span>
                  <button type="button" className="link-btn" data-testid="review-undo" onClick={() => update(withMark(draft, row.slug, 'pend'))}>
                    {t.simple.review.undo}
                  </button>
                </div>
              )}

              {editing && (
                <div className="review-edit" data-testid="simple-wrong">
                  <label htmlFor="review-note-text">{t.simple.review.noteLabel}</label>
                  <textarea id="review-note-text" rows={3} value={note} placeholder={t.simple.review.notePlaceholder} data-testid="simple-wrong-text" onChange={(e) => setNote(e.target.value)} />
                  <div className="review-edit-actions">
                    <button type="button" className="btn" onClick={() => (setEditing(false), setNote(''))}>
                      {t.simple.review.noteCancel}
                    </button>
                    <button type="button" className="btn warn" disabled={!note.trim()} data-testid="note-save" onClick={saveNote}>
                      {t.simple.review.noteSave}
                    </button>
                  </div>
                </div>
              )}

              <div className="review-nav">
                <button type="button" className="btn" aria-label={t.simple.review.previousLabel} onClick={() => go(rows[(index - 1 + rows.length) % rows.length].slug)}>
                  {t.simple.review.previous}
                </button>
                <button type="button" className="btn" aria-label={t.simple.review.nextLabel} onClick={() => go(rows[(index + 1) % rows.length].slug)}>
                  {t.simple.review.next}
                </button>
                <span className="grow" />
                <button type="button" className="btn big" data-testid="simple-wrong-open" disabled={editing} onClick={askChange}>
                  {t.simple.review.askChange}
                </button>
                <button type="button" className="btn primary big" data-testid="simple-right" disabled={editing} onClick={approve}>
                  {t.simple.review.approve}
                </button>
              </div>
            </article>
          </section>

          <section className="card review-send" aria-label={t.simple.review.send}>
            <span className="review-send-text">
              <span className="hint">{t.simple.review.yourAnswer}</span>
              <strong data-testid="review-summary">{reviewSummary(counts, rows.length)}</strong>
              <span className="hint" role="status" data-testid="review-saved">
                {message}
              </span>
            </span>
            <button type="button" className="btn big" data-testid="save-later" disabled={working} onClick={saveForLater}>
              {t.simple.review.saveLater}
            </button>
            <button type="button" className="btn primary big" disabled={!ready || working} data-testid="send-review" title={ready ? undefined : t.simple.review.sendBlocked} onClick={() => (submission.changes.length > 0 ? setConfirming(true) : void submit())}>
              {working ? t.simple.review.sending : t.simple.review.send}
            </button>
          </section>
        </>
      )}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {confirming && <ConfirmDialog title={t.simple.review.sendBack} body={t.simple.review.sendBackBody(submission.changes.length)} confirmLabel={t.simple.review.sendBackConfirm} cancelLabel={t.simple.review.sendBackCancel} onConfirm={() => void submit()} onCancel={() => setConfirming(false)} />}
    </section>
  );
}
