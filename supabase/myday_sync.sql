-- ============================================================================
--  My Day ↔ ענן — המשימות של My Day עצמה (לא של פנמ"צ)
--  כדי שהעוזר (Claude) יראה וישנה את My Day כמו בטלפון.
--  להדביק ב: Supabase → SQL Editor → New query → Run. בטוח להרצה חוזרת.
--  לא נוגע ב-panmatz_daily ולא בשום טבלה קיימת.
--
--  איך זה עובד:
--   • myday_tasks / myday_categories / myday_completions / myday_skips — המקור.
--     האפליקציה שולחת אליהן כל שינוי ומושכת מהן כל שינוי (שני הכיוונים).
--   • myday_agenda — "מה רואים במסך": כל הפריטים של כל יום (משימות, יומן Google,
--     פנמ"צ, claude:) כפי שהאפליקציה מחשבת אותם, 7 ימים אחורה ו-30 קדימה.
--     לקריאה בלבד: האפליקציה דורסת אותה. כדי לשנות — כותבים לטבלאות המקור.
--   • מחיקה = deleted=true (לא DELETE), כדי שהצד השני יידע.
--   • updated_at: "האחרון קובע" — עדכון עם זמן ישן יותר מהקיים לא נכתב.
-- ============================================================================

-- 1) משימות (חד-פעמיות וחוזרות)
create table if not exists public.myday_tasks (
  user_id     uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id          text        not null,               -- מזהה המשימה (למשל t_lx9k2_ab12cd)
  title       text        not null default '',
  category_id text,                               -- myday_categories.id או null
  color       text,                               -- '#RRGGBB' או null (= צבע הקטגוריה)
  notes       text,
  start_time  text,                               -- 'HH:MM' או null
  end_time    text,                               -- 'HH:MM' או null ('23:59' = "החל מ...")
  kind        text        not null default 'once' check (kind in ('once', 'recurring')),
  date        date,                               -- למשימה חד-פעמית
  rule        jsonb,                              -- למשימה חוזרת, ראו למטה
  start_date  date,                               -- למשימה חוזרת
  end_date    date,                               -- למשימה חוזרת, או null = בלי סוף
  reminder    integer,                            -- דקות לפני השעה, או null
  important   boolean     not null default false,
  deleted     boolean     not null default false,
  updated_at  timestamptz not null default now(),
  primary key (user_id, id)
);
-- rule: {"freq":"daily"} | {"freq":"weekly","days":[0..6]} (0=ראשון)
--       {"freq":"interval","every":N} | {"freq":"monthly","day":1..31}

-- 2) קטגוריות
create table if not exists public.myday_categories (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null,
  name       text        not null default '',
  color      text        not null default '#9AA0B4',
  sort       integer     not null default 0,
  deleted    boolean     not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- 3) סימוני V — לכל מופע ותאריך. item_key: 'task:<id>' למשימה, 'event:<id>' לאירוע יומן
create table if not exists public.myday_completions (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  item_key   text        not null,
  date       date        not null,
  done       boolean     not null default true,
  updated_at timestamptz not null default now(),
  primary key (user_id, item_key, date)
);

-- 4) מופעים שדולגו במשימה חוזרת ("מחיקת המופע הזה בלבד")
create table if not exists public.myday_skips (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  task_id    text        not null,
  date       date        not null,
  deleted    boolean     not null default false,  -- true = הדילוג בוטל
  updated_at timestamptz not null default now(),
  primary key (user_id, task_id, date)
);

-- 5) מה רואים במסך (לקריאה בלבד)
create table if not exists public.myday_agenda (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  date       date        not null,
  uid        text        not null,                -- מזהה הפריט באותו יום
  source     text        not null,                -- task | calendar | panmatz
  kind       text,                                -- לפנמ"צ: workout | exam | stage | task | claude
  ref_id     text,                                -- task: מזהה המשימה; panmatz: goal_id; calendar: מזהה האירוע
  title      text        not null default '',
  subtitle   text,
  start_time text,
  end_time   text,
  category   text,
  color      text,
  done       boolean     not null default false,
  important  boolean     not null default false,
  recurring  boolean     not null default false,
  deleted    boolean     not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, date, uid)
);

create index if not exists myday_tasks_user_updated on public.myday_tasks (user_id, updated_at);
create index if not exists myday_completions_user_updated on public.myday_completions (user_id, updated_at);
create index if not exists myday_agenda_user_date on public.myday_agenda (user_id, date);

-- 6) אבטחה, "האחרון קובע" ו-Realtime — לכל הטבלאות
create or replace function public.myday_last_write_wins()
returns trigger
language plpgsql
as $$
begin
  if new.updated_at < old.updated_at then
    return null; -- מדלגים על עדכון ישן
  end if;
  return new;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array['myday_tasks', 'myday_categories', 'myday_completions', 'myday_skips', 'myday_agenda'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "%s own" on public.%I', t, t);
    execute format(
      'create policy "%s own" on public.%I for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id)',
      t, t
    );
    execute format('drop trigger if exists %I on public.%I', t || '_lww', t);
    execute format(
      'create trigger %I before update on public.%I for each row execute function public.myday_last_write_wins()',
      t || '_lww', t
    );
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end;
$$;
