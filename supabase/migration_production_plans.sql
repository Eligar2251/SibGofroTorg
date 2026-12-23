-- =========================================================
-- ПЛАНЫ НА ИЗГОТОВЛЕНИЕ (ПЛ-…)
-- План составляется отдельно и склад не трогает. Его можно провести —
-- тогда создаётся комплектация КМП-… (warehouse_assemblies) — или не
-- проводить совсем.
-- Идемпотентная миграция: безопасно запускать повторно.
-- =========================================================

CREATE TABLE IF NOT EXISTS warehouse_production_plans (
  id TEXT PRIMARY KEY,
  number INT NOT NULL DEFAULT 1,
  date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted')),
  lines JSONB NOT NULL DEFAULT '[]'::jsonb,
  comment TEXT,
  created_by TEXT,
  assembly_id TEXT,
  assembly_number INT,
  -- Номер версии: растёт с каждой записью, защищает от затирания правок.
  rev INT NOT NULL DEFAULT 1,
  -- Метка «план сейчас проводится»: защищает от двойного проведения.
  posting_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_warehouse_production_plans_number
  ON warehouse_production_plans(number DESC);

DROP TRIGGER IF EXISTS trg_warehouse_production_plans_updated ON warehouse_production_plans;
CREATE TRIGGER trg_warehouse_production_plans_updated
  BEFORE UPDATE ON warehouse_production_plans
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Доступ. RLS включён; серверу под секретным ключом открыт полный доступ.
-- Политика привязана к роли, а не к auth.role(): на своей базе (не
-- Supabase) этой функции может не быть или она вернёт пустоту.
ALTER TABLE warehouse_production_plans ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON warehouse_production_plans TO service_role;

DROP POLICY IF EXISTS wpp_service_all ON warehouse_production_plans;
CREATE POLICY wpp_service_all ON warehouse_production_plans
  FOR ALL TO service_role USING (TRUE) WITH CHECK (TRUE);

-- Если база работает по публичному ключу (на ней выполняли
-- enable_anon_access.sql), то политики sgt_anon_full получили только те
-- таблицы, что были тогда. Новой таблице её не досталось — отсюда ошибка
-- «new row violates row-level security policy». Даём ей тот же доступ,
-- что у соседних. Где публичный доступ не включали — ничего не открываем.
DO $wpp_access$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public'
       AND policyname = 'sgt_anon_full'
       AND tablename <> 'warehouse_production_plans'
  ) THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON warehouse_production_plans TO anon;
    DROP POLICY IF EXISTS sgt_anon_full ON warehouse_production_plans;
    CREATE POLICY sgt_anon_full ON warehouse_production_plans
      FOR ALL TO anon USING (TRUE) WITH CHECK (TRUE);
  END IF;
END
$wpp_access$;

-- PostgREST должен увидеть новую таблицу и права сразу.
NOTIFY pgrst, 'reload schema';

-- Итог для SQL Editor: каким ключом теперь можно сохранять планы.
SELECT CASE WHEN EXISTS (
         SELECT 1 FROM pg_policies
          WHERE schemaname = 'public'
            AND tablename = 'warehouse_production_plans'
            AND policyname = 'sgt_anon_full')
       THEN 'Планы сохраняются и по публичному, и по секретному ключу'
       ELSE 'Планы сохраняются только по секретному ключу (service_role)'
       END AS production_plans_access;
