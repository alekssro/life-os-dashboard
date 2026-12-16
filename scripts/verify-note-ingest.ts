/**
 * Note-ingest validation checks (pure, no DB/network).
 *
 * Run with:
 *   npx tsc scripts/verify-note-ingest.ts --outDir /tmp/ni-check --module commonjs \
 *     --target es2020 --moduleResolution node --skipLibCheck
 *   node /tmp/ni-check/scripts/verify-note-ingest.js
 */
import { externalIdFor, inboxTypeFor, normalizeAction, normalizePayload } from '../src/lib/noteIngest';

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}

check('task with date', normalizeAction({ kind: 'task', text: ' Pedir presupuesto ', date: '2026-12-20' }).action,
  { kind: 'task', text: 'Pedir presupuesto', date: '2026-12-20', time: null, endTime: null, location: null, confidence: null });
check('event keeps times, pads hour', normalizeAction({ kind: 'EVENT', text: 'Dentista', date: '2026-12-22', time: '9:05', endTime: '09:50' }).action,
  { kind: 'event', text: 'Dentista', date: '2026-12-22', time: '09:05', endTime: '09:50', location: null, confidence: null });
check('unknown kind rejected', normalizeAction({ kind: 'idea', text: 'x' }).error, 'unknown kind "idea"');
check('empty text rejected', normalizeAction({ kind: 'task', text: '  ' }).error, 'empty text');
check('impossible date rejected', normalizeAction({ kind: 'task', text: 'x', date: '2026-02-31' }).error, 'invalid date "2026-02-31" (use YYYY-MM-DD)');
check('dd/mm/yyyy rejected (ISO only)', normalizeAction({ kind: 'task', text: 'x', date: '20/12/2026' }).error, 'invalid date "20/12/2026" (use YYYY-MM-DD)');
check('bad time is dropped, action kept', normalizeAction({ kind: 'reminder', text: 'x', time: '25:99' }).action?.time, null);
check('confidence out of range ignored', normalizeAction({ kind: 'task', text: 'x', confidence: 7 }).action?.confidence, null);
check('text is capped at 300 chars', normalizeAction({ kind: 'task', text: 'a'.repeat(500) }).action?.text.length, 300);

check('payload requires sourceId', normalizePayload({ actions: [] }).fatal, 'sourceId is required');
check('payload rejects weird sourceId', normalizePayload({ sourceId: 'a b/../c', actions: [] }).fatal, 'sourceId may only contain letters, digits, _ . : -');
check('payload requires actions array', normalizePayload({ sourceId: 'rm-1' }).fatal, 'actions must be an array');
const mixed = normalizePayload({ sourceId: 'rm-1', title: 'T', actions: [{ kind: 'task', text: 'ok' }, { kind: 'zzz', text: 'bad' }] });
check('mixed: valid kept, invalid reported', [mixed.payload?.actions.length, mixed.errors], [1, ['action 1: unknown kind "zzz"']]);
check('default title', normalizePayload({ sourceId: 'rm-1', actions: [] }).payload?.title, 'Nota');
check('caps at 25 actions', normalizePayload({ sourceId: 'rm-1', actions: Array.from({ length: 30 }, () => ({ kind: 'task', text: 'x' })) }).payload?.actions.length, 25);
check('externalId', externalIdFor('rm-1', 2), 'rm-1:2');
check('inbox type', [inboxTypeFor('event'), inboxTypeFor('task'), inboxTypeFor('reminder')], ['EVENT', 'TASK', 'TASK']);

if (failures > 0) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nAll checks passed');
