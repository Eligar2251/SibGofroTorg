-- =========================================================
-- Проверка базы для переноса данных (Supabase #2).
--
-- ЗАПУСК: на НОВОЙ базе → Supabase → SQL Editor → вставить целиком → Run.
--
-- ЧТО ПРОВЕРЯЕМ
--   1. Есть ли служебные функции переноса (их создаёт общая миграция
--      supabase/FULL_DATABASE_MIGRATION.sql):
--        sgt_export_app_data  — снимок всех таблиц public;
--        sgt_restore_app_data — транзакционная замена данных.
--      Если их нет — миграция выполнена не полностью: выполните
--      FULL_DATABASE_MIGRATION.sql ещё раз.
--   2. Кому выданы эти функции: только service_role. Если ключ,
--      указанный в админке, публичный (anon) — служебных функций
--      в списке не будет, даже когда они есть в базе.
--   3. Сколько таблиц приложения создано.
--
-- В КОНЦЕ СКРИПТА — обновление описания схемы PostgREST.
--   PostgREST кэширует список таблиц и функций. Если миграцию
--   выполнили, а описание схемы не обновилось, база выглядит
--   «миграция не применена», хотя всё на месте. Строка
--   NOTIFY pgrst, 'reload schema'; обновляет кэш.
--   (SQL Editor на Supabase обычно делает это сам, но после
--   большой миграции лучше не полагаться на автосрабатывание.)
-- =========================================================

-- ── 1. Служебные функции переноса ───────────────────────────────────
SELECT
  p.proname AS функция,
  pg_get_function_identity_arguments(p.oid) AS аргументы,
  has_function_privilege('service_role', p.oid, 'EXECUTE') AS доступна_service_role,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS доступна_anon,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS доступна_пользователю
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('sgt_export_app_data', 'sgt_restore_app_data')
ORDER BY p.proname;

-- ── 2. Все служебные функции (для полной картины) ──────────────────
SELECT p.proname AS функция
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname LIKE 'sgt\_%'
ORDER BY p.proname;

-- ── 3. Сколько таблиц приложения создано ───────────────────────────
SELECT COUNT(*)::int AS таблиц_приложения
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_type = 'BASE TABLE';

-- ── 4. Ключевые таблицы на месте? ──────────────────────────────────
SELECT
  to_regclass('public.products') IS NOT NULL AS есть_товары,
  to_regclass('public.admins') IS NOT NULL AS есть_админы,
  to_regclass('public.settings') IS NOT NULL AS есть_настройки,
  to_regclass('public.carton_calc_sheets') IS NOT NULL AS есть_калькулятор;

-- ── 5. Обновляем описание схемы PostgREST ──────────────────────────
-- После этой строки админка должна увидеть базу как «готова».
NOTIFY pgrst, 'reload schema';
