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
import { parseCaptureInput, type ParsedCapture } from '@/lib/ai/parser';
import {
  buildDescription,
  desiredHaDue,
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

// Next.js production builds may load instrumentation.ts and API routes in separate
// module instances, so store the single-flight lock on globalThis.
const globalSyncState = globalThis as unknown as {
  __lifeOsHaSyncInFlight?: Promise<HaSyncSummary> | null;
  __lifeOsHaSyncRerunRequested?: boolean;
};

const MAX_COALESCED_RERUNS = 2;

function newSummary(entity?: string): HaSyncSummary {
  return {
    ok: false,
    at: new Date().toISOString(),
    ...(entity ? { entity } : {}),
    added: 0,
    updated: 0,
    removed: 0,
    completedInDashboard: 0,
    imported: 0,
    errors: [],
  };
}

async function executeSingleSync(cfg: HaConfig): Promise<HaSyncSummary> {
  const summary = newSummary(cfg.entity);
  try {
    await reconcile(cfg, summary);
    summary.ok = summary.errors.length === 0;
  } catch (e) {
    summary.errors.push((e as Error).message);
  } finally {
    await setSetting(HA_LAST_SYNC_KEY, JSON.stringify(summary)).catch(() => undefined);
  }
  return summary;
}

export async function runHaTodoSync(): Promise<HaSyncSummary> {
  const cfg = getHaConfig();
  if (!cfg) {
    const summary = newSummary();
    summary.errors.push('HA_URL / HA_TOKEN not configured');
    return summary;
  }

  if (globalSyncState.__lifeOsHaSyncInFlight) {
    globalSyncState.__lifeOsHaSyncRerunRequested = true;
    return globalSyncState.__lifeOsHaSyncInFlight;
  }

  const runLoop = (async (): Promise<HaSyncSummary> => {
    let last = await executeSingleSync(cfg);
    let reruns = 0;
    while (globalSyncState.__lifeOsHaSyncRerunRequested && reruns < MAX_COALESCED_RERUNS) {
      globalSyncState.__lifeOsHaSyncRerunRequested = false;
      reruns++;
      last = await executeSingleSync(cfg);
    }
    return last;
  })();

  globalSyncState.__lifeOsHaSyncInFlight = runLoop;
  try {
    return await runLoop;
  } finally {
    globalSyncState.__lifeOsHaSyncInFlight = null;
    globalSyncState.__lifeOsHaSyncRerunRequested = false;
  }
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
    dueTime: t.dueTime,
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
  const importedTaskIds: string[] = [];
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
        const imported = await importHaItem(cfg, a.item);
        if (imported) {
          importedTaskIds.push(imported.taskId);
          if (imported.created) summary.imported++;
        }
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

  const taskIdsToPersist = Array.from(
    new Set<string>([...tasks.map((t) => t.id), ...importedTaskIds])
  );
  for (const taskId of taskIdsToPersist) {
    const item = freshByTask.get(taskId);
    if (item) {
      await prisma.haTodoLink.upsert({
        where: { taskId },
        create: { taskId, itemUid: item.uid, haStatus: item.status },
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

function matchDomainId(
  hint: string | undefined,
  domains: Array<{ id: string; name: string }>
): string | null {
  if (!hint) return null;
  const q = hint.trim().toLowerCase();
  if (!q) return null;
  const exact = domains.find((d) => d.name.toLowerCase() === q);
  if (exact) return exact.id;
  const partial = domains.find(
    (d) => d.name.toLowerCase().includes(q) || q.includes(d.name.toLowerCase())
  );
  return partial ? partial.id : null;
}

function extractTimeFromHaDue(due: string | null | undefined): string | null {
  if (!due) return null;
  const m = String(due).match(/^\d{4}-\d{2}-\d{2}[T ](\d{2}:\d{2})/);
  return m ? m[1] : null;
}

/** Phase B: an item created in HA (voice, UI) becomes a parsed dashboard task, mirrored to Superlist. */
async function importHaItem(
  cfg: HaConfig,
  item: HaItem
): Promise<{ taskId: string; created: boolean } | null> {
  // Idempotency guard: if this HA item uid is already linked to a task, restore
  // its identity marker instead of importing a duplicate.
  const existingLink = await prisma.haTodoLink.findFirst({
    where: { itemUid: item.uid },
    include: { task: true },
  });
  if (existingLink?.task) {
    const existingUrl =
      existingLink.task.superlistUrl ??
      buildSuperlistTaskUrl(existingLink.task.superlistListId, existingLink.task.superlistId);
    await haUpdateTodoItem(cfg, item.uid, {
      description: buildDescription(existingLink.task.notes, existingLink.taskId, existingUrl),
    });
    return { taskId: existingLink.taskId, created: false };
  }

  const allDomains = await prisma.domain.findMany({ select: { id: true, name: true } });

  let parsed: ParsedCapture | null = null;
  try {
    parsed = await parseCaptureInput(item.summary, {
      domains: allDomains.map((d) => d.name),
    });
  } catch (e) {
    console.warn('[ha-sync] Voice import parse fallback:', (e as Error).message);
  }

  const title = parsed?.title?.trim() || item.summary;
  const dueIso = (item.due ? item.due.slice(0, 10) : null) || parsed?.due_date || null;
  const dueTime = parsed?.due_time || extractTimeFromHaDue(item.due) || null;
  const priority = parsed?.priority || 'NORMAL';
  const isTop3 = priority === 'TOP_3';
  const domainId = matchDomainId(parsed?.domain_hint, allDomains);
  const notes = stripMarker(item.description) || null;

  // Create Task and HaTodoLink atomically so concurrent ticks cannot re-import the same uid.
  const task = await prisma.task.create({
    data: {
      title,
      notes,
      status: 'TODO',
      priority,
      isTop3,
      dueDate: dueIso ? parseISODateLocal(dueIso) : null,
      dueTime,
      domainId,
      source: 'HOME_ASSISTANT',
      haLink: {
        create: {
          itemUid: item.uid,
          haStatus: item.status,
        },
      },
    },
  });

  // Stamp the identity marker (and cleaned title/due) immediately BEFORE calling Superlist.
  const desiredDue = desiredHaDue(dueIso, dueTime);
  const initialPatch: { rename?: string; due?: string | null; description?: string } = {
    description: buildDescription(task.notes, task.id, null),
  };
  if (title !== item.summary) {
    initialPatch.rename = title;
  }
  if (desiredDue && desiredDue !== item.due) {
    initialPatch.due = desiredDue;
  }
  await haUpdateTodoItem(cfg, item.uid, initialPatch);

  await prisma.systemNotification.create({
    data: { title: 'Task imported from Home Assistant', message: task.title, type: 'TASK_CREATED' },
  });

  // Push to Superlist (non-fatal), then update the HA description with the Superlist URL.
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

  const updated = await prisma.task.findUnique({
    where: { id: task.id },
    select: { superlistUrl: true, superlistListId: true, superlistId: true },
  });
  const superlistUrl =
    updated?.superlistUrl ??
    buildSuperlistTaskUrl(updated?.superlistListId ?? null, updated?.superlistId ?? null);

  if (superlistUrl) {
    await haUpdateTodoItem(cfg, item.uid, {
      description: buildDescription(task.notes, task.id, superlistUrl),
    });
  }

  // If no Domain matched automatically, queue the task in Needs Review so the
  // user can assign a Domain / Superlist list immediately.
  if (!domainId) {
    const inboxMetadata = JSON.stringify({
      taskId: task.id,
      superlistId: updated?.superlistId ?? null,
      listId: updated?.superlistListId ?? null,
      url: superlistUrl ?? null,
      dueDate: dueIso,
      dueTime,
      priority,
    });

    if (updated?.superlistId) {
      await prisma.inboxItem.upsert({
        where: { superlistId: updated.superlistId },
        create: {
          title: task.title,
          rawContent: task.notes || '',
          source: 'SUPERLIST',
          status: 'NEEDS_REVIEW',
          suggestedType: 'TASK',
          superlistId: updated.superlistId,
          metadata: inboxMetadata,
        },
        update: {
          title: task.title,
          rawContent: task.notes || '',
          status: 'NEEDS_REVIEW',
          metadata: inboxMetadata,
        },
      });
    } else {
      await prisma.inboxItem.upsert({
        where: { externalId: `ha-task:${task.id}` },
        create: {
          title: task.title,
          rawContent: task.notes || '',
          source: 'HOME_ASSISTANT',
          status: 'NEEDS_REVIEW',
          suggestedType: 'TASK',
          externalId: `ha-task:${task.id}`,
          metadata: inboxMetadata,
        },
        update: {
          title: task.title,
          rawContent: task.notes || '',
          status: 'NEEDS_REVIEW',
          metadata: inboxMetadata,
        },
      });
    }
  }

  return { taskId: task.id, created: true };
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
