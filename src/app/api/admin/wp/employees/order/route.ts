// src/app/api/admin/wp/employees/order/route.ts
// Учёт макулатуры: порядок сотрудников в таблице зарплат.
// Справочник employees общий с учётом СибГофроТорг, поэтому порядок
// строк один и тот же в обоих модулях.
import { NextRequest, NextResponse } from "next/server";
import { reorderEmployees } from "@/lib/warehouse";
import { requireWastepaperApi } from "@/lib/wastepaper-account";

export const dynamic = "force-dynamic";

export async function PUT(request: NextRequest) {
  const auth = await requireWastepaperApi();
  if (auth instanceof NextResponse) return auth;
  try {
    const body = await request.json().catch(() => ({}));
    const raw = Array.isArray(body?.ids) ? body.ids : [];
    const ids = raw
      .map((value: unknown) => String(value ?? "").trim())
      .filter(Boolean);
    if (ids.length === 0) {
      return NextResponse.json(
        { error: "Пустой порядок сотрудников" },
        { status: 400 }
      );
    }
    await reorderEmployees(ids);
    return NextResponse.json({ success: true, count: ids.length });
  } catch (error: any) {
    console.error("WP reorder employees error:", error);
    return NextResponse.json(
      { error: error?.message || "Ошибка сервера" },
      { status: 400 }
    );
  }
}
