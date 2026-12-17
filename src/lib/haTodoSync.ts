/**
 * Executes the Life OS <-> Home Assistant todo reconciliation.
 * Pure decision logic lives in haTodoPlan.ts; this file does the I/O.
 */
import { prisma } from '@/lib/prisma';
import { serializeDueDate, todayISO, parseISODateLocal } from '@/lib/date';
import { buildSuperlistTaskUrl } from '@/lib/superlist';
import { getSetting, setSetting } from '@/lib/settings';
import { pushSuperlistCompletion } from '@/lib/superlistWrite';
import { mirrorNewTaskToSuperlist } from '@/lib/superlistTaskCreation';
import {
  buildDescription,
  planHaTodoSync,
  stripMarker,
  parseMarker,
  type HaItem,
  type LinkStatus,
  type PlanLink,
  type PlanOptions,
  type PlanTask,
} from '@/lib/haTodoPlan';
import {
  getHaConfig,
  haAddTodoItem,
  haGetTodoItems,
  haRemoveTodoItem,
  haUpdateTodoItem,
  type HaConfig,
} from '@/lib/homeassistant';

export const HA_LAST_SYNC_KEY = 'ha.todo.lastSync';

export interface HaSyncSummary {
  ok: boolean;
  at: string;
  entity?: string;
  added: number;
  updated: number;
  removed: number;
  completedInDashboard: number;
  imported: number;
  errors: string[];
}

function readOptions(): PlanOptions {
  const scope = (process.env.HA_TODO_SCOPE || 'due').toLowerCase() === 'all' ? 'all' : 'due';
  const horizon = Number.parseInt(process.env.HA_TODO_HORIZON_DAYS || '7', 10);
  return {
    scope,
    horizonDays: Number.isFinite(horizon) && horizon >= 0 ? horizon : 7,
    today: todayISO(),
    importNew: (process.env.HA_IMPORT_NEW_ITEMS || 'false').toLowerCase() === 'true',
  };
}

let running = false;

export async function runHaTodoSync(): Promise<HaSyncSummary> {
  const summary: HaSyncSummary = {
    ok: false,
    at: new Date().toISOString(),
    added: 0,
    updated: 0,
    removed: 0,
    completedInDashboard: 0,
    imported: 0,
    errors: [],
  };

  const cfg = getHaConfig();
  if (!cfg) {
    summary.errors.push('HA_URL / HA_TOKEN not configured');
    return summary;
  }
  summary.entity = cfg.entity;

  if (running) {
    summary.errors.push('A sync is already running');
    return summary;
  }
  running = true;
  try {
    await reconcile(cfg, summary);
    summary.ok = summary.errors.length === 0;
  } catch (e) {
    summary.errors.push((e as Error).message);
  } finally {
    running = false;
    await setSetting(HA_LAST_SYNC_KEY, JSON.stringify(summary)).catch(() => undefined);
  }
  return summary;
}

async function reconcile(cfg: HaConfig, summary: HaSyncSummary): Promise<void> {
  const options = readOptions();

  // Working set: open tasks + tasks that are linked or were completed recently
  // (so a completion made in the dashboard reaches HA).
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const [rows, idRows, linkRows] = await Promise.all([
    prisma.task.findMany({
      where: {
        OR: [
          { status: { notIn: ['DONE', 'CANCELLED'] } },
          { haLink: { isNot: null } },
          { completedAt: { gte: since } },
        ],
      },
    }),
    prisma.task.findMany({ select: { id: true } }),
    prisma.haTodoLink.findMany(),
  ]);

  const tasks: PlanTask[] = rows.map((t) => ({
    id: t.id,
    title: t.title,
    notes: t.notes,
    status: t.status,
    dueDate: serializeDueDate(t.dueDate),
    isTop3: t.isTop3,
    superlistUrl: t.superlistUrl ?? buildSuperlistTaskUrl(t.superlistListId, t.superlistId),
  }));
  const links: PlanLink[] = linkRows.map((l) => ({
    taskId: l.taskId,
    itemUid: l.itemUid,
    haStatus: l.haStatus as LinkStatus,
  }));

  const items = await haGetTodoItems(cfg);
  const plan = planHaTodoSync({
    tasks,
    allTaskIds: new Set(idRows.map((r) => r.id)),
    links,
    items,
    options,
  });

  const fail = (what: string, e: unknown) =>
    summary.errors.push(`${what}: ${(e as Error).message}`);

  // 1. Mutations on Home Assistant.
  for (const a of plan.actions) {
    try {
      if (a.type === 'ha_add') {
        await haAddTodoItem(cfg, { summary: a.summary, due: a.due, description: a.description });
        summary.added++;
      } else if (a.type === 'ha_update') {
        await haUpdateTodoItem(cfg, a.uid, a.patch);
        summary.updated++;
      } else if (a.type === 'ha_remove') {
        await haRemoveTodoItem(cfg, a.uid);
        summary.removed++;
      }
    } catch (e) {
      fail(a.type, e);
    }
  }

  // 2. Mutations on the dashboard (HA -> dashboard).
  for (const a of plan.actions) {
    try {
      if (a.type === 'dash_complete') {
        const task = await prisma.task.update({
          where: { id: a.taskId },
          data: { status: 'DONE', completedAt: new Date() },
        });
        if (task.superlistId) {
          const pushed = await pushSuperlistCompletion(task.superlistId);
          if (!pushed.ok) console.warn(`[ha-sync] Superlist completion failed: ${pushed.error}`);
        }
        summary.completedInDashboard++;
      } else if (a.type === 'dash_import') {
        await importHaItem(cfg, a.item);
        summary.imported++;
      }
    } catch (e) {
      fail(a.type, e);
    }
  }

  // 3. Re-read HA and persist what we now observe, per task.
  const mutated = plan.actions.some((a) => a.type !== 'dash_complete');
  const fresh = mutated ? await haGetTodoItems(cfg) : items;
  const freshByTask = new Map<string, HaItem>();
  for (const item of fresh) {
    const id = parseMarker(item.description);
    if (id && !freshByTask.has(id)) freshByTask.set(id, item);
  }

  for (const t of tasks) {
    const item = freshByTask.get(t.id);
    if (item) {
      await prisma.haTodoLink.upsert({
        where: { taskId: t.id },
        create: { taskId: t.id, itemUid: item.uid, haStatus: item.status },
        update: { itemUid: item.uid, haStatus: item.status, syncedAt: new Date() },
      });
    }
  }
  for (const taskId of plan.tombstone) {
    await prisma.haTodoLink.upsert({
      where: { taskId },
      create: { taskId, itemUid: null, haStatus: 'removed' },
      update: { itemUid: null, haStatus: 'removed', syncedAt: new Date() },
    });
  }
  if (plan.forget.length > 0) {
    await prisma.haTodoLink.deleteMany({ where: { taskId: { in: plan.forget } } });
  }
}

/** Phase B: an item created in HA (voice, UI) becomes a dashboard task, mirrored to Superlist. */
async function importHaItem(cfg: HaConfig, item: HaItem): Promise<void> {
  const due = item.due ? item.due.slice(0, 10) : null;
  const task = await prisma.task.create({
    data: {
      title: item.summary,
      notes: stripMarker(item.description) || null,
      status: 'TODO',
      dueDate: due ? parseISODateLocal(due) : null,
      source: 'HOME_ASSISTANT',
    },
  });

  await prisma.systemNotification.create({
    data: { title: 'Task imported from Home Assistant', message: task.title, type: 'TASK_CREATED' },
  });

  // Stamp the identity marker so the next run recognises the item.
  await haUpdateTodoItem(cfg, item.uid, {
    description: buildDescription(task.notes, task.id),
  });

  // Push to Superlist (non-fatal), which keeps Superlist usable until August.
  await mirrorNewTaskToSuperlist({
    taskId: task.id,
    title: task.title,
    notes: task.notes,
    dueDate: task.dueDate,
    priority: task.priority,
    domainId: task.domainId,
    superlistId: task.superlistId,
    source: task.source,
  }).catch((e) => console.error('[ha-sync] Superlist mirror error:', e));
}

export async function getLastHaSync(): Promise<HaSyncSummary | null> {
  const raw = await getSetting(HA_LAST_SYNC_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as HaSyncSummary;
  } catch {
    return null;
  }
}
