// רענון מלא: יומן, פנמ"צ, סנכרון המשימות לענן, התראות וווידג'ט. נקרא בפתיחת האפליקציה ובמשימת הרקע.
import { refreshCalendarCache } from './calendar';
import { syncPanmatz } from './panmatzSync';
import { rescheduleNotifications } from './notifications';
import { refreshWidget } from '../widget/update';
import { emitDataChanged, coalesce } from './events';
import { syncCloud } from './cloudSync';

export const fullRefresh = coalesce(async () => {
  await Promise.allSettled([refreshCalendarCache(), syncPanmatz()]);
  await syncCloud().catch(() => {}); // המשימות של My Day ↔ ענן (אחרי היומן ופנמ"צ, כדי ש"מה רואים במסך" יהיה מלא)
  emitDataChanged();
  await Promise.allSettled([refreshWidget(), rescheduleNotifications()]);
});
