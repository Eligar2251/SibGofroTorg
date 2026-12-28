# Миграции ветки (что применить на боевой базе)

# ✅ ЧЕКЛИСТ: ЧТО ПРИМЕНИТЬ СЕЙЧАС

Если база уже была настроена раньше, применяйте **только эти два файла**
(по порядку). Оба идемпотентны — повторный запуск не сломает базу.

| # | Файл | Что появится | Если не применить |
|---|------|--------------|-------------------|
| 1 | `supabase/migration_carton_calc.sql` — **версия из PR #164** (`arena/ca503689-sibgofrotorg`) | таблицы `carton_calc_dies` и `carton_calc_sheets`, колонка `client_id` с уникальными индексами, `id` приведён к UUID, перенос старой базы из `settings` (в том числе файла **старой программы** калькулятора — legacy v2) | Приложение не сломается: база пишется в таблицы (без `client_id` идентичность строки держит вычисленный UUID) либо в `settings`, если таблиц нет, и честно показывает, где лежат данные. Но база из `settings` сама в таблицы не переедет и legacy v2 не перенесётся — останется в `settings` |
| 2 | `supabase/migration_employee_order.sql` | колонка `employees.sort_order` | Порядок сотрудников в таблице зарплат не сохраняется: строки идут по дате создания, при попытке переставить их приходит отказ с подсказкой |
| 3 | `supabase/migration_product_sale_meta.sql` | колонки `products.discount_rounding`, `products.sale_start`, `products.sale_end` (округление цены и даты акции для «Массовых скидок») | Приложение не ломается: массовая скидка применяется без округления и дат (скидка и флаг распродажи работают), в форме товара эти поля просто не сохраняются |

**Как применять (каждый файл отдельно):**

1. Откройте **Supabase → SQL Editor → New query**.
2. Вставьте файл **целиком** (не по кускам).
3. Нажмите **Run**.
4. Проверьте результат запросами из раздела «Проверка» ниже.

> Миграции выполняются в одной транзакции: если в скрипте ошибка, не
> применяется **ничего**. Поэтому ошибку надо смотреть в выводе SQL Editor
> и не оставлять миграцию «наполовину». Обе миграции написаны так, что
> на старой базе не падают: недостающую функцию триггера создают сами,
> метку переноса пишут без жёсткой привязки к колонкам `settings`, а
> устаревшую таблицу убирают с `CASCADE`.

**Если миграцию калькулятора уже применяли раньше** (старую, сломанную
версию) — откатывать ничего не нужно. Просто выполните файл заново:
новая версия доведёт базу до ума сама (создаст недостающие таблицы,
уберёт устаревшую, перенесёт старые данные из `settings`).

### ✅ Если запись базы калькулятора падает с «duplicate key value…»

Симптом: в админке при сохранении базы калькулятора появляется
«База сохранена в настройках базы (в таблицы записать не удалось:
база отказала: duplicate key value violates unique constraint
"idx_carton_calc_sheets_client_id")».

Причина: в таблицах скопились строки с одинаковым идентификатором
(`client_id`) — уникальный индекс не даёт базе принять новую строку.
Данные при этом не теряются: полная копия базы лежит в `settings`
(ключ `carton_calc_database`), и приложение продолжает работать.

**Важно:** теперь приложение чинит это само — при отказе базы оно
перечитывает таблицы, снимает `client_id` с чужой конфликтующей
строки (сама строка и её данные остаются) и повторяет запись. Если
конфликт повторяется, админка прямо пишет, что нужно выполнить
пересборку таблиц.

Что сделать, если авто-восстановления не хватило: выполнить
**`supabase/migration_carton_calc_reset.sql`** (Supabase → SQL Editor →
вставить целиком → Run). Файл:

1. **снимает резервную копию** текущих таблиц в
   `settings['carton_calc_database_before_reset']` (снимается даже со
   старой схемы — через `to_jsonb`, поэтому не зависит от набора
   колонок);
2. **удаляет** таблицы `carton_calc_dies` и `carton_calc_sheets`;
3. создаёт их заново — той же схемы, что и основная миграция;
4. **возвращает базу** из `settings['carton_calc_database']` — это
   источник истины, туда приложение пишет всегда, даже когда запись
   в таблицы не удалась. Повторяющиеся идентификаторы схлопываются
   (остаётся последняя строка с таким id), иначе уникальный индекс
   снова бы отказал;
5. если копии в `settings` нет или она битая — база берётся из
   `settings['carton_calc_database_before_reset']` (то есть из
   снятой копии таблиц). Так таблицы не остаются пустыми.

Файл идемпотентен: его можно запускать повторно — каждый запуск
собирает таблицы заново и снова возвращает базу.

Файл выполняется **в одной транзакции**: если на любом шаге случится
ошибка, откатится всё — и таблицы, и резервная копия останутся ровно
такими, какими были до запуска. База не остаётся наполовину
пересобранной, и запускать файл заново безопасно в любой момент.

Перед пересборкой полезно снять диагностику:
**`supabase/check_carton_calc.sql`** — покажет, какие таблицы и
индексы есть, сколько строк, где повторяются `client_id` и какие
резервные копии лежат в `settings`.

### ✅ Чек-лист миграций PR #164 (`arena/ca503689-sibgofrotorg`)

В этом PR миграция **одна**, но файл `supabase/migration_carton_calc.sql`
**изменился** — его нужно выполнить **заново**, взяв версию из этого PR.
Откатывать старую версию не нужно: новая идемпотентна и доведёт базу сама.

- [ ] **1.** Взять `supabase/migration_carton_calc.sql` из PR #164 и
      выполнить его **целиком** в Supabase → SQL Editor → New query → Run.
- [ ] **2.** Проверить, что в обеих таблицах есть `client_id` и
      уникальные индексы по нему (запрос 5 в разделе «Проверка»).
- [ ] **3.** Проверить, что `id` в обеих таблицах — `uuid`, а не `text`
      (запрос 6). Если таблицы уже работали со старой версией миграции,
      скрипт сам переведёт `id` в UUID и пересоздаст первичный ключ.
- [ ] **4.** Проверить перенос старой базы: штанцформы и листы на месте,
      метка переноса в `settings` есть (запросы 2 и 4 в разделе «Проверка»).
- [ ] **5.** Открыть калькулятор гофрокартона в админке → «Сохранить» и
      убедиться, что в подсказке указано **«в таблицах»**, а не «в настройках».
      Сохранить ещё раз: количество строк не должно вырасти (это проверка
      того, что `client_id` работает и строки не дублируются).
- [ ] **6.** Импортировать файл **старой программы** калькулятора и
      проверить отчёт импорта: сколько листов и штанцформ перенесено и
      что не удалось перенести. Импорт не должен молча подставить
      значения по умолчанию и не должен затирать текущую базу.
- [ ] **7.** `supabase/FULL_DATABASE_MIGRATION.sql` на боевой базе **не
      применять** — он нужен только для чистой установки. Файл пересобран
      под этот PR (`node scripts/build-full-migration.mjs`), так что для
      новой базы он уже содержит обе версии миграции калькулятора.

**Плану на изготовление (раздел «Комплектация») миграции не нужны**: он
работает на существующей таблице `warehouse_assemblies`, новых таблиц и
изменений схемы не добавляет.

**Полная установка с нуля** (новая база, а не обновление) — одним
файлом: `supabase/FULL_DATABASE_MIGRATION.sql`. Он включает `schema.sql`
и все миграции, в том числе обе из этого чеклиста. На боевой базе,
которая уже настроена, его применять не нужно.

---

## Проверка после применения

```sql
-- 1. Таблицы калькулятора должны быть на месте (ожидаем 2 строки).
SELECT table_name FROM information_schema.tables
 WHERE table_schema = 'public' AND table_name LIKE 'carton_calc_%'
 ORDER BY table_name;

-- 2. Данные калькулятора (сколько штанцформ и листов перенесено).
SELECT
  (SELECT COUNT(*) FROM carton_calc_dies)  AS dies,
  (SELECT COUNT(*) FROM carton_calc_sheets) AS sheets;

-- 3. Номера строк сотрудников (ожидаем 1, 2, 3… по порядку строк).
SELECT id, name, sort_order FROM employees ORDER BY sort_order;

-- 4. Метки переносов (по одной на миграцию).
SELECT key, value FROM settings
 WHERE key IN ('carton_calc_migrated_v2_at', 'employee_order_migrated_at');

-- 5. Колонка client_id в обеих таблицах (ожидаем 2 строки)
--    и уникальные индексы по ней (ожидаем 2 индекса).
SELECT table_name, column_name, data_type
  FROM information_schema.columns
 WHERE table_schema = 'public'
   AND table_name IN ('carton_calc_dies', 'carton_calc_sheets')
   AND column_name = 'client_id';

SELECT indexname FROM pg_indexes
 WHERE schemaname = 'public'
   AND tablename IN ('carton_calc_dies', 'carton_calc_sheets')
   AND indexname LIKE '%client_id%';

-- 6. Идентификаторы строк приведены к UUID (ожидаем data_type = 'uuid').
SELECT table_name, data_type
  FROM information_schema.columns
 WHERE table_schema = 'public'
   AND table_name IN ('carton_calc_dies', 'carton_calc_sheets')
   AND column_name = 'id';

-- 7. Перенос старой базы из settings: сколько строк получило client_id
--    (ненулевое число = база переехала в таблицы).
SELECT
  (SELECT COUNT(*) FROM carton_calc_dies  WHERE client_id IS NOT NULL) AS dies_with_client,
  (SELECT COUNT(*) FROM carton_calc_sheets WHERE client_id IS NOT NULL) AS sheets_with_client;
```


## Данные каталога (не схема) — прайс 29.09.2026
- **`supabase/seed_price_from_pdf_2026-09-29.sql`** — заполнение каталога товарами
  по прайсу от 29.09.2026: **147 позиций** с артикулами (в стиле бланка ревизии склада:
  `GK-…`, `G-MINI-…`, `OGK-…`, `PIZ-…`, `G-LOT-…`, `GF-…`, `TAPE-…`, `STRETCH-…`),
  размерами Д×Ш×В, ценами, материалом, весом и упаковкой; 11 категорий каталога.
  Идемпотентен, повторный запуск обновляет карточки и не создаёт дубликаты,
  остатки склада и ручные описания/цены не трогает. Заменяет
  `seed_price_from_pdf.sql` (прайс 10.12.2024).
  Требует применённой схемы (`FULL_DATABASE_MIGRATION.sql`), запускать
  **после** миграций схемы: Supabase → SQL Editor → вставить целиком → Run.
  Оба файла каталога сознательно не входят в `FULL_DATABASE_MIGRATION.sql`:
  это данные, а не схема.
- **`supabase/seed_product_descriptions.sql`** — описания (markdown) для всех
  **147 позиций** прайса: «Для чего берут», «Особенности» и совет по применению.
  Габариты, намотка, вес и цены в текст не дублируются — они и так в блоке
  «Характеристики» и в поле `price`; для штанцформ — «по вашим размерам,
  изготовление 1–3 дня». Идёт **после** сида прайса (товары находятся по `sku`),
  идемпотентен: повторный запуск ставит те же тексты и не создаёт товаров,
  при этом перезаписывает описания, поправленные вручную в админке.
  Рендерит `src/components/catalog/MarkdownText.tsx`, в meta description текст
  проходит через `stripMarkdown()`. Выполняется **одним блоком `DO $$ … $$`** без
  временных таблиц и явных `BEGIN/COMMIT`: SQL Editor ходит через пуллер
  (transaction pooling), где состояние сессии не сохраняется, и вариант
  с `CREATE TEMP TABLE … ON COMMIT DROP` падал с
  `42P01: relation "_seed_descriptions" does not exist`.

## Вариант 1 — Полное развёртывание / обновление всей БД одним файлом
- **`supabase/FULL_DATABASE_MIGRATION.sql`** — единый консолидированный скрипт (62 таблицы + `die_calc_job_stats`, все RPC, триггеры, RLS и публикации Realtime), который включает `schema.sql` и **все 82 файла `migration_*.sql`** (включая связки карточек `migration_product_links.sql` из прошлого мержа PR #146 и все новые миграции текущей ветки). Полностью идемпотентен: можно запускать как на чистом проекте Supabase, так и поверх рабочей базы.

## Вариант 2 — Новые отдельные файлы миграций этой ветки (`arena/953bcfd6-sibgofrotorg`)
1. **`supabase/migration_warehouse_assemblies.sql`** — таблица комплектации номенклатуры `warehouse_assemblies` (`КМП-…` с привязкой к авто-поставке `ПО-…` от «СибГофроТорг»), счётчик `warehouse_assembly`, RLS и Realtime.
2. **`supabase/migration_local_db_sync_and_emergency_auth.sql`** — таблица аудита синхронизации локальной БД и аварийного входа по файлу `db_sync_runs` (`supabase_to_local`, `local_to_supabase`, `bidirectional`, `emergency_file_login` + фиксация полного пути локального файла `local_file_path`), RLS и Realtime.

## Планы на изготовление (`arena/85ed4112-sibgofrotorg`)
- **`supabase/migration_production_plans.sql`** — таблица
  `warehouse_production_plans`: планы `ПЛ-…`, которые составляют отдельно и
  при желании проводят комплектацией `КМП-…`. Без этой таблицы план можно
  составить и напечатать, но не сохранить и не провести — раздел скажет об
  этом сам. Идемпотентна.

  Ошибка `new row violates row-level security policy for table
  "warehouse_production_plans"` значит, что база работает по публичному
  ключу, а таблица появилась уже после `enable_anon_access.sql`. Выполните
  эту миграцию ещё раз: она даст таблице тот же доступ, что у соседних.

## Штанцформы из EPS (`arena/a65e8afa-sibgofrotorg`)
- **`supabase/migration_eps_dies.sql`** — таблица `eps_dies`: развёртки,
  прочитанные из файлов EPS (вкладки «Штанцы из EPS» и «Раскладка из EPS»), в миллиметрах, и товары,
  к которым они привязаны.
  Без неё файлы читаются и показываются, но не сохраняются — вкладка скажет
  об этом сама. Доступ выдаёт так же, как миграция планов. Идемпотентна.

## Калькулятор гофрокартона (`arena/18b92e76-sibgofrotorg`)
- **`supabase/migration_carton_calc.sql`** — два справочника калькулятора
  гофрокартона:
  - `carton_calc_dies` — штанцформы: название и габарит заготовки A×B, мм;
  - `carton_calc_sheets` — листы: название, **марка картона**, габарит W×L,
    **цена за лист**; площадь и цена за м² — производные, их пересчитывает
    сервер.

  Отдельной таблицы марок картона больше нет: марка живёт в строке листа.
  Миграция убирает устаревшую `carton_calc_boards`, доводит таблицу листов
  до нового вида (если она осталась от прошлой версии) и переносит старую
  базу калькулятора из `settings` (`carton_calc_database`) в таблицы;
  листам без своей цены цена считается из старой марки. Битые значения
  не срывают перенос. Идемпотентна.

  Пока миграция не применена, калькулятор продолжает работать на записи в
  `settings` — ничего не сломается, если забыть применить.

  **Важно:** старую (сломанную) версию этой миграции, если её уже
  применяли, можно не откатывать — новая версия доведёт базу до ума
  сама. Достаточно выполнить файл заново.

  **Что починено в версии от 01.12.2026.** Раньше скрипт падал целиком
  на старой базе (любая ошибка откатывала транзакцию, и таблицы не
  появлялись вовсе — отсюда и сообщение «Таблиц калькулятора картона нет
  в базе»). Теперь миграция:
  - создаёт функцию `update_updated_at_column()`, если её нет (иначе
    `CREATE TRIGGER` ронял весь скрипт);
  - пишет метку переноса только колонками `key` и `value` и через
    `ON CONFLICT DO NOTHING` без цели (на старой базе `settings` может
    быть без `updated_at` и без первичного ключа);
  - убирает устаревшую `carton_calc_boards` с `CASCADE` (иначе `DROP`
    падал на чужом внешнем ключе);
  - добавляет недостающие колонки, нужные переносу;
  - в конце печатает в вывод SQL Editor, сколько штанцформ и листов
    получилось.

## Калькулятор гофрокартона — обновление миграции (`arena/ca503689-sibgofrotorg`, PR #164)

- **`supabase/migration_carton_calc.sql`** — тот же файл, что и выше, но
  **новая версия**. Применять её нужно **заново** (откат не требуется).

  Что в ней изменилось по сравнению с предыдущей версией:

  - **Колонка `client_id`** в `carton_calc_dies` и `carton_calc_sheets` +
    уникальные частичные индексы по ней (`WHERE client_id IS NOT NULL`).
    Это идентификатор строки в приложении: по нему приложение узнаёт
    «свою» строку и обновляет её, а не создаёт рядом новую. Без этого
    каждое сохранение могло оставить старые строки в базе.
  - **Доводка старых таблиц ДО создания триггеров.** Раньше на старой
    базе скрипт падал целиком (`CREATE TRIGGER` до `ADD COLUMN`), а
    ошибка откатывала транзакцию — таблицы не появлялись вовсе. Теперь
    недостающие колонки (`note`, `sort_order`, `is_active`, `created_at`,
    `updated_at`) добавляются первыми, и только потом создаются триггеры
    и индексы.
  - **Текстовый `id` → UUID.** Если `id` в старой таблице был строкой,
    скрипт снимает **все** первичные ключи (а не только один по имени),
    пересоздаёт колонку как `UUID` и восстанавливает первичный ключ.
    Иначе вставка падала бы с «invalid input syntax for type uuid».
  - **Перенос файла СТАРОЙ программы калькулятора (legacy v2).** Раньше
    такой файл (`{app, entries, priceLists, calcs, fields}`) молча
    превращался в пустую базу: листы просто терялись. Теперь листы из
    `entries` и из `priceLists[].entries` переезжают в таблицы как есть,
    цена за лист считается из своей цены, а при её отсутствии — из цены
    за м²; марка листа берётся из названия прайса.

  Миграция идемпотентна: повторный запуск ничего не ломает и не дублирует
  строки.

- **`supabase/FULL_DATABASE_MIGRATION.sql`** — пересобран под эту версию
  (`node scripts/build-full-migration.mjs`), поэтому для **чистой** базы
  достаточно одного файла. На боевой базе, которая уже настроена, его
  применять не нужно — достаточно `migration_carton_calc.sql`.

- **План на изготовление (раздел «Комплектация»)** миграций не требует:
  он читает существующую таблицу `warehouse_assemblies` и ничего в схеме
  не меняет.

## Порядок сотрудников в таблице зарплат (`arena/5b6497d5-sibgofrotorg`)
- **`supabase/migration_employee_order.sql`** — колонка
  `employees.sort_order INTEGER NOT NULL DEFAULT 0`: номер строки
  сотрудника в таблице зарплат (меньше — выше). Пользователь задаёт
  порядок сам — перетаскиванием строки за ручку или кнопками
  «выше/ниже» в окне «Сотрудники», — и он сохраняется между
  устройствами.

  До перехода порядка не было: строки шли по дате создания (свежие
  сверху). Миграция проставляет номера именно в этом порядке, поэтому
  при переходе ничего не переставляется.

  Идемпотентна: номера расставляются один раз (метка
  `settings['employee_order_migrated_at']` + проверка «номера уже
  проставлены»), и повторный запуск не стирает расставленный вручную
  порядок.

  Пока миграция не применена, зарплаты работают как прежде (строки по
  дате создания), ничего не ломается — просто порядок не сохраняется, а
  при попытке переставить строки приходит отказ с подсказкой, какую
  миграцию применить.

  Метку переноса тоже пишет на старой базе безопасно (только `key` и
  `value`, через `ON CONFLICT DO NOTHING`), поэтому и эта миграция не
  падает на нестандартной таблице `settings`.

---

# Миграции ветки (что применить на боевой базе)

> **Ветка `arena/58567d0b-sibgofrotorg` (выгрузка в 1С/Альфа-Банк)** —
> миграция `supabase/migration_1c_client_bank.sql`. Добавляет:
>   - `counterparties.bank_city` (город банка получателя),
>   - в `warehouse_receipts` банковские реквизиты поставщика
>     (`bank_account`, `bank_name`, `bank_city`, `bik`, `correspondent_account`)
>     и номер/дату счёта (`invoice_number`, `invoice_date`),
>   - в `bank_payments` поля платёжного поручения: `payment_purpose`,
>     `payment_priority` (очерёдность, по умолчанию 5), `payment_kind` (01),
>     `exported_at` (отметка о том, что платёжка уже выгружена).
>
> Все колонки добавляются через `ADD COLUMN IF NOT EXISTS`, миграция
> идемпотентна. **Применить до деплоя** — иначе сохранение поставки будет
> падать с ошибкой об отсутствии колонок.

---

# Миграции ветки (что применить на боевой базе)

> **Ветка `arena/01a0faba-sibgofrotorg` (PR #122, штанцформы)** — одна
> миграция: `supabase/migration_die_calc.sql`. Она создаёт `die_calc_jobs`
> (сохранённые расчёты), `die_calc_models` (выученная модель),
> `die_calc_settings` (общий прайс калькулятора) и вьюху `die_calc_job_stats`.
> Больше этот PR файлов миграций не добавляет. Идемпотентна; без неё
> калькулятор работает по-старому (localStorage), а журнал расчётов и
> переобучение — нет. Проверка:
>
> ```sql
> SELECT 'die_calc_jobs'   AS t, EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name='die_calc_jobs')
> UNION ALL SELECT 'die_calc_models',  EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name='die_calc_models')
> UNION ALL SELECT 'die_calc_settings',EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name='die_calc_settings')
> UNION ALL SELECT 'die_calc_job_stats',EXISTS (SELECT 1 FROM information_schema.views WHERE table_name='die_calc_job_stats');
> ```

Все файлы **идемпотентны** — можно запускать повторно, ничего не сломается
(`IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS`, `ON CONFLICT DO NOTHING`).

Применять в Supabase Dashboard → SQL Editor, **строго по порядку** — и лучше
**до деплоя кода** этой ветки: часть форм пишет в новые колонки, без них
сохранение будет падать с ошибкой.

| № | Файл | Что добавляет | Что будет, если не применить |
|---|------|---------------|------------------------------|
| 1 | `migration_wp_stock_manual.sql` | `wp_shipments.skip_stock` + таблица `wp_stock_adjustments` | Не сохранится сдача макулатуры (падает запись `skip_stock`) и ручная правка остатка на вкладке «Склад» |
| 2 | `migration_wp_account_transfers.sql` | таблица `wp_account_transfers` + счётчик номеров | Вкладка «Банк» работает, но переводы между счетами не сохраняются (чтение деградирует в пустой список) |
| 3 | `migration_wp_transport_done.sql` | `wp_intakes.transport_done` + разовая простановка по старым приёмам | Не сохранится карточка/новый приём макулатуры (падает запись `transport_done`) |
| 4 | `migration_vm_card.sql` | `cash_collections.vm_transfer_amount` + расширение CHECK по `cash_destination` | Не сохранится сводка смены кассы (падает запись `vm_transfer_amount`) |
| 5 | `migration_wp_payment_links.sql` | `wp_payments.doc_type` + `wp_payments.doc_id` (платёж = оплата приёма/продажи) | Связка «платёж ↔ документ» не сохранится: привязка платежа к приёму/продаже падает записью `doc_type` (сами документы и свободные платежи работают) |
| 6 | `migration_receipt_debts.sql` | Метка завершения перевозки и учёт уже оплаченных излишков в `warehouse_receipts` | Нельзя завершить перевозку по недопоставке или отметить долг за перепоставку оплаченным |
| 7 | `migration_owner_role_and_money.sql` | Роль `owner` в CHECK `admins.role` + таблица `money_adjustments` | Нельзя создать владельца (падает сохранение пользователя с этой ролью), панель правки денег в настройках отвечает «Не удалось изменить счёт» |
| 8 | `migration_duty_schedule_storage.sql` | Таблица `duty_schedule_revisions` + колонка `content_hash` в `duty_schedules` (история табеля охраны) | Табель сохраняется как раньше, но истории версий нет: в окне «История» — подсказка «Хранилище табелей ещё не создано…» |

## Что должно быть применено раньше (из `main`)

Эти миграции эта ветка не создаёт, но без них новые не сработают:

- `migration_wastepaper_account.sql` — создаёт `wp_intakes`, `wp_shipments`
  (в них есть `transport_id`);
- `migration_wp_awaiting_weight.sql` — колонка `wp_intakes.awaiting_weight`
  (её читает `migration_wp_transport_done.sql`);
- `migration_cash_collections.sql` и `migration_cash_collection_split.sql` —
  таблица `cash_collections` (её меняет `migration_vm_card.sql`);
- `schema.sql` — `bank_payments` и `doc_counters`.

## 1. `supabase/migration_wp_stock_manual.sql`

Склад макулатуры: продажа «без списания» и ручная правка остатка.

```sql
-- Продажа без списания со склада
ALTER TABLE wp_shipments
  ADD COLUMN IF NOT EXISTS skip_stock BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_wp_shipments_skip_stock
  ON wp_shipments(skip_stock)
  WHERE skip_stock = TRUE;

-- Ручная корректировка остатка по видам (храним разницу с расчётным остатком)
CREATE TABLE IF NOT EXISTS wp_stock_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wastepaper_type TEXT NOT NULL,
  delta_kg NUMERIC(12,3) NOT NULL DEFAULT 0,
  note TEXT,
  created_by TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wp_stock_adjustments_type
  ON wp_stock_adjustments(wastepaper_type);

ALTER TABLE wp_stock_adjustments ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables
                     WHERE pubname = 'supabase_realtime' AND tablename = 'wp_stock_adjustments') THEN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE wp_stock_adjustments';
  END IF;
END $$;
```

## 2. `supabase/migration_wp_account_transfers.sql`

Переводы между счетами макулатуры (безнал ↔ наличка ↔ сторонние).

```sql
CREATE TABLE IF NOT EXISTS wp_account_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  number INT NOT NULL DEFAULT 0,
  date DATE NOT NULL,
  from_account TEXT NOT NULL DEFAULT 'bank',   -- cash | bank | third_party
  to_account TEXT NOT NULL DEFAULT 'cash',     -- cash | bank | third_party
  amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  comment TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wp_account_transfers_date
  ON wp_account_transfers(date DESC);

ALTER TABLE wp_account_transfers ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables
                     WHERE pubname = 'supabase_realtime' AND tablename = 'wp_account_transfers') THEN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE wp_account_transfers';
  END IF;
END $$;

-- Счётчик номеров переводов (Перевод №1, №2, …)
INSERT INTO doc_counters (key, value) VALUES ('wp_account_transfer', 0)
ON CONFLICT (key) DO NOTHING;
```

## 3. `supabase/migration_wp_transport_done.sql`

Пометка «перевозка выполнена» на приёмах макулатуры: приём уходит из доставок и
очереди перевозок, а вес и оплату можно спокойно вписать позже.

```sql
ALTER TABLE wp_intakes
  ADD COLUMN IF NOT EXISTS transport_done boolean NOT NULL DEFAULT false;

-- Старые приёмы, которые уже ездили, помечаем выполненными,
-- иначе после миграции они снова появятся в доставках.
UPDATE wp_intakes
SET transport_done = true
WHERE transport_done = false
  AND (awaiting_weight = true OR transport_id IS NOT NULL);
```

## 4. `supabase/migration_vm_card.sql`

Вторая карта «Карта В.М.» — отдельный денежный счёт рядом с картой ЮМ.

```sql
-- Сколько из поступлений смены отмечено на карте В.М. (метка, не движение денег)
ALTER TABLE cash_collections
  ADD COLUMN IF NOT EXISTS vm_transfer_amount NUMERIC NOT NULL DEFAULT 0;

-- Разметка сдачи кассы умеет третью кассу — вторую карту.
ALTER TABLE bank_payments DROP CONSTRAINT IF EXISTS bank_payments_cash_destination_check;
ALTER TABLE bank_payments
  ADD CONSTRAINT bank_payments_cash_destination_check
  CHECK (cash_destination IN ('cash', 'card', 'vm_card'));
```

Деньги карты В.М. новых таблиц не требуют: платёж — `bank_payments.type =
'vm_card'` (на `type` ограничения нет), зарплата — `salaries.source = 'bank'` +
тег `[Карта В.М.]` в комментарии.

## 5. `supabase/migration_wp_payment_links.sql`

```sql
ALTER TABLE wp_payments
  ADD COLUMN IF NOT EXISTS doc_type TEXT;   -- 'intake' | 'shipment' | NULL (свободный платёж)
ALTER TABLE wp_payments
  ADD COLUMN IF NOT EXISTS doc_id TEXT;     -- id приёма / продажи

CREATE INDEX IF NOT EXISTS idx_wp_payments_doc
  ON wp_payments(doc_type, doc_id)
  WHERE doc_type IS NOT NULL;
```

Привязанный платёж — «Оплата приёма №N» / «Оплата продажи №N» — становится
ЕДИНСТВЕННЫМ движением денег документа (собственное событие документа при
привязанных платежах не создаётся). Поля оплаты документа синхронизируются
с платежами автоматически.

## 6. `supabase/migration_receipt_debts.sql`

Добавляет отметку завершения перевозки по недопоставке и количества
перепоставки, за которые уже рассчитались. Вкладка «Поставки → Долги» строится
по этим полям и фактическим количествам приёмки.

```sql
ALTER TABLE warehouse_receipts
  ADD COLUMN IF NOT EXISTS transport_finished_at TIMESTAMPTZ;
ALTER TABLE warehouse_receipts
  ADD COLUMN IF NOT EXISTS paid_overdelivery_items JSONB NOT NULL DEFAULT '[]'::jsonb;
```

## 7. `supabase/migration_owner_role_and_money.sql`

Роль «Владелец» и прямые правки денежных счетов без документов.

```sql
ALTER TABLE admins DROP CONSTRAINT IF EXISTS admins_role_check;
ALTER TABLE admins
  ADD CONSTRAINT admins_role_check
  CHECK (role IN ('owner', 'admin', 'manager', 'lawyer', 'wastepaper'));

CREATE TABLE IF NOT EXISTS money_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account TEXT NOT NULL CHECK (account IN ('cash', 'bank', 'ym_card', 'vm_card')),
  delta NUMERIC(14,2) NOT NULL CHECK (delta <> 0),
  date DATE NOT NULL DEFAULT CURRENT_DATE,
  note TEXT,
  balance_after NUMERIC(14,2),
  created_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE money_adjustments ENABLE ROW LEVEL SECURITY;
```

`money_adjustments` — журнал движений владельца: плюс добавляет деньги на
счёт, минус списывает («убрать 14 ₽ — они просто исчезнут»). Записи
подмешиваются в расчёт балансов (`getBankSummary` / `getCashCarryoverSummary`),
поэтому касса, р/с и обе карты показывают суммы с учётом правок. Публичных
RLS-политик у таблицы нет: читает и пишет только сервер приложения
(service_role), а в разделе «База Данных» таблицу видит лишь владелец.

Как создать владельца (любой из способов):

```sql
-- 1) Выдать роль существующему пользователю
UPDATE admins SET role = 'owner' WHERE username = 'ivan';
```

```bash
# 2) Через скрипт (пароль хэшируется scrypt)
npx tsx scripts/create-admin.ts owner mypassword owner "Владелец"
```

## 8. `supabase/migration_duty_schedule_storage.sql`

История табеля охраны: журнал версий (`duty_schedule_revisions`) и отпечаток
содержимого (`duty_schedules.content_hash`). Файл идемпотентен: колонка и
таблица создаются с `IF NOT EXISTS`, старые строки не переписываются.
Без миграции табель продолжает сохраняться, а вместо истории интерфейс
показывает подсказку с этим же файлом; строки, сохранённые до миграции,
попадают в историю обычным сохранением (первая версия = текущий снимок).

## Проверка после применения

```sql
SELECT 'wp_shipments.skip_stock' AS check_name,
       EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'wp_shipments' AND column_name = 'skip_stock') AS ok
UNION ALL SELECT 'wp_stock_adjustments',
       EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'wp_stock_adjustments')
UNION ALL SELECT 'wp_account_transfers',
       EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'wp_account_transfers')
UNION ALL SELECT 'wp_intakes.transport_done',
       EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'wp_intakes' AND column_name = 'transport_done')
UNION ALL SELECT 'cash_collections.vm_transfer_amount',
       EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'cash_collections' AND column_name = 'vm_transfer_amount')
UNION ALL SELECT 'wp_payments.doc_type',
       EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'wp_payments' AND column_name = 'doc_type')
UNION ALL SELECT 'warehouse_receipts.transport_finished_at',
       EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'warehouse_receipts' AND column_name = 'transport_finished_at')
UNION ALL SELECT 'warehouse_receipts.paid_overdelivery_items',
       EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'warehouse_receipts' AND column_name = 'paid_overdelivery_items')
UNION ALL SELECT 'admins.role допускает owner',
       EXISTS (SELECT 1 FROM pg_constraint
               WHERE conname = 'admins_role_check'
                 AND pg_get_constraintdef(oid) LIKE '%owner%')
UNION ALL SELECT 'money_adjustments',
       EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'money_adjustments')
UNION ALL SELECT 'duty_schedule_revisions',
       EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'duty_schedule_revisions')
UNION ALL SELECT 'duty_schedules.content_hash',
       EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'duty_schedules' AND column_name = 'content_hash');
```

Ожидаемый результат — **12 строк, во всех `ok = true`**.
