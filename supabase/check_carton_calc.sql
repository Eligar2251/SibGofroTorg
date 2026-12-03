-- =========================================================
-- Проверка базы калькулятора гофрокартона.
--
-- ЗАПУСК: Supabase → SQL Editor → вставить целиком → Run.
-- Скрипт ничего не меняет — только показывает, что происходит.
--
-- Скрипт нарочно написан через DO-блоки: он НИКОГДА не падает,
-- даже если таблиц ещё нет, схема старая, а в настройках битый JSON.
-- Иначе диагностика сама стала бы проблемой.
--
-- ЧТО ПРОВЕРЯЕМ
--   1. Какие таблицы калькулятора есть в базе (если их несколько —
--      значит, база пересобрана не до конца и «наложились» копии).
--   2. Есть ли строки с одинаковым идентификатором (client_id) —
--      именно из-за них запись падает с «duplicate key value».
--   3. Сколько строк в таблицах.
--   4. Что лежит в резервных копиях базы в настройках.
--   5. Есть ли строки таблиц, которых нет в настройках (при
--      пересборке они берутся из копии таблиц).
--
-- ЧТО ДЕЛАТЬ ПО РЕЗУЛЬТАТУ
--   • есть одинаковые идентификаторы (п. 2) → выполнить
--     supabase/migration_carton_calc_reset.sql: он пересоберёт
--     таблицы и вернёт базу из резервных копий;
--   • таблиц нет (п. 1 пусто) → выполнить
--     supabase/migration_carton_calc.sql (обычная миграция);
--   • таблиц несколько (п. 1) → выполнить
--     supabase/migration_carton_calc_reset.sql — он оставит только
--     одну пару таблиц.
-- =========================================================

-- ── 1. Какие таблицы калькулятора есть ─────────────────────────────
DO $tables$
DECLARE
  r RECORD;
  found INTEGER := 0;
BEGIN
  FOR r IN
    SELECT c.relname AS table_name,
           pg_size_pretty(pg_total_relation_size(c.oid)) AS size,
           (SELECT COUNT(*) FROM pg_indexes i WHERE i.tablename = c.relname) AS indexes
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind = 'r'
       AND c.relname LIKE 'carton_calc%'
     ORDER BY c.relname
  LOOP
    found := found + 1;
    RAISE NOTICE 'таблица: % (%, индексов: %)', r.table_name, r.size, r.indexes;
  END LOOP;
  IF found = 0 THEN
    RAISE NOTICE 'таблиц калькулятора нет — выполните migration_carton_calc.sql';
  ELSE
    RAISE NOTICE 'всего таблиц калькулятора: %', found;
  END IF;
END
$tables$;

-- ── 2. Одинаковые идентификаторы: листы и штанцформы ──────────────
-- Если такие строки есть — база не примет новую запись.
DO $dupes$
DECLARE
  r RECORD;
  total INTEGER := 0;
BEGIN
  IF to_regclass('public.carton_calc_sheets') IS NULL
     OR to_regclass('public.carton_calc_dies') IS NULL THEN
    RAISE NOTICE 'таблиц калькулятора нет — проверять нечего';
    RETURN;
  END IF;
  FOR r IN
    SELECT 'лист' AS что, s.client_id, COUNT(*) AS строк,
           string_agg(s.id::text, ', ' ORDER BY to_jsonb(s)->>'created_at') AS ids
      FROM carton_calc_sheets s
     WHERE NULLIF(s.client_id, '') IS NOT NULL
     GROUP BY s.client_id
    HAVING COUNT(*) > 1
    UNION ALL
    SELECT 'штанцформа', d.client_id, COUNT(*),
           string_agg(d.id::text, ', ' ORDER BY to_jsonb(d)->>'created_at')
      FROM carton_calc_dies d
     WHERE NULLIF(d.client_id, '') IS NOT NULL
     GROUP BY d.client_id
    HAVING COUNT(*) > 1
  LOOP
    total := total + 1;
    RAISE NOTICE 'дубль %: client_id=% (строк: %, id: %)',
      r.что, r.client_id, r.строк, r.ids;
  END LOOP;
  IF total = 0 THEN
    RAISE NOTICE 'одинаковых client_id нет — база примет запись';
  ELSE
    RAISE NOTICE 'всего дублей: % — выполните migration_carton_calc_reset.sql', total;
  END IF;
END
$dupes$;

-- ── 3. Сколько строк в таблицах ────────────────────────────────────
DO $counts$
DECLARE
  sheets INTEGER;
  dies INTEGER;
  sheets_with_client INTEGER;
BEGIN
  IF to_regclass('public.carton_calc_sheets') IS NULL
     OR to_regclass('public.carton_calc_dies') IS NULL THEN
    RAISE NOTICE 'таблиц калькулятора нет — считать нечего';
    RETURN;
  END IF;
  SELECT COUNT(*) INTO sheets FROM carton_calc_sheets;
  SELECT COUNT(*) INTO dies FROM carton_calc_dies;
  SELECT COUNT(*) INTO sheets_with_client
    FROM carton_calc_sheets s WHERE NULLIF(s.client_id, '') IS NOT NULL;
  RAISE NOTICE 'листов: %, штанцформ: %, листов с client_id: %',
    sheets, dies, sheets_with_client;
END
$counts$;

-- ── 4. Что лежит в резервных копиях базы в настройках ───────────────
DO $copies$
DECLARE
  st RECORD;
  doc JSONB;
  formats JSONB;
  dies JSONB;
BEGIN
  IF to_regclass('public.settings') IS NULL THEN
    RAISE NOTICE 'таблицы settings нет — резервных копий не существует';
    RETURN;
  END IF;
  FOR st IN
    SELECT key, updated_at, value FROM settings
     WHERE key IN ('carton_calc_database', 'carton_calc_database_before_reset')
     ORDER BY key
  LOOP
    BEGIN
      doc := st.value::jsonb;
    EXCEPTION WHEN OTHERS THEN
      doc := NULL;
    END;
    IF doc IS NULL OR jsonb_typeof(doc) <> 'object' THEN
      RAISE NOTICE '%: значения нет или JSON битый', st.key;
      CONTINUE;
    END IF;
    formats := COALESCE(doc->'formats', '[]'::jsonb);
    dies := COALESCE(doc->'dies', '[]'::jsonb);
    RAISE NOTICE '%: листов %, штанцформ %',
      st.key,
      CASE WHEN jsonb_typeof(formats) = 'array' THEN jsonb_array_length(formats) ELSE 0 END,
      CASE WHEN jsonb_typeof(dies) = 'array' THEN jsonb_array_length(dies) ELSE 0 END;
  END LOOP;
END
$copies$;

-- ── 5. Строки таблиц, которых нет в базе из настроек ───────────────
-- Такие строки пересборка берёт из копии таблиц — важно видеть их
-- заранее, чтобы понимать, откуда взялись лишние.
DO $extra$
DECLARE
  doc JSONB;
  formats JSONB;
  dies JSONB;
  extra INTEGER := 0;
  r RECORD;
BEGIN
  IF to_regclass('public.settings') IS NULL THEN
    RAISE NOTICE 'таблицы settings нет — сравнивать не с чем';
    RETURN;
  END IF;
  IF to_regclass('public.carton_calc_sheets') IS NULL
     OR to_regclass('public.carton_calc_dies') IS NULL THEN
    RAISE NOTICE 'таблиц калькулятора нет — сравнивать не с чем';
    RETURN;
  END IF;
  BEGIN
    SELECT value::jsonb INTO doc
      FROM settings WHERE key = 'carton_calc_database' LIMIT 1;
  EXCEPTION WHEN OTHERS THEN
    doc := NULL;
  END;
  IF doc IS NULL OR jsonb_typeof(doc) <> 'object' THEN
    RAISE NOTICE 'базы в настройках нет или JSON битый — сравнивать не с чем';
    RETURN;
  END IF;
  formats := COALESCE(doc->'formats', '[]'::jsonb);
  dies := COALESCE(doc->'dies', '[]'::jsonb);

  FOR r IN
    SELECT 'лист' AS что, s.client_id, s.name
      FROM carton_calc_sheets s
     WHERE NULLIF(s.client_id, '') IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(formats) f WHERE f->>'id' = s.client_id
       )
    UNION ALL
    SELECT 'штанцформа', d.client_id, d.name
      FROM carton_calc_dies d
     WHERE NULLIF(d.client_id, '') IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(dies) f WHERE f->>'id' = d.client_id
       )
  LOOP
    extra := extra + 1;
    RAISE NOTICE 'только в таблицах: % % (client_id=%)', r.что, r.name, r.client_id;
  END LOOP;
  IF extra = 0 THEN
    RAISE NOTICE 'таблицы и настройки совпадают — расхождений нет';
  ELSE
    RAISE NOTICE 'расхождений: % (пересборка возьмёт их из копии таблиц)', extra;
  END IF;
END
$extra$;
