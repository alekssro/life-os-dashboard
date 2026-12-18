export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { prisma } from '@/lib/prisma';
import { syncActiveCalendars } from '@/lib/calendar/sync';
import { listGoogleCalendars } from '@/lib/googleCalendarClient';
import {
  buildGoogleAuthUrl,
  clearGoogleTokens,
  createOAuthState,
  createPkce,
  exchangeGoogleCode,
  getDefaultWriteCalendarId,
  getGoogleRedirectUri,
  isGoogleCalendarOAuthConfigured,
  saveGoogleTokens,
  setDefaultWriteCalendarId,
} from '@/lib/googleCalendarOAuth';

/** Start Google Calendar OAuth login flow. */
export async function POST(req: NextRequest) {
  try {
    if (!isGoogleCalendarOAuthConfigured()) {
      return NextResponse.json(
        { error: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured on the server.' },
        { status: 400 }
      );
    }

    const reqUrl = new URL(req.url);
    const proto = req.headers.get('x-forwarded-proto') || reqUrl.protocol.replace(/:$/, '') || 'http';
    const host = req.headers.get('host') || reqUrl.host;
    const redirectUri = getGoogleRedirectUri(proto, host);

    const { verifier, challenge } = createPkce();
    const state = createOAuthState();

    const cookieOptions = {
      httpOnly: true,
      sameSite: 'lax' as const,
      path: '/',
      maxAge: 600,
      secure: proto === 'https',
    };

    const cookieStore = cookies();
    cookieStore.set('gcal_pkce', verifier, cookieOptions);
    cookieStore.set('gcal_state', state, cookieOptions);

    const authorizationUrl = buildGoogleAuthUrl(redirectUri, challenge, state);
    return NextResponse.json({ authorizationUrl, redirectUri });
  } catch (e) {
    console.error('Google Calendar OAuth start failed:', e);
    return NextResponse.json(
      { error: (e as Error).message || 'Failed to start Google Calendar login' },
      { status: 500 }
    );
  }
}

/** OAuth redirect callback from Google. */
export async function GET(req: NextRequest) {
  const reqUrl = new URL(req.url);
  const code = reqUrl.searchParams.get('code');
  const state = reqUrl.searchParams.get('state');
  const error = reqUrl.searchParams.get('error');
  const proto = req.headers.get('x-forwarded-proto') || reqUrl.protocol.replace(/:$/, '') || 'http';
  const host = req.headers.get('host') || reqUrl.host;
  const home = `${proto}://${host}/`;

  const cookieStore = cookies();
  const expectedState = cookieStore.get('gcal_state')?.value;
  const verifier = cookieStore.get('gcal_pkce')?.value;

  if (error) {
    return NextResponse.redirect(`${home}?gcal=error&message=${encodeURIComponent(error)}`);
  }

  if (!code || !state || state !== expectedState || !verifier) {
    return NextResponse.redirect(
      `${home}?gcal=error&message=${encodeURIComponent('Google Calendar login did not complete — please try again.')}`
    );
  }

  try {
    const redirectUri = getGoogleRedirectUri(proto, host);
    const tokens = await exchangeGoogleCode(code, verifier, redirectUri);

    let primaryCal: { id: string; summary: string; backgroundColor?: string } | undefined;
    const calList = await listGoogleCalendars(tokens.accessToken);
    if (calList.ok && calList.calendars.length > 0) {
      primaryCal = calList.calendars.find((c) => c.primary) || calList.calendars[0];
    }

    const email = primaryCal?.id && primaryCal.id.includes('@') ? primaryCal.id : null;
    await saveGoogleTokens({ ...tokens, email });

    if (primaryCal) {
      const existingApiCal = await prisma.connectedCalendar.findFirst({
        where: { type: 'GOOGLE_API' },
        select: { id: true },
      });

      if (!existingApiCal) {
        await prisma.connectedCalendar.create({
          data: {
            name: primaryCal.summary || 'Google Calendar',
            type: 'GOOGLE_API',
            googleCalId: primaryCal.id,
            color: primaryCal.backgroundColor || '#4285F4',
            isActive: true,
          },
        });
      }

      const existingDefault = await getDefaultWriteCalendarId();
      if (!existingDefault) {
        await setDefaultWriteCalendarId(primaryCal.id);
      }
    }

    await syncActiveCalendars().catch((e) =>
      console.warn('Initial Google Calendar API sync failed:', e)
    );

    cookieStore.delete('gcal_pkce');
    cookieStore.delete('gcal_state');
    return NextResponse.redirect(`${home}?gcal=connected`);
  } catch (e) {
    console.error('Google Calendar OAuth callback failed:', e);
    return NextResponse.redirect(
      `${home}?gcal=error&message=${encodeURIComponent((e as Error).message || 'Token exchange failed.')}`
    );
  }
}

/** Disconnect Google Calendar OAuth tokens. */
export async function DELETE() {
  await clearGoogleTokens();
  return NextResponse.json({ success: true });
}
