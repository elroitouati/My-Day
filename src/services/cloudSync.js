// סנכרון דו-כיווני של המשימות של My Day עם Supabase (טבלאות myday_*, ראו supabase/myday_sync.sql),
// כדי שהעוזר (Claude) יראה וישנה את My Day כמו בטלפון.
//  1. משיכה: כל שורה שהשתנתה בשרת מאז הפעם הקודמת — מוחלת אצלנו, אלא אם גם אצלנו היא השתנתה
//     (אז השינוי המקומי נשלח ומנצח).
//  2. שליחה: כל מה שהשתנה אצלנו מאז השליחה האחרונה, ומחיקה (deleted / done=false) למה שנעלם.
//  3. "מה רואים במסך": myday_agenda — כל הפריטים מ-7 ימים אחורה עד 30 קדימה, לקריאה בלבד.
// עובד רק כשמחוברים (אותו חשבון של סנכרון פנמ"צ). בלי הטבלאות בשרת — פשוט לא עושה כלום.
import { supabase, currentUser } from './supabase';
import { getSettings, setSetting, getCloudSnapshot, applyCloudRow, loadRange } from '../db/repo';
import { addDays, todayKey } from '../logic/dates';
import {
  TABLES,
  AGENDA_TABLE,
  shape,
  keyOf,
  isGone,
  sigOf,
  remoteSig,
  decideRemote,
  planPush,
  agendaRows,
  agendaKey,
  agendaSig,
  DELETED_SIG,
} from '../logic/cloudRows';
import { coalesce, emitDataChanged } from './events';

const META_KEY = 'cloud_meta';
const BACK_COMPLETIONS = 60; // סימוני V נשמרים בענן חודשיים אחורה
const AGENDA_BACK = 7;
const AGENDA_FORWARD = 30;
const CONFLICT = {
  tasks: 'user_id,id',
  categories: 'user_id,id',
  completions: 'user_id,item_key,date',
  skips: 'user_id,task_id,date',
};
const PAGE = 1000;

let status = { state: 'idle', at: null, error: null }; // idle | ok | missing | error
export const getCloudStatus = () => status;

const emptyMeta = () => ({ pushed: { tasks: {}, categories: {}, completions: {}, skips: {} }, agenda: {}, lastPull: {} });

async function loadMeta() {
  const s = await getSettings();
  const m = s[META_KEY];
  if (!m || typeof m !== 'object') return emptyMeta();
  const base = emptyMeta();
  return { pushed: { ...base.pushed, ...(m.pushed || {}) }, agenda: m.agenda || {}, lastPull: m.lastPull || {} };
}

const isMissingTable = (e) => /does not exist|Could not find the table|42P01|PGRST205/i.test(`${e?.code || ''} ${e?.message || ''}`);

async function pullTable(user, table, since, completionsFrom) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    let q = supabase.from(TABLES[table]).select('*').eq('user_id', user.id);
    if (since) q = q.gt('updated_at', since);
    if (table === 'completions') q = q.gte('date', completionsFrom);
    const { data, error } = await q.order('updated_at', { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

async function upsertAll(table, onConflict, rows) {
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await supabase.from(table).upsert(rows.slice(i, i + 200), { onConflict });
    if (error) throw error;
  }
}

const localMaps = (snap) => Object.fromEntries(Object.keys(TABLES).map((t) => [t, new Map(snap[t].map((r) => [keyOf[t](r), sigOf(t, r)]))]));

async function syncNow() {
  if (!supabase) return;
  const user = await currentUser();
  if (!user) return;
  const meta = await loadMeta();
  const today = todayKey();
  const since = addDays(today, -BACK_COMPLETIONS);
  // סימונים ישנים יוצאים מהחלון — שוכחים אותם בלי למחוק מהשרת
  for (const k of Object.keys(meta.pushed.completions)) if (k.slice(k.lastIndexOf('|') + 1) < since) delete meta.pushed.completions[k];

  try {
    // 1) משיכה
    const local = localMaps(await getCloudSnapshot(since));
    let applied = false;
    for (const table of Object.keys(TABLES)) {
      const rows = await pullTable(user, table, meta.lastPull[table], since);
      for (const r of rows) {
        const k = keyOf[table](r);
        const rSig = remoteSig(table, r);
        const decision = decideRemote(rSig, local[table].get(k), meta.pushed[table][k]);
        if (decision === 'apply') {
          await applyCloudRow(table, shape[table](r), isGone(table, r));
          applied = true;
        }
        if (decision !== 'skip') meta.pushed[table][k] = rSig;
        if (!meta.lastPull[table] || r.updated_at > meta.lastPull[table]) meta.lastPull[table] = r.updated_at;
      }
    }
    if (applied) emitDataChanged();

    // 2) שליחה
    const snap = await getCloudSnapshot(since);
    // זמן השליחה: לפחות מילישנייה אחרי כל מה שמשכנו — כך שינוי מקומי תמיד גובר על מה שכבר ראינו,
    // גם אם השעון של השרת (או של מי שכתב לשם) קצת לפני השעון של הטלפון
    const seen = Math.max(0, ...Object.values(meta.lastPull).map((v) => Date.parse(v) || 0));
    const now = new Date(Math.max(Date.now(), seen + 1)).toISOString();
    for (const table of Object.keys(TABLES)) {
      const plan = planPush(table, snap[table], meta.pushed[table]);
      if (!plan.length) continue;
      await upsertAll(
        TABLES[table],
        CONFLICT[table],
        plan.map((p) => ({ ...p.row, user_id: user.id, updated_at: now }))
      );
      for (const p of plan) meta.pushed[table][p.key] = p.sig;
    }

    // 3) מה רואים במסך
    await pushAgenda(user, meta, today, now);

    await setSetting(META_KEY, meta);
    status = { state: 'ok', at: now, error: null };
    return applied;
  } catch (e) {
    await setSetting(META_KEY, meta).catch(() => {});
    status = { state: isMissingTable(e) ? 'missing' : 'error', at: new Date().toISOString(), error: e };
    return false;
  }
}

async function pushAgenda(user, meta, today, now) {
  const from = addDays(today, -AGENDA_BACK);
  const to = addDays(today, AGENDA_FORWARD);
  for (const k of Object.keys(meta.agenda)) if (k.slice(0, 10) < from || k.slice(0, 10) > to) delete meta.agenda[k];
  const rows = agendaRows(await loadRange(from, to));
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const k = agendaKey(r);
    seen.add(k);
    const s = agendaSig(r);
    if (meta.agenda[k] !== s) out.push({ key: k, sig: s, row: { ...r, deleted: false } });
  }
  for (const [k, s] of Object.entries(meta.agenda)) {
    if (seen.has(k) || s === DELETED_SIG) continue;
    out.push({ key: k, sig: DELETED_SIG, row: { date: k.slice(0, 10), uid: k.slice(11), source: 'gone', title: '', deleted: true } });
  }
  if (!out.length) return;
  await upsertAll(
    AGENDA_TABLE,
    'user_id,date,uid',
    out.map((o) => ({ ...o.row, user_id: user.id, updated_at: now }))
  );
  for (const o of out) meta.agenda[o.key] = o.sig;
}

export const syncCloud = coalesce(syncNow);

// אחרי כל שינוי מקומי — עם השהיה קצרה, כדי לאחד כמה שינויים רצופים
let timer = null;
export function scheduleCloudSync(delay = 1500) {
  if (!supabase) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    syncCloud().catch(() => {});
  }, delay);
}

// שינוי בשרת (מהעוזר או ממכשיר אחר) — מסנכרנים מיד
export function subscribeCloud(userId) {
  if (!supabase || !userId) return () => {};
  const channel = supabase.channel(`myday-${userId}`);
  for (const t of Object.values(TABLES)) {
    channel.on('postgres_changes', { event: '*', schema: 'public', table: t, filter: `user_id=eq.${userId}` }, () => scheduleCloudSync(600));
  }
  channel.subscribe();
  return () => {
    supabase.removeChannel(channel);
  };
}
