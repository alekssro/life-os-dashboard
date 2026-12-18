import { parseISODateLocal } from './date';

export interface CreateGoogleEventInput {
  title: string;
  date: string; // YYYY-MM-DD
  startTime?: string | null;
  endTime?: string | null;
  location?: string | null;
  notes?: string | null;
}

export interface GoogleApiEvent {
  id?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  start?: {
    date?: string;
    dateTime?: string;
    timeZone?: string;
  };
  end?: {
    date?: string;
    dateTime?: string;
    timeZone?: string;
  };
}

export interface NormalizedCalendarEvent {
  externalId: string;
  title: string;
  date: Date;
  startTime: string | null;
  endTime: string | null;
  location: string | null;
  notes: string | null;
}

export function googleEventExternalId(googleCalId: string, eventId: string): string {
  return `google:${googleCalId}:${eventId}`;
}

/**
 * Adds 1 calendar day to a YYYY-MM-DD date string safely across month/year boundaries.
 */
export function nextIsoDay(isoDate: string): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return isoDate;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1));
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${day}`;
}

/**
 * Normalizes 24h (`9:05`, `17:30`) or 12h (`5:30 pm`, `12am`, `12pm`) strings to `HH:MM`.
 */
export function normalizeHHMM(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;

  const m12 = trimmed.match(/^(\d{1,2})(?::([0-5]\d))?\s*(am|pm)$/);
  if (m12) {
    let hour = Number(m12[1]);
    const minute = m12[2] || '00';
    if (hour < 1 || hour > 12) return null;
    if (m12[3] === 'am') {
      hour = hour === 12 ? 0 : hour;
    } else {
      hour = hour === 12 ? 12 : hour + 12;
    }
    return `${String(hour).padStart(2, '0')}:${minute}`;
  }

  const m24 = trimmed.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (m24) {
    return `${String(Number(m24[1])).padStart(2, '0')}:${m24[2]}`;
  }

  return null;
}

function extractLongOffset(instant: Date, tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'longOffset',
    }).formatToParts(instant);
    const tzName = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT';
    if (tzName === 'GMT' || tzName === 'UTC') return '+00:00';
    const match = tzName.match(/^GMT([+-])(\d{1,2}):(\d{2})$/);
    if (match) {
      return `${match[1]}${match[2].padStart(2, '0')}:${match[3]}`;
    }
    return '+00:00';
  } catch {
    return '+00:00';
  }
}

function parseOffsetMinutes(offset: string): number {
  const m = offset.match(/^([+-])(\d{2}):(\d{2})$/);
  if (!m) return 0;
  const sign = m[1] === '-' ? -1 : 1;
  return sign * (Number(m[2]) * 60 + Number(m[3]));
}

/**
 * Computes the UTC offset string (`+01:00`, `+02:00`, `+00:00`, etc.) for a local
 * calendar date and HH:MM time in the given IANA timezone, with a refinement pass
 * for DST transition boundaries.
 */
export function getTimezoneOffsetString(isoDate: string, hhmm: string, tz: string): string {
  const dm = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const tm = hhmm.match(/^(\d{2}):(\d{2})$/);
  if (!dm || !tm) return '+00:00';

  const utcGuessMs = Date.UTC(
    Number(dm[1]),
    Number(dm[2]) - 1,
    Number(dm[3]),
    Number(tm[1]),
    Number(tm[2]),
    0
  );

  // Pass 1: estimate offset at the UTC guess
  const firstOffset = extractLongOffset(new Date(utcGuessMs), tz);
  const offsetMin = parseOffsetMinutes(firstOffset);

  // Pass 2: evaluate at the approximate real UTC instant for that wall time
  const refinedInstant = new Date(utcGuessMs - offsetMin * 60_000);
  return extractLongOffset(refinedInstant, tz);
}

export function formatRfc3339InTz(isoDate: string, hhmm: string, tz: string): string {
  const offset = getTimezoneOffsetString(isoDate, hhmm, tz);
  return `${isoDate}T${hhmm}:00${offset}`;
}

export interface GoogleEventCreateBody {
  summary: string;
  description?: string;
  location?: string;
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
}

/**
 * Builds the request body for Google Calendar v3 `events.insert`.
 */
export function buildGoogleEventBody(
  input: CreateGoogleEventInput,
  tz: string = process.env.TZ || 'Europe/Madrid'
): GoogleEventCreateBody {
  const summary = input.title.trim() || '(No title)';
  const description = input.notes?.trim() || undefined;
  const location = input.location?.trim() || undefined;
  const startHHMM = normalizeHHMM(input.startTime);

  if (!startHHMM) {
    return {
      summary,
      ...(description ? { description } : {}),
      ...(location ? { location } : {}),
      start: { date: input.date },
      end: { date: nextIsoDay(input.date) },
    };
  }

  const startDateTime = formatRfc3339InTz(input.date, startHHMM, tz);
  const explicitEnd = normalizeHHMM(input.endTime);

  let endDate = input.date;
  let endHHMM: string;

  if (explicitEnd) {
    endHHMM = explicitEnd;
    if (explicitEnd <= startHHMM) {
      endDate = nextIsoDay(input.date);
    }
  } else {
    const [hStr, mStr] = startHHMM.split(':');
    const startHour = Number(hStr);
    const nextHour = (startHour + 1) % 24;
    if (startHour === 23) {
      endDate = nextIsoDay(input.date);
    }
    endHHMM = `${String(nextHour).padStart(2, '0')}:${mStr}`;
  }

  const endDateTime = formatRfc3339InTz(endDate, endHHMM, tz);

  return {
    summary,
    ...(description ? { description } : {}),
    ...(location ? { location } : {}),
    start: { dateTime: startDateTime, timeZone: tz },
    end: { dateTime: endDateTime, timeZone: tz },
  };
}

function formatInstantInTz(isoDateTime: string, tz: string): { dateISO: string; hhmm: string } | null {
  const d = new Date(isoDateTime);
  if (Number.isNaN(d.getTime())) return null;

  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(d);

    const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
    const hour = get('hour') === '24' ? '00' : get('hour');
    const dateISO = `${get('year')}-${get('month')}-${get('day')}`;
    const hhmm = `${hour}:${get('minute')}`;
    return { dateISO, hhmm };
  } catch {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hour = String(d.getHours()).padStart(2, '0');
    const minute = String(d.getMinutes()).padStart(2, '0');
    return { dateISO: `${year}-${month}-${day}`, hhmm: `${hour}:${minute}` };
  }
}

/**
 * Converts a Google Calendar v3 event resource into a Life OS normalized event.
 */
export function parseGoogleApiEvent(
  ev: GoogleApiEvent,
  googleCalId: string,
  tz: string = process.env.TZ || 'Europe/Madrid'
): NormalizedCalendarEvent | null {
  if (!ev.id || ev.status === 'cancelled') return null;

  const externalId = googleEventExternalId(googleCalId, ev.id);
  const title = ev.summary?.trim() || '(No title)';
  const location = ev.location?.trim() || null;
  const notes = ev.description?.trim() || null;

  if (ev.start?.date) {
    return {
      externalId,
      title,
      date: parseISODateLocal(ev.start.date),
      startTime: null,
      endTime: null,
      location,
      notes,
    };
  }

  if (ev.start?.dateTime) {
    const startParts = formatInstantInTz(ev.start.dateTime, tz);
    if (!startParts) return null;

    const endParts = ev.end?.dateTime ? formatInstantInTz(ev.end.dateTime, tz) : null;
    return {
      externalId,
      title,
      date: parseISODateLocal(startParts.dateISO),
      startTime: startParts.hhmm,
      endTime: endParts ? endParts.hhmm : null,
      location,
      notes,
    };
  }

  return null;
}
