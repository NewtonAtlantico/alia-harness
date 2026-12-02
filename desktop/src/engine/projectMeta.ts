/**
 * What the simple view keeps about a project: its name as the person wrote it, what they asked for, who answers the technical
 * questions, and whether the plan went to the technical team. One small JSON file in the project (`.alia/project.json`), written
 * atomically; a file that cannot be read counts as no file. No Electron in here.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ProjectMeta, SpecReviewDraft } from '../shared/ipc';

export const META_FILE = path.join('.alia', 'project.json');

const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

const SLUG = /^[\w.-]{1,200}$/;

/** A saved review: only marks and notes on specs with a usable name, and a note only where there is a mark that sends something back. */
function normalizeReview(raw: unknown): SpecReviewDraft | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const marks: SpecReviewDraft['marks'] = {};
  const notes: SpecReviewDraft['notes'] = {};
  for (const [slug, mark] of Object.entries((r.marks ?? {}) as Record<string, unknown>)) if (SLUG.test(slug) && (mark === 'ok' || mark === 'ch')) marks[slug] = mark;
  for (const [slug, note] of Object.entries((r.notes ?? {}) as Record<string, unknown>)) if (marks[slug] === 'ch' && text(note, 5000)) notes[slug] = text(note, 5000)!;
  return Object.keys(marks).length > 0 ? { marks, notes } : undefined;
}

/** Keeps the fields that are usable; anything else in the file is dropped. */
export function normalizeMeta(raw: unknown): ProjectMeta {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const handed = r.handedOff as Record<string, unknown> | undefined;
  const at = text(handed?.at, 40);
  const specReview = normalizeReview(r.specReview);
  return {
    ...(text(r.name, 200) ? { name: text(r.name, 200) } : {}),
    ...(text(r.request, 20_000) ? { request: text(r.request, 20_000) } : {}),
    ...(text(r.owner, 200) ? { owner: text(r.owner, 200) } : {}),
    ...(at && (handed?.mode === 'publish' || handed?.mode === 'drafts') ? { handedOff: { at, mode: handed.mode } } : {}),
    ...(specReview ? { specReview } : {}),
  };
}

/** The project's metadata, or null when it has none. Never throws. */
export function readProjectMeta(workspace: string): ProjectMeta | null {
  try {
    const meta = normalizeMeta(JSON.parse(fs.readFileSync(path.join(workspace, META_FILE), 'utf-8')));
    return Object.keys(meta).length > 0 ? meta : null;
  } catch {
    return null;
  }
}

/** Changes the fields present in `patch` (`handedOff: null` and `specReview: null` clear theirs) and writes the file. */
export function writeProjectMeta(workspace: string, patch: Omit<ProjectMeta, 'handedOff' | 'specReview'> & { handedOff?: ProjectMeta['handedOff'] | null; specReview?: SpecReviewDraft | null }): ProjectMeta {
  const current = readProjectMeta(workspace) ?? {};
  const { handedOff, specReview, ...fields } = patch;
  const merged: Record<string, unknown> = { ...current, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) };
  if (handedOff === null) delete merged.handedOff;
  else if (handedOff) merged.handedOff = handedOff;
  if (specReview === null) delete merged.specReview;
  else if (specReview) merged.specReview = specReview;
  const next = normalizeMeta(merged);
  const file = path.join(workspace, META_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return next;
}
