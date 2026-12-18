/**
 * Mirror a newly created Life OS event into Google Calendar (when OAuth is connected).
 *
 * Mirrors the non-fatal pattern of `mirrorNewTaskToSuperlist`: if Google Calendar
 * is not connected or the API call fails, the local event remains valid.
 */

import { prisma } from '@/lib/prisma';
import { parseFlexibleDate, realTodayISO, serializeDueDate, toISODate } from '@/lib/date';
import { googleEventExternalId } from '@/lib/googleCalendar';
import { createGoogleCalendarEvent } from '@/lib/googleCalendarClient';
import { getDefaultWriteCalendarId, resolveGoogleAccessToken } from '@/lib/googleCalendarOAuth';

export interface MirrorNewEventParams {
  eventId: string;
  title: string;
  date: Date | string;
  startTime?: string | null;
  endTime?: string | null;
  location?: string | null;
  notes?: string | null;
  externalId?: string | null;
  source?: string | null;
}

export async function mirrorNewEventToGoogleCalendar(
  params: MirrorNewEventParams
): Promise<{ mirrored: boolean; externalId?: string; error?: string }> {
  if (params.externalId || params.source === 'GOOGLE_CALENDAR') {
    return { mirrored: false };
  }

  const resolved = await resolveGoogleAccessToken();
  if (!resolved.ok) {
    return { mirrored: false };
  }

  let targetCalId = await getDefaultWriteCalendarId();
  if (!targetCalId) {
    const firstActiveGoogle = await prisma.connectedCalendar.findFirst({
      where: { type: 'GOOGLE_API', isActive: true, googleCalId: { not: null } },
      orderBy: { createdAt: 'asc' },
      select: { googleCalId: true },
    });
    targetCalId = firstActiveGoogle?.googleCalId || 'primary';
  }

  const parsedDate = parseFlexibleDate(params.date);
  const isoDate =
    (parsedDate ? toISODate(parsedDate) : serializeDueDate(params.date)) || realTodayISO();

  const created = await createGoogleCalendarEvent(targetCalId, {
    title: params.title,
    date: isoDate,
    startTime: params.startTime,
    endTime: params.endTime,
    location: params.location,
    notes: params.notes,
  });

  if (!created.ok) {
    console.warn(`Google Calendar event creation failed for event ${params.eventId}: ${created.error}`);
    return { mirrored: false, error: created.error };
  }

  const externalId = googleEventExternalId(targetCalId, created.eventId);
  const linkedCal = await prisma.connectedCalendar.findFirst({
    where: { type: 'GOOGLE_API', googleCalId: targetCalId },
    select: { id: true },
  });

  await prisma.scheduleEvent.update({
    where: { id: params.eventId },
    data: {
      externalId,
      source: 'GOOGLE_CALENDAR',
      ...(linkedCal ? { calendarId: linkedCal.id } : {}),
    },
  });

  return { mirrored: true, externalId };
}
