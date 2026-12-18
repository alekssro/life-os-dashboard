import {
  buildGoogleEventBody,
  CreateGoogleEventInput,
  GoogleApiEvent,
} from '@/lib/googleCalendar';
import {
  resolveGoogleAccessToken,
  tryRefreshGoogleToken,
} from '@/lib/googleCalendarOAuth';

const GOOGLE_CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3';

export interface GoogleCalendarListEntry {
  id: string;
  summary: string;
  primary: boolean;
  backgroundColor?: string;
  accessRole?: string;
  writable: boolean;
}

async function googleApiRequest(
  url: string,
  init: RequestInit = {},
  explicitToken?: string
): Promise<Response> {
  let token = explicitToken;
  if (!token) {
    const resolved = await resolveGoogleAccessToken();
    if (!resolved.ok) {
      throw new Error(resolved.message);
    }
    token = resolved.token;
  }

  const doFetch = (bearer: string) =>
    fetch(url, {
      ...init,
      headers: {
        ...(init.headers || {}),
        Authorization: `Bearer ${bearer}`,
      },
      signal: AbortSignal.timeout(15000),
    });

  let res = await doFetch(token);
  if (res.status === 401 && !explicitToken) {
    const refreshed = await tryRefreshGoogleToken();
    if (refreshed) {
      res = await doFetch(refreshed);
    }
  }
  return res;
}

export async function listGoogleCalendars(
  explicitToken?: string
): Promise<{ ok: true; calendars: GoogleCalendarListEntry[] } | { ok: false; error: string }> {
  try {
    const res = await googleApiRequest(
      `${GOOGLE_CALENDAR_API_BASE}/users/me/calendarList?minAccessRole=reader`,
      { method: 'GET' },
      explicitToken
    );

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        error: `Google Calendar list failed (${res.status}): ${text.slice(0, 200)}`,
      };
    }

    const data = await res.json();
    const items: any[] = Array.isArray(data.items) ? data.items : [];
    const calendars: GoogleCalendarListEntry[] = items
      .filter((item) => typeof item?.id === 'string')
      .map((item) => {
        const accessRole = typeof item.accessRole === 'string' ? item.accessRole : undefined;
        return {
          id: item.id,
          summary: (typeof item.summaryOverride === 'string' && item.summaryOverride) || item.summary || item.id,
          primary: Boolean(item.primary),
          backgroundColor: typeof item.backgroundColor === 'string' ? item.backgroundColor : undefined,
          accessRole,
          writable: accessRole === 'owner' || accessRole === 'writer',
        };
      });

    return { ok: true, calendars };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to list Google calendars',
    };
  }
}

export async function fetchGoogleCalendarEvents(
  googleCalId: string,
  timeMin: Date,
  timeMax: Date
): Promise<GoogleApiEvent[]> {
  const allEvents: GoogleApiEvent[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 5; page++) {
    const params = new URLSearchParams({
      singleEvents: 'true',
      orderBy: 'startTime',
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      maxResults: '250',
    });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }

    const url = `${GOOGLE_CALENDAR_API_BASE}/calendars/${encodeURIComponent(googleCalId)}/events?${params.toString()}`;
    const res = await googleApiRequest(url, { method: 'GET' });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Google Calendar events fetch failed (${res.status}): ${text.slice(0, 200)}`);
    }

    const data = await res.json();
    if (Array.isArray(data.items)) {
      allEvents.push(...(data.items as GoogleApiEvent[]));
    }

    if (typeof data.nextPageToken === 'string' && data.nextPageToken) {
      pageToken = data.nextPageToken;
    } else {
      break;
    }
  }

  return allEvents;
}

export async function createGoogleCalendarEvent(
  googleCalId: string,
  input: CreateGoogleEventInput
): Promise<{ ok: true; eventId: string; htmlLink?: string } | { ok: false; error: string }> {
  try {
    const body = buildGoogleEventBody(input);
    const url = `${GOOGLE_CALENDAR_API_BASE}/calendars/${encodeURIComponent(googleCalId)}/events`;
    const res = await googleApiRequest(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.id) {
      return {
        ok: false,
        error: `Google Calendar event create failed (${res.status}): ${JSON.stringify(data).slice(0, 200)}`,
      };
    }

    return {
      ok: true,
      eventId: data.id as string,
      htmlLink: typeof data.htmlLink === 'string' ? data.htmlLink : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to create Google Calendar event',
    };
  }
}
