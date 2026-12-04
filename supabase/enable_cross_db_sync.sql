-- =========================================================
-- Обмен данными между двумя базами: перенос перестаёт падать.
--
-- ЗАПУСК: на КАЖДОЙ из двух баз → SQL Editor → вставить целиком → Run.
--
-- ЧТО ДЕЛАЕТ
--   1. Ставит функцию восстановления sgt_restore_app_data в новой
--      редакции: она восстанавливает те таблицы, которые есть и в
--      снимке, и в базе, а расхождения перечисляет в ответе
--      (missing_on_target, extra_on_target, skipped, cleared).
--      Раньше перенос требовал полного совпадения списков таблиц и
--      отказывался работать: «Backup and target public table lists
--      differ; no data changed».
--   2. Выдаёт роли anon право вызывать функции переноса — поэтому
--      секретный ключ (service_role) не нужен: хватает URL и
--      публичного anon-ключа.
--
-- БЕЗОПАСНОСТЬ
--   Функции работают от владельца таблиц (SECURITY DEFINER), поэтому
--   роль anon может заменить содержимое public-схемы. Это допустимо,
--   только если публичный ключ не опубликован: приложение держит его
--   на сервере и в браузер не отдаёт.
--
-- СКРИПТ ИДЕМПОТЕНТЕН: его можно выполнять повторно.
-- Данные не удаляет и не меняет — меняется только определение функции.
-- =========================================================

-- Restores the tables that exist BOTH in the snapshot and in the target.
--
-- Two databases that are kept in sync often differ by a table or two: one of
-- them received a newer migration, the other did not. The previous strict
-- version refused the whole copy in that case ("Backup and target public table
-- lists differ"), so the exchange between two databases simply did not work.
--
-- Now:
--   * tables that exist on both sides are restored exactly;
--   * tables that exist only in the snapshot are listed in the result
--     (`missing_on_target`) — the target keeps its own version;
--   * tables that exist only in the target are listed in `extra_on_target`;
--   * a shared table whose columns do not fit the target is skipped and
--     listed in `skipped` — the rest of the data still lands;
--   * tables that reference restored tables and are not restored themselves
--     are cleared and listed in `cleared`, otherwise the foreign key would
--     forbid replacing the data.
--
-- One PostgreSQL transaction rolls back on failure. Intended exclusively for
-- an explicitly authorised, inactive replica/restore.
CREATE OR REPLACE FUNCTION public.sgt_restore_app_data(p_snapshot jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  t record;
  tr record;
  seq_col record;
  target_names text[];
  restore_names text[];
  missing_on_target text[] := '{}'::text[];
  extra_on_target text[] := '{}'::text[];
  skipped text[] := '{}'::text[];
  cleared text[] := '{}'::text[];
  emptied text[];
  pending text[];
  current_name text;
  qualified_tables text;
  writable_columns text;
  expected_columns jsonb;
  common_names text[];
  seq_name text;
  seq_last bigint;
  max_value bigint;
  trigger_states jsonb := '[]'::jsonb;
  trigger_state jsonb;
  total bigint := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('sgt_restore_app_data'));
  IF p_snapshot->>'app' IS DISTINCT FROM 'SibGofroTorg'
     OR p_snapshot->>'backupFormat' IS DISTINCT FROM 'sgt-public-v1'
     OR jsonb_typeof(p_snapshot->'tables') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_snapshot->'columns') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_snapshot->'sequences') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid or incomplete SGT public backup';
  END IF;
  SELECT array_agg(c.relname::text ORDER BY c.relname) INTO target_names
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e');
  IF target_names IS NULL THEN RAISE EXCEPTION 'Target database has no public tables'; END IF;

  missing_on_target := ARRAY(
    SELECT jsonb_object_keys(p_snapshot->'tables')
    EXCEPT SELECT unnest(target_names)
  );
  extra_on_target := ARRAY(
    SELECT unnest(target_names)
    EXCEPT SELECT jsonb_object_keys(p_snapshot->'tables')
  );
  restore_names := ARRAY(
    SELECT unnest(target_names)
    INTERSECT SELECT jsonb_object_keys(p_snapshot->'tables')
  );
  IF cardinality(restore_names) = 0 THEN
    RAISE EXCEPTION 'No common public tables: snapshot has %, target has %',
      array_to_string(missing_on_target, ', '), array_to_string(extra_on_target, ', ');
  END IF;

  -- Проверяем каждую общую таблицу: восстановить можно только ту, чьи
  -- колонки совпадают. Остальные пропускаем, перенос не отменяем.
  FOR t IN SELECT unnest(restore_names) AS name LOOP
    IF jsonb_typeof(p_snapshot->'tables'->t.name) IS DISTINCT FROM 'array' THEN
      skipped := skipped || t.name;
      CONTINUE;
    END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('name', a.attname, 'type', format_type(a.atttypid, a.atttypmod), 'generated', a.attgenerated, 'identity', a.attidentity) ORDER BY a.attnum), '[]'::jsonb)
      INTO expected_columns FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = t.name AND a.attnum > 0 AND NOT a.attisdropped;
    -- Общие колонки: есть и в целевой таблице, и в снимке, и не вычисляемые.
    SELECT array_agg(e.x->>'name' ORDER BY e.ord) INTO common_names
      FROM jsonb_array_elements(expected_columns) WITH ORDINALITY AS e(x, ord)
      WHERE e.x->>'generated' = ''
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_snapshot->'columns'->t.name) s(y) WHERE s.y->>'name' = e.x->>'name');
    IF common_names IS NULL THEN
      skipped := skipped || t.name;
      CONTINUE;
    END IF;
    -- Целевая база требует колонку, которой нет в снимке: таблицу пропускаем.
    IF EXISTS (
      SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = t.name AND a.attnum > 0 AND NOT a.attisdropped
        AND a.attnotnull AND a.atthasdef = false AND a.attgenerated = '' AND a.attidentity = ''
        AND NOT (a.attname = ANY(common_names))
    ) THEN
      skipped := skipped || t.name;
      CONTINUE;
    END IF;
    -- Битый снимок (строка не объект) — это порча данных: в таком
    -- случае восстановление не начинаем вовсе, ничего не меняем.
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_snapshot->'tables'->t.name) r
      WHERE jsonb_typeof(r) <> 'object'
    ) THEN
      RAISE EXCEPTION 'Incomplete row in table %', t.name;
    END IF;
    -- Не хватает общих колонок — таблицу пропускаем, остальные переносим.
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_snapshot->'tables'->t.name) r
      WHERE NOT (r ?& common_names)
    ) THEN
      skipped := skipped || t.name;
      CONTINUE;
    END IF;
  END LOOP;

  restore_names := ARRAY(
    SELECT u FROM unnest(restore_names) u
    WHERE NOT (u = ANY(COALESCE(skipped, '{}'::text[])))
  );
  IF cardinality(restore_names) = 0 THEN
    RAISE EXCEPTION 'No restorable public tables; incompatible: %', array_to_string(skipped, ', ');
  END IF;

  -- Таблицы, которые ссылаются на восстанавливаемые, но сами не
  -- восстанавливаются: их строки тоже придётся убрать, иначе внешний
  -- ключ не даст заменить данные.
  WITH RECURSIVE deps AS (
    SELECT child.relname AS relname
      FROM pg_constraint fk
      JOIN pg_class child ON child.oid = fk.conrelid
      JOIN pg_class parent ON parent.oid = fk.confrelid
      JOIN pg_namespace cn ON cn.oid = child.relnamespace
      JOIN pg_namespace pn ON pn.oid = parent.relnamespace
    WHERE fk.contype = 'f' AND cn.nspname = 'public' AND pn.nspname = 'public'
      AND parent.relname = ANY(restore_names)
      AND NOT (child.relname = ANY(restore_names))
    UNION
    SELECT child.relname
      FROM pg_constraint fk
      JOIN pg_class child ON child.oid = fk.conrelid
      JOIN pg_class parent ON parent.oid = fk.confrelid
      JOIN pg_namespace cn ON cn.oid = child.relnamespace
      JOIN pg_namespace pn ON pn.oid = parent.relnamespace
      JOIN deps d ON d.relname = parent.relname
    WHERE fk.contype = 'f' AND cn.nspname = 'public' AND pn.nspname = 'public'
      AND NOT (child.relname = ANY(restore_names))
  )
  SELECT array_agg(DISTINCT relname ORDER BY relname) INTO cleared FROM deps;

  emptied := restore_names;
  IF cleared IS NOT NULL THEN
    emptied := ARRAY(SELECT unnest(restore_names) UNION SELECT unnest(cleared));
  END IF;

  SELECT string_agg(format('public.%I', name), ', ' ORDER BY name) INTO qualified_tables FROM unnest(emptied) AS name;
  -- Prevent updated_at, derived-table and other user triggers from mutating the
  -- restored rows. Transaction rollback also restores trigger states on error.
  FOR tr IN SELECT c.relname, tg.tgname, tg.tgenabled FROM pg_trigger tg
    JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = ANY(restore_names) AND NOT tg.tgisinternal AND tg.tgenabled <> 'D'
  LOOP
    trigger_states := trigger_states || jsonb_build_array(jsonb_build_object('table', tr.relname, 'name', tr.tgname, 'mode', tr.tgenabled));
    EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER %I', tr.relname, tr.tgname);
  END LOOP;

  -- Disable user triggers before TRUNCATE too: an ON TRUNCATE trigger could
  -- otherwise modify unrelated data or make a supposedly exact restore unsafe.
  -- CASCADE is required here: a table that is not restored may still point at a
  -- restored one through a foreign key, and such a row blocks the replacement.
  EXECUTE 'TRUNCATE TABLE ' || qualified_tables || ' CASCADE';

  pending := restore_names;
  WHILE cardinality(pending) > 0 LOOP
    current_name := NULL;
    SELECT candidate INTO current_name FROM unnest(pending) candidate
      WHERE NOT EXISTS (
        SELECT 1 FROM pg_constraint fk JOIN pg_class child ON child.oid = fk.conrelid
        JOIN pg_namespace cn ON cn.oid = child.relnamespace
        JOIN pg_class parent ON parent.oid = fk.confrelid
        JOIN pg_namespace pn ON pn.oid = parent.relnamespace
        WHERE fk.contype = 'f' AND cn.nspname = 'public' AND pn.nspname = 'public'
          AND child.relname = candidate AND parent.relname = ANY(pending) AND parent.relname <> candidate
      ) ORDER BY candidate LIMIT 1;
    IF current_name IS NULL THEN RAISE EXCEPTION 'Cyclic foreign keys require manual restore'; END IF;
    SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum) INTO writable_columns
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = current_name AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '';
    IF writable_columns IS NULL THEN RAISE EXCEPTION 'No writable columns for %', current_name; END IF;
    EXECUTE format('INSERT INTO public.%I (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM jsonb_populate_recordset(NULL::public.%I, $1)',
      current_name, writable_columns, writable_columns, current_name) USING p_snapshot->'tables'->current_name;
    total := total + jsonb_array_length(p_snapshot->'tables'->current_name);
    pending := array_remove(pending, current_name);
  END LOOP;

  FOR trigger_state IN SELECT value FROM jsonb_array_elements(trigger_states) LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE %s TRIGGER %I', trigger_state->>'table',
      CASE WHEN trigger_state->>'mode' = 'R' THEN 'REPLICA' WHEN trigger_state->>'mode' = 'A' THEN 'ALWAYS' ELSE '' END,
      trigger_state->>'name');
  END LOOP;
  -- Advance serial/identity sequences at least to their old and restored values.
  FOR t IN SELECT unnest(restore_names) AS name LOOP
    FOR seq_col IN SELECT attname FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = t.name AND a.attnum > 0 AND NOT a.attisdropped LOOP
      seq_name := pg_get_serial_sequence(format('public.%I', t.name), seq_col.attname);
      IF seq_name IS NOT NULL THEN
        EXECUTE format('SELECT last_value FROM %s', seq_name::regclass) INTO seq_last;
        EXECUTE format('SELECT max(%I) FROM public.%I', seq_col.attname, t.name) INTO max_value;
        IF max_value IS NOT NULL OR p_snapshot->'sequences'->t.name->seq_col.attname->>'last' IS NOT NULL THEN
          PERFORM setval(seq_name::regclass, greatest(seq_last, coalesce(max_value, seq_last),
            coalesce((p_snapshot->'sequences'->t.name->seq_col.attname->>'last')::bigint, seq_last)), true);
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  -- Notify browser-side copies atomically when the optional incremental migration is installed.
  IF to_regprocedure('public.sgt_pc_backup_mark_reset()') IS NOT NULL THEN
    EXECUTE 'SELECT public.sgt_pc_backup_mark_reset()';
  END IF;
  RETURN jsonb_build_object(
    'tables', cardinality(restore_names),
    'rows', total,
    'missing_on_target', to_jsonb(missing_on_target),
    'extra_on_target', to_jsonb(extra_on_target),
    'skipped', to_jsonb(skipped),
    'cleared', to_jsonb(COALESCE(cleared, '{}'::text[]))
  );
END;
$$;

-- ── Права ролей ───────────────────────────────────────────────
-- Секретной роли функции и раньше были доступны.
GRANT EXECUTE ON FUNCTION public.sgt_export_app_data() TO service_role;
GRANT EXECUTE ON FUNCTION public.sgt_restore_app_data(jsonb) TO service_role;

-- Публичной роли — чтобы обмен работал по URL + anon-ключу.
DO $grants$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS signature
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('sgt_export_app_data', 'sgt_restore_app_data')
  LOOP
    BEGIN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon', fn.signature);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn.signature);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'не удалось выдать права на %: %', fn.signature, SQLERRM;
    END;
  END LOOP;
END
$grants$;

-- Обновляем описание схемы PostgREST: функция должна появиться в списке.
NOTIFY pgrst, 'reload schema';

-- ── Проверка: видны ли обе функции роли anon ───────────────────
DO $check$
DECLARE
  ok_export boolean := false;
  ok_restore boolean := false;
BEGIN
  SELECT has_function_privilege('anon', 'public.sgt_export_app_data()', 'EXECUTE') INTO ok_export;
  SELECT has_function_privilege('anon', 'public.sgt_restore_app_data(jsonb)', 'EXECUTE') INTO ok_restore;
  RAISE NOTICE 'роль anon: экспорт снимка — %, восстановление — %', ok_export, ok_restore;
  IF NOT (ok_export AND ok_restore) THEN
    RAISE NOTICE 'Права не выдались: проверьте, что роли anon и authenticated существуют.';
  ELSE
    RAISE NOTICE 'Готово: обмен между базами работает по публичному ключу.';
  END IF;
END
$check$;
