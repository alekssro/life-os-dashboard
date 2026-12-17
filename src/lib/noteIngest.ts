/**
 * Validation/normalisation for /api/ingest/notes: a processed handwritten or
 * digital note sends the actions it contains (task / reminder / event) and
 * they land in the Inbox ("Needs Review") instead of being created blindly.
 * Pure functions, verified by scripts/verify-note-ingest.ts.
 */

export type NoteActionKind = 'task' | 'reminder' | 'event';

export interface RawNoteAction {
  kind?: unknown;
  text?: unknown;
  /** YYYY-MM-DD */
  date?: unknown;
  /** HH:MM (24h) */
  time?: unknown;
  endTime?: unknown;
  location?: unknown;
  confidence?: unknown;
}

export interface NormalizedNoteAction {
  kind: NoteActionKind;
  text: string;
  date: string | null;
  time: string | null;
  endTime: string | null;
  location: string | null;
  confidence: number | null;
}

export interface NoteIngestPayload {
  /** Stable id of the note/page (e.g. a content hash). Makes re-sends idempotent. */
  sourceId: string;
  title: string;
  summary: string;
  /** Where the distilled note lives (e.g. Obsidian relative path). */
  notePath: string | null;
  origin: string;
  actions: NormalizedNoteAction[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const KINDS: NoteActionKind[] = ['task', 'reminder', 'event'];
const MAX_ACTIONS = 25;

function str(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

function validDate(v: unknown): string | null {
  const s = str(v, 10);
  if (!s || !DATE_RE.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

function validTime(v: unknown): string | null {
  const s = str(v, 5);
  const m = s ? s.match(TIME_RE) : null;
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
}

export function normalizeAction(raw: RawNoteAction): { action?: NormalizedNoteAction; error?: string } {
  const kind = typeof raw.kind === 'string' ? (raw.kind.toLowerCase() as NoteActionKind) : null;
  if (!kind || !KINDS.includes(kind)) return { error: `unknown kind "${String(raw.kind)}"` };
  const text = str(raw.text, 300);
  if (!text) return { error: 'empty text' };

  const date = validDate(raw.date);
  if (raw.date != null && raw.date !== '' && !date) return { error: `invalid date "${String(raw.date)}" (use YYYY-MM-DD)` };
  const time = validTime(raw.time);
  const endTime = validTime(raw.endTime);

  // An event needs a day to land on the calendar; the user can still fix it in triage.
  const conf = typeof raw.confidence === 'number' && raw.confidence >= 0 && raw.confidence <= 1 ? raw.confidence : null;

  return {
    action: { kind, text, date, time, endTime, location: str(raw.location, 200), confidence: conf },
  };
}

export function normalizePayload(body: any): { payload?: NoteIngestPayload; errors: string[]; fatal?: string } {
  const errors: string[] = [];
  const sourceId = str(body?.sourceId, 120);
  if (!sourceId) return { errors, fatal: 'sourceId is required' };
  if (!/^[\w.:-]+$/.test(sourceId)) return { errors, fatal: 'sourceId may only contain letters, digits, _ . : -' };
  if (!Array.isArray(body?.actions)) return { errors, fatal: 'actions must be an array' };

  const actions: NormalizedNoteAction[] = [];
  body.actions.slice(0, MAX_ACTIONS).forEach((raw: RawNoteAction, i: number) => {
    const r = normalizeAction(raw || {});
    if (r.action) actions.push(r.action);
    else errors.push(`action ${i}: ${r.error}`);
  });
  if (body.actions.length > MAX_ACTIONS) errors.push(`only the first ${MAX_ACTIONS} actions were processed`);

  return {
    errors,
    payload: {
      sourceId,
      title: str(body?.title, 200) || 'Nota',
      summary: str(body?.summary, 2000) || '',
      notePath: str(body?.notePath, 300),
      origin: str(body?.origin, 40) || 'NOTE',
      actions,
    },
  };
}

/** Idempotency key of one action of one note. */
export function externalIdFor(sourceId: string, index: number): string {
  return `${sourceId}:${index}`;
}

export function inboxTypeFor(kind: NoteActionKind): 'TASK' | 'EVENT' {
  return kind === 'event' ? 'EVENT' : 'TASK';
}
