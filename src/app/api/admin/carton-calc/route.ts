// =========================================================
// FILE: src/app/api/admin/carton-calc/route.ts
// База калькулятора гофрокартона: чтение и сохранение.
//
// GET  → текущая база (марки картона, штанцформы, форматы листа).
// PUT  → сохранить базу целиком.
//
// Хранится в settings под ключом carton_calc_database.
// =========================================================

import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth";
import { logAdminAction } from "@/lib/activity-log";
import {
  CartonCalcDbError,
  cartonCalcTablesExist,
  getCartonCalcDatabaseWithSource,
  saveCartonCalcDatabase,
} from "@/lib/carton-calc-db";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;
  try {
    const { database, source } = await getCartonCalcDatabaseWithSource();
    const tablesReady = await cartonCalcTablesExist();

    // Где реально лежат данные. «settings» — миграция ещё не применена
    // (или данные остались в старой записи): сказать об этом надо,
    // чтобы человек знал, что база не переехала.
    //
    // Пустая база — особый случай: данных нет нигде, поэтому важно,
    // куда их запишут. Если таблицы есть — «tables», иначе «settings».
    const storage: "tables" | "settings" =
      source === "empty" ? (tablesReady ? "tables" : "settings") : source;

    const needMigration = source === "settings" || !tablesReady;
    return NextResponse.json({
      database,
      storage,
      ...(needMigration
        ? {
            notice:
              "База калькулятора лежит одной записью в настройках, а не в отдельных таблицах. Выполните в Supabase → SQL Editor файл supabase/migration_carton_calc.sql — база переедёт в таблицы (листы и штанцформы).",
          }
        : {}),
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
    return NextResponse.json({ success: true, database: saved });
  } catch (error) {
    console.error("Carton-calc write error:", error);
    const status = error instanceof CartonCalcDbError ? error.status : 500;
    const message =
      error instanceof Error ? error.message : "Не удалось сохранить базу";
    return NextResponse.json({ error: message }, { status });
  }
}
