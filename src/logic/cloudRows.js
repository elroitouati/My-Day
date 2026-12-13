// סנכרון My Day ↔ ענן: לוגיקה טהורה (בלי רשת ובלי מסד נתונים) — מכוסה בבדיקות.
// כל רשומה מקבלת "חתימה" (signature) של השדות שלה. השוואת חתימות אומרת מה השתנה:
//   מקומי ≠ מה שנשלח לאחרונה  → צריך לשלוח
//   מרוחק ≠ מה שנשלח לאחרונה, ומקומי לא השתנה → צריך להחיל אצלנו
// מחיקה עוברת כ-deleted=true (בהשלמה: done=false), כדי שהצד השני יידע.

export const TABLES = {
  tasks: 'myday_tasks',
  categories: 'myday_categories',
  completions: 'myday_completions',
  skips: 'myday_skips',
};
export const AGENDA_TABLE = 'myday_agenda';

const nz = (v) => (v === '' || v === undefined ? null : v);

// JSON יציב (מפתחות ממוינים) — jsonb בשרת משנה את סדר המפתחות
export function stableJson(v) {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

function ruleObject(rule) {
  if (!rule) return null;
  if (typeof rule === 'string') {
    try {
      return JSON.parse(rule);
    } catch {
      return null;
    }
  }
  return rule;
}

// ---------------------------------------------------------------------------
//  צורה אחידה לכל סוג — אותה צורה משורה מקומית ומשורה מהשרת
// ---------------------------------------------------------------------------
export const shape = {
  tasks: (r) => ({
    id: r.id,
    title: r.title || '',
    category_id: nz(r.category_id),
    color: nz(r.color),
    notes: nz(r.notes),
    start_time: nz(r.start_time),
    end_time: nz(r.end_time),
    kind: r.kind === 'recurring' ? 'recurring' : 'once',
    date: nz(r.date),
    rule: ruleObject(r.rule),
    start_date: nz(r.start_date),
    end_date: nz(r.end_date),
    reminder: r.reminder === null || r.reminder === undefined || r.reminder === '' ? null : Number(r.reminder),
    important: !!r.important,
  }),
  categories: (r) => ({ id: r.id, name: r.name || '', color: r.color || '#9AA0B4', sort: Number(r.sort) || 0 }),
  completions: (r) => ({ item_key: r.item_key, date: r.date }),
  skips: (r) => ({ task_id: r.task_id, date: r.date }),
};

export const keyOf = {
  tasks: (r) => r.id,
  categories: (r) => r.id,
  completions: (r) => `${r.item_key}|${r.date}`,
  skips: (r) => `${r.task_id}|${r.date}`,
};

// האם השורה מהשרת היא "מחיקה"
export function isGone(table, r) {
  if (table === 'completions') return r.done === false;
  return !!r.deleted;
}

export const DELETED_SIG = '∅';
export function sigOf(table, r) {
  if (!r) return undefined;
  return stableJson(shape[table](r));
}
export function remoteSig(table, r) {
  return isGone(table, r) ? DELETED_SIG : sigOf(table, r);
}

// שורה לשליחה לשרת
export function toRemote(table, local) {
  const s = shape[table](local);
  if (table === 'completions') return { ...s, done: true };
  return { ...s, deleted: false };
}
export function tombstone(table, key) {
  if (table === 'completions') {
    const [item_key, date] = splitKey(key);
    return { item_key, date, done: false };
  }
  if (table === 'skips') {
    const [task_id, date] = splitKey(key);
    return { task_id, date, deleted: true };
  }
  return { id: key, deleted: true };
}
function splitKey(key) {
  const i = key.lastIndexOf('|');
  return [key.slice(0, i), key.slice(i + 1)];
}

// ---------------------------------------------------------------------------
//  החלטות
// ---------------------------------------------------------------------------
// מה לעשות בשורה שהגיעה מהשרת:
//   'skip'  — זה מה שכבר שלחנו/קיבלנו (הד), או ששני הצדדים השתנו: המקומי יישלח ויזכה
//   'same'  — שני הצדדים כבר זהים (רק לרשום שזה מה שיש בשרת)
//   'apply' — להחיל אצלנו (עדכון או מחיקה)
export function decideRemote(rSig, localSig, pushedSig) {
  if (rSig === pushedSig) return 'skip';
  if (rSig === (localSig ?? DELETED_SIG)) return 'same';
  if (localSig === pushedSig || (localSig === undefined && pushedSig === DELETED_SIG)) return 'apply';
  if (pushedSig === undefined && localSig === undefined) return 'apply'; // חדש מהשרת
  return 'skip';
}

// מה לשלוח: כל רשומה מקומית שהחתימה שלה שונה ממה שנשלח, ומחיקה לכל מה שנשלח ונעלם
export function planPush(table, localRows, pushed) {
  const out = [];
  const seen = new Set();
  for (const r of localRows) {
    const k = keyOf[table](r);
    seen.add(k);
    const s = sigOf(table, r);
    if (pushed[k] !== s) out.push({ key: k, sig: s, row: toRemote(table, r) });
  }
  for (const [k, s] of Object.entries(pushed)) {
    if (seen.has(k) || s === DELETED_SIG) continue;
    out.push({ key: k, sig: DELETED_SIG, row: tombstone(table, k) });
  }
  return out;
}

// ---------------------------------------------------------------------------
//  "מה רואים במסך" — שורות myday_agenda מפריטי הימים
// ---------------------------------------------------------------------------
export function agendaRows(byDate) {
  const out = [];
  for (const [date, items] of Object.entries(byDate || {})) {
    for (const it of items) {
      out.push({
        date,
        uid: it.uid,
        source: it.source,
        kind: it.panmatzKind || null,
        ref_id: it.id != null ? String(it.id) : null,
        title: it.title || '',
        subtitle: it.subtitle || null,
        start_time: it.startTime || null,
        end_time: it.endTime || null,
        category: it.categoryName || null,
        color: it.color || null,
        done: !!it.done,
        important: !!it.important,
        recurring: !!it.recurring,
      });
    }
  }
  return out;
}
export const agendaKey = (r) => `${r.date}|${r.uid}`;
export const agendaSig = (r) => stableJson(r);
