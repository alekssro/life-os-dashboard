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
  extractRuleBasedDate,
  normalizeParsedCapture,
  normalizeTimeHHMM,
  parseRuleBased,
  resolveConfidentDomain,
} from '../src/lib/ai/parser';
import { formatSuperlistDueDate } from '../src/lib/date';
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
check('buildSystemPrompt includes 7-day calendar', prompt.includes('2026-12-21 (Monday / lunes)'), true);
check('buildSystemPrompt includes domain_confidence', prompt.includes('domain_confidence'), true);

// 8. Expanded ES/EN date extraction & title cleanup
const esIn3Days = parseRuleBased('Enviar informe en 3 días', { now: monday, domains });
check('ES en 3 días -> date + clean title', [esIn3Days.due_date, esIn3Days.title], ['2026-12-17', 'Enviar informe']);

const enIn2Days = parseRuleBased('Review PR in 2 days', { now: monday, domains });
check('EN in 2 days -> date + clean title', [enIn2Days.due_date, enIn2Days.title], ['2026-12-16', 'Review PR']);

const esIn1Week = parseRuleBased('Llamar al seguro en una semana', { now: monday, domains });
check('ES en una semana -> +7 days', [esIn1Week.due_date, esIn1Week.title], ['2026-12-21', 'Llamar al seguro']);

const enIn2Weeks = parseRuleBased('Renew passport in 2 weeks', { now: monday, domains });
check('EN in 2 weeks -> +14 days', [enIn2Weeks.due_date, enIn2Weeks.title], ['2026-12-28', 'Renew passport']);

const esNextWeek = parseRuleBased('Organizar trastero la semana que viene', { now: monday, domains });
check('ES la semana que viene -> next Monday', [esNextWeek.due_date, esNextWeek.title], ['2026-12-21', 'Organizar trastero']);

const enNextWeek = parseRuleBased('Plan budget next week', { now: monday, domains });
check('EN next week -> next Monday', [enNextWeek.due_date, enNextWeek.title], ['2026-12-21', 'Plan budget']);

const enDayAfter = parseRuleBased('Buy gift day after tomorrow', { now: monday, domains });
check('EN day after tomorrow -> +2 days', [enDayAfter.due_date, enDayAfter.title], ['2026-12-16', 'Buy gift']);

const esEstaTarde = parseRuleBased('Sacar basura esta tarde', { now: monday, domains });
check('ES esta tarde -> today', [esEstaTarde.due_date, esEstaTarde.title], ['2026-12-14', 'Sacar basura']);

const enTonight = parseRuleBased('Charge watch tonight', { now: monday, domains });
check('EN tonight -> today', [enTonight.due_date, enTonight.title], ['2026-12-14', 'Charge watch']);

const esWeekend = parseRuleBased('Limpiar coche este fin de semana', { now: monday, domains });
check('ES este fin de semana -> Saturday', [esWeekend.due_date, esWeekend.title], ['2026-12-19', 'Limpiar coche']);

const esEndOfMonth = parseRuleBased('Revisar facturas fin de mes', { now: monday, domains });
check('ES fin de mes -> Dec 31', [esEndOfMonth.due_date, esEndOfMonth.title], ['2026-12-31', 'Revisar facturas']);

const esNamedMonth = parseRuleBased('Renovar ITV 15 de enero', { now: monday, domains });
check('ES 15 de enero -> next year Jan 15', [esNamedMonth.due_date, esNamedMonth.title], ['2027-01-15', 'Renovar ITV']);

const enNamedMonth = parseRuleBased('Book flight Jan 15', { now: monday, domains });
check('EN Jan 15 -> next year Jan 15', [enNamedMonth.due_date, enNamedMonth.title], ['2027-01-15', 'Book flight']);

const esDayOfMonth = parseRuleBased('Pagar comunidad el día 20', { now: monday, domains });
check('ES el día 20 -> Dec 20', [esDayOfMonth.due_date, esDayOfMonth.title], ['2026-12-20', 'Pagar comunidad']);

const esShortDate = parseRuleBased('Declaración para el 05/01', { now: monday, domains });
check('ES para el 05/01 -> next year Jan 5', [esShortDate.due_date, esShortDate.title], ['2027-01-05', 'Declaración']);

const esTimeOnly = parseRuleBased('Llamar a Ana a las 17:00', { now: monday, domains });
check('ES time-only -> today + 17:00', [esTimeOnly.due_date, esTimeOnly.due_time, esTimeOnly.title], [
  '2026-12-14',
  '17:00',
  'Llamar a Ana',
]);

// False-positive guards
check('false positive guard: May be late', extractRuleBasedDate('May be late', monday).dueDate, undefined);
check('false positive guard: Support 24/7', extractRuleBasedDate('Support 24/7', monday).dueDate, undefined);

// 9. domain_confidence & resolveConfidentDomain
const domainCandidates = [
  { id: 'd-work', name: 'Work' },
  { id: 'd-homelab', name: 'Homelab' },
  { id: 'd-home', name: 'Home' },
];

check('explicit #Home sets domain_confidence=1.0', [esToday.domain_hint, esToday.domain_confidence], ['Home', 1]);
check('no #domain sets domain_confidence=0', [esTomorrow.domain_hint, esTomorrow.domain_confidence], [undefined, 0]);

const highConfRes = resolveConfidentDomain({ domain_hint: 'home', domain_confidence: 0.92 }, domainCandidates);
check('resolveConfidentDomain high conf exact match auto-assigns', [highConfRes.confident, highConfRes.domain?.id], [true, 'd-home']);

const medConfRes = resolveConfidentDomain({ domain_hint: 'Home', domain_confidence: 0.7 }, domainCandidates);
check('resolveConfidentDomain medium conf leaves domain null', [medConfRes.confident, medConfRes.domain, medConfRes.suggestedDomain], [false, null, 'Home']);

const omittedConf = normalizeParsedCapture(
  { action: 'CREATE_TASK', title: 'Clean kitchen', domain_hint: 'Home', confidence: 0.95 },
  'Clean kitchen',
  'ollama (test)',
  { now: monday, domains }
);
const omittedConfRes = resolveConfidentDomain(omittedConf, domainCandidates);
check('omitted domain_confidence defaults conservative (0.5)', [omittedConf.domain_confidence, omittedConfRes.confident, omittedConfRes.domain], [0.5, false, null]);

const fuzzyConfRes = resolveConfidentDomain({ domain_hint: 'Home Lab', domain_confidence: 0.95 }, domainCandidates);
check('partial/fuzzy domain never auto-assigns even at 0.95', [fuzzyConfRes.confident, fuzzyConfRes.domain], [false, null]);

const hashFallbackConf = normalizeParsedCapture(
  { action: 'CREATE_TASK', title: 'Fix sink', domain_hint: 'Home', confidence: 0.9 },
  'Fix sink #Home',
  'ollama (test)',
  { now: monday, domains }
);
check('explicit #Home hashtag sets domain_confidence=1.0 when omitted by LLM', hashFallbackConf.domain_confidence, 1);

// 10. LLM date rescue fallback
const rescuedTask = normalizeParsedCapture(
  { action: 'CREATE_TASK', title: 'Comprar leche mañana', due_date: null, confidence: 0.9 },
  'Comprar leche mañana',
  'ollama (test)',
  { now: monday, domains }
);
check('LLM omitted due_date rescued from text & cleaned from title', [rescuedTask.due_date, rescuedTask.title], ['2026-12-15', 'Comprar leche']);

const badNumericDate = normalizeParsedCapture(
  { action: 'CREATE_TASK', title: 'Check date', due_date: '2026-02-31', confidence: 0.9 },
  'Check date tomorrow',
  'ollama (test)',
  { now: monday, domains }
);
check('explicit invalid numeric due_date stays undefined (not rescued)', badNumericDate.due_date, undefined);

const phraseDateFromLlm = normalizeParsedCapture(
  { action: 'CREATE_TASK', title: 'Send tax form', due_date: 'tomorrow', confidence: 0.9 },
  'Send tax form',
  'ollama (test)',
  { now: monday, domains }
);
check('non-numeric LLM due_date phrase resolves cleanly', phraseDateFromLlm.due_date, '2026-12-15');

// 11. Relative ES/EN "dentro de" dates, times, midnight rollover, word counts & rescue
const sat0139 = new Date(2026, 11, 26, 1, 39, 0);
const sat2345 = new Date(2026, 11, 26, 23, 45, 0);

const dentro5Dias = parseRuleBased('Probar nueva versión dentro de 5 días', { now: sat0139, domains });
check('ES dentro de 5 días -> due_date + clean title + domain_confidence=0', [
  dentro5Dias.due_date,
  dentro5Dias.due_time,
  dentro5Dias.title,
  dentro5Dias.domain_confidence,
], ['2026-12-31', undefined, 'Probar nueva versión', 0]);

const dentro30Min = parseRuleBased('Probar nueva versión dentro de 30 minutos', { now: sat0139, domains });
check('ES dentro de 30 minutos -> today + 02:09 + clean title', [
  dentro30Min.due_date,
  dentro30Min.due_time,
  dentro30Min.title,
], ['2026-12-26', '02:09', 'Probar nueva versión']);

const midnightRoll = parseRuleBased('Revisar backup dentro de 30 minutos', { now: sat2345, domains });
check('ES dentro de 30 minutos midnight rollover -> next day 00:15', [
  midnightRoll.due_date,
  midnightRoll.due_time,
  midnightRoll.title,
], ['2026-12-27', '00:15', 'Revisar backup']);

const dentro2Horas = parseRuleBased('Llamar dentro de 2 horas', { now: monday, domains });
check('ES dentro de 2 horas -> 12:00', [dentro2Horas.due_date, dentro2Horas.due_time, dentro2Horas.title], [
  '2026-12-14',
  '12:00',
  'Llamar',
]);

const mediaHora = parseRuleBased('Revisar correo en media hora', { now: monday, domains });
check('ES en media hora -> 10:30', [mediaHora.due_date, mediaHora.due_time, mediaHora.title], [
  '2026-12-14',
  '10:30',
  'Revisar correo',
]);

const en45Min = parseRuleBased('Check build in 45 minutes', { now: monday, domains });
check('EN in 45 minutes -> 10:45', [en45Min.due_date, en45Min.due_time, en45Min.title], [
  '2026-12-14',
  '10:45',
  'Check build',
]);

const dentro2Meses = parseRuleBased('Renovar seguro dentro de 2 meses', { now: monday, domains });
check('ES dentro de 2 meses -> +2 months', [dentro2Meses.due_date, dentro2Meses.title], [
  '2027-02-14',
  'Renovar seguro',
]);

const dentroCincoDias = parseRuleBased('Pagar dentro de cinco días', { now: monday, domains });
check('ES word number cinco días -> +5 days', [dentroCincoDias.due_date, dentroCincoDias.title], [
  '2026-12-19',
  'Pagar',
]);

const rescueBothNull = normalizeParsedCapture(
  { action: 'CREATE_TASK', title: 'Probar nueva versión dentro de 30 minutos', due_date: null, due_time: null, confidence: 0.9 },
  'Probar nueva versión dentro de 30 minutos',
  'ollama (test)',
  { now: sat0139, domains }
);
check('LLM rescue when due_date and due_time are null', [
  rescueBothNull.due_date,
  rescueBothNull.due_time,
  rescueBothNull.title,
], ['2026-12-26', '02:09', 'Probar nueva versión']);

const rescueTimeOnly = normalizeParsedCapture(
  { action: 'CREATE_TASK', title: 'Probar nueva versión dentro de 30 minutos', due_date: '2026-12-26', due_time: null, confidence: 0.9 },
  'Probar nueva versión dentro de 30 minutos',
  'ollama (test)',
  { now: sat0139, domains }
);
check('LLM rescue when due_date set but due_time is null', [
  rescueTimeOnly.due_date,
  rescueTimeOnly.due_time,
  rescueTimeOnly.title,
], ['2026-12-26', '02:09', 'Probar nueva versión']);

const promptWithTime = buildSystemPrompt({ now: sat0139, tz: 'Europe/Madrid', domains });
check('buildSystemPrompt includes current HH:MM time', promptWithTime.includes('2026-12-26 01:39'), true);
check('buildSystemPrompt mentions dentro de', promptWithTime.includes('dentro de'), true);

// 12. formatSuperlistDueDate
check('formatSuperlistDueDate timed', formatSuperlistDueDate('2026-12-26', '02:09'), '2026-12-26 02:09:00');
check('formatSuperlistDueDate date-only', formatSuperlistDueDate('2026-12-31', null), '2026-12-31');

// 13. formatSharedCaptureText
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
