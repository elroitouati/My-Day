import { parseQuick } from '../src/logic/quickParse';

// 2026-11-29 הוא יום ראשון
const SUN = '2026-11-29';
const at = (h, m = 0) => h * 60 + m;

test('the example from the request', () => {
  expect(parseQuick('ראשון 1100 להירשם למכון', SUN, at(9))).toEqual({ date: SUN, time: '11:00', title: 'להירשם למכון' });
});

test('same weekday after the time has passed → next week', () => {
  expect(parseQuick('ראשון 1100 להירשם למכון', SUN, at(12)).date).toBe('2026-12-06');
});

test('weekday names, letters and "יום X"', () => {
  expect(parseQuick('שלישי 9:30 רופא שיניים', SUN, 0)).toEqual({ date: '2026-12-01', time: '09:30', title: 'רופא שיניים' });
  expect(parseQuick("ה' 1800 אימון", SUN, 0).date).toBe('2026-12-03');
  expect(parseQuick('יום שישי 14:00 קניות לשבת', SUN, 0).date).toBe('2026-12-04');
  expect(parseQuick('בשבת 1000 לקרוא', SUN, 0).date).toBe('2026-12-05');
});

test('relative days and time forms', () => {
  expect(parseQuick('מחר 930 להתקשר לסבתא', SUN, 0)).toEqual({ date: '2026-11-30', time: '09:30', title: 'להתקשר לסבתא' });
  expect(parseQuick('היום בשעה 20 לשלוח מייל', SUN, 0)).toEqual({ date: SUN, time: '20:00', title: 'לשלוח מייל' });
  expect(parseQuick('מחרתיים ב-8:15 טסט', SUN, 0).date).toBe('2026-12-01');
});

test('time only: today, or tomorrow if passed', () => {
  expect(parseQuick('1700 לאסוף חבילה', SUN, at(10)).date).toBe(SUN);
  expect(parseQuick('0800 לאסוף חבילה', SUN, at(10)).date).toBe('2026-11-30');
});

test('not a reminder → null', () => {
  expect(parseQuick('ללמוד גמרא', SUN, 0)).toBeNull();
  expect(parseQuick('5 דקות מדיטציה', SUN, 0)).toBeNull();
  expect(parseQuick('ראשון 2500 משהו', SUN, 0)).toBeNull();
  expect(parseQuick('שני דברים לקנות', SUN, 0)).toBeNull();
  expect(parseQuick('ראשון 1100', SUN, 0)).toBeNull();
});
