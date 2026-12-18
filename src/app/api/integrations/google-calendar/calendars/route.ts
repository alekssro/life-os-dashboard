export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { syncActiveCalendars } from '@/lib/calendar/sync';
import { listGoogleCalendars } from '@/lib/googleCalendarClient';

export async function GET() {
  const [listResult, linked] = await Promise.all([
    listGoogleCalendars(),
    prisma.connectedCalendar.findMany({
      where: { type: 'GOOGLE_API' },
      select: { id: true, googleCalId: true, isActive: true },
    }),
  ]);

  if (!listResult.ok) {
    return NextResponse.json({ error: listResult.error }, { status: 400 });
  }

  const linkedByCalId = new Map(
    linked.filter((c) => c.googleCalId).map((c) => [c.googleCalId as string, c])
  );

  const calendars = listResult.calendars.map((cal) => {
    const match = linkedByCalId.get(cal.id);
    return {
      ...cal,
      connected: Boolean(match),
      localCalendarId: match?.id || null,
    };
  });

  return NextResponse.json({ calendars });
}

export async function POST(req: NextRequest) {
  try {
    const { googleCalId, name, color } = await req.json();
    if (!googleCalId || typeof googleCalId !== 'string') {
      return NextResponse.json({ error: 'googleCalId is required' }, { status: 400 });
    }

    const existing = await prisma.connectedCalendar.findFirst({
      where: { type: 'GOOGLE_API', googleCalId },
    });

    const calendar = existing
      ? await prisma.connectedCalendar.update({
          where: { id: existing.id },
          data: {
            isActive: true,
            ...(name ? { name: String(name).trim() } : {}),
            ...(color ? { color: String(color).trim() } : {}),
          },
        })
      : await prisma.connectedCalendar.create({
          data: {
            name: (name && String(name).trim()) || googleCalId,
            type: 'GOOGLE_API',
            googleCalId,
            color: (color && String(color).trim()) || '#4285F4',
            isActive: true,
          },
        });

    const sync = await syncActiveCalendars().catch((e) => ({
      error: e instanceof Error ? e.message : 'Sync failed',
    }));

    return NextResponse.json({ calendar, sync }, { status: 201 });
  } catch (error) {
    console.error('Error connecting Google calendar:', error);
    return NextResponse.json({ error: 'Failed to connect Google calendar' }, { status: 500 });
  }
}
