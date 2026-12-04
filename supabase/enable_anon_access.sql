-- =========================================================
-- Доступ к своей базе (Beget) по ПУБЛИЧНОМУ ключу.
--
-- ЗАПУСК: на своей базе → SQL Editor → вставить целиком → Run.
--
-- КОГДА НУЖЕН
-- У вас есть только адрес базы и публичный ключ (роль anon).
-- Секретного ключа (service_role) нет и взять его неоткуда.
-- Тогда приложение читает базу как анонимный посетитель:
--   • 46 таблиц из 60 имеют RLS включённым и без политик — anon
--     видит в них НОЛЬ строк, поэтому сайт показывает пустые
--     разделы, хотя данные в базе есть;
--   • служебные функции переноса отозваны у anon — перенос и
--     зеркало не работают.
--
-- ЧТО ДЕЛАЕТ СКРИПТ
--   1. Выдаёт роли anon права на все таблицы, последовательности
--      и служебные функции — приложение сможет читать и писать.
--   2. Создаёт для anon разрешающую политику RLS на каждой таблице
--      с включённым RLS (RLS остаётся включённым — для других ролей
--      ничего не меняется).
--   3. Обновляет описание схемы PostgREST.
--
-- БЕЗОПАСНОСТЬ
--   После скрипта публичный ключ даёт полный доступ к базе. Это
--   нормально, только если ключ нигде не опубликован: приложение
--   держит его на сервере и в браузер его не отдаёт.
--
--   Если база видна из интернета (у неё свой домен) — помните:
--  anyone, кто узнает ключ, сможет читать и менять данные.
--   Отменить скрипт можно файлом supabase/revoke_anon_access.sql.
--
-- СКРИПТ ИДЕМПОТЕНТЕН: его можно выполнять повторно.
-- =========================================================

-- ── 1. Права на схему, таблицы и последовательности ─────────────────
GRANT USAGE ON SCHEMA public TO anon;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO anon;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon;

-- Будущие таблицы (их создаёт миграция) — тоже сразу доступны.
DO $defaults$
BEGIN
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO anon';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'не удалось выдать права по умолчанию: %', SQLERRM;
END
$defaults$;

-- ── 2. Служебные функции переноса и зеркала ─────────────────────────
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
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon', fn.signature);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'не удалось выдать права на %: %', fn.signature, SQLERRM;
    END;
  END LOOP;
END
$functions$;

-- ── 3. Политика RLS для anon на каждой таблице с RLS ───────────────
-- RLS остаётся включённым: политика открывает доступ только роли
-- anon, остальные роли работают как раньше.
DO $policies$
DECLARE
  t RECORD;
  done INTEGER := 0;
BEGIN
  FOR t IN
    SELECT c.relname AS table_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind = 'r'
       AND c.relrowsecurity
  LOOP
    BEGIN
      EXECUTE format('DROP POLICY IF EXISTS sgt_anon_full ON public.%I', t.table_name);
      EXECUTE format(
        'CREATE POLICY sgt_anon_full ON public.%I FOR ALL TO anon USING (TRUE) WITH CHECK (TRUE)',
        t.table_name
      );
      done := done + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'не удалось выдать политику для %: %', t.table_name, SQLERRM;
    END;
  END LOOP;
  RAISE NOTICE 'политики для anon созданы на % таблицах', done;
END
$policies$;

-- ── 4. Обновляем описание схемы PostgREST ──────────────────────────
NOTIFY pgrst, 'reload schema';

-- ── 5. Проверка: видно ли теперь данные под anon ───────────────────
DO $check$
DECLARE
  t RECORD;
  n INTEGER;
  visible INTEGER := 0;
  total INTEGER := 0;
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
      EXECUTE format('SET LOCAL ROLE anon');
      EXECUTE format('SELECT count(*) FROM public.%I', t.table_name) INTO n;
    EXCEPTION WHEN OTHERS THEN
      n := 0;
    END;
    IF n > 0 THEN
      visible := visible + 1;
    END IF;
  END LOOP;
  RAISE NOTICE 'таблиц с RLS: %, из них с видимыми для anon строками: %', total, visible;
  RAISE NOTICE 'Теперь обновите панель: «Обновить» — база должна стать «готова».';
END
$check$;
