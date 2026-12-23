// =========================================================
// FILE: src/app/api/admin/warehouse/production-plans/[id]/route.ts
// Один план: правка (PUT), проведение и отмена (PATCH), удаление.
// =========================================================

import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth";
import { logActivity } from "@/lib/activity-log";
import {
  deleteProductionPlan,
  postProductionPlan,
  unpostProductionPlan,
  updateProductionPlan,
} from "@/lib/production-plan-store";

type Params = { params: Promise<{ id: string }> };

function failure(where: string, e: unknown, fallback: string): NextResponse {
  console.error(`[production-plans ${where}]`, e);
  return NextResponse.json(
    { error: e instanceof Error ? e.message : fallback },
    { status: 400 },
  );
}

export async function PUT(request: NextRequest, { params }: Params) {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    const { id } = await params;
    const plan = await updateProductionPlan(id, await request.json());
    await logActivity({
      adminName: auth.displayName || auth.username || "Администратор",
      adminRole: auth.role || "admin",
      action: "update",
      entityType: "production-plan",
      entityId: plan.id,
      entityLabel: `План ПЛ-${plan.number}`,
      details: { lines: plan.lines },
    });
    return NextResponse.json({ plan });
  } catch (e) {
    return failure("PUT", e, "Не удалось сохранить план");
  }
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    const { id } = await params;
    const body = (await request.json().catch(() => null)) ?? {};
    if (body.action !== "post" && body.action !== "unpost") {
      return NextResponse.json(
        { error: "Неизвестное действие" },
        { status: 400 },
      );
    }
    const posting = body.action === "post";
    const actor = auth.displayName || auth.username || null;
    const result = posting
      ? await postProductionPlan(id, {
          rev: body.rev,
          allowNegativeStock: body.allowNegativeStock === true,
          createdBy: actor,
        })
      : await unpostProductionPlan(id);

    await logActivity({
      adminName: actor || "Администратор",
      adminRole: auth.role || "admin",
      action: posting ? "post" : "cancel",
      entityType: "production-plan",
      entityId: result.plan.id,
      entityLabel: posting
        ? `Проведён план ПЛ-${result.plan.number} → КМП-${result.assembly.number}`
        : `Отменено проведение плана ПЛ-${result.plan.number} (КМП-${result.assembly.number})`,
      details: { assemblyId: result.assembly.id },
    });
    return NextResponse.json(result);
  } catch (e) {
    return failure("PATCH", e, "Не удалось провести план");
  }
}

export async function DELETE(_request: NextRequest, { params }: Params) {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    const { id } = await params;
    const plan = await deleteProductionPlan(id);
    await logActivity({
      adminName: auth.displayName || auth.username || "Администратор",
      adminRole: auth.role || "admin",
      action: "delete",
      entityType: "production-plan",
      entityId: plan.id,
      entityLabel: `Удалён план ПЛ-${plan.number}`,
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return failure("DELETE", e, "Не удалось удалить план");
  }
}
