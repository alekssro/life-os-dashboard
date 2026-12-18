/**
 * Home Assistant todo mirror: planner verification (no network, no DB).
 *
 * Run with:
 *   npx tsc scripts/verify-ha-todo.ts --outDir /tmp/ha-check --module commonjs \
 *     --target es2020 --moduleResolution node --skipLibCheck
 *   node /tmp/ha-check/scripts/verify-ha-todo.js
 */
import {
  buildDescription,
  desiredHaDue,
  parseMarker,
  planHaTodoSync,
  stripMarker,
  type HaItem,
  type PlanLink,
  type PlanOptions,
  type PlanTask,
} from '../src/lib/haTodoPlan';

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(
    `${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`
  );
}

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const opts: PlanOptions = { scope: 'due', horizonDays: 7, today: '2026-12-16', importNew: false };

const task = (over: Partial<PlanTask> = {}): PlanTask => ({
  id: T1, title: 'Pagar IBI', notes: null, status: 'TODO', dueDate: '2026-12-18', isTop3: false, ...over,
});
const item = (over: Partial<HaItem> = {}): HaItem => ({
  uid: 'u1', summary: 'Pagar IBI', status: 'needs_action', due: '2026-12-18',
  description: buildDescription(null, T1), ...over,
});
const link = (over: Partial<PlanLink> = {}): PlanLink => ({
  taskId: T1, itemUid: 'u1', haStatus: 'needs_action', ...over,
});
const plan = (p: {
  tasks?: PlanTask[]; links?: PlanLink[]; items?: HaItem[]; options?: Partial<PlanOptions>; allIds?: string[];
}) =>
  planHaTodoSync({
    tasks: p.tasks ?? [], links: p.links ?? [], items: p.items ?? [],
    allTaskIds: new Set(p.allIds ?? (p.tasks ?? []).map((t) => t.id)),
    options: { ...opts, ...p.options },
  });
const types = (p: ReturnType<typeof plan>) => p.actions.map((a) => a.type);

// marker helpers
check('marker round trip', parseMarker(buildDescription('nota', T1)), T1);
check('stripMarker keeps the user text', stripMarker(buildDescription('nota', T1)), 'nota');
check('no marker -> null', parseMarker('hola'), null);

// add / idempotence
check('new open task in scope is added', types(plan({ tasks: [task()] })), ['ha_add']);
check('already mirrored and equal -> no actions', plan({ tasks: [task()], items: [item()], links: [link()] }).actions, []);
check('add carries marker in description',
  (plan({ tasks: [task({ notes: 'x' })] }).actions[0] as any).description, buildDescription('x', T1));

// scope
check('due beyond horizon is not mirrored', plan({ tasks: [task({ dueDate: '2027-02-01' })] }).actions, []);
check('no due date is not mirrored (scope due)', plan({ tasks: [task({ dueDate: null })] }).actions, []);
check('Top 3 is always mirrored', types(plan({ tasks: [task({ dueDate: null, isTop3: true })] })), ['ha_add']);
check('overdue is mirrored', types(plan({ tasks: [task({ dueDate: '2026-12-01' })] })), ['ha_add']);
check('scope all mirrors undated tasks', types(plan({ tasks: [task({ dueDate: null })], options: { scope: 'all' } })), ['ha_add']);
const out = plan({ tasks: [task({ dueDate: '2027-02-01' })], items: [item({ due: '2026-12-18' })], links: [link()] });
check('task leaving scope: item removed', types(out), ['ha_remove']);
check('task leaving scope: link forgotten', out.forget, [T1]);

// dashboard -> HA
check('task done in dashboard completes HA item',
  plan({ tasks: [task({ status: 'DONE' })], items: [item()], links: [link()] }).actions,
  [{ type: 'ha_update', uid: 'u1', taskId: T1, patch: { status: 'completed' } }]);
check('task done and HA already completed -> nothing',
  plan({ tasks: [task({ status: 'DONE' })], items: [item({ status: 'completed' })], links: [link({ haStatus: 'completed' })] }).actions, []);
check('title drift: dashboard wins',
  plan({ tasks: [task({ title: 'Pagar IBI 2026' })], items: [item()], links: [link()] }).actions,
  [{ type: 'ha_update', uid: 'u1', taskId: T1, patch: { rename: 'Pagar IBI 2026' } }]);
check('due drift: dashboard wins',
  plan({ tasks: [task({ dueDate: '2026-12-20' })], items: [item()], links: [link()] }).actions,
  [{ type: 'ha_update', uid: 'u1', taskId: T1, patch: { due: '2026-12-20' } }]);
check('due cleared in dashboard clears HA',
  plan({ tasks: [task({ dueDate: null, isTop3: true })], items: [item()], links: [link()] }).actions,
  [{ type: 'ha_update', uid: 'u1', taskId: T1, patch: { due: null } }]);
check('HA datetime due compares by day',
  plan({ tasks: [task()], items: [item({ due: '2026-12-18T09:00:00' })], links: [link()] }).actions, []);
check('notes drift updates description',
  types(plan({ tasks: [task({ notes: 'nueva' })], items: [item()], links: [link()] })), ['ha_update']);

// Superlist link
const URL1 = 'https://app.superlist.com/lists/L1/tasks/T1';
check('description: notes, then link, then marker',
  buildDescription('nota', T1, URL1), `nota\n\nSuperlist: ${URL1}\n\n[lifeos:${T1}]`);
check('description: link without notes', buildDescription(null, T1, URL1), `Superlist: ${URL1}\n\n[lifeos:${T1}]`);
check('description: no link keeps the old format', buildDescription('nota', T1), `nota\n\n[lifeos:${T1}]`);
check('marker still parsed with a link', parseMarker(buildDescription('x', T1, URL1)), T1);
check('stripMarker removes link and marker', stripMarker(buildDescription('nota', T1, URL1)), 'nota');
check('stripMarker keeps a user line that merely mentions Superlist',
  stripMarker('ver Superlist: es lento\n\n[lifeos:' + T1 + ']'), 'ver Superlist: es lento');
check('add carries the link',
  (plan({ tasks: [task({ superlistUrl: URL1 })] }).actions[0] as any).description, buildDescription(null, T1, URL1));
check('mirrored with link and equal -> no actions',
  plan({ tasks: [task({ superlistUrl: URL1 })], items: [item({ description: buildDescription(null, T1, URL1) })], links: [link()] }).actions, []);
check('link appears later (task mirrored to Superlist): HA item updated once',
  plan({ tasks: [task({ superlistUrl: URL1 })], items: [item()], links: [link()] }).actions,
  [{ type: 'ha_update', uid: 'u1', taskId: T1, patch: { description: buildDescription(null, T1, URL1) } }]);
check('link changes: HA item updated',
  plan({ tasks: [task({ superlistUrl: URL1 + 'x' })], items: [item({ description: buildDescription(null, T1, URL1) })], links: [link()] }).actions
    .map((a: any) => a.patch && Object.keys(a.patch)), [['description']]);
check('link keeps notes edited in HA out of the picture (dashboard wins)',
  types(plan({ tasks: [task({ notes: 'a', superlistUrl: URL1 })], items: [item({ description: 'otra cosa\n\n[lifeos:' + T1 + ']' })], links: [link()] })), ['ha_update']);

// HA -> dashboard
check('completed in HA (was open) completes the task',
  plan({ tasks: [task()], items: [item({ status: 'completed' })], links: [link()] }).actions,
  [{ type: 'dash_complete', taskId: T1 }]);
check('task reopened in dashboard reopens the HA item (no ping-pong)',
  plan({ tasks: [task()], items: [item({ status: 'completed' })], links: [link({ haStatus: 'completed' })] }).actions,
  [{ type: 'ha_update', uid: 'u1', taskId: T1, patch: { status: 'needs_action' } }]);

// deletion in HA
const gone = plan({ tasks: [task()], items: [], links: [link()] });
check('item deleted in HA: not re-added', gone.actions, []);
check('item deleted in HA: tombstoned', gone.tombstone, [T1]);
check('tombstoned task is left alone',
  plan({ tasks: [task()], items: [], links: [link({ itemUid: null, haStatus: 'removed' })] }).actions, []);

// identity
check('item found by marker even when the link is lost',
  plan({ tasks: [task()], items: [item()], links: [] }).actions, []);
check('same title, different tasks: matched by marker not by title',
  plan({
    tasks: [task(), task({ id: T2 })],
    items: [item(), item({ uid: 'u2', description: buildDescription(null, T2) })],
    links: [link(), link({ taskId: T2, itemUid: 'u2' })],
  }).actions, []);

// orphans / imports
check('marker of a deleted task is removed (orphan)',
  plan({ tasks: [], allIds: [], items: [item()] }).actions, [{ type: 'ha_remove', uid: 'u1', taskId: null }]);
check('marker of an old task outside the working set is kept',
  plan({ tasks: [], allIds: [T1], items: [item()] }).actions, []);
const free = item({ uid: 'v1', summary: 'Comprar pilas', description: null, due: null });
check('unmarked HA item ignored by default', plan({ items: [free] }).actions, []);
check('unmarked HA item imported when enabled', plan({ items: [free], options: { importNew: true } }).actions,
  [{ type: 'dash_import', item: free }]);
check('completed unmarked item is not imported',
  plan({ items: [{ ...free, status: 'completed' }], options: { importNew: true } }).actions, []);
check('unmarked HA item already in links is not re-imported',
  plan({ tasks: [], allIds: [T1], items: [free], links: [link({ taskId: T1, itemUid: 'v1' })], options: { importNew: true } }).actions,
  []);

// timed tasks (Calendar Card Pro due_datetime support)
check('desiredHaDue date-only', desiredHaDue('2026-04-20', null), '2026-04-20');
check('desiredHaDue pads single-digit hour', desiredHaDue('2026-04-20', '9:05'), '2026-04-20 09:05:00');
check('desiredHaDue 24h timed', desiredHaDue('2026-04-20', '17:30'), '2026-04-20 17:30:00');
check('desiredHaDue null date ignores time', desiredHaDue(null, '17:30'), null);
check('timed task ha_add sends due_datetime format',
  (plan({ tasks: [task({ dueDate: '2026-12-18', dueTime: '17:30' })] }).actions[0] as any).due,
  '2026-12-18 17:30:00');
check('timed task upgrades date-only HA item via ha_update',
  plan({
    tasks: [task({ dueDate: '2026-12-18', dueTime: '17:30' })],
    items: [item({ due: '2026-12-18' })],
    links: [link()],
  }).actions,
  [{ type: 'ha_update', uid: 'u1', taskId: T1, patch: { due: '2026-12-18 17:30:00' } }]);
check('timed task matching HA ISO datetime produces zero actions (no loop)',
  plan({
    tasks: [task({ dueDate: '2026-12-18', dueTime: '17:30' })],
    items: [item({ due: '2026-12-18T17:30:00+02:00' })],
    links: [link()],
  }).actions,
  []);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nAll checks passed');
