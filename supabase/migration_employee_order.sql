-- =========================================================
-- Миграция: ПОРЯДОК СОТРУДНИКОВ В ТАБЛИЦЕ ЗАРПЛАТ
--
-- ЧТО ДОБАВЛЯЕТ
--  1. employees.sort_order INTEGER — номер строки сотрудника в таблице
--     зарплат: меньше — выше. Пользователь задаёт порядок сам
--     (перетаскивает строку за ручку или двигает кнопками «выше/ниже»),
--     и он сохраняется между устройствами.
--
-- ДО ПЕРЕХОДА
--  Порядка не было: строки шли по дате создания (свежие сверху).
--  Миграция проставляет номера именно в этом порядке, поэтому при
--  переходе ничего не переставляется — таблица выглядит как прежде,
--  но порядок уже можно менять.
--
-- ИДЕМПОТЕНТНО
--  • повторный запуск ничего не ломает;
--  • номера расставляются ОДИН РАЗ: миграция запоминает метку
--    в settings и сверяется с самими номерами, поэтому повторный
--    запуск не вернёт сотрудников к сортировке по дате и не стёрёт
--    расстановку, сделанную пользователем.
--
-- Запуск: Supabase → SQL Editor → вставить целиком → Run.
-- =========================================================

-- ── 1. Номер строки ──
ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;

-- ── 2. Расстановка номеров (только при первом запуске) ──
DO $$
DECLARE
  already_done BOOLEAN := FALSE;
BEGIN
  -- Метка в settings — если таблица есть.
  IF to_regclass('public.settings') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM settings WHERE key = ''employee_order_migrated_at'')'
      INTO already_done;
  END IF;

  -- Порядок уже расставлен — не трогаем его: иначе повторный запуск
  -- миграции стёр бы ручную перестановку сотрудников.
  IF already_done THEN
    RETURN;
  END IF;

  -- Запасная проверка (если таблицы settings нет): номера проставлены,
  -- если хотя бы у одного сотрудника номер не нулевой.
  IF EXISTS (SELECT 1 FROM employees WHERE sort_order <> 0) THEN
    RETURN;
  END IF;

  -- Старый порядок: свежие сверху (ORDER BY created_at DESC в коде).
  WITH numbered AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY created_at DESC, id DESC)::int AS ord
    FROM employees
  )
  UPDATE employees e
  SET sort_order = numbered.ord
  FROM numbered
  WHERE e.id = numbered.id;

  -- Метку пишем только key и value: колонки updated_at в старой базе
  -- может не быть, а метка без неё работает ничуть не хуже. И падать
  -- из-за метки нельзя — перенос номеров важнее.
  IF to_regclass('public.settings') IS NOT NULL THEN
    BEGIN
      INSERT INTO settings (key, value)
      VALUES (
        'employee_order_migrated_at',
        to_char(NOW(), 'YYYY-MM-DD HH24:MI:SS')
      )
      ON CONFLICT DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Порядок сотрудников: метку поставить не удалось — %', SQLERRM;
    END;
  END IF;
END $$;
