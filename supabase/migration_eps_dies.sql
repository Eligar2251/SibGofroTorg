-- =========================================================
-- ШТАНЦФОРМЫ ИЗ ФАЙЛОВ EPS (пробная вкладка)
-- Развёртка хранится линиями в миллиметрах: drawing — виды линий и пути,
-- summary — посчитанные размеры заготовки, биговки, площадь, товары,
-- для которых эта заготовка (summary.productIds, id из products), и работа
-- за одну коробку в рублях (summary.work).
-- Идемпотентная миграция: безопасно запускать повторно.
-- =========================================================

CREATE TABLE IF NOT EXISTS eps_dies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  file_name TEXT NOT NULL DEFAULT '',
  -- Множитель к размерам файла: 1 — чертёж в натуральную величину.
  scale DOUBLE PRECISION NOT NULL DEFAULT 1 CHECK (scale > 0),
  -- Габарит развёртки, мм (уже с учётом scale).
  w_mm NUMERIC(10,2) NOT NULL DEFAULT 0,
  h_mm NUMERIC(10,2) NOT NULL DEFAULT 0,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  drawing JSONB NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_eps_dies_name ON eps_dies(name);

DROP TRIGGER IF EXISTS trg_eps_dies_updated ON eps_dies;
CREATE TRIGGER trg_eps_dies_updated
  BEFORE UPDATE ON eps_dies
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Доступ. RLS включён; серверу под секретным ключом открыт полный доступ.
-- Политика привязана к роли, а не к auth.role(): на своей базе (не
-- Supabase) этой функции может не быть или она вернёт пустоту.
ALTER TABLE eps_dies ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON eps_dies TO service_role;

DROP POLICY IF EXISTS eps_dies_service_all ON eps_dies;
CREATE POLICY eps_dies_service_all ON eps_dies
  FOR ALL TO service_role USING (TRUE) WITH CHECK (TRUE);

-- Если база работает по публичному ключу (на ней выполняли
-- enable_anon_access.sql), то политики sgt_anon_full получили только те
-- таблицы, что были тогда. Новой таблице её не досталось — отсюда ошибка
-- «new row violates row-level security policy». Даём ей тот же доступ,
-- что у соседних. Где публичный доступ не включали — ничего не открываем.
DO $eps_dies_access$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public'
       AND policyname = 'sgt_anon_full'
       AND tablename <> 'eps_dies'
  ) THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON eps_dies TO anon;
    DROP POLICY IF EXISTS sgt_anon_full ON eps_dies;
    CREATE POLICY sgt_anon_full ON eps_dies
      FOR ALL TO anon USING (TRUE) WITH CHECK (TRUE);
  END IF;
END
$eps_dies_access$;

-- PostgREST должен увидеть новую таблицу и права сразу.
NOTIFY pgrst, 'reload schema';

-- Итог для SQL Editor: каким ключом теперь можно сохранять штанцы.
SELECT CASE WHEN EXISTS (
         SELECT 1 FROM pg_policies
          WHERE schemaname = 'public'
            AND tablename = 'eps_dies'
            AND policyname = 'sgt_anon_full')
       THEN 'Штанцы из EPS сохраняются и по публичному, и по секретному ключу'
       ELSE 'Штанцы из EPS сохраняются только по секретному ключу (service_role)'
       END AS eps_dies_access;
