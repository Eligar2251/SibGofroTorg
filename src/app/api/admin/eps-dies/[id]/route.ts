// =========================================================
// FILE: src/app/api/admin/eps-dies/[id]/route.ts
// Одна штанцформа из EPS: чертёж целиком (GET), правка (PUT), удаление.
// =========================================================

import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth";
import { logActivity } from "@/lib/activity-log";
import { deleteEpsDie, getEpsDie, updateEpsDie } from "@/lib/eps-die/store";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

function failure(where: string, e: unknown, fallback: string): NextResponse {
  console.error(`[eps-dies ${where}]`, e);
  return NextResponse.json(
    { error: e instanceof Error ? e.message : fallback },
    { status: 400 },
  );
}

export async function GET(_request: NextRequest, { params }: Params) {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    return NextResponse.json({ die: await getEpsDie((await params).id) });
  } catch (e) {
    return failure("GET", e, "Не удалось открыть штанц");
  }
}

export async function PUT(request: NextRequest, { params }: Params) {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    const die = await updateEpsDie((await params).id, (await request.json()) ?? {});
    await logActivity({
      adminName: auth.displayName || auth.username || "Администратор",
      adminRole: auth.role || "admin",
      action: "update",
      entityType: "eps-die",
      entityId: die.id,
      entityLabel: `Штанц из EPS «${die.name}» ${die.w}×${die.h} мм`,
      details: { fileName: die.fileName },
    });
    return NextResponse.json({ die });
  } catch (e) {
    return failure("PUT", e, "Не удалось сохранить штанц");
  }
}

export async function DELETE(_request: NextRequest, { params }: Params) {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    const die = await deleteEpsDie((await params).id);
    await logActivity({
      adminName: auth.displayName || auth.username || "Администратор",
      adminRole: auth.role || "admin",
      action: "delete",
      entityType: "eps-die",
      entityId: die.id,
      entityLabel: `Удалён штанц из EPS «${die.name}»`,
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return failure("DELETE", e, "Не удалось удалить штанц");
  }
}
