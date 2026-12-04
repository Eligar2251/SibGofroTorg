// =========================================================
// FILE: src/lib/db-transfer.ts
// Логика переноса данных между двумя удалёнными базами:
// сверка содержимого, оценка готовности и разбор результата.
//
// Модуль чистый (без БД, без React, без серверных импортов) —
// его можно покрыть обычным тестом node:test.
//
// ЗАЧЕМ ЭТО НУЖНО
// В проекте две удалённые базы: рабочая и резервная. Перенос данных
// между ними уже умеет делать SQL-функция sgt_restore_app_data, но
// владельцу нужно заранее понимать:
//   • какая база доступна и на ней применена ли общая миграция;
//   • совпадает ли содержимое таблиц в двух базах;
//   • что мешает начать перенос (разные списки таблиц, недоступная БД).
// Здесь собрана именно эта «до и после» проверка — без обращений к сети,
// чтобы её можно было тестировать и показывать в админке.
// =========================================================

/** Какая из двух удалённых баз участвует в переносе. */
export type TransferBackend = "primary" | "secondary";

/** Состояние одной базы: готова ли она к переносу. */
export interface BackendStatus {
  backend: TransferBackend;
  /** Название базы для человека («Supabase #1 (Основной)»). */
  label: string;
  /** Заданы ли адрес и секретный ключ. */
  configured: boolean;
  /** Отвечает ли база. */
  reachable: boolean;
  /** Есть ли на базе таблицы приложения (то есть применена ли общая миграция). */
  hasSchema: boolean;
  /** Есть ли на базе функции полного снимка и восстановления. null — не удалось проверить. */
  hasCopyFunctions: boolean | null;
  /** Товаров в таблице products — грубая проверка, что база не пустая. */
  productsCount: number | null;
  /** Указан публичный ключ (роль anon) вместо секретного. */
  keyIsPublic?: boolean;
  error: string | null;
}

/** Сравнение одной таблицы между базами. */
export interface TableDiff {
  table: string;
  /** Строк в исходной базе. */
  source: number;
  /** Строк в целевой базе; null — таблицы там нет. */
  target: number | null;
  status: "equal" | "different" | "missing" | "extra";
}

/** Результат сверки двух баз. */
export interface TransferComparison {
  diffs: TableDiff[];
  totalSource: number;
  totalTarget: number;
  /** Во всех таблицах одинаковое число строк. */
  identical: boolean;
  /** Таблиц, которых нет в целевой базе. */
  missingInTarget: string[];
  /** Таблиц, которых нет в исходной базе. */
  extraInTarget: string[];
}

/** План переноса: можно ли переносить и что мешает. */
export interface TransferPlan {
  ready: boolean;
  problems: string[];
  /** Предупреждения: перенос возможен, но часть таблиц не совпадёт. */
  warnings?: string[];
}

/** Подсказка, когда на базе нет таблиц приложения. */
export const MIGRATION_HINT =
  "supabase/FULL_DATABASE_MIGRATION.sql (создаёт все таблицы, триггеры и функции полного снимка)";

/**
 * Подсказка, когда нет служебных функций переноса.
 *
 * Их нет в двух случаях: миграция не выполнена — либо выполнена, но
 * PostgREST не обновил описание схемы (функции выданы только
 * service_role, и публичный ключ их не показывает). Поэтому говорим
 * оба варианта, а не один — иначе человек заново и заново
 * переустанавливает уже установленную миграцию.
 */
export const COPY_FUNCTION_HINT =
  "выполните на этой базе supabase/FULL_DATABASE_MIGRATION.sql; если он уже выполнен — обновите описание схемы: NOTIFY pgrst, 'reload schema'; (в SQL Editor)";

/**
 * Подсказка, когда указан публичный ключ.
 *
 * Служебные функции переноса выданы только роли service_role, поэтому
 * при ключе роли anon их не видно — и база выглядит «без миграции».
 * На своей базе это лечится либо выдачей роли anon прав
 * (supabase/enable_anon_access.sql), либо секретным ключом.
 */
export const PUBLIC_KEY_HINT =
  "указан публичный ключ (роль anon): служебные функции переноса ему не выданы. Либо возьмите секретный ключ (service_role), либо на своей базе выполните supabase/enable_anon_access.sql — тогда и перенос, и чтение служебных таблиц заработают";

/** Количество строк в каждой таблице снимка. */
export function snapshotTableCounts(
  snapshot: { tables?: Record<string, unknown[]> | null } | null | undefined
): Record<string, number> {
  const counts: Record<string, number> = {};
  const tables = snapshot?.tables;
  if (!tables || typeof tables !== "object") return counts;
  for (const [name, rows] of Object.entries(tables)) {
    counts[name] = Array.isArray(rows) ? rows.length : 0;
  }
  return counts;
}

/**
 * Сравнивает две базы по числу строк в каждой таблице.
 *
 * Таблицы, которых нет в целевой базе, попадают в `missingInTarget`:
 * восстановление требует одинакового списка таблиц и остановится.
 */
export function compareTableCounts(
  source: Record<string, number>,
  target: Record<string, number>
): TransferComparison {
  const sourceNames = Object.keys(source).sort();
  const targetNames = Object.keys(target).sort();

  const diffs: TableDiff[] = [];
  const missingInTarget: string[] = [];
  const extraInTarget: string[] = [];

  for (const name of sourceNames) {
    const sourceRows = Number(source[name]) || 0;
    if (!Object.hasOwn(target, name)) {
      missingInTarget.push(name);
      diffs.push({
        table: name,
        source: sourceRows,
        target: null,
        status: "missing",
      });
      continue;
    }
    const targetRows = Number(target[name]) || 0;
    diffs.push({
      table: name,
      source: sourceRows,
      target: targetRows,
      status: sourceRows === targetRows ? "equal" : "different",
    });
  }

  for (const name of targetNames) {
    if (Object.hasOwn(source, name)) continue;
    extraInTarget.push(name);
    diffs.push({
      table: name,
      source: 0,
      target: Number(target[name]) || 0,
      status: "extra",
    });
  }

  const totalSource = sourceNames.reduce(
    (sum, name) => sum + (Number(source[name]) || 0),
    0
  );
  const totalTarget = targetNames.reduce(
    (sum, name) => sum + (Number(target[name]) || 0),
    0
  );

  return {
    diffs,
    totalSource,
    totalTarget,
    identical:
      missingInTarget.length === 0 &&
      extraInTarget.length === 0 &&
      diffs.every((d) => d.status === "equal"),
    missingInTarget,
    extraInTarget,
  };
}

/** Сверяет два снимка баз (результат `sgt_export_app_data`). */
export function compareSnapshots(
  source: { tables?: Record<string, unknown[]> | null } | null | undefined,
  target: { tables?: Record<string, unknown[]> | null } | null | undefined
): TransferComparison {
  return compareTableCounts(snapshotTableCounts(source), snapshotTableCounts(target));
}

/**
 * План переноса: что мешает начать.
 *
 * Проверяются обе базы и (если сверка уже сделана) совпадение схем.
 */
export function buildTransferPlan(
  source: BackendStatus,
  target: BackendStatus,
  comparison?: TransferComparison | null
): TransferPlan {
  const problems: string[] = [];

  if (!source.configured) {
    problems.push(
      `Исходная база «${source.label}» не настроена: задайте её адрес и секретный ключ.`
    );
  } else if (!source.reachable) {
    problems.push(
      `Исходная база «${source.label}» недоступна: ${source.error || "нет связи"}`
    );
  } else if (!source.hasSchema) {
    problems.push(
      `На исходной базе «${source.label}» нет таблиц приложения — примените ${MIGRATION_HINT}.`
    );
  } else if (!source.hasCopyFunctions) {
    problems.push(
      source.keyIsPublic
        ? `На исходной базе «${source.label}» нет функции sgt_export_app_data — ${PUBLIC_KEY_HINT}.`
        : `На исходной базе «${source.label}» нет функции sgt_export_app_data — ${COPY_FUNCTION_HINT}.`
    );
  }

  if (!target.configured) {
    problems.push(
      `Целевая база «${target.label}» не настроена: задайте её адрес и секретный ключ.`
    );
  } else if (!target.reachable) {
    problems.push(
      `Целевая база «${target.label}» недоступна: ${target.error || "нет связи"}`
    );
  } else if (!target.hasSchema) {
    problems.push(
      `На целевой базе «${target.label}» нет таблиц приложения. Сначала выполните на ней ${MIGRATION_HINT}.`
    );
  } else if (!target.hasCopyFunctions) {
    problems.push(
      target.keyIsPublic
        ? `На целевой базе «${target.label}» нет функции sgt_restore_app_data — ${PUBLIC_KEY_HINT}.`
        : `На целевой базе «${target.label}» нет функции sgt_restore_app_data — ${COPY_FUNCTION_HINT}.`
    );
  }

  // Расхождение списков таблиц больше не мешает переносу: общие
  // таблицы переносятся, а остальные перечисляются в отчёте.
  const warnings: string[] = [];
  if (comparison) {
    if (comparison.missingInTarget.length) {
      warnings.push(
        `На целевой базе нет таблиц: ${comparison.missingInTarget.join(", ")}. Они останутся как есть — чтобы они заполнялись, выполните на целевой базе ${MIGRATION_HINT}.`
      );
    }
    if (comparison.extraInTarget.length) {
      warnings.push(
        `На целевой базе есть лишние таблицы: ${comparison.extraInTarget.join(", ")}. Они будут очищены, если ссылаются на переносимые данные.`
      );
    }
  }

  return { ready: problems.length === 0, problems, warnings };
}

/** Отчёт восстановления: что перенесено, что пропущено и почему. */
export interface RestoreReport {
  tables?: number;
  rows?: number;
  missing_on_target?: string[];
  extra_on_target?: string[];
  skipped?: string[];
  cleared?: string[];
}

/** Человеческое описание отчёта восстановления. */
export function describeRestoreReport(report: RestoreReport | null | undefined): string {
  if (!report) return "";
  const parts: string[] = [];
  if (typeof report.tables === "number") {
    parts.push(`восстановлено таблиц: ${report.tables}`);
  }
  if (typeof report.rows === "number") {
    parts.push(`строк: ${report.rows}`);
  }
  if (report.missing_on_target?.length) {
    parts.push(
      `на целевой базе нет таблиц (остались как есть): ${report.missing_on_target.join(", ")}`
    );
  }
  if (report.extra_on_target?.length) {
    parts.push(`лишние таблицы цели: ${report.extra_on_target.join(", ")}`);
  }
  if (report.skipped?.length) {
    parts.push(`пропущено из-за расхождения колонок: ${report.skipped.join(", ")}`);
  }
  if (report.cleared?.length) {
    parts.push(`очищено (ссылались на переносимые данные): ${report.cleared.join(", ")}`);
  }
  return parts.join("; ");
}

/** Короткое описание расхождений для показа владельцу. */
export function describeComparison(comparison: TransferComparison): string {
  if (comparison.identical) {
    return `Содержимое совпадает: ${comparison.totalSource} строк в ${comparison.diffs.length} таблицах.`;
  }
  const different = comparison.diffs.filter((d) => d.status === "different");
  const parts: string[] = [];
  if (different.length) {
    parts.push(
      `различаются строки в ${different.length} таблицах (${different
        .slice(0, 5)
        .map((d) => d.table)
        .join(", ")}${different.length > 5 ? ", …" : ""})`
    );
  }
  if (comparison.missingInTarget.length) {
    parts.push(`в целевой базе нет ${comparison.missingInTarget.length} таблиц`);
  }
  if (comparison.extraInTarget.length) {
    parts.push(`в целевой базе есть ${comparison.extraInTarget.length} лишних таблиц`);
  }
  return `Расхождения: ${parts.join("; ")}. В источнике ${comparison.totalSource} строк, в целевой ${comparison.totalTarget}.`;
}
