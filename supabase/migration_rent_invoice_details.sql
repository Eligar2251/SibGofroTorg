-- =========================================================
-- МИГРАЦИЯ: Реквизиты для печатных счетов за аренду и ЭЭ
-- (бланк «Счёт на оплату» в админке, модуль «Учёт аренды»)
--
-- Добавляет:
--   1. rent_tenants: полное наименование, КПП, юридический адрес
--      контрагента (покупателя в счёте). Раньше были только название
--      и ИНН — этого не хватало для печатного счёта.
--   2. rent_orgs: КПП, юридический адрес, ответственного за подписи
--      и ставку НДС по умолчанию — поставщика/получателя в счёте.
--
-- До применения миграции сайт работает без неё: значения реквизитов
-- временно хранятся в settings (rent_invoice_details_state) —
-- см. src/lib/rent.ts. Идемпотентна: безопасно запускать повторно
-- в Supabase → SQL Editor.
-- =========================================================

-- 1. Реквизиты контрагента (арендатора)
ALTER TABLE rent_tenants
  ADD COLUMN IF NOT EXISTS legal_name TEXT,
  ADD COLUMN IF NOT EXISTS kpp TEXT,
  ADD COLUMN IF NOT EXISTS address TEXT;

-- 2. Реквизиты организации-поставщика для печатного счёта
ALTER TABLE rent_orgs
  ADD COLUMN IF NOT EXISTS kpp TEXT,
  ADD COLUMN IF NOT EXISTS address TEXT,
  ADD COLUMN IF NOT EXISTS invoice_resp TEXT,
  ADD COLUMN IF NOT EXISTS invoice_vat TEXT NOT NULL DEFAULT 'none'
    CHECK (invoice_vat IN ('none', '20', '10', '0'));
