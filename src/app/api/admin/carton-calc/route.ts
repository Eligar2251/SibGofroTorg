// src/app/api/admin/carton-calc/route.ts
// База калькулятора гофрокартона: чтение и сохранение.
//
// GET  → текущая база (штанцформы и листа).
// PUT  → сохранить базу целиком.
//
// База живёт в двух таблицах (carton_calc_dies, carton_calc_sheets).
// Пока миграция не применена, она хранится одной записью в settings —
// калькулятор работает и так, а подсказка говорит, что надо применить
// миграцию. Сохранение никогда не отказывает из-за отсутствия таблиц:
// в таком случае база просто пишется в settings.

import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth";
import { logAdminAction } from "@/lib/activity-log";
import {
  CartonCalcDbError,
  cartonCalcSchemaState,
  getCartonCalcDatabaseWithSource,
  saveCartonCalcDatabase,
} from "@/lib/carton-calc-db";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;
  try {
    const { database, source } = await getCartonCalcDatabaseWithSource();
    const schema = await cartonCalcSchemaState();

    // Где реально лежат данные. «settings» — миграция ещё не применена
    // (или таблицы в старом виде): сказать об этом надо, чтобы человек
    // знал, что база не переехала. Это подсказка, а не ошибка: работать
    // можно и так.
    //
    // Пустая база — особый случай: данных нет нигде, поэтому важно,
    // куда их запишут. Если таблицы готовы — «tables», иначе «settings».
    const storage: "tables" | "settings" =
      source === "empty"
        ? schema === "ready"
          ? "tables"
          : "settings"
        : source;

    const needMigration = source === "settings" || schema !== "ready";
    // Подсказка должна быть точной: где сейчас база и что сделать.
    const notice =
      source === "settings"
        ? "База калькулятора лежит одной записью в настройках, а не в отдельных таблицах. Сохранять и удалять можно и так, но чтобы база была общей для всех, выполните в Supabase → SQL Editor файл supabase/migration_carton_calc.sql — база переедет в таблицы (листы и штанцформы)."
        : schema === "missing"
          ? "Таблиц калькулятора картона в базе нет. Сохранять можно — база ляжет одной записью в настройки, — но чтобы база была общей для всех, выполните в Supabase → SQL Editor файл supabase/migration_carton_calc.sql."
          : schema === "old"
            ? "Таблицы калькулятора картона в базе старой версии. Сохранять можно — база ляжет в настройки, — но чтобы база была общей для всех, выполните в Supabase → SQL Editor файл supabase/migration_carton_calc.sql: он доведёт таблицы до нужного вида."
            : undefined;

    return NextResponse.json({
      database,
      storage,
      ...(needMigration && notice ? { notice } : {}),
    });
  } catch (error) {
    console.error("Carton-calc read error:", error);
    return NextResponse.json(
      { error: "Не удалось прочитать базу калькулятора" },
      { status: 500 },
    );
  }
}

export async function PUT(request: NextRequest) {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;
  try {
    const body = await request.json();
    const database = body?.database;
    if (!database || typeof database !== "object" || Array.isArray(database)) {
      return NextResponse.json(
        { error: "Ожидался объект с базой калькулятора" },
        { status: 400 },
      );
    }
    const saved = await saveCartonCalcDatabase(database);
    const actor = auth.displayName || auth.username;
    await logAdminAction(
      actor,
      auth.role,
      "update",
      "carton-calc",
      "database",
      "база калькулятора гофрокартона",
      {},
    );
    return NextResponse.json({
      success: true,
      database: saved.database,
      storage: saved.storage,
      ...(saved.notice ? { notice: saved.notice } : {}),
      // Причина, по которой база оказалась в settings. Без неё
      // интерфейс выдавал одно и то же «таблицы недоступны» и на
      // отсутствие миграции, и на ошибку в самих данных.
      ...(saved.storageReason ? { storageReason: saved.storageReason } : {}),
      ...(saved.storageError ? { storageError: saved.storageError } : {}),
      // Строки, которые не удалось записать в таблицы (не заполнены
      // размеры) — человек увидит их у себя в интерфейсе.
      ...(saved.skipped ? { skipped: saved.skipped } : {}),
      // Сколько одинаковых идентификаторов пришлось освободить, чтобы
      // запись прошла: в таблицах были копии строк.
      ...(saved.duplicatesReleased
        ? { duplicatesReleased: saved.duplicatesReleased }
        : {}),
    });
  } catch (error) {
    console.error("Carton-calc write error:", error);
    const status = error instanceof CartonCalcDbError ? error.status : 500;
    const message =
      error instanceof Error ? error.message : "Не удалось сохранить базу";
    return NextResponse.json({ error: message }, { status });
  }
}
