// =========================================================
// FILE: src/app/api/admin/eps-dies/route.ts
// Штанцформы из файлов EPS: список (GET) и сохранение новой (POST).
// Сам файл читает браузер, сюда приходят только линии развёртки.
// =========================================================

import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth";
import { logActivity } from "@/lib/activity-log";
import { EpsDiesTableMissingError, createEpsDie, listEpsDies } from "@/lib/eps-die/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    return NextResponse.json({ dies: await listEpsDies() });
  } catch (e) {
    // Без таблицы вкладка работает: файлы читаются, просто не сохраняются.
    if (e instanceof EpsDiesTableMissingError) {
      return NextResponse.json({ dies: [], notice: e.message });
    }
    console.error("[eps-dies GET]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Не удалось загрузить штанцы" },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    const actor = auth.displayName || auth.username || null;
    const die = await createEpsDie((await request.json()) ?? {}, actor);
    await logActivity({
      adminName: actor || "Администратор",
      adminRole: auth.role || "admin",
      action: "create",
      entityType: "eps-die",
      entityId: die.id,
      entityLabel: `Штанц из EPS «${die.name}» ${die.w}×${die.h} мм`,
      details: { fileName: die.fileName },
    });
    return NextResponse.json({ die });
  } catch (e) {
    console.error("[eps-dies POST]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Не удалось сохранить штанц" },
      { status: 400 },
    );
  }
}
