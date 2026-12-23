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

-- Внутренний модуль: политик для anon/authenticated нет.
ALTER TABLE warehouse_production_plans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS wpp_service_all ON warehouse_production_plans;
CREATE POLICY wpp_service_all ON warehouse_production_plans
  FOR ALL USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');
