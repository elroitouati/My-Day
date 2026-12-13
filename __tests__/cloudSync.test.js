// סנכרון המשימות לענן מקצה לקצה: שרת מדומה בזיכרון (עם "האחרון קובע") ומסד מקומי מדומה.
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const mockUser = { id: 'u1' };
const mockServer = {};

function mockTable(name) {
  return (mockServer[name] = mockServer[name] || new Map());
}
const pkOf = {
  myday_tasks: (r) => r.id,
  myday_categories: (r) => r.id,
  myday_completions: (r) => `${r.item_key}|${r.date}`,
  myday_skips: (r) => `${r.task_id}|${r.date}`,
  myday_agenda: (r) => `${r.date}|${r.uid}`,
};
function mockQuery(name) {
  const f = [];
  const q = {
    select: () => q,
    eq: (c, v) => (f.push((r) => r[c] === v), q),
    gt: (c, v) => (f.push((r) => r[c] > v), q),
    gte: (c, v) => (f.push((r) => r[c] >= v), q),
    order: () => q,
    range: async (a, b) => ({
      data: [...mockTable(name).values()]
        .filter((r) => f.every((p) => p(r)))
        .sort((x, y) => (x.updated_at < y.updated_at ? -1 : 1))
        .slice(a, b + 1),
      error: null,
    }),
    upsert: async (rows) => {
      for (const r of rows) {
        const old = mockTable(name).get(pkOf[name](r));
        if (old && r.updated_at < old.updated_at) continue; // LWW
        mockTable(name).set(pkOf[name](r), { ...old, ...r });
      }
      return { error: null };
    },
  };
  return q;
}
jest.mock('../src/services/supabase', () => ({
  supabase: { from: (n) => mockQuery(n), channel: () => ({ on() {}, subscribe() {} }) },
  currentUser: async () => mockUser,
}));

// מסד מקומי מדומה
const mockLocal = { tasks: new Map(), categories: new Map(), completions: new Map(), skips: new Map() };
const mockSettings = {};
jest.mock('../src/db/repo', () => ({
  getSettings: async () => ({ ...mockSettings }),
  setSetting: async (k, v) => {
    mockSettings[k] = JSON.parse(JSON.stringify(v));
  },
  getCloudSnapshot: async () => ({
    tasks: [...mockLocal.tasks.values()],
    categories: [...mockLocal.categories.values()],
    completions: [...mockLocal.completions.values()],
    skips: [...mockLocal.skips.values()],
  }),
  applyCloudRow: async (t, s, gone) => {
    const k = t === 'completions' ? `${s.item_key}|${s.date}` : t === 'skips' ? `${s.task_id}|${s.date}` : s.id;
    if (gone) mockLocal[t].delete(k);
    else mockLocal[t].set(k, t === 'tasks' ? { ...s, rule: s.rule ? JSON.stringify(s.rule) : null, important: s.important ? 1 : 0 } : { ...s });
  },
  loadRange: async () => ({}),
}));
jest.mock('../src/services/events', () => ({ coalesce: (fn) => fn, emitDataChanged: jest.fn() }));

const { syncCloud, getCloudStatus } = require('../src/services/cloudSync');

const T = (o) => ({ id: 't1', title: 'ללמוד', kind: 'once', date: '2026-12-13', important: 0, rule: null, ...o });
const remoteTask = (id) => mockTable('myday_tasks').get(id);

test('full round trip', async () => {
  // 1) משימה מקומית עולה לשרת, עם סימון V
  mockLocal.tasks.set('t1', T());
  mockLocal.completions.set('task:t1|2026-12-13', { item_key: 'task:t1', date: '2026-12-13' });
  await syncCloud();
  expect(getCloudStatus().state).toBe('ok');
  expect(remoteTask('t1')).toMatchObject({ title: 'ללמוד', deleted: false, user_id: 'u1' });
  expect(mockTable('myday_completions').get('task:t1|2026-12-13')).toMatchObject({ done: true });

  // 2) הד: עוד סנכרון בלי שינויים לא שולח כלום
  const before = remoteTask('t1').updated_at;
  await syncCloud();
  expect(remoteTask('t1').updated_at).toBe(before);

  // 3) העוזר משנה כותרת, מוסיף משימה חוזרת ומבטל V — הכל מגיע לטלפון
  const later = '2099-01-01T00:00:00.000Z';
  mockTable('myday_tasks').set('t1', { ...remoteTask('t1'), title: 'ללמוד לשון', updated_at: later });
  mockTable('myday_tasks').set('c1', {
    user_id: 'u1',
    id: 'c1',
    title: 'ריצה',
    kind: 'recurring',
    rule: { freq: 'weekly', days: [0, 3] },
    start_date: '2026-12-13',
    important: true,
    deleted: false,
    updated_at: later,
  });
  mockTable('myday_completions').set('task:t1|2026-12-13', { user_id: 'u1', item_key: 'task:t1', date: '2026-12-13', done: false, updated_at: later });
  await syncCloud();
  expect(mockLocal.tasks.get('t1').title).toBe('ללמוד לשון');
  expect(JSON.parse(mockLocal.tasks.get('c1').rule)).toEqual({ freq: 'weekly', days: [0, 3] });
  expect(mockLocal.tasks.get('c1').important).toBe(1);
  expect(mockLocal.completions.has('task:t1|2026-12-13')).toBe(false);

  // 4) מחיקה בטלפון → deleted=true בשרת
  mockLocal.tasks.delete('c1');
  await syncCloud();
  expect(remoteTask('c1').deleted).toBe(true);

  // 5) מחיקה מהעוזר → נמחק בטלפון
  mockTable('myday_tasks').set('t1', { ...remoteTask('t1'), deleted: true, updated_at: '2099-01-02T00:00:00.000Z' });
  await syncCloud();
  expect(mockLocal.tasks.has('t1')).toBe(false);
});
