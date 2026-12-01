-- =========================================================
-- Миграция: КАЛЬКУЛЯТОР ГОФРОКАРТОНА — ЛИСТЫ И ШТАНЦФОРМЫ
--
-- Калькулятор гофрокартона (админка → «Инструменты» → «Калькулятор
-- картона», /carton-calc) хранит базу в двух таблицах:
--
--  1. carton_calc_dies   — ШТАНЦФОРМЫ: название и габарит заготовки
--     (A×B, мм). Ровно то, что сохраняет человек: «Коробка 300×200».
--
--  2. carton_calc_sheets — ЛИСТЫ: название, марка картона, габарит
--     (W×L, мм) и цена за лист.
--
-- ЧЕЛОВЕК ВВОДИТ ТОЛЬКО: название, марку, габарит и цену за лист.
-- Всё остальное считается само:
--   площадь листа  = W × L / 1e6
--   цена за м²     = цена листа ÷ площадь листа
--   коробок с листа= раскладка заготовок по габариту
-- Площадь и цена за м² хранятся в базе как производные — сервер
-- пересчитывает их при каждой записи, поэтому в базе они всегда
-- соответствуют габариту и цене и не могут «разъехаться».
--
-- ОТДЕЛЬНОЙ ТАБЛИЦЫ «МАРКИ КАРТОНА» НЕТ. Марка живёт прямо в строке
-- листа: «Т32 BC». Иначе цена за м² лежала бы в одном месте, а цена
-- за лист — в другом, и они расходились бы. Марку при желании можно
-- вбить один раз в строке листа, а дальше она просто подписана.
--
-- ПРАВА
-- Пишем только серверные маршруты через service_role (getAdminDb),
-- поэтому RLS включаем без политик — как у home_tiles, die_calc_* и
-- остальных служебных таблиц. Ключ anon лежит в JS-бандле сайта и виден
-- любому посетителю, поэтому таблицы не должны быть доступны через
-- PostgREST.
--
-- ИДЕМПОТЕНТНО: можно запускать повторно.
--   • таблицы создаются через IF NOT EXISTS;
--   • недостающие колонки добавляются через ADD COLUMN IF NOT EXISTS;
--   • перенос старых данных выполняется один раз (метка
--     carton_calc_migrated_v2_at + проверка «таблицы не пусты»).
-- Повторный запуск ничего не дублирует.
--
-- ЗАПУСК: Supabase → SQL Editor → вставить целиком → Run.
--
-- ПЕРЕНОС СТАРЫХ ДАННЫХ
-- До этой миграции база калькулятора лежала одной записью в settings
-- под ключом carton_calc_database (JSON). Здесь она переносится в
-- таблицы: справочники становятся настоящими строками, по которым
-- можно фильтровать и считать отчёты.
--
-- Перенос умеет и старую форму базы (с марками картона отдельно):
-- если у листа нет своей цены, а его марка есть среди старых марок,
-- цена листа считается как «цена за м² × площадь листа». Так ничего
-- не теряется при переезде со старой схемы.
--
-- Понимаются три вида старой базы:
--   1. наш формат — {version, dies, formats};
--   2. формат с марками отдельно — {boards, dies, formats}: цена листа
--      считается из цены за м² своей марки;
--   3. файл СТАРОЙ программы калькулятора (version 2) —
--      {app, entries, priceLists, calcs, fields}. Листы в нём лежат
--      в «entries», а если их нет — в «priceLists[].entries» (прайсы
--      по маркам картона; марка листа — название прайса). Такой файл
--      раньше молча превращался в пустую базу: листы просто терялись.
--      Теперь они переезжают в таблицы как есть.
--
-- Если записи в settings нет или она битая — переносим пустоту,
-- таблицы остаются пустыми, а калькулятор подставит значения по
-- умолчанию.
--
-- ИДЕНТИФИКАТОР СТРОКИ
-- У каждой перенесённой строки запоминается client_id — идентификатор
-- строки в приложении. По нему приложение узнаёт «свою» строку при
-- следующей записи и обновляет её, а не создаёт рядом новую.
-- =========================================================

-- ── 0. Страховка: функция триггера ──────────────────────────────────
-- Триггеры ниже зовут update_updated_at_column(). В базе, собранной из
-- старой схемы, этой функции может не оказаться — тогда ошибка на
-- CREATE TRIGGER откатывала бы весь скрипт и таблицы не появлялись бы
-- вовсе. Поэтому функцию создаём, если её нет.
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

-- ── 1. Штанцформы (габариты заготовок) ─────────────────────────────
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

-- Таблица могла остаться от прошлой версии миграции — там не было
-- колонок note / sort_order / is_active. Без них CREATE TRIGGER ниже
-- упал бы с «column does not exist», а ошибка откатила бы ВЕСЬ скрипт:
-- таблицы не появились бы вовсе, и приложение писало бы «таблиц
-- калькулятора картона нет в базе». Поэтому доводим структуру ДО
-- создания триггеров и индексов.
ALTER TABLE carton_calc_dies ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE carton_calc_dies ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE carton_calc_dies ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE carton_calc_dies ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE carton_calc_dies ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
-- Идентификатор строки в приложении — произвольная строка («d-300x200»),
-- в базе — UUID. Если в старой таблице id был текстом, приводим его к
-- UUID: иначе вставка упала бы с «invalid input syntax for type uuid».
DO $dies_id$
DECLARE
  pk TEXT;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'carton_calc_dies'
      AND column_name = 'id' AND data_type <> 'uuid'
  ) THEN
    -- Первичный ключ может называться как угодно («dies_pkey»,
    -- «carton_calc_dies_pkey»): убираем ВСЕ, иначе новый ключ не
    -- добавится («multiple primary keys are not allowed»).
    FOR pk IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = 'carton_calc_dies'::regclass AND c.contype = 'p'
    LOOP
      EXECUTE format('ALTER TABLE carton_calc_dies DROP CONSTRAINT %I', pk);
    END LOOP;
    ALTER TABLE carton_calc_dies DROP COLUMN IF EXISTS id;
    ALTER TABLE carton_calc_dies ADD COLUMN id UUID DEFAULT gen_random_uuid();
    UPDATE carton_calc_dies SET id = gen_random_uuid() WHERE id IS NULL;
    ALTER TABLE carton_calc_dies ALTER COLUMN id SET NOT NULL;
    ALTER TABLE carton_calc_dies ADD PRIMARY KEY (id);
    RAISE NOTICE 'Калькулятор картона: id штанцформ приведён к UUID';
  END IF;
END
$dies_id$;

CREATE INDEX IF NOT EXISTS idx_carton_calc_dies_order
  ON carton_calc_dies (sort_order, name);

DROP TRIGGER IF EXISTS trg_carton_calc_dies_updated ON carton_calc_dies;
CREATE TRIGGER trg_carton_calc_dies_updated BEFORE UPDATE ON carton_calc_dies
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE carton_calc_dies ENABLE ROW LEVEL SECURITY;

-- ── 2. Листы ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS carton_calc_sheets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- название: «1200×800», «2050×1200» …
  name TEXT NOT NULL,
  -- марка картона: «Т22 B», «Т32 BC» (справочно: как подписать лист)
  board_name TEXT NOT NULL DEFAULT '',
  -- ширина листа, мм
  w_mm NUMERIC(10,2) NOT NULL CHECK (w_mm > 0),
  -- длина листа, мм
  l_mm NUMERIC(10,2) NOT NULL CHECK (l_mm > 0),

  -- ПРОИЗВОДНЫЕ ВЕЛИЧИНЫ. Их пересчитывает сервер при записи.
  -- площадь листа, м² (W×L/1e6)
  area_m2 NUMERIC(12,6) NOT NULL DEFAULT 0,
  -- цена за 1 м², ₽ (цена листа ÷ площадь)
  price_per_m2 NUMERIC(12,4) NOT NULL DEFAULT 0,
  -- ЦЕНА ЗА ЛИСТ, ₽ — единственное, что вводит человек
  price NUMERIC(14,2),

  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  note TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Таблица могла остаться от прошлой версии миграции: там были
-- закупочная цена листа и не было цены за м². Доводим структуру.
ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS board_name TEXT NOT NULL DEFAULT '';
ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS price NUMERIC(14,2);
ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS price_per_m2 NUMERIC(12,4) NOT NULL DEFAULT 0;
ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS area_m2 NUMERIC(12,6) NOT NULL DEFAULT 0;
-- Колонки, без которых не отработал бы перенос из settings.
ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS w_mm NUMERIC(10,2);
ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS l_mm NUMERIC(10,2);
-- Закупочная цена листа больше не используется: человек задаёт цену
-- за лист, а всё остальное считается.
ALTER TABLE carton_calc_sheets DROP COLUMN IF EXISTS purchase_price;

-- Как и у штанцформ: доводим старую таблицу до нужного вида ДО
-- триггеров, иначе весь скрипт откатился бы.
ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
-- client_id — идентификатор строки в приложении. Он не меняется при
-- перезаписи базы, поэтому по нему приложение узнаёт «свою» строку и
-- обновляет её, а не плодит новые. Без него каждое сохранение создавало
-- бы новые строки, а старые оставались бы в базе.
ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS client_id TEXT;
ALTER TABLE carton_calc_dies ADD COLUMN IF NOT EXISTS client_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_carton_calc_sheets_client_id
  ON carton_calc_sheets (client_id) WHERE client_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_carton_calc_dies_client_id
  ON carton_calc_dies (client_id) WHERE client_id IS NOT NULL;

DO $sheets_id$
DECLARE
  pk TEXT;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'carton_calc_sheets'
      AND column_name = 'id' AND data_type <> 'uuid'
  ) THEN
    FOR pk IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = 'carton_calc_sheets'::regclass AND c.contype = 'p'
    LOOP
      EXECUTE format('ALTER TABLE carton_calc_sheets DROP CONSTRAINT %I', pk);
    END LOOP;
    ALTER TABLE carton_calc_sheets DROP COLUMN IF EXISTS id;
    ALTER TABLE carton_calc_sheets ADD COLUMN id UUID DEFAULT gen_random_uuid();
    UPDATE carton_calc_sheets SET id = gen_random_uuid() WHERE id IS NULL;
    ALTER TABLE carton_calc_sheets ALTER COLUMN id SET NOT NULL;
    ALTER TABLE carton_calc_sheets ADD PRIMARY KEY (id);
    RAISE NOTICE 'Калькулятор картона: id листов приведён к UUID';
  END IF;
END
$sheets_id$;

CREATE INDEX IF NOT EXISTS idx_carton_calc_sheets_order
  ON carton_calc_sheets (sort_order, name);

DROP TRIGGER IF EXISTS trg_carton_calc_sheets_updated ON carton_calc_sheets;
CREATE TRIGGER trg_carton_calc_sheets_updated BEFORE UPDATE ON carton_calc_sheets
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE carton_calc_sheets ENABLE ROW LEVEL SECURITY;

-- ── 3. Таблица марок картона больше не нужна ────────────────────────
-- Марка картона теперь живёт в строке листа (board_name).
-- Старую таблицу убираем, чтобы её данные не выглядели как рабочие.
-- CASCADE нужен, чтобы убрать таблицу, на которую ссылаются чужие
-- внешние ключи: без него DROP падал бы и откатывал весь скрипт.
DROP TABLE IF EXISTS carton_calc_boards CASCADE;

-- ── 4. Перенос старой базы из settings ──────────────────────────────
-- Старая база — одна запись settings['carton_calc_database'] с JSON:
--   {"version":1,"dies":[...],"formats":[...]}
-- Разбираем её на части и раскладываем по таблицам. Всё в одном
-- DO-блоке: без него между SELECT и INSERT могла бы вклиниться
-- чужая транзакция, и таблицы остались бы наполовину перенесёнными.
-- Числа достаём осторожно: мусор (пустая строка, «abc») → 0, а не ошибка.
-- Одна битая запись не должна срывать всю миграцию. CASE в PostgreSQL
-- вычисляется лениво, поэтому приведение к numeric выполняется только
-- когда значение действительно похоже на число.
--
-- ПОВТОРНЫЙ ЗАПУСК БЕЗОПАСЕН. Перенос делается один раз:
--   1) в settings ставится метка carton_calc_migrated_v2_at;
--   2) если таблицы уже не пусты, перенос не выполняется вовсе.
-- Без этих проверок повторный запуск добавил бы те же штанцформы и
-- листы второй раз — база удваивалась бы с каждым запуском.
DO $carton_calc$
DECLARE
  raw TEXT;
  doc JSONB;
  item JSONB;
  price_list JSONB;
  board_prices JSONB := '{}'::jsonb;
  board TEXT;
  w NUMERIC;
  l NUMERIC;
  price NUMERIC;
  price_per_m2 NUMERIC;
  n INTEGER;
BEGIN
  -- Нет таблицы settings — переносить нечего.
  IF to_regclass('public.settings') IS NULL THEN
    RETURN;
  END IF;

  -- Перенос уже выполнялся — второй раз не повторяем.
  IF EXISTS (SELECT 1 FROM settings WHERE key = 'carton_calc_migrated_v2_at') THEN
    RAISE NOTICE 'Калькулятор картона: перенос уже выполнялся — пропускаем';
    RETURN;
  END IF;

  -- В таблицах уже есть строки. Значит, база либо уже перенесена, либо
  -- её заполнили вручную. В любом случае повторный перенос только
  -- продублировал бы записи. Метку всё равно ставим, чтобы следующий
  -- запуск тоже ничего не делал.
  IF EXISTS (SELECT 1 FROM carton_calc_dies)
     OR EXISTS (SELECT 1 FROM carton_calc_sheets) THEN
    RAISE NOTICE 'Калькулятор картона: таблицы не пусты — перенос пропущен';
    BEGIN
      INSERT INTO settings (key, value)
        VALUES ('carton_calc_migrated_v2_at', to_char(NOW(), 'YYYY-MM-DD HH24:MI:SS'))
        ON CONFLICT DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Калькулятор картона: метку переноса поставить не удалось — %', SQLERRM;
    END;
    RETURN;
  END IF;

  SELECT value INTO raw FROM settings WHERE key = 'carton_calc_database' LIMIT 1;

  -- Разбираем старый JSON. Если он битый или его нет — просто
  -- переносим пустоту: лучше пустые таблицы, чем сорванная миграция.
  BEGIN
    doc := raw::jsonb;
  EXCEPTION WHEN OTHERS THEN
    doc := NULL;
  END;

  IF doc IS NOT NULL AND jsonb_typeof(doc) = 'object' THEN

  -- Цены марок картона из старой базы: имя → цена за м². Нужны, чтобы
  -- листам без своей цены посчитать цену за лист.
  IF jsonb_typeof(doc->'boards') = 'array' THEN
    FOR item IN SELECT * FROM jsonb_array_elements(doc->'boards') LOOP
      IF COALESCE(item->>'name','') <> '' THEN
        board_prices := board_prices || jsonb_build_object(
          item->>'name',
          CASE WHEN item->>'pricePerM2' ~ '^-?[0-9]+(\.[0-9]+)?$'
               THEN (item->>'pricePerM2')::numeric ELSE 0 END
        );
      END IF;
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
      INSERT INTO carton_calc_dies (name, a_mm, b_mm, note, sort_order, is_active, client_id)
      VALUES (
        COALESCE(NULLIF(item->>'name',''), 'Форма'),
        w,
        l,
        NULLIF(item->>'note',''),
        0,
        TRUE,
        NULLIF(item->>'id','')
      );
    END LOOP;
  END IF;

  -- листы
  IF jsonb_typeof(doc->'formats') = 'array' THEN
    FOR item IN SELECT * FROM jsonb_array_elements(doc->'formats') LOOP
      -- старая запись: {id,name,boardName,w,l,price}
      w := CASE WHEN item->>'w' ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN (item->>'w')::numeric ELSE 0 END;
      l := CASE WHEN item->>'l' ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN (item->>'l')::numeric ELSE 0 END;
      IF w <= 0 OR l <= 0 THEN
        CONTINUE;
      END IF;

      -- Цена листа: своя, а если её нет (0 — значит «не задана») —
      -- из марки картона (цена за м² × площадь листа). Так листы со
      -- старой схемы получают цену и не остаются с нулями.
      price := CASE WHEN item->>'price' ~ '^-?[0-9]+(\.[0-9]+)?$'
                     AND (item->>'price')::numeric > 0
                    THEN (item->>'price')::numeric ELSE NULL END;
      IF price IS NULL THEN
        price := CASE
          WHEN COALESCE(board_prices ->> COALESCE(item->>'boardName',''), '') ~ '^-?[0-9]+(\.[0-9]+)?$'
          THEN (board_prices ->> COALESCE(item->>'boardName',''))::numeric
                * (w * l) / 1000000.0
          ELSE NULL
        END;
      END IF;

      INSERT INTO carton_calc_sheets
        (name, board_name, w_mm, l_mm, area_m2, price_per_m2, price, sort_order, is_active, client_id)
      VALUES (
        COALESCE(NULLIF(item->>'name',''), w::text || '×' || l::text),
        COALESCE(item->>'boardName',''),
        w,
        l,
        (w * l) / 1000000.0,
        CASE WHEN price IS NOT NULL AND (w * l) > 0
             THEN price / ((w * l) / 1000000.0) ELSE 0 END,
        price,
        0,
        TRUE,
        NULLIF(item->>'id','')
      );
    END LOOP;
  END IF;

  -- Файл СТАРОЙ программы калькулятора (version 2). В нём нет полей
  -- «formats»: листы лежат в «entries», а если их нет — в
  -- «priceLists[].entries» (прайсы по маркам картона). Штанцформ в таком
  -- файле нет: заготовки задавались в самом расчёте.
  --
  -- Раньше такой файл молча превращался в пустую базу: приложение не
  -- знало про «entries» и подставляло значения по умолчанию. Теперь
  -- листы из старого файла переезжают в таблицы, как есть.
  IF jsonb_typeof(doc->'entries') = 'array' THEN
    FOR item IN SELECT * FROM jsonb_array_elements(doc->'entries') LOOP
      w := CASE WHEN item->>'w' ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN (item->>'w')::numeric ELSE 0 END;
      l := CASE WHEN item->>'l' ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN (item->>'l')::numeric ELSE 0 END;
      IF w <= 0 OR l <= 0 THEN
        CONTINUE;
      END IF;

      -- Цена за лист: своя, а если её нет — цена за м² из марки
      -- (марка в старом файле — это название прайса, его в «entries»
      -- нет, поэтому берём цену за м², если она записана прямо в листе).
      price := CASE WHEN item->>'price' ~ '^-?[0-9]+(\.[0-9]+)?$'
                     AND (item->>'price')::numeric > 0
                    THEN (item->>'price')::numeric ELSE NULL END;
      price_per_m2 := CASE WHEN item->>'pricePerM2' ~ '^-?[0-9]+(\.[0-9]+)?$'
                            AND (item->>'pricePerM2')::numeric > 0
                           THEN (item->>'pricePerM2')::numeric ELSE NULL END;
      IF price IS NULL AND price_per_m2 IS NOT NULL THEN
        price := price_per_m2 * (w * l) / 1000000.0;
      END IF;

      INSERT INTO carton_calc_sheets
        (name, board_name, w_mm, l_mm, area_m2, price_per_m2, price, sort_order, is_active, client_id)
      VALUES (
        COALESCE(NULLIF(item->>'name',''), w::text || '×' || l::text),
        COALESCE(NULLIF(item->>'boardName',''), COALESCE(NULLIF(item->>'board',''), '')),
        w,
        l,
        (w * l) / 1000000.0,
        CASE WHEN price IS NOT NULL AND (w * l) > 0
             THEN price / ((w * l) / 1000000.0) ELSE 0 END,
        price,
        0,
        TRUE,
        NULLIF(item->>'id','')
      );
    END LOOP;
  END IF;

  -- Прайсы старой программы: каждый прайс — марка картона, а записи
  -- внутри — листы этой марки (габарит и цена).
  IF jsonb_typeof(doc->'priceLists') = 'array' THEN
    FOR price_list IN SELECT * FROM jsonb_array_elements(doc->'priceLists') LOOP
      IF jsonb_typeof(price_list->'entries') IS DISTINCT FROM 'array' THEN
        CONTINUE;
      END IF;
      board := COALESCE(
        NULLIF(price_list->>'name',''),
        NULLIF(price_list->>'board',''),
        NULLIF(price_list->>'boardName',''),
        ''
      );
      FOR item IN SELECT * FROM jsonb_array_elements(price_list->'entries') LOOP
        w := CASE WHEN item->>'w' ~ '^-?[0-9]+(\.[0-9]+)?$'
                  THEN (item->>'w')::numeric ELSE 0 END;
        l := CASE WHEN item->>'l' ~ '^-?[0-9]+(\.[0-9]+)?$'
                  THEN (item->>'l')::numeric ELSE 0 END;
        IF w <= 0 OR l <= 0 THEN
          CONTINUE;
        END IF;

        price := CASE WHEN item->>'price' ~ '^-?[0-9]+(\.[0-9]+)?$'
                       AND (item->>'price')::numeric > 0
                      THEN (item->>'price')::numeric ELSE NULL END;
        price_per_m2 := CASE WHEN item->>'pricePerM2' ~ '^-?[0-9]+(\.[0-9]+)?$'
                              AND (item->>'pricePerM2')::numeric > 0
                             THEN (item->>'pricePerM2')::numeric ELSE NULL END;
        IF price IS NULL AND price_per_m2 IS NOT NULL THEN
          price := price_per_m2 * (w * l) / 1000000.0;
        END IF;

        INSERT INTO carton_calc_sheets
          (name, board_name, w_mm, l_mm, area_m2, price_per_m2, price, sort_order, is_active, client_id)
        VALUES (
          COALESCE(NULLIF(item->>'name',''), w::text || '×' || l::text),
          board,
          w,
          l,
          (w * l) / 1000000.0,
          CASE WHEN price IS NOT NULL AND (w * l) > 0
               THEN price / ((w * l) / 1000000.0) ELSE 0 END,
          price,
          0,
          TRUE,
          NULLIF(item->>'id','')
        );
      END LOOP;
    END LOOP;
  END IF;

  END IF;  -- конец «если старый JSON разобран»

  -- Метка: перенос выполнен, повторный запуск ничего не добавит.
  -- Пишем только key и value: колонки updated_at в старой базе может
  -- не быть, а метка без неё работает ничуть не хуже.
  BEGIN
    INSERT INTO settings (key, value)
      VALUES ('carton_calc_migrated_v2_at', to_char(NOW(), 'YYYY-MM-DD HH24:MI:SS'))
      ON CONFLICT DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Калькулятор картона: метку переноса поставить не удалось — %', SQLERRM;
  END;

  SELECT COUNT(*) INTO n FROM carton_calc_sheets;
  RAISE NOTICE 'Калькулятор картона: перенесено из settings — листов %, штанцформ %',
    n,
    (SELECT COUNT(*) FROM carton_calc_dies);
END
$carton_calc$;

-- ── 5. Производные величины пересчитываем ─────────────────────────
-- Площадь и цена за м² считаются сервером при записи, но если строки
-- появились иначе (перенос, правка в SQL Editor) — приводим их в
-- соответствие сейчас.
UPDATE carton_calc_sheets
SET area_m2 = (w_mm * l_mm) / 1000000.0,
    price_per_m2 = CASE
      WHEN (w_mm * l_mm) > 0 AND price IS NOT NULL AND price > 0
      THEN price / ((w_mm * l_mm) / 1000000.0)
      ELSE 0
    END
WHERE area_m2 IS DISTINCT FROM (w_mm * l_mm) / 1000000.0
   OR price_per_m2 IS DISTINCT FROM (
        CASE
          WHEN (w_mm * l_mm) > 0 AND price IS NOT NULL AND price > 0
          THEN price / ((w_mm * l_mm) / 1000000.0)
          ELSE 0
        END);

-- ── 6. Старая запись в settings ─────────────────────────────────────
-- Запись settings['carton_calc_database'] оставляем: она не мешает
-- (калькулятор читает таблицы), но и не удаляется — на случай отката,
-- когда таблицы пришлось бы пересоздавать. Страница калькулятора
-- перестаёт в неё писать сразу после применения миграции.
--
-- Метка carton_calc_migrated_v2_at: по ней видно, что перенос уже
-- выполнялся, и повторный запуск миграции ничего не добавит в таблицы.

-- ── 7. Итог: что получилось ──────────────────────────────────────────
-- Эти сообщения видны в выводе SQL Editor — сразу понятно, что миграция
-- отработала и сколько данных перенесено.
DO $report$
DECLARE
  dies_count INTEGER := 0;
  sheets_count INTEGER := 0;
BEGIN
  IF to_regclass('public.carton_calc_dies') IS NOT NULL THEN
    SELECT COUNT(*) INTO dies_count FROM carton_calc_dies;
  END IF;
  IF to_regclass('public.carton_calc_sheets') IS NOT NULL THEN
    SELECT COUNT(*) INTO sheets_count FROM carton_calc_sheets;
  END IF;
  RAISE NOTICE 'Калькулятор картона готов: штанцформ %, листов %', dies_count, sheets_count;
END
$report$;
