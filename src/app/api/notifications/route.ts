export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export async function GET(req: NextRequest) {
  const all = req.nextUrl.searchParams.get('all') === 'true';
  const notifications = await prisma.systemNotification.findMany({
    orderBy: { createdAt: 'desc' },
    take: all ? 200 : 50,
  });
  return NextResponse.json(notifications);
}

export async function POST(req: NextRequest) {
  try {
    const { id, markAllRead } = await req.json();
    if (markAllRead) {
      await prisma.systemNotification.updateMany({
        where: { read: false },
        data: { read: true },
      });
      return NextResponse.json({ success: true });
    }
    if (id) {
      await prisma.systemNotification.update({
        where: { id },
        data: { read: true },
      });
      return NextResponse.json({ success: true });
    }
    return NextResponse.json({ error: 'Missing parameters' }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: 'Failed to update notification' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const id = req.nextUrl.searchParams.get('id');
    const all = req.nextUrl.searchParams.get('all') === 'true';
    if (all) {
      await prisma.systemNotification.deleteMany({});
      return NextResponse.json({ success: true, dismissedAll: true });
    }
    if (id) {
      await prisma.systemNotification.deleteMany({ where: { id } });
      return NextResponse.json({ success: true, dismissedId: id });
    }
    return NextResponse.json({ error: 'Missing id or all=true' }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: 'Failed to dismiss notification' }, { status: 500 });
  }
}
