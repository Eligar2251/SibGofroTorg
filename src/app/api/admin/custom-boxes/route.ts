// =========================================================
// FILE: src/app/api/admin/custom-boxes/route.ts
// Настройки закрытой страницы «Изготовление самосборных коробов на заказ».
// Доступно owner, admin и manager (см. canAccessAdminApi).
// =========================================================

import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth";
import { getCustomBoxesConfig, saveCustomBoxesConfig } from "@/lib/supabase-queries";
import {
  CUSTOM_BOXES_PUBLIC_PATH,
  sanitizeCustomBoxesConfig,
} from "@/lib/custom-boxes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    const config = await getCustomBoxesConfig();
    return NextResponse.json({
      config,
      publicPath: CUSTOM_BOXES_PUBLIC_PATH,
    });
  } catch (error) {
    console.error("Get custom boxes config error:", error);
    return NextResponse.json(
      { error: "Не удалось загрузить настройки страницы" },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json();
    const rawConfig = body?.config ?? body;
    if (!rawConfig || typeof rawConfig !== "object" || Array.isArray(rawConfig)) {
      return NextResponse.json(
        { error: "Некорректные данные настроек" },
        { status: 400 }
      );
    }

    const sanitized = sanitizeCustomBoxesConfig(rawConfig);

    const activeFefco = sanitized.fefcoTypes.filter((f) => f.enabled);
    if (activeFefco.length === 0) {
      return NextResponse.json(
        { error: "Включите хотя бы одну конструкцию FEFCO" },
        { status: 400 }
      );
    }

    const activeCardboards = sanitized.cardboards.filter((c) => c.enabled);
    if (activeCardboards.length === 0) {
      return NextResponse.json(
        { error: "Включите хотя бы один тип картона" },
        { status: 400 }
      );
    }

    const activeSizes = sanitized.sizes.filter((s) => s.enabled);
    if (activeSizes.length === 0 && !sanitized.general.allowCustomSize) {
      return NextResponse.json(
        {
          error:
            "Включите хотя бы один размер или разрешите клиенту указывать свой размер",
        },
        { status: 400 }
      );
    }

    const saved = await saveCustomBoxesConfig(sanitized);
    return NextResponse.json({
      success: true,
      config: saved,
      publicPath: CUSTOM_BOXES_PUBLIC_PATH,
    });
  } catch (error) {
    console.error("Save custom boxes config error:", error);
    return NextResponse.json(
      { error: "Не удалось сохранить настройки страницы" },
      { status: 500 }
    );
  }
}
