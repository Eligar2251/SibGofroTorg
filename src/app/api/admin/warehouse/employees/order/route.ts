// src/app/api/admin/warehouse/employees/order/route.ts
// Порядок сотрудников в таблице зарплат: клиент присылает список id
// в том порядке, в каком они должны идти, — сервер расставляет номера
// строк (employees.sort_order) и сохраняет.
import { NextRequest, NextResponse } from "next/server";
import { reorderEmployees } from "@/lib/warehouse";
import { requireAdminApi } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function PUT(request: NextRequest) {
  const auth = await requireAdminApi();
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
    console.error("Reorder employees error:", error);
    return NextResponse.json(
      { error: error?.message || "Ошибка сервера" },
      { status: 400 }
    );
  }
}
