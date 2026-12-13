import { decideRemote, planPush, sigOf, remoteSig, toRemote, tombstone, agendaRows, stableJson, DELETED_SIG } from '../src/logic/cloudRows';

const task = (o = {}) => ({ id: 't1', title: 'ללמוד', kind: 'once', date: '2026-12-13', important: 0, rule: null, ...o });

describe('signatures', () => {
  test('local row and the same row from the server match (jsonb key order, null/"" and 0/false)', () => {
    const local = task({ kind: 'recurring', date: null, rule: '{"freq":"weekly","days":[0,2]}', start_date: '2026-12-01', notes: '', important: 0 });
    const remote = { ...local, rule: { days: [0, 2], freq: 'weekly' }, notes: null, important: false, deleted: false, updated_at: 'x' };
    expect(remoteSig('tasks', remote)).toBe(sigOf('tasks', local));
  });
  test('tombstones', () => {
    expect(remoteSig('tasks', { ...task(), deleted: true })).toBe(DELETED_SIG);
    expect(remoteSig('completions', { item_key: 'task:t1', date: '2026-12-13', done: false })).toBe(DELETED_SIG);
    expect(remoteSig('completions', { item_key: 'task:t1', date: '2026-12-13', done: true })).not.toBe(DELETED_SIG);
  });
  test('stableJson sorts keys', () => {
    expect(stableJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
  });
});

describe('decideRemote', () => {
  const A = 'A';
  const B = 'B';
  test('echo of what we pushed → skip', () => expect(decideRemote(A, A, A)).toBe('skip'));
  test('changed on the server, untouched here → apply', () => expect(decideRemote(B, A, A)).toBe('apply'));
  test('new on the server → apply', () => expect(decideRemote(A, undefined, undefined)).toBe('apply'));
  test('deleted on the server → apply', () => expect(decideRemote(DELETED_SIG, A, A)).toBe('apply'));
  test('changed on both sides → skip (local is pushed and wins)', () => expect(decideRemote(B, 'C', A)).toBe('skip'));
  test('both sides reached the same state → same', () => expect(decideRemote(B, B, A)).toBe('same'));
  test('deleted here and on the server → same', () => expect(decideRemote(DELETED_SIG, undefined, A)).toBe('same'));
  test('first sync, exists on both and differs → skip (local wins)', () => expect(decideRemote(B, A, undefined)).toBe('skip'));
  test('server re-adds something we had deleted and pushed → apply', () => expect(decideRemote(B, undefined, DELETED_SIG)).toBe('apply'));
});

describe('planPush', () => {
  test('sends new and changed rows, tombstones for removed ones, nothing for unchanged', () => {
    const t1 = task();
    const t2 = task({ id: 't2', title: 'חדש' });
    const pushed = { t1: sigOf('tasks', t1), gone: sigOf('tasks', task({ id: 'gone' })), old: DELETED_SIG };
    const plan = planPush('tasks', [t1, t2], pushed);
    expect(plan.map((p) => [p.key, p.row.deleted])).toEqual([
      ['t2', false],
      ['gone', true],
    ]);
  });
  test('completion unchecked → done=false', () => {
    const k = 'task:t1|2026-12-13';
    const plan = planPush('completions', [], { [k]: sigOf('completions', { item_key: 'task:t1', date: '2026-12-13' }) });
    expect(plan[0].row).toEqual({ item_key: 'task:t1', date: '2026-12-13', done: false });
  });
  test('item keys with colons survive the tombstone split', () => {
    expect(tombstone('skips', 'event:abc:1|2026-12-13')).toEqual({ task_id: 'event:abc:1', date: '2026-12-13', deleted: true });
  });
  test('remote rows carry parsed rule and booleans', () => {
    const r = toRemote('tasks', task({ kind: 'recurring', rule: '{"freq":"daily"}', important: 1 }));
    expect(r.rule).toEqual({ freq: 'daily' });
    expect(r.important).toBe(true);
    expect(r.deleted).toBe(false);
  });
});

test('agenda rows mirror what the day list shows', () => {
  const rows = agendaRows({
    '2026-12-13': [
      {
        uid: 'task:t1|2026-12-13',
        source: 'task',
        id: 't1',
        title: 'ללמוד',
        startTime: '09:00',
        endTime: null,
        categoryName: 'לימודים',
        color: '#8B5CF6',
        done: true,
        recurring: true,
      },
      { uid: 'panmatz:claude:x|2026-12-13', source: 'panmatz', id: 'claude:x', panmatzKind: 'claude', title: 'למידה ללשון', subtitle: 'מבחן', done: false },
    ],
  });
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ date: '2026-12-13', source: 'task', ref_id: 't1', done: true, recurring: true, start_time: '09:00' });
  expect(rows[1]).toMatchObject({ kind: 'claude', ref_id: 'claude:x', subtitle: 'מבחן' });
});
