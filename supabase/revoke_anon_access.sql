-- =========================================================
-- Откат доступа по публичному ключу.
--
-- ЗАПУСК: на своей базе → SQL Editor → вставить целиком → Run.
--
-- Что делает:
--   1. Убирает разрешающие политики RLS, созданные для anon
--      (supabase/enable_anon_access.sql).
--   2. Отзывает права anon на таблицы, последовательности и
--      служебные функции.
--
-- ПОСЛЕ ОТКАТА
--   Приложение снова не сможет читать служебные таблицы по
--   публичному ключу — понадобится секретный ключ (service_role).
--   Публичное чтение каталога (товары, категории) может закрыться:
--   права на него выдаёт общая миграция. Если это произошло —
--   выполните supabase/FULL_DATABASE_MIGRATION.sql заново: она
--   идемпотентна и вернёт публичные политики.
--
-- СКРИПТ ИДЕМПОТЕНТЕН.
-- =========================================================

-- ── 1. Убираем политики для anon ───────────────────────────────────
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
  LOOP
    BEGIN
      EXECUTE format('DROP POLICY IF EXISTS sgt_anon_full ON public.%I', t.table_name);
      done := done + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'не удалось убрать политику с %: %', t.table_name, SQLERRM;
    END;
  END LOOP;
  RAISE NOTICE 'политики сняты с % таблиц', done;
END
$policies$;

-- ── 2. Отзываем права ──────────────────────────────────────────────
REVOKE SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public FROM anon;

DO $defaults$
BEGIN
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM anon';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE USAGE, SELECT ON SEQUENCES FROM anon';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'не удалось отозвать права по умолчанию: %', SQLERRM;
END
$defaults$;

-- ── 3. Отзываем права на служебные функции ─────────────────────────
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
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM anon', fn.signature);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'не удалось отозвать права на %: %', fn.signature, SQLERRM;
    END;
  END LOOP;
END
$functions$;

-- ── 4. Обновляем описание схемы PostgREST ──────────────────────────
NOTIFY pgrst, 'reload schema';

-- Если публичное чтение каталога перестало работать — верните его
-- общей миграцией:
--   supabase/FULL_DATABASE_MIGRATION.sql (идемпотентна).
