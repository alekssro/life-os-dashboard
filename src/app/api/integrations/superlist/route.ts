export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { parseFlexibleDate, serializeDueDate, withCalendarDueDate } from '@/lib/date';
import { validateApiKey } from '@/lib/auth';
import { buildSuperlistTaskUrl, resolveSuperlistUrl } from '@/lib/superlist';
import { pullSuperlistTasks } from '@/lib/superlistSync';
import { resolveSuperlistAccessToken, tryRefreshStoredToken } from '@/lib/superlistOAuth';
import {
  ensureSuperlistListForDomain,
  findOrCreateDomainForList,
  resolveDomainIdForList,
} from '@/lib/superlistDomains';
import { mapRepetitionToRoutineSchedule, routineTimeOfDayFromDue } from '@/lib/superlistRoutines';
import { parseCaptureInput, resolveConfidentDomain, type ParsedCapture } from '@/lib/ai/parser';
import { pushSuperlistTaskMove, pushSuperlistUpdate } from '@/lib/superlistWrite';
import { queueTaskForDomainReview } from '@/lib/inboxQueue';
import { formatSuperlistDueDate } from '@/lib/superlistTaskCreation';

/**
 * Superlist integration endpoint:
 * - GET: returns sync status, connected Superlist task counts, and list mappings
 * - POST: accepts Superlist task sync payload (e.g. from Superlist MCP / webhook / script)
 *         and upserts tasks into the Dashboard with source = 'SUPERLIST'
 */
export async function GET(req: NextRequest) {
  try {
    const superlistTasks = await prisma.task.findMany({
      where: { source: 'SUPERLIST' },
      include: { domain: true, project: true },
      orderBy: [{ isTop3: 'desc' }, { dueDate: 'asc' }],
    });

    const projectsWithSuperlist = await prisma.project.findMany({
      where: { superlistListId: { not: null } },
      select: {
        id: true,
        title: true,
        superlistListId: true,
        superlistUrl: true,
        domain: { select: { id: true, name: true } },
      },
    });

    const domainsWithSuperlist = await prisma.domain.findMany({
      where: { superlistListId: { not: null } },
      select: {
        id: true,
        name: true,
        slug: true,
        superlistListId: true,
        superlistUrl: true,
        _count: { select: { tasks: true, projects: true } },
      },
      orderBy: { order: 'asc' },
    });

    const routinesWithSuperlist = await prisma.routine.findMany({
      where: { superlistId: { not: null }, active: true },
      select: {
        id: true,
        title: true,
        timeOfDay: true,
        frequency: true,
        daysOfWeek: true,
        dayOfMonth: true,
        superlistId: true,
        superlistListId: true,
        superlistUrl: true,
      },
      orderBy: [{ timeOfDay: 'asc' }, { order: 'asc' }],
    });

    const totalSynced = superlistTasks.length;
    const openCount = superlistTasks.filter((t) => t.status !== 'DONE').length;

    return NextResponse.json({
      configured: true,
      totalSynced,
      openCount,
      tasks: superlistTasks.map(withCalendarDueDate),
      linkedProjects: projectsWithSuperlist,
      linkedDomains: domainsWithSuperlist,
      linkedRoutines: routinesWithSuperlist,
      linkedRoutinesCount: routinesWithSuperlist.length,
    });
  } catch (error: any) {
    console.error('Error fetching Superlist sync status:', error);
    return NextResponse.json({ error: error.message || 'Failed to fetch status' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  // Validate API key if configured
  if (!validateApiKey(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const { action, tasks, task, listId, domainId, projectId } = body;

    // Action 1: Batch sync tasks from Superlist
    if (action === 'SYNC_BATCH' && Array.isArray(tasks)) {
      let created = 0;
      let updated = 0;

      for (const t of tasks) {
        if (!t.title) continue;

        const superlistId = t.id || t.uuid || t.superlistId;
        const taskListId = t.listId || t.superlistListId || listId || null;
        const taskUrl = resolveSuperlistUrl(t.url, taskListId, superlistId);
        const dueDate = t.dueDate ? parseFlexibleDate(t.dueDate) : null;
        const isDone = Boolean(t.isCompleted || t.completed || t.status === 'DONE');
        const taskDomainId = domainId || (await resolveDomainIdForList(taskListId));

        if (superlistId) {
          const existing = await prisma.task.findUnique({
            where: { superlistId },
          });

          if (existing) {
            await prisma.task.update({
              where: { superlistId },
              data: {
                title: t.title,
                notes: t.notes !== undefined ? t.notes : existing.notes,
                status: isDone ? 'DONE' : 'TODO',
                completedAt: isDone ? new Date() : null,
                dueDate: dueDate !== undefined ? dueDate : existing.dueDate,
                superlistUrl: taskUrl || existing.superlistUrl,
                superlistListId: taskListId || existing.superlistListId,
                domainId: taskDomainId || existing.domainId,
                projectId: projectId || existing.projectId,
              },
            });
            updated++;
          } else {
            await prisma.task.create({
              data: {
                title: t.title,
                notes: t.notes || null,
                status: isDone ? 'DONE' : 'TODO',
                priority: t.isTop3 ? 'TOP_3' : 'NORMAL',
                isTop3: Boolean(t.isTop3),
                dueDate,
                source: 'SUPERLIST',
                superlistId,
                superlistListId: taskListId,
                superlistUrl: taskUrl,
                domainId: taskDomainId || null,
                projectId: projectId || null,
              },
            });
            created++;
          }
        } else {
          await prisma.task.create({
            data: {
              title: t.title,
              notes: t.notes || null,
              status: isDone ? 'DONE' : 'TODO',
              priority: t.isTop3 ? 'TOP_3' : 'NORMAL',
              isTop3: Boolean(t.isTop3),
              dueDate,
              source: 'SUPERLIST',
              domainId: taskDomainId || null,
              projectId: projectId || null,
            },
          });
          created++;
        }
      }

      return NextResponse.json({
        success: true,
        message: `Synced ${tasks.length} tasks (${created} created, ${updated} updated)`,
        created,
        updated,
      });
    }

    // Action 2: Single task sync/capture
    if (action === 'SYNC_TASK' || task) {
      const item = task || body;
      const superlistId = item.id || item.uuid || item.superlistId;
      const taskListId = item.listId || item.superlistListId || listId || null;
      const taskUrl = resolveSuperlistUrl(item.url, taskListId, superlistId);
      const dueDate = item.dueDate ? parseFlexibleDate(item.dueDate) : null;
      const isDone = Boolean(item.isCompleted || item.completed || item.status === 'DONE');
      const taskDomainId = domainId || (await resolveDomainIdForList(taskListId));

      const saved = await prisma.task.upsert({
        where: { superlistId: superlistId || 'none' },
        create: {
          title: item.title,
          notes: item.notes || null,
          status: isDone ? 'DONE' : 'TODO',
          priority: item.isTop3 ? 'TOP_3' : 'NORMAL',
          isTop3: Boolean(item.isTop3),
          dueDate,
          source: 'SUPERLIST',
          superlistId: superlistId || null,
          superlistListId: taskListId,
          superlistUrl: taskUrl,
          domainId: taskDomainId || null,
          projectId: projectId || null,
        },
        update: {
          title: item.title,
          notes: item.notes !== undefined ? item.notes : undefined,
          status: isDone ? 'DONE' : 'TODO',
          dueDate: dueDate !== undefined ? dueDate : undefined,
          superlistUrl: taskUrl,
          superlistListId: taskListId || undefined,
          ...(taskDomainId ? { domainId: taskDomainId } : {}),
        },
      });

      return NextResponse.json({ success: true, task: saved });
    }

    // Action 3: Pull-on-demand sync from Superlist (OAuth token in settings,
    // or static SUPERLIST_MCP_TOKEN as a fallback)
    if (action === 'SYNC_PULL') {
      const resolved = await resolveSuperlistAccessToken();
      if (!resolved.ok) {
        return NextResponse.json(
          { error: resolved.message, code: 'NOT_CONNECTED' },
          { status: 400 }
        );
      }

      let pullResult;
      try {
        pullResult = await pullSuperlistTasks(resolved.token);
      } catch (err: any) {
        // Access token may have just expired — try a refresh and retry once.
        if (err?.status === 401) {
          const refreshed = await tryRefreshStoredToken();
          if (refreshed) {
            pullResult = await pullSuperlistTasks(refreshed);
          } else {
            return NextResponse.json(
              { error: 'Superlist access token expired and could not be refreshed. Reconnect in Settings → Superlist Integration.', code: 'REAUTH_REQUIRED' },
              { status: 401 }
            );
          }
        } else {
          console.error('Superlist sync failed:', err);
          return NextResponse.json({ error: err?.message || 'Superlist sync failed' }, { status: 502 });
        }
      }

      const { tasks, lists, inboxTasks, timezone } = pullResult;

      // Map each Superlist list to a Life OS Domain (find linked -> match by
      // name -> create). Tasks then inherit the domain of their list.
      const domainIdByListId: Record<string, string> = {};
      let domainsCreated = 0;
      let domainsLinked = 0;
      for (const list of lists) {
        const outcome = await findOrCreateDomainForList(list);
        domainIdByListId[list.id] = outcome.domainId;
        if (outcome.created) domainsCreated++;
        if (outcome.linked) domainsLinked++;
      }

      const allDomains = await prisma.domain.findMany({
        select: { id: true, name: true },
      });

      let created = 0;
      let updated = 0;
      let skipped = 0;
      let routinesCreated = 0;
      let routinesUpdated = 0;
      let routinesDeactivated = 0;
      let tasksRemoved = 0;

      // Superlist inbox tasks have no list, so they have no domain to inherit.
      // New inbox tasks get AI processing: due dates are set directly (and
      // pushed back to Superlist), while Domain/List is auto-assigned ONLY when
      // confidence is high; otherwise the task stays in Needs Review.
      const MAX_INBOX_AI_PER_SYNC = 10;
      let inboxAiProcessed = 0;
      let inboxAutoFiled = 0;
      let inboxItemsCreated = 0;
      let inboxItemsUpdated = 0;
      const seenSuperlistIds = new Set<string>();

      for (const item of inboxTasks) {
        if (!item.title || !item.id) continue;

        if (item.isCompleted) {
          const existingCompleted = await prisma.task.findUnique({
            where: { superlistId: item.id },
          });
          if (existingCompleted && existingCompleted.status !== 'DONE') {
            await prisma.task.update({
              where: { id: existingCompleted.id },
              data: {
                status: 'DONE',
                completedAt: item.completedAt ? new Date(item.completedAt) : new Date(),
              },
            });
          }
          continue;
        }

        const existingInbox = await prisma.inboxItem.findUnique({
          where: { superlistId: item.id },
        });
        const existingTask = await prisma.task.findUnique({
          where: { superlistId: item.id },
        });

        if (existingInbox) {
          seenSuperlistIds.add(item.id);
          if (existingInbox.status === 'NEEDS_REVIEW') {
            let prevMeta: Record<string, unknown> = {};
            if (existingInbox.metadata) {
              try {
                const parsedMeta = JSON.parse(existingInbox.metadata);
                if (parsedMeta && typeof parsedMeta === 'object' && !Array.isArray(parsedMeta)) {
                  prevMeta = parsedMeta as Record<string, unknown>;
                }
              } catch {
                prevMeta = {};
              }
            }
            const mergedMeta = JSON.stringify({
              ...prevMeta,
              superlistId: item.id,
              listId: null,
              url: item.url,
              // Calendar day, so the date reads the same in every browser.
              dueDate: serializeDueDate(item.dueDate),
              priority: item.priority,
            });
            await prisma.inboxItem.update({
              where: { id: existingInbox.id },
              data: {
                title: item.title,
                rawContent: existingInbox.rawContent || item.title,
                metadata: mergedMeta,
              },
            });
            if (existingTask && existingTask.status !== 'DONE') {
              await prisma.task.update({
                where: { id: existingTask.id },
                data: {
                  title: item.title,
                  dueDate: item.dueDate ? parseFlexibleDate(item.dueDate) : null,
                  priority: item.priority as any,
                },
              });
            }
            inboxItemsUpdated++;
          }
          continue;
        }

        if (existingTask) {
          seenSuperlistIds.add(item.id);
          await queueTaskForDomainReview({
            taskId: existingTask.id,
            title: existingTask.title,
            notes: existingTask.notes,
            source: 'SUPERLIST',
            dueDate: serializeDueDate(existingTask.dueDate),
            dueTime: existingTask.dueTime,
            priority: existingTask.priority,
            superlistId: item.id,
            superlistListId: null,
            superlistUrl: item.url,
          });
          inboxItemsCreated++;
          continue;
        }

        // Brand-new Superlist Inbox task: run AI processing (capped per sync).
        let parsed: ParsedCapture | null = null;
        if (inboxAiProcessed < MAX_INBOX_AI_PER_SYNC) {
          inboxAiProcessed++;
          try {
            parsed = await parseCaptureInput(item.title, {
              domains: allDomains.map((d) => d.name),
              tz: timezone,
            });
          } catch (e) {
            console.warn('[superlist-sync] Inbox AI parse fallback:', (e as Error).message);
          }
        }

        const existingDueIso = serializeDueDate(item.dueDate);
        const aiDueIso = parsed?.due_date || null;
        const effectiveDueIso = existingDueIso || aiDueIso || null;
        const effectiveDueTime = parsed?.due_time || null;
        const domainRes = resolveConfidentDomain(parsed, allDomains);
        const confidentDomain = domainRes.domain;

        const cleanedTitle = parsed?.title?.trim() || item.title;
        const shouldUpdateTitle = Boolean(
          parsed && cleanedTitle && cleanedTitle !== item.title && (aiDueIso || confidentDomain)
        );
        const effectiveTitle = shouldUpdateTitle ? cleanedTitle : item.title;
        const effectivePriority =
          parsed?.priority && parsed.priority !== 'NORMAL' ? parsed.priority : item.priority;
        const isTop3 = parsed?.priority === 'TOP_3' || Boolean(item.isTop3);
        const effectiveDueDate = effectiveDueIso ? parseFlexibleDate(effectiveDueIso) : null;

        // Write extracted due date (and cleaned title) straight back to Superlist.
        const superlistUpdateArgs: { task_uuid: string; due_date?: string | null; title?: string } = {
          task_uuid: item.id,
        };
        if (!existingDueIso && aiDueIso) {
          superlistUpdateArgs.due_date = formatSuperlistDueDate(aiDueIso, effectiveDueTime);
        }
        if (shouldUpdateTitle) {
          superlistUpdateArgs.title = effectiveTitle;
        }
        if (Object.keys(superlistUpdateArgs).length > 1) {
          const updatedRemote = await pushSuperlistUpdate(item.id, superlistUpdateArgs);
          if (!updatedRemote.ok) {
            console.warn(
              `[superlist-sync] Could not push AI update for inbox task ${item.id}: ${updatedRemote.error}`
            );
          }
        }

        // High-confidence Domain/List: move in Superlist and file directly without review.
        if (confidentDomain) {
          const ensured = await ensureSuperlistListForDomain(confidentDomain.id);
          if (ensured.ok && ensured.listId) {
            const moved = await pushSuperlistTaskMove(item.id, ensured.listId);
            if (moved.ok) {
              await prisma.task.create({
                data: {
                  title: effectiveTitle,
                  notes: null,
                  status: 'TODO',
                  priority: effectivePriority as any,
                  isTop3,
                  dueDate: effectiveDueDate,
                  dueTime: effectiveDueTime,
                  reminderAt: effectiveDueTime || null,
                  domainId: confidentDomain.id,
                  superlistId: item.id,
                  superlistListId: ensured.listId,
                  superlistUrl: buildSuperlistTaskUrl(ensured.listId, item.id),
                  source: 'SUPERLIST',
                },
              });
              created++;
              inboxAutoFiled++;
              continue;
            }
            console.warn(
              `[superlist-sync] Could not move inbox task ${item.id} to domain ${confidentDomain.name}: ${moved.error}`
            );
          }
        }

        // Not high-confidence (or move failed): create the task with its due date
        // directly AND leave it in Needs Review to assign its Domain/List.
        seenSuperlistIds.add(item.id);
        const task = await prisma.task.create({
          data: {
            title: effectiveTitle,
            notes: null,
            status: 'TODO',
            priority: effectivePriority as any,
            isTop3,
            dueDate: effectiveDueDate,
            dueTime: effectiveDueTime,
            reminderAt: effectiveDueTime || null,
            domainId: null,
            superlistId: item.id,
            superlistListId: null,
            superlistUrl: item.url,
            source: 'SUPERLIST',
          },
        });
        await queueTaskForDomainReview({
          taskId: task.id,
          title: effectiveTitle,
          notes: null,
          source: 'SUPERLIST',
          dueDate: effectiveDueIso,
          dueTime: effectiveDueTime,
          priority: effectivePriority,
          superlistId: item.id,
          superlistListId: null,
          superlistUrl: item.url,
          suggestedDomain: domainRes.suggestedDomain,
          domainConfidence: parsed?.domain_confidence ?? 0,
        });
        inboxItemsCreated++;
      }

      // Superlist-linked inbox items that left the Superlist inbox (moved to a
      // list or completed there) are archived, so Needs Review only shows what
      // is actually waiting.
      const staleInboxItems = await prisma.inboxItem.findMany({
        where: {
          status: 'NEEDS_REVIEW',
          superlistId: { not: null },
        },
      });
      let inboxItemsArchived = 0;
      for (const stale of staleInboxItems) {
        if (stale.superlistId && seenSuperlistIds.has(stale.superlistId)) continue;
        await prisma.inboxItem.update({
          where: { id: stale.id },
          data: { status: 'ARCHIVED' },
        });
        inboxItemsArchived++;
      }

      for (const item of tasks) {
        if (!item.title || !item.id) continue;

        // Inbox tasks are handled above (they wait for review in the Inbox).
        if (!item.listId) continue;

        const listDomainId = item.listId ? domainIdByListId[item.listId] ?? null : null;

        // Recurring Superlist tasks ("recurring due date") are represented as
        // Life OS Routines rather than Tasks, so they live in the Routines view
        // instead of the task lists. Any Task row previously synced for the
        // same Superlist task is removed.
        if (item.repetition) {
          const schedule = mapRepetitionToRoutineSchedule(item.repetition, item.dueDate);
          const existingRoutine = await prisma.routine.findUnique({
            where: { superlistId: item.id },
          });

          if (existingRoutine) {
            await prisma.routine.update({
              where: { superlistId: item.id },
              data: {
                title: item.title,
                active: true,
                superlistListId: item.listId,
                superlistUrl: item.url,
                ...(schedule
                  ? {
                      frequency: schedule.frequency,
                      daysOfWeek: schedule.daysOfWeek,
                      dayOfMonth: schedule.dayOfMonth,
                    }
                  : {}),
              },
            });
            routinesUpdated++;
          } else {
            const timeOfDay = routineTimeOfDayFromDue(item.dueDate, timezone);
            const maxOrder = await prisma.routine.findFirst({
              where: { timeOfDay },
              orderBy: { order: 'desc' },
              select: { order: true },
            });
            await prisma.routine.create({
              data: {
                title: item.title,
                timeOfDay,
                frequency: schedule?.frequency ?? 'DAILY',
                daysOfWeek: schedule?.daysOfWeek ?? null,
                dayOfMonth: schedule?.dayOfMonth ?? null,
                icon: '✨',
                order: (maxOrder?.order ?? 0) + 1,
                active: true,
                superlistId: item.id,
                superlistListId: item.listId,
                superlistUrl: item.url,
              },
            });
            routinesCreated++;
          }

          const removed = await prisma.task.deleteMany({ where: { superlistId: item.id } });
          tasksRemoved += removed.count;
          continue;
        }

        const existing = await prisma.task.findUnique({
          where: { superlistId: item.id },
        });

        if (existing) {
          // Assign the list's domain unless the user manually set a different
          // one and the task has not moved lists.
          const listChanged = existing.superlistListId !== item.listId;
          const nextDomainId =
            listDomainId && (listChanged || !existing.domainId) ? listDomainId : undefined;

          await prisma.task.update({
            where: { superlistId: item.id },
            data: {
              title: item.title,
              status: item.isCompleted ? 'DONE' : 'TODO',
              completedAt: item.isCompleted
                ? item.completedAt
                  ? new Date(item.completedAt)
                  : new Date()
                : null,
              dueDate: item.dueDate ? parseFlexibleDate(item.dueDate) : null,
              superlistListId: item.listId,
              superlistUrl: item.url,
              source: 'SUPERLIST',
              priority: item.priority as any,
              ...(nextDomainId ? { domainId: nextDomainId } : {}),
            },
          });
          updated++;
        } else {
          // Don't flood the dashboard with historical completed tasks.
          if (item.isCompleted) {
            skipped++;
            continue;
          }
          await prisma.task.create({
            data: {
              title: item.title,
              notes: null,
              status: 'TODO',
              priority: item.priority as any,
              isTop3: Boolean(item.isTop3),
              dueDate: item.dueDate ? parseFlexibleDate(item.dueDate) : null,
              source: 'SUPERLIST',
              superlistId: item.id,
              superlistListId: item.listId,
              superlistUrl: item.url,
              domainId: listDomainId,
            },
          });
          created++;
        }

        // If a routine was previously created for this task and it no longer
        // repeats in Superlist, deactivate it (keeping its logs/streak history)
        // so the task takes over again.
        const staleRoutine = await prisma.routine.findUnique({
          where: { superlistId: item.id },
          select: { id: true, active: true },
        });
        if (staleRoutine?.active) {
          await prisma.routine.update({
            where: { id: staleRoutine.id },
            data: { active: false },
          });
          routinesDeactivated++;
        }
      }

      const domainsUnchanged = lists.length - domainsCreated - domainsLinked;
      return NextResponse.json({
        success: true,
        message: `Synced ${tasks.length} tasks from ${lists.length} lists (${created} created, ${updated} updated, ${skipped} completed skipped). Routines: ${routinesCreated} created, ${routinesUpdated} updated, ${routinesDeactivated} deactivated (${tasksRemoved} tasks moved). Domains: ${domainsCreated} created, ${domainsLinked} linked, ${domainsUnchanged} unchanged. Inbox: ${inboxItemsCreated} new for review, ${inboxItemsUpdated} refreshed, ${inboxItemsArchived} archived.`,
        lists: lists.length,
        total: tasks.length,
        created,
        updated,
        skipped,
        inbox: {
          superlistInbox: inboxTasks.length,
          created: inboxItemsCreated,
          updated: inboxItemsUpdated,
          archived: inboxItemsArchived,
          autoFiled: inboxAutoFiled,
        },
        routines: {
          created: routinesCreated,
          updated: routinesUpdated,
          deactivated: routinesDeactivated,
        },
        tasksRemoved,
        domains: {
          total: lists.length,
          created: domainsCreated,
          linked: domainsLinked,
        },
      });
    }

    return NextResponse.json({ error: 'Invalid action or payload' }, { status: 400 });
  } catch (error: any) {
    console.error('Error in Superlist API route:', error);
    return NextResponse.json({ error: error.message || 'Operation failed' }, { status: 500 });
  }
}
