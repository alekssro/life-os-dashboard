export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { parseFlexibleDate, serializeDueDate, withCalendarDueDate } from '@/lib/date';
import { buildSuperlistTaskUrl } from '@/lib/superlist';
import { ensureSuperlistListForDomain } from '@/lib/superlistDomains';
import { pushSuperlistTaskDelete, pushSuperlistTaskMove, pushSuperlistUpdate } from '@/lib/superlistWrite';
import type { UpdateSuperlistTaskArgs } from '@/lib/superlistSync';
import { mirrorNewTaskToSuperlist } from '@/lib/superlistTaskCreation';
import { mirrorNewEventToGoogleCalendar } from '@/lib/googleCalendarWrite';
import { NoteTarget, sendNoteToBridge } from '@/lib/notesBridge';

const REMINDER_SLOTS = ['MORNING', 'AFTERNOON', 'EVENING'];

function normalizeReminder(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;

  const upper = raw.toUpperCase();
  if (upper === 'NONE' || REMINDER_SLOTS.includes(upper)) return upper;

  const time = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (time) {
    const hours = Number(time[1]);
    const minutes = Number(time[2]);
    if (hours <= 23 && minutes <= 59) {
      return `${String(hours).padStart(2, '0')}:${time[2]}`;
    }
  }
  return null;
}

interface SuperlistInboxMetadata {
  taskId?: string | null;
  superlistId?: string;
  listId?: string | null;
  url?: string | null;
  dueDate?: string | null;
  dueTime?: string | null;
  priority?: string;
  /** Items from /api/ingest/notes and /api/capture: */
  kind?: 'task' | 'reminder' | 'event' | 'note';
  date?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  location?: string | null;
  reminderAt?: string | null;
  tags?: string[] | null;
  noteTarget?: NoteTarget | null;
}

function parseMetadata(raw: string | null): SuperlistInboxMetadata {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as SuperlistInboxMetadata) : {};
  } catch {
    return {};
  }
}

export async function GET() {
  const items = await prisma.inboxItem.findMany({
    where: { status: 'NEEDS_REVIEW' },
    orderBy: { createdAt: 'desc' },
  });
  return NextResponse.json(items);
}

export async function POST(req: NextRequest) {
  try {
    const { id, action, targetDomainId, taskUpdates } = await req.json();

    const inboxItem = await prisma.inboxItem.findUnique({
      where: { id },
    });

    if (!inboxItem) {
      return NextResponse.json({ error: 'Item not found' }, { status: 404 });
    }

    const meta = parseMetadata(inboxItem.metadata);
    const superlistId = inboxItem.superlistId || meta.superlistId || null;

    if (action === 'CLEAR') {
      await prisma.inboxItem.update({
        where: { id },
        data: { status: 'ARCHIVED' },
      });
      return NextResponse.json({ success: true, action: 'CLEARED' });
    }

    if (action === 'OWN') {
      const hasSourceSuperlist = Boolean(superlistId);
      const domainId =
        (taskUpdates?.domainId !== undefined ? taskUpdates.domainId : targetDomainId) || null;

      if (hasSourceSuperlist && !domainId) {
        return NextResponse.json(
          { error: 'Pick a domain for this task — it will be filed under that list in Superlist.' },
          { status: 400 }
        );
      }

      let superlistListId: string | null = null;
      let superlistUrl: string | null = null;
      let superlistWarning: string | undefined;

      if (superlistId && domainId) {
        const ensured = await ensureSuperlistListForDomain(domainId);
        if (!ensured.ok || !ensured.listId) {
          superlistWarning = ensured.error || 'Could not create the Superlist list';
        } else {
          superlistListId = ensured.listId;
          superlistUrl = buildSuperlistTaskUrl(ensured.listId, superlistId);
          const moved = await pushSuperlistTaskMove(superlistId, ensured.listId);
          if (!moved.ok) {
            superlistWarning = moved.error || 'Could not move the task in Superlist';
          }
        }
      }

      const effectiveSuperlistId = superlistId || taskUpdates?.superlistId || null;

      let existingTask = effectiveSuperlistId
        ? await prisma.task.findUnique({ where: { superlistId: effectiveSuperlistId } })
        : null;
      if (!existingTask && meta.taskId) {
        existingTask = await prisma.task.findUnique({ where: { id: meta.taskId } });
      }

      const title =
        (typeof taskUpdates?.title === 'string' && taskUpdates.title.trim()) || inboxItem.title;
      const notes =
        taskUpdates?.notes !== undefined
          ? typeof taskUpdates.notes === 'string'
            ? taskUpdates.notes.trim() || null
            : null
          : existingTask
            ? existingTask.notes
            : inboxItem.rawContent;

      let dueDate: Date | null = null;
      if (taskUpdates?.dueDate !== undefined) {
        if (typeof taskUpdates.dueDate === 'string' && taskUpdates.dueDate.trim()) {
          const parsed = parseFlexibleDate(taskUpdates.dueDate);
          if (!parsed) {
            return NextResponse.json(
              { error: 'Invalid due date. Use dd/mm/yyyy.' },
              { status: 400 }
            );
          }
          dueDate = parsed;
        } else {
          dueDate = null;
        }
      } else {
        const fallbackDate = meta.dueDate || meta.date;
        dueDate = fallbackDate
          ? parseFlexibleDate(fallbackDate)
          : (existingTask?.dueDate ?? null);
      }

      const isTop3 =
        taskUpdates?.isTop3 !== undefined
          ? Boolean(taskUpdates.isTop3)
          : (existingTask?.isTop3 ?? false);
      const recurrenceRule =
        taskUpdates?.recurrenceRule !== undefined
          ? typeof taskUpdates.recurrenceRule === 'string' && taskUpdates.recurrenceRule.trim()
            ? taskUpdates.recurrenceRule.trim()
            : null
          : (existingTask?.recurrenceRule ?? null);
      const isRecurring =
        taskUpdates?.isRecurring !== undefined || taskUpdates?.recurrenceRule !== undefined
          ? Boolean(recurrenceRule || taskUpdates?.isRecurring)
          : (existingTask?.isRecurring ?? Boolean(recurrenceRule));
      const reminderAt =
        taskUpdates?.reminderAt !== undefined
          ? normalizeReminder(taskUpdates.reminderAt)
          : meta.reminderAt
            ? normalizeReminder(meta.reminderAt)
            : (existingTask?.reminderAt ?? null);
      const finalSuperlistListId =
        superlistListId || taskUpdates?.superlistListId || meta.listId || null;
      const finalSuperlistUrl = superlistUrl || taskUpdates?.superlistUrl || meta.url || null;
      const source = effectiveSuperlistId
        ? 'SUPERLIST'
        : inboxItem.source === 'NOTE_INGEST'
          ? 'NOTE_INGEST'
          : inboxItem.source === 'HOME_ASSISTANT' || existingTask?.source === 'HOME_ASSISTANT'
            ? 'HOME_ASSISTANT'
            : taskUpdates?.source === 'SUPERLIST'
              ? 'SUPERLIST'
              : 'MANUAL';

      const dueTime =
        taskUpdates?.dueTime !== undefined
          ? typeof taskUpdates.dueTime === 'string' && taskUpdates.dueTime.trim()
            ? taskUpdates.dueTime.trim()
            : null
          : meta.dueTime || meta.startTime || existingTask?.dueTime || null;

      const taskData = {
        title,
        notes,
        status: 'TODO' as const,
        domainId,
        dueDate,
        dueTime,
        isTop3,
        isRecurring,
        recurrenceRule,
        reminderAt,
        superlistId: effectiveSuperlistId,
        superlistListId: finalSuperlistListId,
        superlistUrl: finalSuperlistUrl,
        source,
      };

      const task = existingTask
        ? await prisma.task.update({ where: { id: existingTask.id }, data: taskData })
        : await prisma.task.create({ data: taskData });

      if (hasSourceSuperlist && superlistId) {
        const updateArgs: UpdateSuperlistTaskArgs = { task_uuid: superlistId };
        if (title !== inboxItem.title) {
          updateArgs.title = title;
        }
        if ((notes || null) !== (inboxItem.rawContent || null)) {
          updateArgs.notes = notes;
        }
        const prevDue = meta.dueDate ? serializeDueDate(parseFlexibleDate(meta.dueDate)) : null;
        const nextDue = serializeDueDate(dueDate);
        if (nextDue !== prevDue) {
          updateArgs.due_date = nextDue;
        }
        if (Object.keys(updateArgs).length > 1) {
          const updated = await pushSuperlistUpdate(superlistId, updateArgs);
          if (!updated.ok) {
            console.warn(`Superlist update push failed for triaged task ${task.id}: ${updated.error}`);
          }
        }
      }

      if (!effectiveSuperlistId && !existingTask?.superlistId) {
        await mirrorNewTaskToSuperlist({
          taskId: task.id,
          title: task.title,
          notes: task.notes,
          dueDate: task.dueDate,
          dueTime: task.dueTime,
          priority: task.priority,
          domainId: task.domainId,
          superlistId: task.superlistId,
          source: task.source,
        }).catch((e) => console.error('Superlist mirror error:', e));
      }

      await prisma.inboxItem.update({
        where: { id },
        data: { status: 'TRIAGED', suggestedDomain: domainId },
      });

      return NextResponse.json({
        success: true,
        action,
        task: withCalendarDueDate(task),
        superlistWarning,
      });
    }

    if (action === 'NOTE') {
      const bridgeRes = await sendNoteToBridge({
        title: inboxItem.title,
        content: inboxItem.rawContent,
        tags: Array.isArray(meta.tags) ? meta.tags : undefined,
        target: meta.noteTarget || 'inbox',
        url: meta.url || null,
        source: 'INBOX_TRIAGE',
      });

      if (!bridgeRes.ok) {
        return NextResponse.json(
          { error: bridgeRes.error, unconfigured: bridgeRes.unconfigured },
          { status: 503 }
        );
      }

      await prisma.inboxItem.update({
        where: { id },
        data: { status: 'TRIAGED' },
      });

      return NextResponse.json({ success: true, action: 'NOTE', path: bridgeRes.path });
    }

    if (action === 'READING') {
      await prisma.libraryItem.create({
        data: {
          title: inboxItem.title,
          body: inboxItem.rawContent,
          type: 'NOTE',
          tags: 'Reading, Triage',
        },
      });
    } else if (action === 'MEETING') {
      const eventDate = (meta.date ? parseFlexibleDate(meta.date) : null) ?? new Date();
      const event = await prisma.scheduleEvent.create({
        data: {
          title: inboxItem.title,
          notes: inboxItem.rawContent,
          date: eventDate,
          startTime: meta.startTime || null,
          endTime: meta.endTime || null,
          location: meta.location || null,
        },
      });

      await mirrorNewEventToGoogleCalendar({
        eventId: event.id,
        title: event.title,
        date: event.date,
        startTime: event.startTime,
        endTime: event.endTime,
        location: event.location,
        notes: event.notes,
        externalId: event.externalId,
        source: event.source,
      }).catch((e) => console.error('Google Calendar mirror error:', e));
    } else if (action === 'BRAINSTORM') {
      await prisma.contentItem.create({
        data: {
          title: inboxItem.title,
          notes: inboxItem.rawContent,
          type: 'ARTICLE',
          stage: 'IDEA',
          domainId: targetDomainId || null,
        },
      });
    }

    await prisma.inboxItem.update({
      where: { id },
      data: { status: 'TRIAGED' },
    });

    return NextResponse.json({ success: true, action });
  } catch (error) {
    console.error('Error triaging inbox item:', error);
    return NextResponse.json({ error: 'Failed to triage item' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'Missing inbox item id' }, { status: 400 });
    }

    const inboxItem = await prisma.inboxItem.findUnique({ where: { id } });
    if (!inboxItem) {
      return NextResponse.json({ error: 'Item not found' }, { status: 404 });
    }

    const meta = parseMetadata(inboxItem.metadata);
    const superlistIdFromInbox = inboxItem.superlistId || meta.superlistId || null;

    let linkedTask = superlistIdFromInbox
      ? await prisma.task.findUnique({ where: { superlistId: superlistIdFromInbox } })
      : null;
    if (!linkedTask && meta.taskId) {
      linkedTask = await prisma.task.findUnique({ where: { id: meta.taskId } });
    }

    const effectiveSuperlistId = superlistIdFromInbox || linkedTask?.superlistId || null;
    if (effectiveSuperlistId) {
      const deleted = await pushSuperlistTaskDelete(effectiveSuperlistId);
      if (!deleted.ok && !/not connected/i.test(deleted.error || '')) {
        return NextResponse.json(
          {
            error: `Could not delete the task in Superlist: ${deleted.error}`,
            superlistWarning: deleted.error,
          },
          { status: 502 }
        );
      }
    }

    if (linkedTask) {
      await prisma.task.delete({ where: { id: linkedTask.id } });
    }

    await prisma.inboxItem.delete({ where: { id } });

    return NextResponse.json({
      success: true,
      deletedTaskId: linkedTask?.id ?? null,
    });
  } catch (error) {
    console.error('Error deleting inbox item:', error);
    return NextResponse.json({ error: 'Failed to delete item' }, { status: 500 });
  }
}
