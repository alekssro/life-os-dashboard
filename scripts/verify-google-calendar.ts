/**
 * Google Calendar event converter & timezone helper checks (pure, no DB/network).
 *
 * Run with:
 *   ./node_modules/.bin/tsc scripts/verify-google-calendar.ts --outDir /tmp/gcal-check \
 *     --module commonjs --target es2020 --moduleResolution node --skipLibCheck
 *   node /tmp/gcal-check/scripts/verify-google-calendar.js
 */
import {
  buildGoogleEventBody,
  formatRfc3339InTz,
  googleEventExternalId,
  nextIsoDay,
  normalizeHHMM,
  parseGoogleApiEvent,
} from '../src/lib/googleCalendar';
import { toISODate } from '../src/lib/date';

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(
    `${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`
  );
}

// 1. nextIsoDay across boundaries
check('nextIsoDay normal day', nextIsoDay('2026-12-18'), '2026-12-19');
check('nextIsoDay end of month', nextIsoDay('2026-11-30'), '2026-12-01');
check('nextIsoDay leap day 2024', nextIsoDay('2024-02-28'), '2024-02-29');
check('nextIsoDay non-leap Feb 2026', nextIsoDay('2026-02-28'), '2026-03-01');
check('nextIsoDay end of year', nextIsoDay('2026-12-31'), '2027-01-01');

// 2. normalizeHHMM
check('normalizeHHMM pads single digit', normalizeHHMM('9:05'), '09:05');
check('normalizeHHMM 12h pm', normalizeHHMM('5:30 pm'), '17:30');
check('normalizeHHMM 12am', normalizeHHMM('12am'), '00:00');
check('normalizeHHMM invalid', normalizeHHMM('not-a-time'), null);

// 3. formatRfc3339InTz
check('Madrid winter (+01:00)', formatRfc3339InTz('2026-12-20', '10:00', 'Europe/Madrid'), '2026-12-20T10:00:00+01:00');
check('Madrid summer (+02:00)', formatRfc3339InTz('2026-07-15', '10:00', 'Europe/Madrid'), '2026-07-15T10:00:00+02:00');
check('UTC (+00:00)', formatRfc3339InTz('2026-12-20', '10:00', 'UTC'), '2026-12-20T10:00:00+00:00');

// 4. buildGoogleEventBody
const allDay = buildGoogleEventBody(
  { title: 'Holiday', date: '2026-12-25', notes: 'Family' },
  'Europe/Madrid'
);
check('all-day event uses exclusive next-day end', allDay, {
  summary: 'Holiday',
  description: 'Family',
  start: { date: '2026-12-25' },
  end: { date: '2026-12-26' },
});

const timedExplicit = buildGoogleEventBody(
  {
    title: 'Dentista',
    date: '2026-12-22',
    startTime: '10:00',
    endTime: '10:45',
    location: 'Calle Mayor 3',
  },
  'Europe/Madrid'
);
check('timed event with explicit endTime', timedExplicit, {
  summary: 'Dentista',
  location: 'Calle Mayor 3',
  start: { dateTime: '2026-12-22T10:00:00+01:00', timeZone: 'Europe/Madrid' },
  end: { dateTime: '2026-12-22T10:45:00+01:00', timeZone: 'Europe/Madrid' },
});

const timedDefault = buildGoogleEventBody(
  { title: 'Call', date: '2026-12-22', startTime: '9:30' },
  'Europe/Madrid'
);
check('timed event defaults to +60m', [timedDefault.start.dateTime, timedDefault.end.dateTime], [
  '2026-12-22T09:30:00+01:00',
  '2026-12-22T10:30:00+01:00',
]);

const lateNight = buildGoogleEventBody(
  { title: 'Late deploy', date: '2026-12-31', startTime: '23:30' },
  'Europe/Madrid'
);
check('late-night event rolls over year boundary', [lateNight.start.dateTime, lateNight.end.dateTime], [
  '2026-12-31T23:30:00+01:00',
  '2027-01-01T00:30:00+01:00',
]);

// 5. parseGoogleApiEvent
const parsedAllDay = parseGoogleApiEvent(
  {
    id: 'ev-1',
    status: 'confirmed',
    summary: 'PTO',
    start: { date: '2026-12-24' },
    end: { date: '2026-12-25' },
  },
  'primary',
  'Europe/Madrid'
);
check('parse all-day event', parsedAllDay ? [parsedAllDay.externalId, toISODate(parsedAllDay.date), parsedAllDay.startTime] : null, [
  googleEventExternalId('primary', 'ev-1'),
  '2026-12-24',
  null,
]);

const parsedTimed = parseGoogleApiEvent(
  {
    id: 'ev-2',
    status: 'confirmed',
    summary: 'Sync',
    location: 'Room A',
    description: 'Notes',
    start: { dateTime: '2026-12-20T16:00:00Z' },
    end: { dateTime: '2026-12-20T17:15:00Z' },
  },
  'work@group.calendar.google.com',
  'Europe/Madrid'
);
check(
  'parse timed UTC event into Europe/Madrid',
  parsedTimed
    ? [parsedTimed.externalId, toISODate(parsedTimed.date), parsedTimed.startTime, parsedTimed.endTime, parsedTimed.location, parsedTimed.notes]
    : null,
  [
    'google:work@group.calendar.google.com:ev-2',
    '2026-12-20',
    '17:00',
    '18:15',
    'Room A',
    'Notes',
  ]
);

const parsedCancelled = parseGoogleApiEvent(
  { id: 'ev-3', status: 'cancelled', summary: 'Cancelled' },
  'primary',
  'Europe/Madrid'
);
check('cancelled event skipped', parsedCancelled, null);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nAll checks passed');
