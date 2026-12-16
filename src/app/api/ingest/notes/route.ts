export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { checkRateLimit, validateApiKey } from '@/lib/auth';
import { externalIdFor, inboxTypeFor, normalizePayload } from '@/lib/noteIngest';

/**
 * Receives the actions found in a processed note (e.g. a handwritten
 * reMarkable page distilled by the local `rm-ingest` job) and files each one
 * in the Inbox for review. Re-sending the same note is safe: every action has
 * an idempotency key `<sourceId>:<index>`, so duplicates are skipped.
 *
 * POST /api/ingest/notes
 * {
 *   "sourceId": "rm-3f9a1c",          // stable id of the note/page (content hash)
 *   "title": "Reunión proveedor",
 *   "summary": "…",
 *   "notePath": "Journal-RM/2026-12-16-reunion-proveedor.md",
 *   "origin": "REMARKABLE",
 *   "actions": [
 *     { "kind": "task",     "text": "Pedir presupuesto", "date": "2026-12-20" },
 *     { "kind": "reminder", "text": "Llamar a Ana", "date": "2026-12-18", "time": "09:30" },
 *     { "kind": "event",    "text": "Dentista", "date": "2026-12-22", "time": "10:00", "endTime": "10:45" }
 *   ]
 * }
 */
export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for') || '127.0.0.1';
  if (!checkRateLimit(ip)) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
  }
  if (!validateApiKey(req)) {
    return NextResponse.json({ error: 'Unauthorized: Invalid or missing API key' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { payload, errors, fatal } = normalizePayload(body);
  if (fatal || !payload) {
    return NextResponse.json({ error: fatal || 'Invalid payload' }, { status: 400 });
  }

  let created = 0;
  let skipped = 0;
  try {
    for (let i = 0; i < payload.actions.length; i++) {
      const a = payload.actions[i];
      const externalId = externalIdFor(payload.sourceId, i);

      const existing = await prisma.inboxItem.findUnique({ where: { externalId } });
      if (existing) {
        skipped++;
        continue;
      }

      const context = [
        payload.summary && `Resumen: ${payload.summary}`,
        payload.notePath && `Nota: ${payload.notePath}`,
      ]
        .filter(Boolean)
        .join('\n');

      await prisma.inboxItem.create({
        data: {
          title: a.text,
          rawContent: context ? `${a.text}\n\n${context}` : a.text,
          source: 'NOTE_INGEST',
          status: 'NEEDS_REVIEW',
          suggestedType: inboxTypeFor(a.kind),
          externalId,
          metadata: JSON.stringify({
            kind: a.kind,
            origin: payload.origin,
            noteTitle: payload.title,
            notePath: payload.notePath,
            sourceId: payload.sourceId,
            dueDate: a.date,
            date: a.date,
            startTime: a.time,
            endTime: a.endTime,
            location: a.location,
            reminderAt: a.kind === 'reminder' ? a.time : null,
            confidence: a.confidence,
          }),
        },
      });
      created++;
    }

    if (created > 0) {
      await prisma.systemNotification.create({
        data: {
          title: 'Note actions to review',
          message: `${payload.title}: ${created} action${created === 1 ? '' : 's'} in Needs Review`,
          type: 'INFO',
        },
      });
    }
  } catch (error) {
    console.error('Error ingesting note actions:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }

  return NextResponse.json({ success: true, created, skipped, warnings: errors });
}
