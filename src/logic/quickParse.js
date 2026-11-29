// הוספה מהירה בכתיבה חופשית: "ראשון 1100 להירשם למכון" → יום ראשון הקרוב, 11:00, "להירשם למכון".
// צורות נתמכות: [יום] שעה טקסט. היום: ראשון…שבת / א׳…ש׳ / היום / מחר / מחרתיים (אפשר עם "יום" או "ב").
// השעה: 1100 / 11:00 / 930 / 9:30 / 11 (עם "בשעה" או "ב" לפניה). בלי שעה — זו לא תזכורת, לא מפרשים.
import { addDays, keyToDate } from './dates';

const DAYS = [
  ['ראשון', "א'", 'א׳'],
  ['שני', "ב'", 'ב׳'],
  ['שלישי', "ג'", 'ג׳'],
  ['רביעי', "ד'", 'ד׳'],
  ['חמישי', "ה'", 'ה׳'],
  ['שישי', "ו'", 'ו׳'],
  ['שבת', "ש'", 'ש׳'],
];
const RELATIVE = { היום: 0, מחר: 1, מחרתיים: 2 };

function readDay(word) {
  const w = word.replace(/^(יום|ב-?)/, '') || word;
  if (w in RELATIVE) return { offset: RELATIVE[w] };
  for (let i = 0; i < DAYS.length; i++) if (DAYS[i].includes(w)) return { weekday: i };
  return null;
}

function readTime(word) {
  let m = /^(\d{1,2}):(\d{2})$/.exec(word) || /^(\d{1,2})(\d{2})$/.exec(word);
  if (!m) {
    const h = /^(\d{1,2})$/.exec(word);
    if (!h) return null;
    m = [word, h[1], '00'];
  }
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

// מחזיר { date, time, title } או null אם הטקסט לא בפורמט
export function parseQuick(text, today, nowMinutes = 0) {
  const words = String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length < 2) return null;
  let i = 0;
  let day = null;
  // "יום ראשון" כשתי מילים
  if (words[0] === 'יום' && words[1] && readDay(words[1])) {
    day = readDay(words[1]);
    i = 2;
  } else if (readDay(words[0]) && words[1] && (readTime(words[1]) || /^(בשעה|ב-?\d)/.test(words[1]))) {
    day = readDay(words[0]);
    i = 1;
  }
  let w = words[i];
  if (w === 'בשעה' || w === 'ב-' || w === 'ב') w = words[++i];
  else if (w && /^ב-?\d/.test(w)) w = w.replace(/^ב-?/, '');
  // שעה בת ספרה או שתיים בלי יום לפניה ("5 דקות לרוץ") — לא מפרשים, כדי לא לטעות
  if (!w || (!day && /^\d{1,2}$/.test(w))) return null;
  const time = readTime(w);
  if (!time) return null;
  const title = words
    .slice(i + 1)
    .join(' ')
    .trim();
  if (!title) return null;

  let date;
  if (!day) {
    date = toMin(time) > nowMinutes ? today : addDays(today, 1); // השעה עברה — מחר
  } else if (day.offset != null) {
    date = addDays(today, day.offset);
  } else {
    const diff = (day.weekday - keyToDate(today).getDay() + 7) % 7;
    date = addDays(today, diff === 0 && toMin(time) <= nowMinutes ? 7 : diff); // היום והשעה עברה — בשבוע הבא
  }
  return { date, time, title };
}
