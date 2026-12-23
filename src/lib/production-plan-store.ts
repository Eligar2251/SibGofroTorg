// =========================================================
// FILE: src/lib/production-plan-store.ts
// Хранилище планов на изготовление (ПЛ-…) и их проведение.
//
// Склад двигает только комплектация: проведение плана создаёт КМП-…
// через createWarehouseAssembly, отмена — сторнирует её. Своих движений
// остатков здесь нет.
// =========================================================

import { randomUUID } from "crypto";
import { getAdminDb } from "@/lib/supabase";
import {
  normalizePlanDate,
  normalizePlanLines,
  planPostProblems,
  planToAssembly,
  type ProductionPlanDoc,
} from "./production-plan";
import {
  cancelWarehouseAssembly,
  createWarehouseAssembly,
  getLatestSupplierReceiptPrices,
  getWarehouseAssemblies,
} from "./warehouse-assembly-store";
import type { WarehouseAssembly } from "./warehouse-assembly";

const TABLE = "warehouse_production_plans";

/** Дольше проведение не длится: метка старше — след оборванного запроса. */
const POSTING_TIMEOUT_MS = 2 * 60_000;

export const PLANS_MIGRATION_MESSAGE =
  "Планы пока нельзя сохранять: в базе нет таблицы. Выполните supabase/migration_production_plans.sql в SQL Editor.";

/** База отказала в правах (RLS): таблица есть, но доступа к ней нет. */
export const PLANS_ACCESS_MESSAGE =
  "База не разрешает сохранять планы: у таблицы нет прав доступа. Выполните supabase/migration_production_plans.sql в SQL Editor той базы, с которой работает сайт. Если не поможет — в разделе «База данных» укажите секретный ключ (service_role).";

/** Таблицы ещё нет — миграция не применена. */
export class PlansTableMissingError extends Error {
  constructor() {
    super(PLANS_MIGRATION_MESSAGE);
  }
}

interface PlanRow {
  id: string;
  number: number;
  date: string;
  status: string;
  lines: unknown;
  comment: string | null;
  created_by: string | null;
  assembly_id: string | null;
  assembly_number: number | null;
  rev: number;
  posting_at: string | null;
  created_at: string;
  updated_at: string;
}

type DbError = { code?: string; message?: string } | null;

function check(error: DbError): void {
  if (!error) return;
  if (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /does not exist|Could not find the table/i.test(String(error.message))
  ) {
    throw new PlansTableMissingError();
  }
  if (
    error.code === "42501" ||
    /row-level security|permission denied/i.test(String(error.message))
  ) {
    throw new Error(PLANS_ACCESS_MESSAGE);
  }
  throw new Error(error.message || "Ошибка базы данных");
}

/**
 * Строка базы → план. Если комплектацию отменили или удалили прямо из
 * журнала КМП, план снова черновик: на складе он больше не проведён.
 */
function toDoc(
  row: PlanRow,
  assemblies: readonly WarehouseAssembly[],
): ProductionPlanDoc {
  const linked =
    row.status === "posted"
      ? assemblies.find(
          (doc) => doc.id === row.assembly_id && doc.status === "posted",
        )
      : undefined;
  return {
    id: row.id,
    number: Number(row.number) || 0,
    date: normalizePlanDate(row.date),
    status: linked ? "posted" : "draft",
    lines: normalizePlanLines(row.lines),
    comment: row.comment || null,
    createdBy: row.created_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    assemblyId: linked?.id ?? null,
    assemblyNumber: linked?.number ?? null,
    rev: Number(row.rev) || 1,
  };
}

async function readPlan(id: string): Promise<{
  row: PlanRow;
  doc: ProductionPlanDoc;
}> {
  const { data, error } = await getAdminDb()
    .from(TABLE)
    .select("*")
    .eq("id", id)
    .maybeSingle();
  check(error);
  if (!data) throw new Error("План не найден — возможно, его удалили");
  const row = data as PlanRow;
  const assemblies =
    row.status === "posted" ? await getWarehouseAssemblies() : [];
  return { row, doc: toDoc(row, assemblies) };
}

/** Запись с проверкой версии: чужую правку не затираем. */
async function writePlan(
  row: PlanRow,
  patch: Partial<PlanRow>,
): Promise<PlanRow> {
  const { data, error } = await getAdminDb()
    .from(TABLE)
    .update({
      ...patch,
      rev: Number(row.rev) + 1,
      updated_at: new Date().toISOString(),
    })
    .eq("id", row.id)
    .eq("rev", row.rev)
    .select("*");
  check(error);
  const updated = Array.isArray(data) ? data[0] : null;
  if (!updated) {
    throw new Error(
      "План уже изменили в другой вкладке. Закройте его и откройте заново.",
    );
  }
  return updated as PlanRow;
}

function assertNotPosting(row: PlanRow): void {
  const started = row.posting_at ? Date.parse(row.posting_at) : NaN;
  if (Date.now() - started < POSTING_TIMEOUT_MS) {
    throw new Error("План сейчас проводится — подождите немного");
  }
}

function assertRev(row: PlanRow, rev: unknown): void {
  if (Number(rev) !== Number(row.rev)) {
    throw new Error(
      "План уже изменили в другой вкладке. Закройте его и откройте заново.",
    );
  }
}

export async function listProductionPlans(): Promise<ProductionPlanDoc[]> {
  const { data, error } = await getAdminDb()
    .from(TABLE)
    .select("*")
    .order("number", { ascending: false });
  check(error);
  const rows = (data ?? []) as PlanRow[];
  const assemblies = rows.some((row) => row.status === "posted")
    ? await getWarehouseAssemblies()
    : [];
  return rows.map((row) => toDoc(row, assemblies));
}

export interface PlanInput {
  date?: string | null;
  lines?: unknown;
  comment?: string | null;
}

function cleanComment(value: unknown): string | null {
  return String(value ?? "").trim().slice(0, 500) || null;
}

export async function createProductionPlan(
  input: PlanInput,
  createdBy: string | null,
): Promise<ProductionPlanDoc> {
  const db = getAdminDb();
  const { data: last, error: lastError } = await db
    .from(TABLE)
    .select("number")
    .order("number", { ascending: false })
    .limit(1);
  check(lastError);
  const now = new Date().toISOString();
  const row: PlanRow = {
    id: `plan_${randomUUID()}`,
    number: (Number(last?.[0]?.number) || 0) + 1,
    date: normalizePlanDate(input.date),
    status: "draft",
    lines: normalizePlanLines(input.lines),
    comment: cleanComment(input.comment),
    created_by: createdBy,
    assembly_id: null,
    assembly_number: null,
    rev: 1,
    posting_at: null,
    created_at: now,
    updated_at: now,
  };
  const { error } = await db.from(TABLE).insert(row);
  check(error);
  return toDoc(row, []);
}

/**
 * Сохраняет правки. У проведённого плана меняются только оплата и
 * комментарий: количество уже ушло на склад, и расхождение с КМП-…
 * запутало бы учёт. Чтобы править остальное, проведение отменяют.
 */
export async function updateProductionPlan(
  id: string,
  input: PlanInput & { rev?: number },
): Promise<ProductionPlanDoc> {
  const { row, doc } = await readPlan(id);
  assertRev(row, input.rev);
  assertNotPosting(row);
  const lines = normalizePlanLines(input.lines);

  if (doc.status === "posted") {
    const paidById = new Map(lines.map((line) => [line.id, line.paid]));
    const updated = await writePlan(row, {
      lines: doc.lines.map((line) => ({
        ...line,
        paid: paidById.get(line.id) ?? line.paid,
      })),
      comment: cleanComment(input.comment),
    });
    return {
      ...doc,
      lines: normalizePlanLines(updated.lines),
      comment: updated.comment,
      rev: updated.rev,
      updatedAt: updated.updated_at,
    };
  }

  const updated = await writePlan(row, {
    date: normalizePlanDate(input.date),
    lines,
    comment: cleanComment(input.comment),
    // Связь с отменённой комплектацией больше не нужна.
    status: "draft",
    assembly_id: null,
    assembly_number: null,
  });
  return toDoc(updated, []);
}

/** Проводит план: создаёт одну комплектацию КМП-… по всем строкам. */
export async function postProductionPlan(
  id: string,
  options: {
    rev?: number;
    allowNegativeStock?: boolean;
    createdBy?: string | null;
  },
): Promise<{ plan: ProductionPlanDoc; assembly: WarehouseAssembly }> {
  const { row, doc } = await readPlan(id);
  if (doc.status === "posted") {
    throw new Error(`План уже проведён (КМП-${doc.assemblyNumber})`);
  }
  assertRev(row, options.rev);
  assertNotPosting(row);
  const problems = planPostProblems(doc.lines);
  if (problems.length) throw new Error(problems.join(". "));

  // Занимаем план: второе нажатие «Провести» наткнётся на версию.
  const claimed = await writePlan(row, {
    posting_at: new Date().toISOString(),
  });

  let assembly: WarehouseAssembly;
  try {
    assembly = await createWarehouseAssembly({
      kind: "assembly",
      date: doc.date,
      ...planToAssembly(doc.lines, await sheetPrices(doc)),
      allowNegativeStock: options.allowNegativeStock === true,
      comment: [`По плану ПЛ-${doc.number}`, doc.comment]
        .filter(Boolean)
        .join(" · "),
      createdBy: options.createdBy ?? null,
    });
  } catch (error) {
    await writePlan(claimed, { posting_at: null }).catch((releaseError) => {
      console.error("[production-plans] release:", releaseError);
    });
    throw error;
  }

  try {
    const posted = await writePlan(claimed, {
      status: "posted",
      assembly_id: assembly.id,
      assembly_number: assembly.number,
      posting_at: null,
    });
    return { plan: toDoc(posted, [assembly]), assembly };
  } catch (error) {
    // План не запомнил комплектацию — не оставляем её висеть отдельно,
    // иначе повторное проведение списало бы листы второй раз.
    await cancelWarehouseAssembly(assembly.id);
    throw error;
  }
}

/** Цена листа: последний приход поставщика, иначе цена из карточки. */
async function sheetPrices(
  doc: ProductionPlanDoc,
): Promise<Record<string, number>> {
  const ids = [
    ...new Set(doc.lines.map((line) => line.sheetProductId).filter(Boolean)),
  ];
  const [latest, cards] = await Promise.all([
    getLatestSupplierReceiptPrices(),
    getAdminDb().from("products").select("id, purchase_price").in("id", ids),
  ]);
  check(cards.error);
  const prices: Record<string, number> = {};
  for (const card of cards.data ?? []) {
    prices[String(card.id)] = Number(card.purchase_price) || 0;
  }
  for (const id of ids) {
    if (latest[id]?.price > 0) prices[id] = latest[id].price;
  }
  return prices;
}

/** Отменяет проведение: КМП-… сторнируется, план снова можно править. */
export async function unpostProductionPlan(
  id: string,
): Promise<{ plan: ProductionPlanDoc; assembly: WarehouseAssembly }> {
  const { row, doc } = await readPlan(id);
  if (doc.status !== "posted" || !doc.assemblyId) {
    throw new Error("План не проведён");
  }
  const assembly = await cancelWarehouseAssembly(doc.assemblyId);
  const updated = await writePlan(row, {
    status: "draft",
    assembly_id: null,
    assembly_number: null,
  });
  return { plan: toDoc(updated, []), assembly };
}

export async function deleteProductionPlan(
  id: string,
): Promise<ProductionPlanDoc> {
  const { row, doc } = await readPlan(id);
  if (doc.status === "posted") {
    throw new Error("План проведён. Сначала отмените проведение.");
  }
  assertNotPosting(row);
  const { data, error } = await getAdminDb()
    .from(TABLE)
    .delete()
    .eq("id", id)
    .eq("rev", row.rev)
    .select("id");
  check(error);
  if (!data?.length) {
    throw new Error("План только что изменили — обновите список");
  }
  return doc;
}
