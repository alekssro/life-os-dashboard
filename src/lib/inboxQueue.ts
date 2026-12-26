import { prisma } from '@/lib/prisma';

export interface QueueTaskForReviewParams {
  taskId: string;
  title: string;
  notes?: string | null;
  source: string;
  dueDate?: string | null; // YYYY-MM-DD
  dueTime?: string | null; // HH:MM
  priority?: string | null;
  superlistId?: string | null;
  superlistListId?: string | null;
  superlistUrl?: string | null;
  suggestedDomain?: string | null;
  domainConfidence?: number | null;
  extraMeta?: Record<string, unknown>;
}

/**
 * Queues (or refreshes) an already-created task in Needs Review so the user
 * can assign its Domain / Superlist list without duplicating the task.
 */
export async function queueTaskForDomainReview(params: QueueTaskForReviewParams) {
  const metadata = JSON.stringify({
    taskId: params.taskId,
    superlistId: params.superlistId ?? null,
    listId: params.superlistListId ?? null,
    url: params.superlistUrl ?? null,
    dueDate: params.dueDate ?? null,
    dueTime: params.dueTime ?? null,
    startTime: params.dueTime ?? null,
    priority: params.priority ?? 'NORMAL',
    domainConfidence: params.domainConfidence ?? null,
    ...(params.extraMeta || {}),
  });

  const rawContent = params.notes || '';
  const suggestedDomain = params.suggestedDomain || null;

  if (params.superlistId) {
    return prisma.inboxItem.upsert({
      where: { superlistId: params.superlistId },
      create: {
        title: params.title,
        rawContent,
        source: params.source,
        status: 'NEEDS_REVIEW',
        suggestedType: 'TASK',
        suggestedDomain,
        superlistId: params.superlistId,
        metadata,
      },
      update: {
        title: params.title,
        rawContent,
        status: 'NEEDS_REVIEW',
        suggestedDomain,
        metadata,
      },
    });
  }

  return prisma.inboxItem.upsert({
    where: { externalId: `task-review:${params.taskId}` },
    create: {
      title: params.title,
      rawContent,
      source: params.source,
      status: 'NEEDS_REVIEW',
      suggestedType: 'TASK',
      suggestedDomain,
      externalId: `task-review:${params.taskId}`,
      metadata,
    },
    update: {
      title: params.title,
      rawContent,
      status: 'NEEDS_REVIEW',
      suggestedDomain,
      metadata,
    },
  });
}
