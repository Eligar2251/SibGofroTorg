// =========================================================
// FILE: src/app/api/admin/box-die-registry/route.ts
// Реестр «коробка → FEFCO + штанцформа»: чтение и сохранение.
//
// GET  → текущий реестр.
// PUT  → сохранить реестр и АВТОМАТИЧЕСКИ выгрузить штанцформы
//        в базу калькулятора листа картона (carton-calc): записи с
//        габаритом A×B становятся штанцформами с id «regdie-…».
//
// Доступно owner, admin и manager (см. canAccessAdminApi).
// =========================================================

import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth";
import { logAdminAction } from "@/lib/activity-log";
import {
  saveBoxDieRegistry,
  getBoxDieRegistry,
} from "@/lib/supabase-queries";
import {
  BOX_DIE_ID_PREFIX,
  boxDieRegistryToCartonDies,
  sanitizeBoxDieRegistry,
  type BoxDieRegistry,
} from "@/lib/box-die-registry";
import {
  getCartonCalcDatabaseWithSource,
  saveCartonCalcDatabase,
} from "@/lib/carton-calc-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    const registry = await getBoxDieRegistry();
    return NextResponse.json({
      registry,
      generatedDies: boxDieRegistryToCartonDies(registry).length,
    });
  } catch (error) {
    console.error("Get box die registry error:", error);
    return NextResponse.json(
      { error: "Не удалось загрузить реестр штанцформ" },
      { status: 500 }
    );
  }
}

/**
 * Пересоздаёт в базе калькулятора картона штанцформы из реестра:
 * старые «regdie-…» убираются, на их место приходят актуальные.
 * Ручные штанцформы (без префикса) не трогаются.
 */
async function syncCartonCalcDies(
  registry: BoxDieRegistry
): Promise<{ generated: number; storage?: string; notice?: string }> {
  const generated = boxDieRegistryToCartonDies(registry);
  const { database } = await getCartonCalcDatabaseWithSource();
  const manualDies = database.dies.filter(
    (die) => !die.id.startsWith(BOX_DIE_ID_PREFIX)
  );
  const saved = await saveCartonCalcDatabase({
    ...database,
    dies: [...manualDies, ...generated],
  });
  return {
    generated: generated.length,
    storage: saved.storage,
    ...(saved.notice ? { notice: saved.notice } : {}),
  };
}

export async function PUT(request: NextRequest) {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json();
    const rawRegistry = body?.registry ?? body;
    if (
      !rawRegistry ||
      typeof rawRegistry !== "object" ||
      Array.isArray(rawRegistry)
    ) {
      return NextResponse.json(
        { error: "Ожидался объект реестра штанцформ" },
        { status: 400 }
      );
    }

    const sanitized = sanitizeBoxDieRegistry(rawRegistry);
    const saved = await saveBoxDieRegistry(sanitized);

    // Штанцформы выгружаем в калькулятор картона. Ошибка выгрузки не
    // должна откатывать сохранение реестра — сообщаем о ней отдельно.
    let cartonCalc: Awaited<ReturnType<typeof syncCartonCalcDies>> | null = null;
    let cartonCalcError: string | undefined;
    try {
      cartonCalc = await syncCartonCalcDies(saved);
    } catch (error) {
      console.error("Box die registry → carton-calc sync error:", error);
      cartonCalcError =
        "Реестр сохранён, но штанцформы не удалось выгрузить в калькулятор картона";
    }

    const actor = auth.displayName || auth.username;
    await logAdminAction(
      actor,
      auth.role,
      "update",
      "box-die-registry",
      "registry",
      `реестр штанцформ (${saved.entries.length} привязок)`,
      {}
    );

    return NextResponse.json({
      success: true,
      registry: saved,
      cartonCalc,
      ...(cartonCalcError ? { warning: cartonCalcError } : {}),
    });
  } catch (error) {
    console.error("Save box die registry error:", error);
    return NextResponse.json(
      { error: "Не удалось сохранить реестр штанцформ" },
      { status: 500 }
    );
  }
}
