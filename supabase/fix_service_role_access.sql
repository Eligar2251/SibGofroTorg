-- =========================================================
-- Правка доступа служебной роли на своём PostgreSQL (например, Beget).
--
-- ЗАПУСК: на «второй» базе → SQL Editor → вставить целиком → Run.
--
-- ЧТО ПОЛОЖИЛОСЬ НЕ ТАК
-- Общая миграция создаёт на обычном PostgreSQL роли anon / authenticated /
-- service_role — такими же, как в Supabase. Но в Supabase у service_role
-- есть право обходить RLS (BYPASSRLS), а у созданной нами роли — нет.
--
-- Что из этого следует:
--   • 46 таблиц из 60 имеют RLS включённым и без единой политики;
--     для такой таблицы роль без BYPASSRLS видит НОЛЬ строк — всегда.
--   • сайт показывает пустые таблицы, хотя в базе данные есть.
--
-- Второй момент: PostgREST переключает роль на роль из JWT. Если его
-- пользователь не является членом service_role, переключиться нельзя.
-- На Supabase этим занимается роль authenticator, на своём сервере —
-- обычно сам postgres; скрипт выдаёт роли всем, кто сейчас подключён.
--
-- ЧТО ДЕЛАЕТ СКРИПТ
--   1. Создаёт роли, если их нет.
--   2. Выдаёт service_role право BYPASSRLS (как в Supabase).
--   3. Выдаёт роли anon / authenticated / service_role пользователю
--      PostgREST (кто сейчас подключён к базе).
--   4. Выдаёт service_role права на служебные функции переноса.
--   5. Обновляет описание схемы PostgREST.
--
-- СКРИПТ ИДЕМПОТЕНТЕН: его можно выполнять повторно.
-- =========================================================

-- ── 1. Роли ─────────────────────────────────────────────────────────
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
    RAISE NOTICE 'создана роль anon';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
    RAISE NOTICE 'создана роль authenticated';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN;
    RAISE NOTICE 'создана роль service_role';
  END IF;
END
$roles$;

-- ── 2. service_role должна обходить RLS, как в Supabase ────────────
-- Без этого таблицы с включённым RLS и без политик пусты для всех:
-- «в базе данные есть, на сайте их нет».
DO $bypass$
DECLARE
  has_bypass BOOLEAN;
BEGIN
  SELECT rolbypassrls INTO has_bypass
    FROM pg_roles WHERE rolname = 'service_role';
  IF has_bypass IS TRUE THEN
    RAISE NOTICE 'service_role уже обходит RLS — всё в порядке';
  ELSE
    BEGIN
      EXECUTE 'ALTER ROLE service_role BYPASSRLS';
      RAISE NOTICE 'service_role получила BYPASSRLS';
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'не удалось выдать BYPASSRLS: %', SQLERRM;
    END;
  END IF;
END
$bypass$;

-- ── 3. PostgREST должен уметь переключиться на service_role ────────
-- Роль из JWT он берёт через SET ROLE — а для этого пользователь
-- подключения должен быть членом роли. На Supabase это authenticator,
-- на своём сервере — обычно postgres или отдельный sgt_user.
DO $grants$
DECLARE
  usr TEXT;
BEGIN
  FOR usr IN
    SELECT DISTINCT usename
      FROM pg_stat_activity
     WHERE datname = current_database()
       AND usename IS NOT NULL
       AND usename <> current_user
       AND usename NOT IN ('anon', 'authenticated', 'service_role')
  LOOP
    BEGIN
      EXECUTE format('GRANT anon TO %I', usr);
      EXECUTE format('GRANT authenticated TO %I', usr);
      EXECUTE format('GRANT service_role TO %I', usr);
      RAISE NOTICE 'роли выданы пользователю %', usr;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'не удалось выдать роли пользователю %: %', usr, SQLERRM;
    END;
  END LOOP;

  -- Роль authenticator (как в Supabase) — если она есть.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
    BEGIN
      EXECUTE 'GRANT anon TO authenticator';
      EXECUTE 'GRANT authenticated TO authenticator';
      EXECUTE 'GRANT service_role TO authenticator';
      RAISE NOTICE 'роли выданы authenticator';
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'не удалось выдать роли authenticator: %', SQLERRM;
    END;
  END IF;
END
$grants$;

-- ── 4. Права на служебные функции переноса ──────────────────────────
DO $functions$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS signature
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN (
         'sgt_export_app_data', 'sgt_restore_app_data',
         'sgt_pc_backup_enable', 'sgt_pc_backup_disable',
         'sgt_pc_backup_snapshot', 'sgt_pc_backup_changes',
         'sgt_pc_backup_prune', 'sgt_pc_apply_changes'
       )
  LOOP
    BEGIN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn.signature);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'не удалось выдать права на %: %', fn.signature, SQLERRM;
    END;
  END LOOP;
END
$functions$;

-- ── 5. Проверка: видно ли теперь данные ─────────────────────────────
DO $check$
DECLARE
  total INTEGER := 0;
  hidden INTEGER := 0;
  t RECORD;
  n INTEGER;
BEGIN
  FOR t IN
    SELECT c.relname AS table_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind = 'r'
       AND c.relrowsecurity
  LOOP
    total := total + 1;
    BEGIN
      EXECUTE format('SET LOCAL ROLE service_role');
      EXECUTE format('SELECT count(*) FROM public.%I', t.table_name) INTO n;
    EXCEPTION WHEN OTHERS THEN
      n := 0;
    END;
    IF n = 0 THEN
      hidden := hidden + 1;
    END IF;
  END LOOP;
  RAISE NOTICE 'таблиц с RLS: %, из них пустых для service_role: %', total, hidden;
  IF hidden > 0 THEN
    RAISE NOTICE 'Пустые таблицы без строк — это нормально. Проверьте, что BYPASSRLS выдан: SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname = ''service_role'';';
  END IF;
END
$check$;

-- ── 6. Обновляем описание схемы PostgREST ──────────────────────────
NOTIFY pgrst, 'reload schema';
