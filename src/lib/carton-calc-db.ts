// =========================================================
// FILE: src/lib/carton-calc-db.ts
// Серверная часть базы калькулятора гофрокартона.
//
// База (марки картона, штанцформы, форматы листа) хранится одной записью
// в таблице settings под ключом carton_calc_database — так же, как
// шаблоны фото (photo_templates). Набор небольшой, отдельные таблицы
// избыточны, а запись переживает перезагрузку и доступна с любого
// устройства.
//
// Пишем только через getAdminDb (service_role), поэтому RLS на settings
// остаётся включённой без политик.
// =========================================================

import { getAdminDb } from "./supabase";
import {
  CARTON_CALC_DB_KEY,
  parseDatabase,
  serializeDatabase,
  type CartonCalcDatabase,
} from "./carton-calc/database";

/** Максимальный размер базы в символах (защита от абсурдных данных). */
const MAX_DB_CHARS = 400_000;

export class CartonCalcDbError extends Error {
  status: number;

  constructor(message: string, status = 500) {
    super(message);
    this.name = "CartonCalcDbError";
    this.status = status;
  }
}

/** Читает базу. Если записи нет или она битая — возвращает дефолты. */
export async function getCartonCalcDatabase(): Promise<CartonCalcDatabase> {
  try {
    const db = getAdminDb();
    const { data, error } = await db
      .from("settings")
      .select("value")
      .eq("key", CARTON_CALC_DB_KEY)
      .maybeSingle();
    if (error) {
      console.warn("[carton-calc] чтение базы:", error.message || error);
      return parseDatabase(null);
    }
    const raw = (data as { value?: unknown } | null)?.value;
    if (raw == null) return parseDatabase(null);
    return parseDatabase(raw);
  } catch (error) {
    console.warn("[carton-calc] чтение базы:", error);
    return parseDatabase(null);
  }
}

/** Сохраняет базу целиком. */
export async function saveCartonCalcDatabase(
  database: CartonCalcDatabase,
): Promise<CartonCalcDatabase> {
  const clean = parseDatabase(database);
  const text = serializeDatabase(clean);
  if (text.length > MAX_DB_CHARS) {
    throw new CartonCalcDbError("База получилась слишком большой", 400);
  }
  try {
    const db = getAdminDb();
    const { error } = await db.from("settings").upsert(
      {
        key: CARTON_CALC_DB_KEY,
        value: text,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "key" },
    );
    if (error) {
      throw new CartonCalcDbError(
        error.message || "Не удалось сохранить базу калькулятора",
        500,
      );
    }
  } catch (error) {
    if (error instanceof CartonCalcDbError) throw error;
    const message = (error as { message?: string })?.message || "Не удалось сохранить базу";
    throw new CartonCalcDbError(message, 500);
  }
  return clean;
}
