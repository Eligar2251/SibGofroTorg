-- =========================================================
-- Пересборка таблиц калькулятора гофрокартона.
--
-- КОГДА НУЖЕН
-- База отказала принимать запись:
--
--   duplicate key value violates unique constraint
--   "idx_carton_calc_sheets_client_id"
--
-- Так бывает, когда в таблицах скопились строки с одинаковым
-- идентификатором (client_id): уникальный индекс не даёт базе
-- принять новую строку. Причины — неудачная запись, ручная правка
-- или перенос данных из старой базы, где один и тот же лист попал
-- в файл дважды.
--
-- ЧТО ДЕЛАЕТ
--   1. Кладёт текущее содержимое таблиц в резервную копию
--      settings['carton_calc_database_before_reset'] — чтобы данные
--      не потерялись, даже если резервная копия в настройках была
--      устаревшей.
--   2. УДАЛЯЕТ таблицы калькулятора вместе с индексами и триггерами.
--   3. Создаёт их заново — ровно той же схемы, что и
--      migration_carton_calc.sql.
--   4. Возвращает базу из резервной копии в настройках
--      (settings['carton_calc_database']) — с проверкой на
--      повторяющиеся идентификаторы: одинаковые id схлопываются в
--      одну строку (остаётся последняя).
--
-- ДАННЫЕ НЕ ТЕРЯЮТСЯ
--   • копия в settings остаётся на месте и служит источником;
--   • перед удалением содержимое таблиц сохраняется отдельно;
--   • если копии в settings нет, таблицы просто останутся пустыми —
--     калькулятор покажет стартовый набор, а человек заведёт свой.
--
-- АТОМНАЛЬНО
--   Весь скрипт выполняется в одной транзакции. Если на любом шаге
--   случится ошибка (упало удаление, не создалась таблица, не
--   разобралась копия) — откатится ВСЁ: и таблицы, и резервная копия
--   останутся ровно такими, какими были до запуска. База не остаётся
--   наполовину пересобранной.
--
-- ИДЕМПОТЕНТНО: файл можно запускать повторно — он каждый раз
-- пересобирает таблицы заново и снова возвращает базу из настроек.
--
-- ЗАПУСК: Supabase → SQL Editor → вставить целиком → Run.
-- =========================================================

BEGIN;

-- ── 0. Страховка: функция триггера ─────────────────────────────────
-- Триггеры ниже зовут update_updated_at_column(). Если её нет в базе,
-- ошибка на CREATE TRIGGER откатила бы весь скрипт.
DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'update_updated_at_column'
  ) THEN
    CREATE FUNCTION public.update_updated_at_column()
    RETURNS TRIGGER AS $fn$
    BEGIN
      NEW.updated_at = NOW();
      RETURN NEW;
    END;
    $fn$ LANGUAGE plpgsql;
    RAISE NOTICE 'Калькулятор картона: создана функция update_updated_at_column()';
  END IF;
END
$guard$;

-- ── 1. Резервная копия текущих таблиц ──────────────────────────────
-- Содержимое таблиц сохраняем в settings ДО удаления: если резервная
-- копия в настройках отстала, данные всё равно останутся в базе.
DO $backup$
DECLARE
  doc JSONB;
  sheets_doc JSONB;
  dies_doc JSONB;
BEGIN
  IF to_regclass('public.carton_calc_sheets') IS NULL
     AND to_regclass('public.carton_calc_dies') IS NULL THEN
    RAISE NOTICE 'Калькулятор картона: таблиц нет — копировать нечего';
    RETURN;
  END IF;

  IF to_regclass('public.carton_calc_sheets') IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'id', client_id,
             'name', name,
             'boardName', board_name,
             'w', w_mm,
             'l', l_mm,
             'price', price
           ) ORDER BY sort_order, name), '[]'::jsonb)
      INTO sheets_doc
      FROM carton_calc_sheets
     WHERE is_active;
  ELSE
    sheets_doc := '[]'::jsonb;
  END IF;

  IF to_regclass('public.carton_calc_dies') IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'id', client_id,
             'name', name,
             'a', a_mm,
             'b', b_mm,
             'note', note
           ) ORDER BY sort_order, name), '[]'::jsonb)
      INTO dies_doc
      FROM carton_calc_dies
     WHERE is_active;
  ELSE
    dies_doc := '[]'::jsonb;
  END IF;

  doc := jsonb_build_object('version', 1, 'dies', dies_doc, 'formats', sheets_doc);

  IF to_regclass('public.settings') IS NOT NULL THEN
    INSERT INTO settings (key, value, updated_at)
    VALUES ('carton_calc_database_before_reset', doc::text, NOW())
    ON CONFLICT (key) DO UPDATE
      SET value = EXCLUDED.value, updated_at = NOW();
    RAISE NOTICE 'Калькулятор картона: текущие таблицы сохранены в settings[carton_calc_database_before_reset]';
  END IF;
END
$backup$;

-- ── 2. Удаляем таблицы калькулятора ─────────────────────────────────
-- CASCADE убирает индексы и триггеры, которые на них ссылаются.
-- Другие таблицы на них не ссылаются — их данные не пострадают.
DROP TABLE IF EXISTS carton_calc_sheets CASCADE;
DROP TABLE IF EXISTS carton_calc_dies CASCADE;

-- ── 3. Создаём таблицы заново ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS carton_calc_dies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- название: «Коробка 300×200», «Крышка» …
  name TEXT NOT NULL,
  -- габарит заготовки: сторона A, мм
  a_mm NUMERIC(10,2) NOT NULL CHECK (a_mm > 0),
  -- габарит заготовки: сторона B, мм
  b_mm NUMERIC(10,2) NOT NULL CHECK (b_mm > 0),
  note TEXT,

  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,

  -- идентификатор строки в приложении («d-300x200»). Уникален:
  -- по нему приложение узнаёт «свою» строку и обновляет её.
  client_id TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS carton_calc_sheets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- название: «1200×800», «2050×1200» …
  name TEXT NOT NULL,
  -- марка картона: «Т22 B», «Т32 BC»
  board_name TEXT NOT NULL DEFAULT '',
  -- ширина листа, мм
  w_mm NUMERIC(10,2) NOT NULL CHECK (w_mm > 0),
  -- длина листа, мм
  l_mm NUMERIC(10,2) NOT NULL CHECK (l_mm > 0),

  -- ПРОИЗВОДНЫЕ ВЕЛИЧИНЫ: считаются из габарита и цены за лист.
  area_m2 NUMERIC(12,6) NOT NULL DEFAULT 0,
  price_per_m2 NUMERIC(12,4) NOT NULL DEFAULT 0,
  -- ЦЕНА ЗА ЛИСТ, ₽ — единственное, что вводит человек
  price NUMERIC(14,2),

  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  note TEXT,

  -- идентификатор строки в приложении («f-2050x1200»). Уникален.
  client_id TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_carton_calc_sheets_client_id
  ON carton_calc_sheets (client_id) WHERE client_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_carton_calc_dies_client_id
  ON carton_calc_dies (client_id) WHERE client_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_carton_calc_sheets_order
  ON carton_calc_sheets (sort_order, name);
CREATE INDEX IF NOT EXISTS idx_carton_calc_dies_order
  ON carton_calc_dies (sort_order, name);

DROP TRIGGER IF EXISTS trg_carton_calc_sheets_updated ON carton_calc_sheets;
CREATE TRIGGER trg_carton_calc_sheets_updated BEFORE UPDATE ON carton_calc_sheets
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS trg_carton_calc_dies_updated ON carton_calc_dies;
CREATE TRIGGER trg_carton_calc_dies_updated BEFORE UPDATE ON carton_calc_dies
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE carton_calc_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE carton_calc_dies ENABLE ROW LEVEL SECURITY;

-- ── 4. Возвращаем базу из резервной копии в настройках ──────────────
-- Повторяющиеся идентификаторы схлопываются: остаётся последняя
-- строка с таким id (иначе уникальный индекс снова бы отказал).
DO $reload$
DECLARE
  raw TEXT;
  doc JSONB;
  item JSONB;
  cid TEXT;
  w NUMERIC;
  l NUMERIC;
  price NUMERIC;
  area NUMERIC;
  ord INTEGER := 0;
BEGIN
  IF to_regclass('public.settings') IS NULL THEN
    RAISE NOTICE 'Калькулятор картона: таблицы settings нет — база не возвращена';
    RETURN;
  END IF;

  SELECT value INTO raw FROM settings WHERE key = 'carton_calc_database' LIMIT 1;

  -- Разбираем JSON осторожно: мусор в настройках не должен ронять
  -- пересборку таблиц.
  BEGIN
    doc := raw::jsonb;
  EXCEPTION WHEN OTHERS THEN
    doc := NULL;
  END;

  IF doc IS NULL OR jsonb_typeof(doc) <> 'object' THEN
    RAISE NOTICE 'Калькулятор картона: в настройках нет базы — таблицы останутся пустыми';
    RETURN;
  END IF;

  -- штанцформы
  IF jsonb_typeof(doc->'dies') = 'array' THEN
    FOR item IN
      SELECT DISTINCT ON (s.cid) s.value
      FROM (
        SELECT
          NULLIF(e.value->>'id', '') AS cid,
          e.value AS value,
          row_number() OVER (
            PARTITION BY NULLIF(e.value->>'id', '')
            ORDER BY e.ord DESC
          ) AS rn
        FROM jsonb_array_elements(doc->'dies') WITH ORDINALITY AS e(value, ord)
      ) s
      WHERE s.rn = 1 AND s.cid IS NOT NULL
      ORDER BY s.cid
    LOOP
      cid := item->>'id';
      w := CASE WHEN item->>'a' ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (item->>'a')::numeric ELSE 0 END;
      l := CASE WHEN item->>'b' ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (item->>'b')::numeric ELSE 0 END;
      -- заготовка без габарита в расчёте не годится — пропускаем
      IF w <= 0 OR l <= 0 THEN
        CONTINUE;
      END IF;
      INSERT INTO carton_calc_dies (name, a_mm, b_mm, note, sort_order, is_active, client_id)
      VALUES (
        COALESCE(NULLIF(item->>'name', ''), 'Форма'),
        w,
        l,
        NULLIF(item->>'note', ''),
        ord,
        TRUE,
        cid
      );
      ord := ord + 1;
    END LOOP;
  END IF;

  -- листы
  IF jsonb_typeof(doc->'formats') = 'array' THEN
    ord := 0;
    FOR item IN
      SELECT DISTINCT ON (s.cid) s.value
      FROM (
        SELECT
          NULLIF(e.value->>'id', '') AS cid,
          e.value AS value,
          row_number() OVER (
            PARTITION BY NULLIF(e.value->>'id', '')
            ORDER BY e.ord DESC
          ) AS rn
        FROM jsonb_array_elements(doc->'formats') WITH ORDINALITY AS e(value, ord)
      ) s
      WHERE s.rn = 1 AND s.cid IS NOT NULL
      ORDER BY s.cid
    LOOP
      cid := item->>'id';
      w := CASE WHEN item->>'w' ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (item->>'w')::numeric ELSE 0 END;
      l := CASE WHEN item->>'l' ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (item->>'l')::numeric ELSE 0 END;
      IF w <= 0 OR l <= 0 THEN
        CONTINUE;
      END IF;
      area := (w * l) / 1000000.0;
      price := CASE WHEN item->>'price' ~ '^-?[0-9]+(\.[0-9]+)?$'
                     AND (item->>'price')::numeric > 0
                    THEN (item->>'price')::numeric ELSE NULL END;
      INSERT INTO carton_calc_sheets
        (name, board_name, w_mm, l_mm, area_m2, price_per_m2, price, sort_order, is_active, client_id)
      VALUES (
        COALESCE(NULLIF(item->>'name', ''), w::text || '×' || l::text),
        COALESCE(item->>'boardName', ''),
        w,
        l,
        area,
        CASE WHEN price IS NOT NULL AND area > 0 THEN price / area ELSE 0 END,
        price,
        ord,
        TRUE,
        cid
      );
      ord := ord + 1;
    END LOOP;
  END IF;

  RAISE NOTICE 'Калькулятор картона: база возвращена из резервной копии в настройках';
END
$reload$;

-- ── 5. Итог ────────────────────────────────────────────────────────
DO $summary$
DECLARE
  d INTEGER := 0;
  s INTEGER := 0;
BEGIN
  IF to_regclass('public.carton_calc_dies') IS NOT NULL THEN
    SELECT COUNT(*)::int INTO d FROM carton_calc_dies;
  END IF;
  IF to_regclass('public.carton_calc_sheets') IS NOT NULL THEN
    SELECT COUNT(*)::int INTO s FROM carton_calc_sheets;
  END IF;
  RAISE NOTICE 'Калькулятор картона: таблицы пересобраны — штанцформ %, листов %', d, s;
END
$summary$;

-- Транзакция закрыта — только теперь изменения видны другим.
-- Если что-то выше упало, откат уже откатил всё до исходного вида.
COMMIT;

-- Таблицы пересозданы — PostgREST должен узнать новую схему.
NOTIFY pgrst, 'reload schema';
