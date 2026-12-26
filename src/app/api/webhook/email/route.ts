import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { parseCaptureInput, resolveConfidentDomain } from '@/lib/ai/parser';
import { parseFlexibleDate, serializeDueDate } from '@/lib/date';
import { validateApiKey } from '@/lib/auth';
import { mirrorNewTaskToSuperlist } from '@/lib/superlistTaskCreation';
import { queueTaskForDomainReview } from '@/lib/inboxQueue';

export async function POST(req: NextRequest) {
  if (!validateApiKey(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const subject = body.subject || 'Incoming Email Task';
    const textBody = body.text || body.body || body.html || '';
    const fromAddress = body.from || '';
    const messageId = body.messageId || '';

    let emailPermalink = '';
    if (messageId) {
      const cleanMsgId = messageId.replace(/[<>]/g, '');
      emailPermalink = `https://mail.google.com/mail/u/0/#search/rfc822msgid%3A${encodeURIComponent(cleanMsgId)}`;
    }

    const allDomains = await prisma.domain.findMany({
      select: { id: true, name: true },
    });

    const promptText = `Email Subject: ${subject}\nFrom: ${fromAddress}\nBody: ${textBody.slice(0, 1500)}`;
    const parsed = await parseCaptureInput(promptText, {
      domains: allDomains.map((d) => d.name),
    });

    const domainRes = resolveConfidentDomain(parsed, allDomains);
    const domainId = domainRes.domain?.id ?? null;
    const notesText = `${parsed.notes || ''}\n\nFrom: ${fromAddress}${emailPermalink ? `\nEmail Link: ${emailPermalink}` : ''}`.trim();

    if (parsed.requires_triage || parsed.action === 'INBOX_TRIAGE') {
      const inboxItem = await prisma.inboxItem.create({
        data: {
          title: parsed.title || subject,
          rawContent: notesText,
          source: 'EMAIL_WEBHOOK',
          status: 'NEEDS_REVIEW',
          suggestedDomain: domainRes.suggestedDomain,
          suggestedType: parsed.action === 'CREATE_EVENT' ? 'EVENT' : 'TASK',
          metadata: JSON.stringify({
            from: fromAddress || null,
            permalink: emailPermalink || null,
            dueDate: parsed.due_date || null,
            date: parsed.due_date || null,
            startTime: parsed.due_time || null,
            endTime: parsed.end_time || null,
            domainConfidence: parsed.domain_confidence,
          }),
        },
      });

      await prisma.systemNotification.create({
        data: {
          title: 'Email queued for Review',
          message: inboxItem.title,
          type: 'EMAIL',
        },
      });

      return NextResponse.json({
        success: true,
        routedTo: 'INBOX_TRIAGE',
        inboxItemId: inboxItem.id,
        parsed,
        permalink: emailPermalink,
      });
    }

    const task = await prisma.task.create({
      data: {
        title: parsed.title || subject,
        notes: notesText,
        status: 'TODO',
        priority: parsed.priority || 'NORMAL',
        dueDate: parseFlexibleDate(parsed.due_date),
        dueTime: parsed.due_time || null,
        reminderAt: parsed.due_time || null,
        domainId,
        source: 'EMAIL_WEBHOOK',
      },
    });

    await prisma.systemNotification.create({
      data: {
        title: 'Email Task Ingested',
        message: task.title,
        type: 'EMAIL',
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

    const needsDomainReview = !domainId;
    if (needsDomainReview) {
      await queueTaskForDomainReview({
        taskId: task.id,
        title: task.title,
        notes: task.notes,
        source: 'EMAIL_WEBHOOK',
        dueDate: serializeDueDate(task.dueDate),
        dueTime: task.dueTime,
        priority: task.priority,
        superlistId: mirrored?.superlistId ?? task.superlistId,
        superlistListId: mirrored?.superlistListId ?? task.superlistListId,
        superlistUrl: mirrored?.superlistUrl ?? task.superlistUrl,
        suggestedDomain: domainRes.suggestedDomain,
        domainConfidence: parsed.domain_confidence,
        extraMeta: {
          from: fromAddress || null,
          permalink: emailPermalink || null,
        },
      });
    }

    return NextResponse.json({
      success: true,
      routedTo: 'TASK',
      needsDomainReview,
      taskId: task.id,
      parsed,
      permalink: emailPermalink,
    });
  } catch (error) {
    console.error('Email webhook error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
