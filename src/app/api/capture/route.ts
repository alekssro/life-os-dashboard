export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { parseCaptureInput, resolveConfidentDomain } from '@/lib/ai/parser';
import { formatDateDDMMYYYY, parseFlexibleDate, serializeDueDate, withCalendarDueDate } from '@/lib/date';
import { validateApiKey, checkRateLimit } from '@/lib/auth';
import { mirrorNewTaskToSuperlist } from '@/lib/superlistTaskCreation';
import { mirrorNewEventToGoogleCalendar } from '@/lib/googleCalendarWrite';
import { NoteTarget, sendNoteToBridge } from '@/lib/notesBridge';
import { queueTaskForDomainReview } from '@/lib/inboxQueue';

function parseTagList(raw: unknown): string[] | undefined {
  if (Array.isArray(raw)) {
    const cleaned = raw
      .map((t) => String(t).trim().replace(/^#+/, '').toLowerCase())
      .filter(Boolean);
    return cleaned.length > 0 ? Array.from(new Set(cleaned)).slice(0, 8) : undefined;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const cleaned = raw
      .split(',')
      .map((t) => t.trim().replace(/^#+/, '').toLowerCase())
      .filter(Boolean);
    return cleaned.length > 0 ? Array.from(new Set(cleaned)).slice(0, 8) : undefined;
  }
  return undefined;
}

async function routeNoteCapture(params: {
  title: string;
  content: string;
  tags?: string[];
  target: NoteTarget;
  url?: string | null;
  source: string;
  domainHint?: string;
  extraMeta?: Record<string, unknown>;
}) {
  const bridge = await sendNoteToBridge({
    title: params.title,
    content: params.content,
    tags: params.tags,
    target: params.target,
    url: params.url || null,
    source: params.source,
  });

  if (bridge.ok) {
    await prisma.systemNotification.create({
      data: {
        title: 'Saved to Obsidian',
        message: params.title,
        type: 'INFO',
      },
    });

    return {
      success: true,
      type: 'NOTE',
      routedTo: 'NOTE' as const,
      summary: bridge.path ? `Saved to Obsidian (${bridge.path})` : 'Saved to Obsidian',
      path: bridge.path,
      item: { title: params.title, path: bridge.path },
    };
  }

  const inboxItem = await prisma.inboxItem.create({
    data: {
      title: params.title,
      rawContent: params.content,
      source: params.source,
      status: 'NEEDS_REVIEW',
      suggestedDomain: params.domainHint || null,
      suggestedType: 'NOTE',
      metadata: JSON.stringify({
        kind: 'note',
        noteTarget: params.target,
        tags: params.tags,
        url: params.url || null,
        bridgePending: true,
        bridgeError: bridge.error,
        ...(params.extraMeta || {}),
      }),
    },
  });

  await prisma.systemNotification.create({
    data: {
      title: 'Note queued in Needs Review',
      message: params.title,
      type: 'INFO',
    },
  });

  return {
    success: true,
    type: 'INBOX_TRIAGE',
    routedTo: 'INBOX_TRIAGE' as const,
    queuedForNotesBridge: true,
    summary: bridge.unconfigured
      ? 'Queued in Needs Review (notes-bridge not configured yet)'
      : 'Queued in Needs Review (notes-bridge unreachable)',
    item: inboxItem,
  };
}

export async function POST(req: NextRequest) {
  // Rate limiting & security
  const ip = req.headers.get('x-forwarded-for') || '127.0.0.1';
  if (!checkRateLimit(ip)) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
  }

  if (!validateApiKey(req)) {
    return NextResponse.json({ error: 'Unauthorized: Invalid or missing API key' }, { status: 401 });
  }

  try {
    let textToProcess = '';
    let targetType: string | undefined = undefined;
    let extraDetails: Record<string, any> = {};
    const contentType = req.headers.get('content-type') || '';

    if (contentType.includes('application/json')) {
      const body = await req.json();
      textToProcess = body.text || '';
      targetType = body.targetType;
      extraDetails = body.details || body;
    } else if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const rawText = formData.get('text');
      targetType = (formData.get('targetType') as string) || undefined;
      const audioFile = formData.get('audio') as Blob | null;

      if (rawText && typeof rawText === 'string') {
        textToProcess = rawText;
      } else if (audioFile && process.env.OPENAI_API_KEY) {
        const whisperFormData = new FormData();
        whisperFormData.append('file', audioFile, 'memo.webm');
        whisperFormData.append('model', 'whisper-1');

        const whisperRes = await fetch('https://api.openai.com/v1/audio/transcriptions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
          },
          body: whisperFormData,
        });

        if (whisperRes.ok) {
          const whisperData = await whisperRes.json();
          textToProcess = whisperData.text || '';
        } else {
          return NextResponse.json({ error: 'Audio transcription failed' }, { status: 500 });
        }
      }
    }

    if (!textToProcess.trim()) {
      return NextResponse.json({ error: 'No text or content provided' }, { status: 400 });
    }

    const captureSource =
      typeof extraDetails.source === 'string' && extraDetails.source.trim()
        ? extraDetails.source.trim()
        : 'QUICK_CAPTURE';

    // =========================================================================
    // 1. EXPLICIT TYPE ROUTING (100% Deterministic, Zero AI required)
    // =========================================================================
    if (targetType && targetType !== 'AUTO') {
      const cleanText = textToProcess.trim();

      // A. NOTE (forwards to notes-bridge, falls back to Needs Review)
      if (targetType === 'NOTE') {
        const title =
          (typeof extraDetails.title === 'string' && extraDetails.title.trim()) ||
          cleanText.split('\n')[0].slice(0, 80);
        const noteTarget: NoteTarget =
          extraDetails.noteTarget === 'inbox' ? 'inbox' : 'daily';
        const result = await routeNoteCapture({
          title,
          content: cleanText,
          tags: parseTagList(extraDetails.tags),
          target: noteTarget,
          url: typeof extraDetails.url === 'string' ? extraDetails.url : null,
          source: captureSource,
        });
        return NextResponse.json(result);
      }

      // B. ROUTINE
      if (targetType === 'ROUTINE') {
        const timeOfDay = extraDetails.timeOfDay || 'MORNING';
        const maxOrder = await prisma.routine.findFirst({
          where: { timeOfDay },
          orderBy: { order: 'desc' },
          select: { order: true },
        });

        const routine = await prisma.routine.create({
          data: {
            title: cleanText,
            timeOfDay,
            icon: extraDetails.icon || '✨',
            frequency: extraDetails.frequency || 'DAILY',
            daysOfWeek: extraDetails.daysOfWeek || null,
            dayOfMonth: extraDetails.dayOfMonth ? parseInt(extraDetails.dayOfMonth) : null,
            order: (maxOrder?.order ?? 0) + 1,
          },
        });

        await prisma.systemNotification.create({
          data: {
            title: 'Routine created',
            message: `${routine.icon} ${routine.title} (${timeOfDay})`,
            type: 'INFO',
          },
        });

        return NextResponse.json({
          success: true,
          type: 'ROUTINE',
          routedTo: 'ROUTINE',
          summary: `Habit created (${timeOfDay.toLowerCase()})`,
          item: routine,
        });
      }

      // C. PROJECT (API compatibility)
      if (targetType === 'PROJECT') {
        const project = await prisma.project.create({
          data: {
            title: cleanText,
            slug: cleanText.toLowerCase().replace(/\s+/g, '-'),
            type: extraDetails.type || 'MILESTONE',
            domainId: extraDetails.domainId || null,
            monthlyBudgetHours: extraDetails.monthlyBudgetHours
              ? parseFloat(extraDetails.monthlyBudgetHours)
              : null,
          },
          include: { domain: true },
        });

        await prisma.systemNotification.create({
          data: {
            title: 'Project created',
            message: project.title,
            type: 'INFO',
          },
        });

        return NextResponse.json({
          success: true,
          type: 'PROJECT',
          routedTo: 'PROJECT',
          summary: 'Project created',
          item: project,
        });
      }

      // D. PERSON (API compatibility)
      if (targetType === 'PERSON') {
        const contact = await prisma.crmContact.create({
          data: {
            name: cleanText,
            company: extraDetails.company || null,
            familyDetails: extraDetails.familyDetails || null,
            domainId: extraDetails.domainId || null,
          },
          include: { domain: true },
        });

        await prisma.systemNotification.create({
          data: {
            title: 'Contact created',
            message: contact.name,
            type: 'INFO',
          },
        });

        return NextResponse.json({
          success: true,
          type: 'PERSON',
          routedTo: 'PERSON',
          summary: 'Contact created',
          item: contact,
        });
      }

      // E. QUOTE / LIBRARY ITEM (API compatibility)
      if (targetType === 'QUOTE' || targetType === 'LIBRARY') {
        const quote = await prisma.libraryItem.create({
          data: {
            title: extraDetails.title || cleanText.slice(0, 50),
            body: cleanText,
            author: extraDetails.author || null,
            type: 'QUOTE',
            tags: extraDetails.tags || null,
          },
        });

        await prisma.systemNotification.create({
          data: {
            title: 'Saved to Library',
            message: quote.title,
            type: 'INFO',
          },
        });

        return NextResponse.json({
          success: true,
          type: 'LIBRARY',
          routedTo: 'LIBRARY',
          summary: 'Saved to Library',
          item: quote,
        });
      }

      // F. DOMAIN
      if (targetType === 'DOMAIN') {
        const domain = await prisma.domain.create({
          data: {
            name: cleanText,
            slug: cleanText.toLowerCase().replace(/\s+/g, '-'),
            description: extraDetails.description || null,
            color: extraDetails.color || '#B84A39',
          },
        });

        await prisma.systemNotification.create({
          data: {
            title: 'Domain created',
            message: domain.name,
            type: 'INFO',
          },
        });

        return NextResponse.json({
          success: true,
          type: 'DOMAIN',
          routedTo: 'DOMAIN',
          summary: `Domain created (${domain.name})`,
          item: domain,
        });
      }

      // G. EVENT (calendar entry)
      if (targetType === 'EVENT') {
        const eventDate = extraDetails.eventDate
          ? parseFlexibleDate(extraDetails.eventDate)
          : new Date();
        if (extraDetails.eventDate && !eventDate) {
          return NextResponse.json({ error: 'Invalid date. Use dd/mm/yyyy.' }, { status: 400 });
        }

        const event = await prisma.scheduleEvent.create({
          data: {
            title: cleanText,
            notes: extraDetails.notes || null,
            date: eventDate ?? new Date(),
            startTime: extraDetails.startTime || null,
            endTime: extraDetails.endTime || null,
            location: extraDetails.location || null,
            domainId: extraDetails.domainId || null,
            source: 'MANUAL',
          },
        });

        await prisma.systemNotification.create({
          data: {
            title: 'Event scheduled',
            message: `${event.title}${event.startTime ? ` (${event.startTime})` : ''}`,
            type: 'INFO',
          },
        });

        const gcalSync = await mirrorNewEventToGoogleCalendar({
          eventId: event.id,
          title: event.title,
          date: event.date,
          startTime: event.startTime,
          endTime: event.endTime,
          location: event.location,
          notes: event.notes,
          externalId: event.externalId,
          source: event.source,
        }).catch((e) => {
          console.error('Google Calendar mirror error:', e);
          return { mirrored: false };
        });

        return NextResponse.json({
          success: true,
          type: 'EVENT',
          routedTo: 'EVENT',
          syncedToGoogleCalendar: gcalSync.mirrored,
          summary: gcalSync.mirrored
            ? 'Event synced to Google Calendar'
            : event.startTime
              ? `Event · ${event.startTime}`
              : 'Event scheduled',
          item: event,
        });
      }

      // H. TASK (Direct without AI)
      if (targetType === 'TASK') {
        const dueDate = parseFlexibleDate(extraDetails.dueDate);
        if (extraDetails.dueDate && !dueDate) {
          return NextResponse.json({ error: 'Invalid due date. Use dd/mm/yyyy.' }, { status: 400 });
        }

        const task = await prisma.task.create({
          data: {
            title: cleanText,
            notes: extraDetails.notes || null,
            status: 'TODO',
            priority: extraDetails.priority || 'NORMAL',
            dueDate,
            dueTime: extraDetails.dueTime || null,
            isTop3: Boolean(extraDetails.isTop3),
            domainId: extraDetails.domainId || null,
            projectId: extraDetails.projectId || null,
            source: captureSource,
          },
          include: { domain: true },
        });

        await prisma.systemNotification.create({
          data: {
            title: 'Task created',
            message: task.title,
            type: 'TASK_CREATED',
          },
        });

        await mirrorNewTaskToSuperlist({
          taskId: task.id,
          title: task.title,
          notes: task.notes,
          dueDate: task.dueDate,
          priority: task.priority,
          domainId: task.domainId,
          superlistId: task.superlistId,
          source: task.source,
        }).catch((e) => console.error('Superlist mirror error:', e));

        return NextResponse.json({
          success: true,
          type: 'TASK',
          routedTo: 'TASK',
          summary: task.domain ? `Task · ${task.domain.name}` : 'Task created',
          item: task,
        });
      }
    }

    // =========================================================================
    // 2. AUTO NATURAL LANGUAGE INGESTION (Local Ollama + Bilingual Fallback)
    // =========================================================================
    const allDomains = await prisma.domain.findMany({
      select: { id: true, name: true },
    });

    const parsed = await parseCaptureInput(textToProcess, {
      domains: allDomains.map((d) => d.name),
    });

    const domainRes = resolveConfidentDomain(parsed, allDomains);
    const domainId = domainRes.domain?.id ?? null;

    // Ambiguous / low-confidence captures go to Needs Review
    if (parsed.requires_triage || parsed.action === 'INBOX_TRIAGE') {
      const suggestedType =
        parsed.action === 'CREATE_EVENT'
          ? 'EVENT'
          : parsed.action === 'CREATE_NOTE'
            ? 'NOTE'
            : 'TASK';

      const inboxItem = await prisma.inboxItem.create({
        data: {
          title: parsed.title,
          rawContent: textToProcess,
          source: captureSource,
          status: 'NEEDS_REVIEW',
          suggestedDomain: domainRes.suggestedDomain,
          suggestedType,
          metadata: JSON.stringify({
            dueDate: parsed.due_date || null,
            date: parsed.due_date || null,
            startTime: parsed.due_time || null,
            endTime: parsed.end_time || null,
            location: parsed.location || null,
            tags: parsed.tags || null,
            noteTarget: parsed.note_target || null,
            url: typeof extraDetails.url === 'string' ? extraDetails.url : null,
            confidence: parsed.confidence,
            domainConfidence: parsed.domain_confidence,
            provider: parsed.provider_used,
          }),
        },
      });

      await prisma.systemNotification.create({
        data: {
          title: 'Added to Needs Review',
          message: parsed.title,
          type: 'INFO',
        },
      });

      return NextResponse.json({
        success: true,
        type: 'INBOX_TRIAGE',
        routedTo: 'INBOX_TRIAGE',
        summary: 'Added to Needs Review',
        item: inboxItem,
        parsed,
      });
    }

    // Clear Note -> notes-bridge (with Needs Review fallback)
    if (parsed.action === 'CREATE_NOTE') {
      const noteResult = await routeNoteCapture({
        title: parsed.title,
        content: parsed.notes || textToProcess.trim(),
        tags: parsed.tags,
        target: parsed.note_target || 'daily',
        url: typeof extraDetails.url === 'string' ? extraDetails.url : null,
        source: captureSource,
        domainHint: domainRes.suggestedDomain ?? undefined,
        extraMeta: {
          confidence: parsed.confidence,
          provider: parsed.provider_used,
        },
      });
      return NextResponse.json({ ...noteResult, parsed });
    }

    // Clear Event -> ScheduleEvent
    if (parsed.action === 'CREATE_EVENT') {
      const eventDate = parseFlexibleDate(parsed.due_date) ?? new Date();
      const event = await prisma.scheduleEvent.create({
        data: {
          title: parsed.title,
          startTime: parsed.due_time || null,
          endTime: parsed.end_time || null,
          location: parsed.location || null,
          date: eventDate,
          notes: parsed.notes || null,
          domainId,
          source: 'MANUAL',
        },
      });

      await prisma.systemNotification.create({
        data: {
          title: 'Event Scheduled',
          message: `${parsed.title} (${parsed.due_time || 'All Day'})`,
          type: 'INFO',
        },
      });

      const gcalSync = await mirrorNewEventToGoogleCalendar({
        eventId: event.id,
        title: event.title,
        date: event.date,
        startTime: event.startTime,
        endTime: event.endTime,
        location: event.location,
        notes: event.notes,
        externalId: event.externalId,
        source: event.source,
      }).catch((e) => {
        console.error('Google Calendar mirror error:', e);
        return { mirrored: false };
      });

      return NextResponse.json({
        success: true,
        type: 'EVENT',
        routedTo: 'EVENT',
        syncedToGoogleCalendar: gcalSync.mirrored,
        summary: gcalSync.mirrored
          ? 'Event synced to Google Calendar'
          : parsed.due_time
            ? `Event · ${parsed.due_time}`
            : 'Event scheduled',
        item: event,
        parsed,
      });
    }

    // Default: CREATE_TASK -> Task + Superlist mirror
    const dueDate = parseFlexibleDate(parsed.due_date);
    const isTop3 = parsed.priority === 'TOP_3';

    const task = await prisma.task.create({
      data: {
        title: parsed.title,
        notes: parsed.notes || null,
        status: 'TODO',
        priority: parsed.priority || 'NORMAL',
        dueDate,
        dueTime: parsed.due_time || null,
        reminderAt: parsed.due_time || null,
        isTop3,
        isRecurring: Boolean(parsed.recurrence),
        recurrenceRule: parsed.recurrence || null,
        domainId,
        source: captureSource,
      },
      include: {
        domain: true,
      },
    });

    await prisma.systemNotification.create({
      data: {
        title: 'Task created',
        message: task.title,
        type: 'TASK_CREATED',
      },
    });

    const mirrored = await mirrorNewTaskToSuperlist({
      taskId: task.id,
      title: task.title,
      notes: task.notes,
      dueDate: task.dueDate,
      dueTime: task.dueTime,
      priority: task.priority,
      domainId: task.domainId,
      superlistId: task.superlistId,
      source: task.source,
    }).catch((e) => {
      console.error('Superlist mirror error:', e);
      return null;
    });

    // When domain confidence wasn't high enough to auto-assign, keep the task
    // (with its due date already set) in Needs Review so the user picks the Domain/List.
    const needsDomainReview = !domainId;
    if (needsDomainReview) {
      await queueTaskForDomainReview({
        taskId: task.id,
        title: task.title,
        notes: task.notes,
        source: captureSource,
        dueDate: serializeDueDate(task.dueDate),
        dueTime: task.dueTime,
        priority: task.priority,
        superlistId: mirrored?.superlistId ?? task.superlistId,
        superlistListId: mirrored?.superlistListId ?? task.superlistListId,
        superlistUrl: mirrored?.superlistUrl ?? task.superlistUrl,
        suggestedDomain: domainRes.suggestedDomain,
        domainConfidence: parsed.domain_confidence,
      });
    }

    const dueLabel = task.dueDate ? ` · Due ${formatDateDDMMYYYY(task.dueDate)}` : '';
    const summary = task.domain
      ? `Task · ${task.domain.name}${dueLabel}`
      : task.dueDate
        ? `Task${dueLabel} · Needs Review`
        : 'Task created · Needs Review';

    return NextResponse.json({
      success: true,
      type: 'TASK',
      routedTo: 'TASK',
      needsDomainReview,
      summary,
      item: withCalendarDueDate(task),
      parsed,
    });
  } catch (error) {
    console.error('Error in capture endpoint:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
