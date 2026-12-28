// =========================================================
// FILE: src/lib/eps-die/store.ts
// Штанцформы из EPS в базе (таблица eps_dies).
//
// Чертёж хранится в размерах файла, рядом — множитель scale. Размеры
// заготовки сервер считает сам: присланным из браузера числам не верим.
// =========================================================

import { randomUUID } from "crypto";
import { getAdminDb } from "@/lib/supabase";
import { MAX_DIE_BYTES, parseDieDrawing, scaleDrawing, type DieDrawing } from "./die";
import { measureDie, type DieBlank } from "./die-geometry";

const TABLE = "eps_dies";
const INFO_COLUMNS =
  "id, name, file_name, scale, w_mm, h_mm, summary, created_by, created_at, updated_at";
/** Контур длиннее в список не кладём: он нужен только для миниатюры. */
const MAX_OUTLINE = 20_000;
/** Одна заготовка бывает у многих товаров: разная печать, марка картона. */
const MAX_PRODUCTS = 200;

export const EPS_DIES_MIGRATION_MESSAGE =
  "Штанцы пока нельзя сохранять: в базе нет таблицы. Выполните supabase/migration_eps_dies.sql в SQL Editor.";
export const EPS_DIES_ACCESS_MESSAGE =
  "База не разрешает сохранять штанцы: у таблицы нет прав доступа. Выполните supabase/migration_eps_dies.sql в SQL Editor той базы, с которой работает сайт. Если не поможет — в разделе «База данных» укажите секретный ключ (service_role).";

export class EpsDiesTableMissingError extends Error {
  constructor() {
    super(EPS_DIES_MIGRATION_MESSAGE);
  }
}

export interface EpsDieSummary {
  blanks: DieBlank[];
  cut: number;
  crease: number;
  perf: number;
  /** Товары, для которых эта заготовка. Нет в записи — ещё не привязана. */
  productIds: string[];
  /** Работа за одну коробку, ₽. */
  work: number;
  /** Номер FEFCO конструкции, пусто — не задан. */
  fefco: string;
}

export interface EpsDieInfo {
  id: string;
  name: string;
  fileName: string;
  scale: number;
  w: number;
  h: number;
  summary: EpsDieSummary;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EpsDieFull extends EpsDieInfo {
  drawing: DieDrawing;
}

interface Row {
  id: string;
  name: string;
  file_name: string;
  scale: number;
  w_mm: number;
  h_mm: number;
  summary: Partial<EpsDieSummary> | null;
  drawing?: unknown;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

function check(error: { code?: string; message?: string } | null): void {
  if (!error) return;
  const text = String(error.message ?? "");
  if (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /does not exist|Could not find the table/i.test(text)
  ) {
    throw new EpsDiesTableMissingError();
  }
  if (error.code === "42501" || /row-level security|permission denied/i.test(text)) {
    throw new Error(EPS_DIES_ACCESS_MESSAGE);
  }
  throw new Error(text || "Ошибка базы данных");
}

/** Чистый список id товаров из браузера или из базы. */
function productIdsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const ids = raw.map((id) => String(id ?? "").trim()).filter((id) => id && id.length <= 100);
  return [...new Set(ids)].slice(0, MAX_PRODUCTS);
}

/** Номер FEFCO: короткий текст как есть («0427», «FEFCO 0427»). */
function fefcoOf(raw: unknown): string {
  return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, 24) : "";
}

/** Цена работы: неотрицательное число, до копеек. */
function workOf(raw: unknown): number {
  const value = Math.round((Number(raw) || 0) * 100) / 100;
  return value > 0 && value <= 1_000_000 ? value : 0;
}

/** То, что человек указал сам, а не прочитано из чертежа. */
type Extra = Pick<EpsDieSummary, "productIds" | "work" | "fefco">;

function toInfo(row: Row): EpsDieInfo {
  return {
    id: row.id,
    name: row.name,
    fileName: row.file_name || "",
    scale: Number(row.scale) || 1,
    w: Number(row.w_mm) || 0,
    h: Number(row.h_mm) || 0,
    summary: {
      blanks: row.summary?.blanks ?? [],
      cut: Number(row.summary?.cut) || 0,
      crease: Number(row.summary?.crease) || 0,
      perf: Number(row.summary?.perf) || 0,
      productIds: productIdsOf(row.summary?.productIds),
      work: workOf(row.summary?.work),
      fefco: fefcoOf(row.summary?.fefco),
    },
    createdBy: row.created_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listEpsDies(): Promise<EpsDieInfo[]> {
  const { data, error } = await getAdminDb()
    .from(TABLE)
    .select(INFO_COLUMNS)
    .order("name", { ascending: true });
  check(error);
  return ((data ?? []) as unknown as Row[]).map(toInfo);
}

export async function getEpsDie(id: string): Promise<EpsDieFull> {
  const { data, error } = await getAdminDb().from(TABLE).select("*").eq("id", id).maybeSingle();
  check(error);
  if (!data) throw new Error("Штанц не найден — возможно, его удалили");
  const row = data as Row;
  const drawing = parseDieDrawing(row.drawing);
  if (!drawing) throw new Error("Запись штанца повреждена — загрузите файл EPS заново");
  return { ...toInfo(row), drawing };
}

export interface EpsDieInput {
  name?: unknown;
  fileName?: unknown;
  scale?: unknown;
  drawing?: unknown;
  /** Не прислали — привязка к товарам остаётся прежней. */
  productIds?: unknown;
  /** Не прислали — цена работы остаётся прежней. */
  work?: unknown;
  /** Не прислали — номер FEFCO остаётся прежним. Пустая строка — снять. */
  fefco?: unknown;
}

function toColumns(input: EpsDieInput, extra: Extra) {
  const name = String(input.name ?? "").trim().slice(0, 200);
  if (!name) throw new Error("Укажите название штанца");
  const scale = Number(input.scale ?? 1);
  if (!Number.isFinite(scale) || scale < 0.001 || scale > 1000) {
    throw new Error("Неверный масштаб чертежа");
  }
  const drawing = parseDieDrawing(input.drawing);
  if (!drawing) throw new Error("Чертёж штанца не распознан — загрузите файл EPS заново");
  if (JSON.stringify(drawing).length > MAX_DIE_BYTES) {
    throw new Error("Чертёж слишком большой — уберите из файла рисунки и оставьте линии штанца");
  }
  const { blanks, cut, crease, perf } = measureDie(scaleDrawing(drawing, scale));
  const summary: EpsDieSummary = {
    blanks: blanks
      .slice(0, 50)
      .map((b) => ({ ...b, outline: b.outline.length > MAX_OUTLINE ? "" : b.outline })),
    cut,
    crease,
    perf,
    ...extra,
  };
  return {
    name,
    file_name: String(input.fileName ?? "").trim().slice(0, 255),
    scale,
    w_mm: blanks[0]?.w ?? 0,
    h_mm: blanks[0]?.h ?? 0,
    summary,
    drawing,
  };
}

export async function createEpsDie(
  input: EpsDieInput,
  createdBy: string | null,
): Promise<EpsDieInfo> {
  const now = new Date().toISOString();
  const row = {
    id: `epsdie_${randomUUID()}`,
    ...toColumns(input, {
      productIds: productIdsOf(input.productIds),
      work: workOf(input.work),
      fefco: fefcoOf(input.fefco),
    }),
    created_by: createdBy,
    created_at: now,
    updated_at: now,
  };
  const { error } = await getAdminDb().from(TABLE).insert(row);
  check(error);
  return toInfo(row);
}

export async function updateEpsDie(id: string, input: EpsDieInput): Promise<EpsDieInfo> {
  const extra: Extra = {
    productIds: productIdsOf(input.productIds),
    work: workOf(input.work),
    fefco: fefcoOf(input.fefco),
  };
  if (input.productIds === undefined || input.work === undefined || input.fefco === undefined) {
    const old = await getAdminDb().from(TABLE).select("summary").eq("id", id).maybeSingle();
    check(old.error);
    const summary = (old.data as Pick<Row, "summary"> | null)?.summary;
    if (input.productIds === undefined) extra.productIds = productIdsOf(summary?.productIds);
    if (input.work === undefined) extra.work = workOf(summary?.work);
    if (input.fefco === undefined) extra.fefco = fefcoOf(summary?.fefco);
  }
  const { data, error } = await getAdminDb()
    .from(TABLE)
    .update({ ...toColumns(input, extra), updated_at: new Date().toISOString() })
    .eq("id", id)
    .select(INFO_COLUMNS);
  check(error);
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) throw new Error("Штанц не найден — возможно, его удалили");
  return toInfo(row as unknown as Row);
}

export async function deleteEpsDie(id: string): Promise<EpsDieInfo> {
  const { data, error } = await getAdminDb()
    .from(TABLE)
    .delete()
    .eq("id", id)
    .select(INFO_COLUMNS);
  check(error);
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) throw new Error("Штанц не найден — возможно, его удалили");
  return toInfo(row as unknown as Row);
}
