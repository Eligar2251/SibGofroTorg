// =========================================================
// FILE: src/app/api/admin/warehouse/production-plans/route.ts
// Планы на изготовление: список и создание. Склад не меняется —
// проведение живёт в [id]/route.ts.
// =========================================================

import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth";
import { logActivity } from "@/lib/activity-log";
import {
  PlansTableMissingError,
  createProductionPlan,
  listProductionPlans,
} from "@/lib/production-plan-store";

export async function GET() {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    return NextResponse.json({ plans: await listProductionPlans() });
  } catch (e) {
    // Без таблицы раздел работает: план можно составить и напечатать.
    if (e instanceof PlansTableMissingError) {
      return NextResponse.json({ plans: [], notice: e.message });
    }
    console.error("[production-plans GET]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Не удалось загрузить планы" },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    const actor = auth.displayName || auth.username || null;
    const plan = await createProductionPlan(
      (await request.json().catch(() => null)) ?? {},
      actor,
    );
    await logActivity({
      adminName: actor || "Администратор",
      adminRole: auth.role || "admin",
      action: "create",
      entityType: "production-plan",
      entityId: plan.id,
      entityLabel: `План ПЛ-${plan.number}`,
      details: { lines: plan.lines },
    });
    return NextResponse.json({ plan });
  } catch (e) {
    console.error("[production-plans POST]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Не удалось сохранить план" },
      { status: 400 },
    );
  }
}
