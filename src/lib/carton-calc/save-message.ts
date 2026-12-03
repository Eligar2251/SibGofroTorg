// =========================================================
// FILE: src/lib/carton-calc/save-message.ts
// Что сказать человеку после сохранения базы калькулятора.
//
// Раньше на любой отказ от базы показывалось одно и то же: «база
// сохранена в настройках базы (таблицы калькулятора недоступны)».
// Но отказов бывает три, и лечатся они по-разному:
//
//   • таблиц нет вовсе            → нужна миграция;
//   • таблицы в старом виде       → нужна миграция;
//   • база отказала принимать     → дело в самих данных, миграция
//     запись                        ни при чём.
//
// Поэтому причина отказа приходит отдельным полем и попадает в
// текст сообщения — чтобы человек не искал миграцию, когда дело было
// в его же строке.
//
// Модуль чистый (без React): только текст.
// =========================================================

/** Куда легла база. */
export type CalcStorage = "tables" | "settings";

/** Почему база оказалась в settings. */
export type CalcStorageReason =
  | "missing-tables"
  | "old-tables"
  | "write-error";

/** Строка, которую не удалось записать в таблицы. */
export interface CalcSkippedRow {
  kind?: string;
  name?: string;
  reason?: string;
}

export interface CalcSaveMessageInput {
  /** Куда легла база. */
  storage: CalcStorage | null;
  /** Причина, по которой база оказалась в settings. */
  reason?: CalcStorageReason | null;
  /** Текст ошибки базы (когда reason = write-error). */
  error?: string | null;
  /** Подсказка про миграцию (с сервера). */
  notice?: string | null;
  /** Строки, которые остались незаписанными. */
  skipped?: CalcSkippedRow[] | null;
  /** Сколько одинаковых идентификаторов освободили при записи. */
  duplicatesReleased?: number | null;
}

export interface CalcSaveMessage {
  kind: "ok" | "warn";
  text: string;
}

/** Человекочитаемый вид причины отказа. */
export function storageReasonText(
  reason: CalcStorageReason | null | undefined,
  error?: string | null,
): string {
  if (reason === "missing-tables") {
    return "таблицы калькулятора ещё не созданы — нужна миграция";
  }
  if (reason === "old-tables") {
    return "таблицы калькулятора в старом виде — нужна миграция";
  }
  if (reason === "write-error") {
    const text = String(error ?? "").trim();
    return text ? `база отказала: ${text}` : "база отказала принимать запись";
  }
  return "";
}

/** Текст про строки, которые остались незаписанными. */
export function skippedRowsText(
  skipped: CalcSkippedRow[] | null | undefined,
): string {
  if (!skipped || !skipped.length) return "";
  const list = skipped
    .map((row) => {
      const kind = row.kind === "die" ? "штанцформа" : "лист";
      const name = String(row.name ?? "без названия");
      const reason = String(row.reason ?? "не заполнены размеры");
      return `${kind} «${name}» — ${reason}`;
    })
    .join("; ");
  return ` Не записаны: ${list}. Заполните размеры и сохраните ещё раз.`;
}

/**
 * Текст про дубликаты, которые приложение починило само.
 *
 * В таблицах лежали строки с одинаковым идентификатором — из-за
 * этого запись сначала отказывала. Приложение освобождает их и
 * записывает заново, но человек должен знать, что это произошло:
 * иначе копии строк будут копиться дальше.
 */
export function duplicatesFixedText(count: number | null | undefined): string {
  const n = Number(count ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "";
  // Русские числительные: 1 копия, 2 копии, 5 копий — и согласованное
  // с ними прилагательное.
  const one = n % 10 === 1 && n % 100 !== 11;
  const few = !one && n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20);
  const noun = one ? "копия" : few ? "копии" : "копий";
  const adj = one ? "лишняя" : few ? "лишние" : "лишних";
  return ` В таблицах было ${n} ${adj} ${noun} строк с одинаковым идентификатором — приложение их убрало. Если это повторяется — выполните в Supabase → SQL Editor файл supabase/migration_carton_calc_reset.sql (пересборка таблиц калькулятора).`;
}

/**
 * Сообщение после сохранения базы.
 *
 * kind «warn» — база записана, но не туда, куда хотелось (или часть
 * строк не записана). kind «ok» — всё записано как надо.
 */
export function calcSaveMessage(
  input: CalcSaveMessageInput,
): CalcSaveMessage {
  const hint = String(input.notice ?? "").trim();
  const hintText = hint ? ` ${hint}` : "";
  const fixedText = duplicatesFixedText(input.duplicatesReleased);

  if (input.storage === "settings") {
    const reason = storageReasonText(input.reason, input.error);
    const reasonText = reason ? ` (в таблицы записать не удалось: ${reason})` : "";
    return {
      kind: "warn",
      text: `База сохранена в настройках базы${reasonText}. Данные не потеряны.${hintText}`,
    };
  }

  return {
    kind: "ok",
    text: `База сохранена на сервере — в таблицах листов и штанцформ.${skippedRowsText(input.skipped)}${fixedText}${hintText}`,
  };
}
