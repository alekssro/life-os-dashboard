export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import {
  getDefaultWriteCalendarId,
  getStoredGoogleTokens,
  isGoogleCalendarOAuthConfigured,
  setDefaultWriteCalendarId,
} from '@/lib/googleCalendarOAuth';

export async function GET() {
  const [{ accessToken, refreshToken, expiresAt, email }, defaultWriteCalendarId] = await Promise.all([
    getStoredGoogleTokens(),
    getDefaultWriteCalendarId(),
  ]);

  return NextResponse.json({
    configured: isGoogleCalendarOAuthConfigured(),
    connected: Boolean(accessToken),
    hasRefreshToken: Boolean(refreshToken),
    expiresAt: expiresAt || null,
    accountEmail: email,
    defaultWriteCalendarId,
  });
}

export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json();
    const calId = typeof body.defaultWriteCalendarId === 'string' ? body.defaultWriteCalendarId : null;
    await setDefaultWriteCalendarId(calId);
    return NextResponse.json({ success: true, defaultWriteCalendarId: calId });
  } catch (e) {
    return NextResponse.json(
      { error: (e as Error).message || 'Failed to update default write calendar' },
      { status: 500 }
    );
  }
}
