-- =========================================================
-- Миграция: массовые скидки — округление цены и даты акции.
-- Заполняются из админки «Массовые скидки» (и из формы товара):
--   discount_rounding — округление цены со скидкой: 0.5 или 1 (₽);
--   sale_start / sale_end — даты акции распродажи (YYYY-MM-DD).
-- Вне периода [sale_start, sale_end] скидка не действует, а товар
-- не показывается в распродаже на главной. NULL в датах — бессрочно.
-- До применения миграции приложение работает без этих полей:
-- скидки (скидка/округление/даты в форме товара) просто не сохраняются.
-- =========================================================

ALTER TABLE products ADD COLUMN IF NOT EXISTS discount_rounding NUMERIC(3,1);
ALTER TABLE products ADD COLUMN IF NOT EXISTS sale_start DATE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS sale_end DATE;

-- Проверка после применения (все три строки должны существовать):
-- SELECT column_name, data_type FROM information_schema.columns
-- WHERE table_name = 'products'
--   AND column_name IN ('discount_rounding', 'sale_start', 'sale_end')
-- ORDER BY column_name;
