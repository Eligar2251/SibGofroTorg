// =========================================================
// FILE: src/app/api/admin/database/transfer/route.ts
// Перенос данных между двумя удалёнными базами прямо с сайта.
//
//   GET  — состояние обеих баз и (по запросу) сверка содержимого;
//   POST — перенос «источник → цель» с подтверждением полной замены.
//
// Доступ: только владелец (owner).
//
// ЗАЧЕМ ЭТО НУЖНО
// Переезд на вторую базу (например, на Beget) требовал ручной работы:
// выгрузка файла, загрузка файла, проверка результата. Здесь весь
// перенос выполняется на сервере: снимок источника снимается функцией
// sgt_export_app_data, а целевая база заменяется транзакционно через
// sgt_restore_app_data. После переноса выполняется повторная сверка —
// видно, совпадают ли базы.
// =========================================================

import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth";
import { logActivity } from "@/lib/activity-log";
import { invalidateProductsCache } from "@/lib/supabase-queries";
import { invalidateDatabaseSchemaCache } from "@/lib/admin-database";
import { readFullBackupSettings } from "@/lib/full-backup-settings";
import { isFullBackupRunning } from "@/lib/full-backup";
import {
  compareBackends,
  probeTransferBackend,
  transferBetweenBackends,
} from "@/lib/db-transfer-service";
import { buildTransferPlan, type TransferBackend } from "@/lib/db-transfer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function ownerOnly() {
  const auth = await requireAdminApi();
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== "owner") {
    return NextResponse.json({ error: "Доступ только владельцу" }, { status: 403 });
  }
  return auth;
}

function parseBackend(raw: unknown): TransferBackend | null {
  return raw === "primary" || raw === "secondary" ? raw : null;
}

export async function GET(req: NextRequest) {
  const auth = await ownerOnly();
  if (auth instanceof NextResponse) return auth;

  try {
    const [primary, secondary] = await Promise.all([
      probeTransferBackend("primary"),
      probeTransferBackend("secondary"),
    ]);

    const payload: Record<string, unknown> = { primary, secondary };

    if (req.nextUrl.searchParams.get("compare") === "1") {
      const source = parseBackend(req.nextUrl.searchParams.get("source"));
      const target = parseBackend(req.nextUrl.searchParams.get("target"));
      if (!source || !target || source === target) {
        return NextResponse.json(
          { error: "Укажите разные базы: source=primary|secondary и target=primary|secondary" },
          { status: 400 }
        );
      }
      const comparison = await compareBackends(source, target);
      payload.comparison = comparison;
      payload.plan = buildTransferPlan(
        source === "primary" ? primary : secondary,
        target === "primary" ? primary : secondary,
        comparison
      );
    } else {
      payload.plan = buildTransferPlan(primary, secondary);
    }

    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 503 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await ownerOnly();
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await req.json();
    const action = String(body?.action || "transfer");

    if (action === "compare") {
      const source = parseBackend(body?.source);
      const target = parseBackend(body?.target);
      if (!source || !target || source === target) {
        return NextResponse.json(
          { error: "Укажите разные базы: source и target" },
          { status: 400 }
        );
      }
      const comparison = await compareBackends(source, target);
      const [primary, secondary] = await Promise.all([
        probeTransferBackend("primary"),
        probeTransferBackend("secondary"),
      ]);
      return NextResponse.json({
        comparison,
        plan: buildTransferPlan(
          source === "primary" ? primary : secondary,
          target === "primary" ? primary : secondary,
          comparison
        ),
      });
    }

    if (action !== "transfer") {
      return NextResponse.json({ error: "Неизвестное действие" }, { status: 400 });
    }

    const source = parseBackend(body?.source);
    const target = parseBackend(body?.target);
    if (!source || !target || source === target) {
      return NextResponse.json(
        { error: "Укажите разные базы: source и target" },
        { status: 400 }
      );
    }
    if (body?.confirmReplace !== true) {
      return NextResponse.json(
        { error: "Подтвердите полную замену данных в целевой базе" },
        { status: 400 }
      );
    }
    if (readFullBackupSettings().enabled) {
      return NextResponse.json(
        { error: "Перед переносом остановите автокопирование между базами." },
        { status: 409 }
      );
    }
    if (isFullBackupRunning()) {
      return NextResponse.json(
        { error: "Дождитесь завершения текущего копирования." },
        { status: 409 }
      );
    }

    const result = await transferBetweenBackends(source, target, { confirmReplace: true });

    invalidateProductsCache();
    invalidateDatabaseSchemaCache();

    await logActivity({
      adminName: auth.displayName || auth.username || "Администратор",
      adminRole: auth.role || "owner",
      action: "update",
      entityType: "database",
      entityId: `transfer:${source}->${target}`,
      entityLabel: `Перенос данных: ${source} → ${target}`,
      details: { rows: result.rows, identical: result.comparison.identical },
    }).catch(() => {});

    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 400 }
    );
  }
}
