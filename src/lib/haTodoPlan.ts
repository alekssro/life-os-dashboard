/**
 * Pure planner for the Life OS <-> Home Assistant `todo.*` mirror.
 *
 * It receives a snapshot (dashboard tasks, the last state we observed for each
 * mirrored item, and the items currently in Home Assistant) and returns the
 * list of actions needed to converge. It never touches the network or the DB,
 * so every rule can be asserted in scripts/verify-ha-todo.ts.
 *
 * Rules (Superlist -> dashboard -> HA is the source of truth in phase A):
 *  - open task in scope, no HA item            -> add to HA
 *  - task done/cancelled in the dashboard      -> complete the HA item
 *  - HA item completed by the user (it was
 *    needs_action the last time we looked)     -> complete the task in the dashboard
 *  - title / due date / notes / Superlist link
 *    drift                                     -> the dashboard wins, HA is updated
 *  - item deleted by the user in HA            -> tombstone: never re-added (no loops)
 *  - task leaves the scope window              -> item removed from HA
 *  - HA item carrying our marker whose task no
 *    longer exists                             -> removed from HA
 *  - HA item without marker (voice / UI)       -> optionally imported as a task
 *    (phase B, only when `importNew` is on)
 */

export type HaStatus = 'needs_action' | 'completed';
export type LinkStatus = HaStatus | 'removed';

export interface PlanTask {
  id: string;
  title: string;
  notes: string | null;
  status: string;
  /** Calendar day YYYY-MM-DD, or null. */
  dueDate: string | null;
  /** Optional 24h time `HH:MM`. */
  dueTime?: string | null;
  isTop3: boolean;
  /** Direct link to the task in Superlist, shown in the HA item description. */
  superlistUrl?: string | null;
}

export interface PlanLink {
  taskId: string;
  itemUid: string | null;
  /** Last HA state we observed for this task's item. */
  haStatus: LinkStatus;
}

export interface HaItem {
  uid: string;
  summary: string;
  status: HaStatus;
  /** HA returns `YYYY-MM-DD` or an ISO datetime; only the day is used. */
  due: string | null;
  description: string | null;
}

export interface PlanOptions {
  scope: 'all' | 'due';
  /** With scope 'due': tasks due within N days (or overdue, or Top 3) are mirrored. */
  horizonDays: number;
  /** Today as YYYY-MM-DD in the app timezone. */
  today: string;
  importNew: boolean;
}

export type PlanAction =
  | { type: 'ha_add'; taskId: string; summary: string; due: string | null; description: string }
  | {
      type: 'ha_update';
      uid: string;
      taskId: string | null;
      patch: { rename?: string; due?: string | null; description?: string; status?: HaStatus };
    }
  | { type: 'ha_remove'; uid: string; taskId: string | null }
  | { type: 'dash_complete'; taskId: string }
  | { type: 'dash_import'; item: HaItem };

export interface Plan {
  actions: PlanAction[];
  /** Links to delete (we removed the item on purpose or the task left the scope). */
  forget: string[];
  /** Tasks whose item vanished from HA without us removing it: never re-add. */
  tombstone: string[];
}

const MARKER_RE = /\[lifeos:([0-9a-fA-F-]{8,40})\]/;
const LINK_RE = /^Superlist: \S+[ \t]*$/m;
const CLOSED = new Set(['DONE', 'CANCELLED']);

export function markerFor(taskId: string): string {
  return `[lifeos:${taskId}]`;
}

export function parseMarker(description: string | null | undefined): string | null {
  const m = (description || '').match(MARKER_RE);
  return m ? m[1] : null;
}

/**
 * Description shown in HA: notes, then `Superlist: <url>` (when the task is
 * linked), then the identity marker on its own line.
 */
export function buildDescription(
  notes: string | null | undefined,
  taskId: string,
  superlistUrl?: string | null
): string {
  const parts: string[] = [];
  const text = (notes || '').trim();
  if (text) parts.push(text);
  const url = (superlistUrl || '').trim();
  if (url) parts.push(`Superlist: ${url}`);
  parts.push(markerFor(taskId));
  return parts.join('\n\n');
}

/** The user-visible part of an HA description (identity marker and Superlist link removed). */
export function stripMarker(description: string | null | undefined): string {
  return (description || '').replace(MARKER_RE, '').replace(LINK_RE, '').trim();
}

function normalize(s: string | null | undefined): string {
  return (s || '').replace(/\r\n/g, '\n').trim();
}

function dayOf(due: string | null | undefined): string | null {
  if (!due) return null;
  const m = String(due).match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : null;
}

const TIME_HHMM_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export function desiredHaDue(dueDate: string | null, dueTime?: string | null): string | null {
  if (!dueDate) return null;
  if (dueTime) {
    const m = dueTime.trim().match(TIME_HHMM_RE);
    if (m) {
      return `${dueDate} ${m[1].padStart(2, '0')}:${m[2]}:00`;
    }
  }
  return dueDate;
}

function observedHaDue(due: string | null | undefined, wantsTime: boolean): string | null {
  if (!due) return null;
  if (!wantsTime) return dayOf(due);
  const m = String(due).match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  if (m) return `${m[1]} ${m[2]}:00`;
  return dayOf(due);
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function inScope(task: PlanTask, opts: PlanOptions): boolean {
  if (opts.scope === 'all') return true;
  if (task.isTop3) return true;
  if (!task.dueDate) return false;
  return task.dueDate <= addDays(opts.today, opts.horizonDays);
}

export function planHaTodoSync(input: {
  tasks: PlanTask[];
  /** Every task id that exists in the DB (a marker whose id is missing here is an orphan). */
  allTaskIds: Set<string>;
  links: PlanLink[];
  items: HaItem[];
  options: PlanOptions;
}): Plan {
  const { tasks, allTaskIds, links, items, options } = input;
  const actions: PlanAction[] = [];
  const forget = new Set<string>();
  const tombstone = new Set<string>();

  const linkByTask = new Map(links.map((l) => [l.taskId, l]));
  const linkedUids = new Set(
    links.map((l) => l.itemUid).filter((u): u is string => Boolean(u))
  );
  const itemByUid = new Map(items.map((i) => [i.uid, i]));
  const itemByTask = new Map<string, HaItem>();
  for (const item of items) {
    const id = parseMarker(item.description);
    if (id && !itemByTask.has(id)) itemByTask.set(id, item);
  }
  const claimed = new Set<string>(); // item uids that belong to a known task

  for (const task of tasks) {
    const link = linkByTask.get(task.id);
    const item =
      itemByTask.get(task.id) ?? (link?.itemUid ? itemByUid.get(link.itemUid) : undefined);
    if (item) claimed.add(item.uid);
    const open = !CLOSED.has(task.status);

    if (!open) {
      if (item && item.status === 'needs_action') {
        actions.push({
          type: 'ha_update',
          uid: item.uid,
          taskId: task.id,
          patch: { status: 'completed' },
        });
      }
      continue;
    }

    if (!inScope(task, options)) {
      if (item) actions.push({ type: 'ha_remove', uid: item.uid, taskId: task.id });
      forget.add(task.id);
      continue;
    }

    if (!item) {
      if (link?.haStatus === 'removed') continue; // already tombstoned
      if (link?.itemUid) {
        tombstone.add(task.id); // it was there, the user deleted it in HA
        continue;
      }
      actions.push({
        type: 'ha_add',
        taskId: task.id,
        summary: task.title,
        due: desiredHaDue(task.dueDate, task.dueTime),
        description: buildDescription(task.notes, task.id, task.superlistUrl),
      });
      continue;
    }

    const patch: NonNullable<Extract<PlanAction, { type: 'ha_update' }>['patch']> = {};

    if (item.status === 'completed') {
      if (link?.haStatus === 'needs_action') {
        // Completed in HA since we last looked: that is a user action.
        actions.push({ type: 'dash_complete', taskId: task.id });
        continue;
      }
      // Task is open but its item is completed (reopened locally, or link lost).
      patch.status = 'needs_action';
    }

    if (item.summary !== task.title) patch.rename = task.title;
    const wantedDue = desiredHaDue(task.dueDate, task.dueTime);
    const wantsTime = Boolean(wantedDue && wantedDue.includes(' '));
    if (observedHaDue(item.due, wantsTime) !== wantedDue) patch.due = wantedDue;
    const wanted = buildDescription(task.notes, task.id, task.superlistUrl);
    if (normalize(item.description) !== normalize(wanted)) patch.description = wanted;

    if (Object.keys(patch).length > 0) {
      actions.push({ type: 'ha_update', uid: item.uid, taskId: task.id, patch });
    }
  }

  // Items that are not claimed by a task we looked at.
  for (const item of items) {
    if (claimed.has(item.uid)) continue;
    const id = parseMarker(item.description);
    if (id) {
      if (!allTaskIds.has(id)) {
        actions.push({ type: 'ha_remove', uid: item.uid, taskId: null }); // orphan
      }
      continue; // known task outside the working set (e.g. old done task)
    }
    if (options.importNew && item.status === 'needs_action' && !linkedUids.has(item.uid)) {
      actions.push({ type: 'dash_import', item });
    }
  }

  return { actions, forget: Array.from(forget), tombstone: Array.from(tombstone) };
}
