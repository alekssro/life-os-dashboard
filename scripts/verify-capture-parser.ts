/**
 * Bilingual capture parser & Web Share Target validation checks (pure, no DB/network).
 *
 * Run with:
 *   npx tsc scripts/verify-capture-parser.ts --outDir /tmp/cp-check --module commonjs \
 *     --target es2020 --moduleResolution node --skipLibCheck
 *   node /tmp/cp-check/scripts/verify-capture-parser.js
 */
import {
  buildSystemPrompt,
  normalizeParsedCapture,
  normalizeTimeHHMM,
  parseRuleBased,
} from '../src/lib/ai/parser';
import { formatSharedCaptureText } from '../src/lib/notesBridge';

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(
    `${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`
  );
}

// Fixed Monday: 2026-12-14 10:00 local
const monday = new Date(2026, 11, 14, 10, 0, 0);
const domains = ['Work', 'Homelab', 'Home'];

// 1. Bilingual ES/EN tasks
const esToday = parseRuleBased('Comprar café hoy #home', { now: monday, domains });
check('ES task hoy -> date + matched domain', [esToday.action, esToday.due_date, esToday.domain_hint, esToday.requires_triage], [
  'CREATE_TASK',
  '2026-12-14',
  'Home',
  false,
]);

const esTomorrow = parseRuleBased('Llamar al banco mañana', { now: monday, domains });
check('ES task mañana -> +1 day', [esTomorrow.action, esTomorrow.due_date], [
  'CREATE_TASK',
  '2026-12-15',
]);

const esFriday = parseRuleBased('Revisar aceite el viernes #Home', { now: monday, domains });
check('ES task el viernes -> Friday', [esFriday.action, esFriday.due_date, esFriday.domain_hint], [
  'CREATE_TASK',
  '2026-12-18',
  'Home',
]);

const enTomorrow = parseRuleBased('Check oil tomorrow #Home', { now: monday, domains });
check('EN task tomorrow -> +1 day', [enTomorrow.action, enTomorrow.due_date, enTomorrow.domain_hint], [
  'CREATE_TASK',
  '2026-12-15',
  'Home',
]);

// 2. Events (24h & 12h)
const esEvent = parseRuleBased('Dentista jueves a las 17:00', { now: monday, domains });
check('ES event 24h', [esEvent.action, esEvent.due_date, esEvent.due_time], [
  'CREATE_EVENT',
  '2026-12-17',
  '17:00',
]);

const enEvent = parseRuleBased('Meeting with Alex 5:30 pm tomorrow', { now: monday, domains });
check('EN event 12h', [enEvent.action, enEvent.due_date, enEvent.due_time], [
  'CREATE_EVENT',
  '2026-12-15',
  '17:30',
]);

// 3. Notes & URLs
const esNote = parseRuleBased('nota: probar storage k3s #homelab', { now: monday, domains });
check('ES nota: -> daily note', [esNote.action, esNote.note_target, esNote.domain_hint], [
  'CREATE_NOTE',
  'daily',
  'Homelab',
]);

const enNoteUrl = parseRuleBased('note: https://example.com/post', { now: monday, domains });
check('EN note: with URL -> inbox note', [enNoteUrl.action, enNoteUrl.note_target], [
  'CREATE_NOTE',
  'inbox',
]);

const bareUrl = parseRuleBased('Cool K8s guide https://example.com/k8s #homelab', { now: monday, domains });
check('Bare URL -> inbox note with link tag', [bareUrl.action, bareUrl.note_target, bareUrl.tags?.includes('link')], [
  'CREATE_NOTE',
  'inbox',
  true,
]);

// 4. Priority & recurrence
const urgentTask = parseRuleBased('Pagar factura urgente #Home', { now: monday, domains });
check('ES urgent -> TOP_3', urgentTask.priority, 'TOP_3');

const recurDaily = parseRuleBased('Tomar vitaminas cada día', { now: monday, domains });
check('ES cada día -> DAILY', recurDaily.recurrence, 'DAILY');

const recurWeekly = parseRuleBased('Backup NAS cada semana', { now: monday, domains });
check('ES cada semana -> WEEKLY', recurWeekly.recurrence, 'WEEKLY');

const recurMonthly = parseRuleBased('Pay rent every month', { now: monday, domains });
check('EN every month -> MONTHLY', recurMonthly.recurrence, 'MONTHLY');

// 5. Long / multi-line ambiguity -> Needs Review
const multilineDump = parseRuleBased('Line one thought\nLine two task\nLine three maybe', { now: monday, domains });
check('Multi-line dump -> INBOX_TRIAGE', [multilineDump.action, multilineDump.requires_triage], [
  'INBOX_TRIAGE',
  true,
]);

// 6. normalizeTimeHHMM & normalizeParsedCapture
check('normalizeTimeHHMM 5:30 pm', normalizeTimeHHMM('5:30 pm'), '17:30');
check('normalizeTimeHHMM 9:05', normalizeTimeHHMM('9:05'), '09:05');
check('normalizeTimeHHMM 12am', normalizeTimeHHMM('12am'), '00:00');
check('normalizeTimeHHMM 12pm', normalizeTimeHHMM('12pm'), '12:00');
check('normalizeTimeHHMM invalid', normalizeTimeHHMM('25:99'), undefined);

const lowConf = normalizeParsedCapture(
  {
    action: 'CREATE_TASK',
    title: 'Maybe call Ana',
    due_date: '2026-02-31',
    due_time: '5:30 pm',
    confidence: 0.55,
    requires_triage: false,
  },
  'fallback',
  'ollama (test)'
);
check('low confidence forces requires_triage & drops impossible date', [lowConf.requires_triage, lowConf.due_date, lowConf.due_time], [
  true,
  undefined,
  '17:30',
]);

const legacyLibrary = normalizeParsedCapture(
  { action: 'CREATE_LIBRARY_ITEM', title: 'Idea', confidence: 0.9 },
  'Idea',
  'test'
);
check('legacy CREATE_LIBRARY_ITEM -> CREATE_NOTE', legacyLibrary.action, 'CREATE_NOTE');

const legacyCrm = normalizeParsedCapture(
  { action: 'CREATE_CRM_CONTACT', title: 'Ana', confidence: 0.9 },
  'Ana',
  'test'
);
check('legacy CREATE_CRM_CONTACT -> INBOX_TRIAGE', [legacyCrm.action, legacyCrm.requires_triage], [
  'INBOX_TRIAGE',
  true,
]);

// 7. buildSystemPrompt
const prompt = buildSystemPrompt({ now: monday, tz: 'Europe/Madrid', domains });
check('buildSystemPrompt includes date', prompt.includes('2026-12-14'), true);
check('buildSystemPrompt includes bilingual weekday', prompt.includes('Monday / lunes'), true);
check('buildSystemPrompt includes timezone', prompt.includes('Europe/Madrid'), true);
check('buildSystemPrompt includes domains', prompt.includes('Work, Homelab, Home'), true);

// 8. formatSharedCaptureText
const dedupedShare = formatSharedCaptureText({
  title: 'Interesting Post',
  text: 'Check this out https://example.com/post',
  url: 'https://example.com/post',
});
check('formatSharedCaptureText deduplicates embedded URL', dedupedShare, {
  text: 'Interesting Post\nCheck this out https://example.com/post',
  url: 'https://example.com/post',
});

const fullShare = formatSharedCaptureText({
  title: 'Article Title',
  text: 'Article Title',
  url: 'https://example.com/a',
});
check('formatSharedCaptureText avoids duplicate title and appends URL', fullShare, {
  text: 'Article Title\nhttps://example.com/a',
  url: 'https://example.com/a',
});

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nAll checks passed');
