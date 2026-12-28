// src/app/api/admin/mass-discount/route.ts
import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { requireAdminApi } from "@/lib/auth";
import { getAdminDb } from "@/lib/supabase";
import { invalidateProductsCache } from "@/lib/supabase-queries";

/**
 * Массовые скидки (админка «Массовые скидки»):
 * процентная скидка по категории или по списку товаров, с округлением
 * цены до 0,5 ₽ / 1 ₽ и датами акции. Товары получают флаг распродажи
 * и показываются в секции на главной — в пределах периода акции.
 *
 * Округление и даты лежат в колонках discount_rounding / sale_start /
 * sale_end (supabase/migration_product_sale_meta.sql). Если миграция
 * ещё не применена, скидка применяется без этих колонок (как принято
 * в остальных местах: товар сохраняется всегда).
 */

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const META_COLUMNS = ["discount_rounding", "sale_start", "sale_end"] as const;

function isValidDateKey(v: unknown): v is string {
  if (typeof v !== "string" || !DATE_KEY_RE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isMissingMetaColumnError(err: any): boolean {
  if (!err) return false;
  const msg = String(err.message || err.details || "").toLowerCase();
  if (!META_COLUMNS.some((c) => msg.includes(c))) return false;
  return (
    err.code === "PGRST204" ||
    err.code === "42703" ||
    msg.includes("schema cache") ||
    msg.includes("does not exist")
  );
}

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

export async function POST(request: NextRequest) {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;

  try {
    const body: any = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return badRequest("Некорректный запрос");

    const mode = body.mode;
    if (mode !== "apply" && mode !== "clear") {
      return badRequest("Неизвестный режим массовой скидки.");
    }

    // --- Payload по режиму ---
    let payload: Record<string, any>;
    if (mode === "apply") {
      const percent = Number(body.percent);
      if (!Number.isFinite(percent) || percent <= 0 || percent >= 100) {
        return badRequest("Процент скидки должен быть больше 0 и меньше 100.");
      }
      const rounding = Number(body.rounding || 0);
      if (![0, 0.5, 1].includes(rounding)) {
        return badRequest("Округление цены: выберите «без округления», 0,5 ₽ или 1 ₽.");
      }
      const start = body.start ? body.start : null;
      const end = body.end ? body.end : null;
      if (start !== null && !isValidDateKey(start)) {
        return badRequest("Некорректная дата начала акции.");
      }
      if (end !== null && !isValidDateKey(end)) {
        return badRequest("Некорректная дата окончания акции.");
      }
      if (start && end && end < start) {
        return badRequest("Дата окончания акции раньше даты начала.");
      }
      payload = {
        is_sale: true,
        discount_type: "percent",
        discount_value: percent,
        discount_rounding: rounding || null,
        sale_start: start,
        sale_end: end,
        updated_at: new Date().toISOString(),
      };
    } else {
      payload = {
        is_sale: false,
        discount_type: null,
        discount_value: null,
        discount_rounding: null,
        sale_start: null,
        sale_end: null,
        updated_at: new Date().toISOString(),
      };
    }

    // --- Цель: категория или список товаров ---
    const db = getAdminDb();
    const scope: any = body.scope || {};
    let rows: any[] = [];

    const fetchRows = async (applyQuery: (q: any) => any) => {
      // Сначала пробуем с is_service (услуги в распродажу не идут);
      // если колонки ещё нет — повторяем без неё.
      const withService = await applyQuery(db.from("products").select("id,price,is_service"));
      if (!withService.error) return (withService.data || []) as any[];
      const plain = await applyQuery(db.from("products").select("id,price"));
      if (plain.error) throw plain.error;
      return (plain.data || []) as any[];
    };

    if (scope.type === "category") {
      const categoryId = String(scope.categoryId || "").trim();
      if (!categoryId) return badRequest("Выберите категорию.");
      rows = await fetchRows((q) => q.eq("category_id", categoryId));
    } else if (scope.type === "products") {
      const ids = [
        ...new Set(
          (Array.isArray(scope.ids) ? scope.ids : [])
            .map((v: unknown) => String(v || "").trim())
            .filter(Boolean)
        ),
      ].slice(0, 5000);
      if (ids.length === 0) return badRequest("Выберите хотя бы один товар.");
      rows = await fetchRows((q) => q.in("id", ids));
    } else {
      return badRequest("Не указан объект скидки (категория или товары).");
    }

    // Услуги пропускаем всегда; при применении — ещё и товары без цены.
    const nonService = rows.filter((r) => r.is_service !== true);
    const targets =
      mode === "apply" ? nonService.filter((r) => r.price != null) : nonService;
    const skipped = rows.length - targets.length;

    const updateOne = async (id: string) => {
      let { error } = await db.from("products").update(payload).eq("id", id);
      if (error && isMissingMetaColumnError(error)) {
        const slim: Record<string, any> = { ...payload };
        for (const c of META_COLUMNS) delete slim[c];
        ({ error } = await db.from("products").update(slim).eq("id", id));
      }
      if (error) throw error;
    };

    const batchSize = 10;
    for (let i = 0; i < targets.length; i += batchSize) {
      await Promise.all(
        targets.slice(i, i + batchSize).map((r) => updateOne(String(r.id)))
      );
    }

    invalidateProductsCache();
    revalidateTag("products", { expire: 0 });
    return NextResponse.json({ success: true, updated: targets.length, skipped });
  } catch (error) {
    console.error("Mass discount error:", error);
    return NextResponse.json({ error: "Ошибка сервера" }, { status: 500 });
  }
}
