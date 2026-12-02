/**
 * The review of the specs in the simple view, worked out without React: what each feature is marked as (approved, sent back with a
 * note, or still pending), the counts, which one comes next, what the person's answer to the agent says, and what goes to the engine
 * when they send it. The marks are a draft until they are sent: they are kept in the project (`SpecReviewDraft`) so the review can
 * be left and finished later. No React, no DOM.
 */
import type { SpecReviewDraft } from '../../../shared/ipc';
import { t } from '../i18n/pt-BR';
import type { SpecRow } from './stagePanels';

export type Mark = 'ok' | 'ch' | 'pend';
export type ReviewFilter = 'all' | Mark;

export const emptyDraft = (): SpecReviewDraft => ({ marks: {}, notes: {} });

/** What a feature counts as: the person's mark when there is one, else a spec the engine already has as reviewed is approved. */
export function markOf(row: SpecRow, draft: SpecReviewDraft): Mark {
  return draft.marks[row.slug] ?? (row.status === 'reviewed' ? 'ok' : 'pend');
}

export interface ReviewCounts {
  ok: number;
  ch: number;
  pend: number;
}

export function countMarks(rows: SpecRow[], draft: SpecReviewDraft): ReviewCounts {
  const counts: ReviewCounts = { ok: 0, ch: 0, pend: 0 };
  for (const r of rows) counts[markOf(r, draft)] += 1;
  return counts;
}

/** The feature to open after `from`: the next one still pending (wrapping round), else simply the next one. */
export function nextToReview(rows: SpecRow[], draft: SpecReviewDraft, from: string): string | undefined {
  const at = rows.findIndex((r) => r.slug === from);
  if (rows.length === 0) return undefined;
  for (let k = 1; k <= rows.length; k++) {
    const r = rows[(at + k) % rows.length];
    if (r.slug !== from && markOf(r, draft) === 'pend') return r.slug;
  }
  return rows[(at + 1) % rows.length].slug;
}

/** Where the review starts: the first feature that is still pending (else the first). */
export const firstToReview = (rows: SpecRow[], draft: SpecReviewDraft): string | undefined => (rows.find((r) => markOf(r, draft) === 'pend') ?? rows[0])?.slug;

/** A change of mark. A note only goes with "com mudanças"; taking a mark back leaves the feature as the engine has it. */
export function withMark(draft: SpecReviewDraft, slug: string, mark: 'ok' | 'ch' | 'pend', note?: string): SpecReviewDraft {
  const marks = { ...draft.marks };
  const notes = { ...draft.notes };
  delete notes[slug];
  if (mark === 'pend') delete marks[slug];
  else marks[slug] = mark;
  if (mark === 'ch' && note?.trim()) notes[slug] = note.trim();
  return { marks, notes };
}

/** "Aprovar as pendentes": every feature without a mark and not already reviewed gets approved. */
export function approvePending(rows: SpecRow[], draft: SpecReviewDraft): SpecReviewDraft {
  const marks = { ...draft.marks };
  for (const r of rows) if (markOf(r, draft) === 'pend') marks[r.slug] = 'ok';
  return { marks, notes: { ...draft.notes } };
}

/** What the draft holds that no longer matches the specs (a spec that is gone): dropped before it is shown or sent. */
export function pruneDraft(draft: SpecReviewDraft, rows: SpecRow[]): SpecReviewDraft {
  const known = new Set(rows.map((r) => r.slug));
  return {
    marks: Object.fromEntries(Object.entries(draft.marks).filter(([s]) => known.has(s))) as SpecReviewDraft['marks'],
    notes: Object.fromEntries(Object.entries(draft.notes).filter(([s]) => known.has(s))),
  };
}

export const sameDraft = (a: SpecReviewDraft, b: SpecReviewDraft): boolean => JSON.stringify(a) === JSON.stringify(b);
export const hasMarks = (draft: SpecReviewDraft): boolean => Object.keys(draft.marks).length > 0;

/** The line above "Enviar revisão": what is left, or what the answer to the agent will be. */
export function reviewSummary(counts: ReviewCounts, total: number): string {
  if (counts.pend > 0) return t.simple.review.missing(counts.pend);
  if (counts.ch > 0) return t.simple.review.mixed(counts.ok, counts.ch);
  return t.simple.review.allOk(total);
}

export interface ReviewSubmission {
  /** The features approved by the person: every one that is not sent back. */
  approved: string[];
  /** The ones sent back, each with what is wrong (a feature marked without a note is sent with a plain "Precisa de ajuste."). */
  changes: Array<{ spec: string; comment: string }>;
}

/** What the engine gets, once nothing is pending. */
export function submissionFor(rows: SpecRow[], draft: SpecReviewDraft): ReviewSubmission {
  const approved: string[] = [];
  const changes: ReviewSubmission['changes'] = [];
  for (const r of rows) {
    const mark = markOf(r, draft);
    if (mark === 'ch') changes.push({ spec: r.slug, comment: draft.notes[r.slug]?.trim() || t.simple.review.defaultNote });
    // One the engine already has as reviewed, and the person did not touch, keeps its reviewer and date.
    else if (mark === 'ok' && draft.marks[r.slug] === 'ok') approved.push(r.slug);
  }
  return { approved, changes };
}
