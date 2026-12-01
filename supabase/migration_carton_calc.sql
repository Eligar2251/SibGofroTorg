-- =========================================================
-- Миграция: КАЛЬКУЛЯТОР ГОФРОКАРТОНА — БАЗА МАРОК, ШТАНЦФОРМ И ЛИСТОВ
--
-- Калькулятор гофрокартона (админка → «Инструменты» → «Калькулятор
-- картона», /carton-calc) хранит базу в трёх таблицах:
--
--  1. carton_calc_boards  — МАРКИ КАРТОНА: название, цена за м²,
--     закупочная цена за м², гофра, число слоёв, толщина.
--     Закупочная цена нужна, чтобы считать себестоимость коробки и
--     наценку, а не только продажную цену за м².
--
--  2. carton_calc_dies    — ШТАНЦФОРМЫ: название и габарит заготовки
--     (A×B, мм). Ровно то, что сохраняет человек: «Коробка 300×200».
--
--  3. carton_calc_sheets  — ФОРМАТЫ ЛИСТА: название, габарит (W×L, мм)
--     и площадь в м². Площадь — производная (W×L/1e6), но она хранится
--     явно: в бэкапах её видно своими глазами, и по ней сверяют, что
--     лист изготовлен правильно. В базе также лежат закупочная и
--     продажная цены листа — их можно задать вручную, если цена за
--     м² не совпадает с фактической (акция, отходы, разные марки).
--
-- Все три таблицы — справочники: их набор небольшой, он меняется
-- редко, но должен быть один на всю компанию (а не в браузере у
-- каждого), иначе два менеджера посчитают одну коробку по-разному.
--
-- ПРАВА
-- Пишем только серверные маршруты через service_role (getAdminDb),
-- поэтому RLS включаем без политик — как у home_tiles, die_calc_* и
-- остальных служебных таблиц. Ключ anon лежит в JS-бандле сайта и виден
-- любому посетителю, поэтому таблицы не должны быть доступны через
-- PostgREST.
--
-- ИДЕМПОТЕНТНО: можно запускать повторно — таблицы создаются через
-- IF NOT EXISTS, а перенос старых данных выполняется один раз (метка
-- carton_calc_migrated_at + проверка «таблицы не пусты»). Повторный
-- запуск ничего не дублирует.
-- Запуск: Supabase → SQL Editor → вставить целиком → Run.
--
-- ПЕРЕНОС СТАРЫХ ДАННЫХ
-- До этой миграции база калькулятора лежала одной записью в settings
-- под ключом carton_calc_database (JSON). Здесь она переносится в
-- таблицы: справочники становятся настоящими строками, по которым
-- можно фильтровать и считать отчёты. Если записи в settings нет или
-- она битая — переносим пустоту, таблицы остаются пустыми, а
-- калькулятор подставит свои значения по умолчанию.
-- =========================================================

-- ── 1. Марки картона ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS carton_calc_boards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- марка: «Т22 B», «Т23 C» …
  name TEXT NOT NULL,
  -- цена продажи за 1 м², ₽
  price_per_m2 NUMERIC(12,2) NOT NULL DEFAULT 0,
  -- закупочная цена за 1 м², ₽ (для себестоимости и наценки)
  purchase_per_m2 NUMERIC(12,2) NOT NULL DEFAULT 0,
  -- тип гофры: B, C, E, BC …
  wave TEXT NOT NULL DEFAULT '',
  -- число слоёв: 3, 5 …
  layers INTEGER NOT NULL DEFAULT 0,
  -- толщина, мм (для справки)
  thickness_mm NUMERIC(8,2),

  -- порядок в справочнике и пометка «видно в списке»
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  note TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_carton_calc_boards_order
  ON carton_calc_boards (sort_order, name);

DROP TRIGGER IF EXISTS trg_carton_calc_boards_updated ON carton_calc_boards;
CREATE TRIGGER trg_carton_calc_boards_updated BEFORE UPDATE ON carton_calc_boards
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE carton_calc_boards ENABLE ROW LEVEL SECURITY;

-- ── 2. Штанцформы (габариты заготовок) ─────────────────────────────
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

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_carton_calc_dies_order
  ON carton_calc_dies (sort_order, name);

DROP TRIGGER IF EXISTS trg_carton_calc_dies_updated ON carton_calc_dies;
CREATE TRIGGER trg_carton_calc_dies_updated BEFORE UPDATE ON carton_calc_dies
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE carton_calc_dies ENABLE ROW LEVEL SECURITY;

-- ── 3. Форматы листа ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS carton_calc_sheets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- название: «1200×800», «2050×1200» …
  name TEXT NOT NULL,
  -- ширина листа, мм
  w_mm NUMERIC(10,2) NOT NULL CHECK (w_mm > 0),
  -- длина листа, мм
  l_mm NUMERIC(10,2) NOT NULL CHECK (l_mm > 0),
  -- площадь листа, м² (W×L/1e6; заполняется при записи)
  area_m2 NUMERIC(12,6) NOT NULL DEFAULT 0,
  -- закупочная цена листа, ₽ (0 — считать из марки картона)
  purchase_price NUMERIC(14,2),
  -- продажная цена листа, ₽ (0 — считать из марки картона)
  price NUMERIC(14,2),
  -- марка картона по умолчанию для этого формата (справочно)
  board_name TEXT,

  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  note TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_carton_calc_sheets_order
  ON carton_calc_sheets (sort_order, name);

DROP TRIGGER IF EXISTS trg_carton_calc_sheets_updated ON carton_calc_sheets;
CREATE TRIGGER trg_carton_calc_sheets_updated BEFORE UPDATE ON carton_calc_sheets
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE carton_calc_sheets ENABLE ROW LEVEL SECURITY;

-- ── 4. Перенос старой базы из settings ──────────────────────────────
-- Старая база — одна запись settings['carton_calc_database'] с JSON:
--   {"version":1,"boards":[...],"dies":[...],"formats":[...]}
-- Разбираем её на части и раскладываем по таблицам. Всё в одном
-- DO-блоке: без него между SELECT и INSERT могла бы вклиниться
-- чужая транзакция, и таблицы остались бы наполовину перенесёнными.
-- Числа достаём осторожно: мусор (пустая строка, «abc») → 0, а не ошибка.
-- Одна битая запись не должна срывать всю миграцию. CASE в PostgreSQL
-- вычисляется лениво, поэтому приведение к numeric выполняется только
-- когда значение действительно похоже на число.
--
-- ПОВТОРНЫЙ ЗАПУСК БЕЗОПАСЕН. Перенос делается один раз:
--   1) в settings ставится метка carton_calc_migrated_at;
--   2) если таблицы уже не пусты, перенос не выполняется вовсе.
-- Без этих проверок повторный запуск добавил бы те же марки, штанцформы
-- и листы второй раз — база удваивалась бы с каждым запуском.
DO $carton_calc$
DECLARE
  raw TEXT;
  doc JSONB;
  item JSONB;
  w NUMERIC;
  l NUMERIC;
  n INTEGER;
BEGIN
  -- Нет таблицы settings — переносить нечего.
  IF to_regclass('public.settings') IS NULL THEN
    RETURN;
  END IF;

  -- Перенос уже выполнялся — второй раз не повторяем.
  IF EXISTS (SELECT 1 FROM settings WHERE key = 'carton_calc_migrated_at') THEN
    RAISE NOTICE 'Калькулятор картона: перенос уже выполнялся — пропускаем';
    RETURN;
  END IF;

  -- В таблицах уже есть строки. Значит, база либо уже перенесена, либо
  -- её заполнили вручную. В любом случае повторный перенос только
  -- продублировал бы записи.
  IF EXISTS (SELECT 1 FROM carton_calc_boards)
     OR EXISTS (SELECT 1 FROM carton_calc_dies)
     OR EXISTS (SELECT 1 FROM carton_calc_sheets) THEN
    INSERT INTO settings (key, value, updated_at)
      VALUES ('carton_calc_migrated_at', to_char(NOW(), 'YYYY-MM-DD HH24:MI:SS'), NOW())
      ON CONFLICT (key) DO NOTHING;
    RAISE NOTICE 'Калькулятор картона: таблицы не пусты — перенос пропущен';
    RETURN;
  END IF;

  SELECT value INTO raw FROM settings WHERE key = 'carton_calc_database';
  IF raw IS NULL OR raw = '' THEN
    -- Переносить нечего, но метку ставим: пустой перенос — тоже перенос.
    INSERT INTO settings (key, value, updated_at)
      VALUES ('carton_calc_migrated_at', to_char(NOW(), 'YYYY-MM-DD HH24:MI:SS'), NOW())
      ON CONFLICT (key) DO NOTHING;
    RETURN;
  END IF;

  BEGIN
    doc := raw::jsonb;
  EXCEPTION WHEN OTHERS THEN
    -- битый JSON — переносить нечего, таблицы останутся пустыми
    INSERT INTO settings (key, value, updated_at)
      VALUES ('carton_calc_migrated_at', to_char(NOW(), 'YYYY-MM-DD HH24:MI:SS'), NOW())
      ON CONFLICT (key) DO NOTHING;
    RETURN;
  END IF;

  IF jsonb_typeof(doc) <> 'object' THEN
    INSERT INTO settings (key, value, updated_at)
      VALUES ('carton_calc_migrated_at', to_char(NOW(), 'YYYY-MM-DD HH24:MI:SS'), NOW())
      ON CONFLICT (key) DO NOTHING;
    RETURN;
  END IF;

  -- марки картона
  IF jsonb_typeof(doc->'boards') = 'array' THEN
    FOR item IN SELECT * FROM jsonb_array_elements(doc->'boards') LOOP
      -- старая запись: {id,name,pricePerM2,wave,layers}
      INSERT INTO carton_calc_boards
        (name, price_per_m2, purchase_per_m2, wave, layers, sort_order, is_active)
      VALUES (
        COALESCE(NULLIF(item->>'name',''), 'Картон'),
        CASE WHEN item->>'pricePerM2' ~ '^-?[0-9]+(\.[0-9]+)?$'
             THEN (item->>'pricePerM2')::numeric ELSE 0 END,
        CASE WHEN item->>'purchasePerM2' ~ '^-?[0-9]+(\.[0-9]+)?$'
             THEN (item->>'purchasePerM2')::numeric ELSE 0 END,
        COALESCE(item->>'wave',''),
        CASE WHEN item->>'layers' ~ '^-?[0-9]+$'
             THEN (item->>'layers')::int ELSE 0 END,
        0,
        TRUE
      );
    END LOOP;
  END IF;

  -- штанцформы
  IF jsonb_typeof(doc->'dies') = 'array' THEN
    FOR item IN SELECT * FROM jsonb_array_elements(doc->'dies') LOOP
      -- старая запись: {id,name,a,b,note}
      w := CASE WHEN item->>'a' ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN (item->>'a')::numeric ELSE 0 END;
      l := CASE WHEN item->>'b' ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN (item->>'b')::numeric ELSE 0 END;
      -- заготовка без габарита в расчёте не годится — пропускаем
      IF w <= 0 OR l <= 0 THEN
        CONTINUE;
      END IF;
      INSERT INTO carton_calc_dies (name, a_mm, b_mm, note, sort_order, is_active)
      VALUES (
        COALESCE(NULLIF(item->>'name',''), 'Форма'),
        w,
        l,
        NULLIF(item->>'note',''),
        0,
        TRUE
      );
    END LOOP;
  END IF;

  -- форматы листа
  IF jsonb_typeof(doc->'formats') = 'array' THEN
    FOR item IN SELECT * FROM jsonb_array_elements(doc->'formats') LOOP
      -- старая запись: {id,name,w,l}
      w := CASE WHEN item->>'w' ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN (item->>'w')::numeric ELSE 0 END;
      l := CASE WHEN item->>'l' ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN (item->>'l')::numeric ELSE 0 END;
      IF w <= 0 OR l <= 0 THEN
        CONTINUE;
      END IF;
      INSERT INTO carton_calc_sheets
        (name, w_mm, l_mm, area_m2, sort_order, is_active)
      VALUES (
        COALESCE(NULLIF(item->>'name',''), w::text || '×' || l::text),
        w,
        l,
        (w * l) / 1000000.0,
        0,
        TRUE
      );
    END LOOP;
  END IF;

  -- Метка: перенос выполнен, повторный запуск ничего не добавит.
  INSERT INTO settings (key, value, updated_at)
    VALUES ('carton_calc_migrated_at', to_char(NOW(), 'YYYY-MM-DD HH24:MI:SS'), NOW())
    ON CONFLICT (key) DO NOTHING;

  SELECT COUNT(*) INTO n FROM carton_calc_boards;
  RAISE NOTICE 'Калькулятор картона: перенесено из settings — марок %, штанцформ %, листов %',
    n,
    (SELECT COUNT(*) FROM carton_calc_dies),
    (SELECT COUNT(*) FROM carton_calc_sheets);
END
$carton_calc$;

-- ── 5. Старый ключ больше не нужен ──────────────────────────────────
-- Запись settings['carton_calc_database'] оставляем: она не мешает
-- (калькулятор читает таблицы), но и не удаляется — на случай отката,
-- когда таблицы пришлось бы пересоздавать. Страница калькулятора
-- перестаёт в неё писать сразу после применения миграции.
--
-- Вторая запись — метка carton_calc_migrated_at: по ней видно, что
-- перенос уже выполнялся, и повторный запуск миграции ничего не
-- добавит в таблицы.
