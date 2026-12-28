// =========================================================
// FILE: src/components/admin/eps-dies/api.ts
// База заготовок из EPS для вкладок «Штанцы из EPS» и «Раскладка из EPS»:
// прочитать файл, открыть сохранённую, записать.
// =========================================================

import { adminErrorText, adminFetch } from "@/lib/admin-fetch";
import { EpsReadError } from "@/lib/eps-die/ps-core";
import { readEpsFile } from "@/lib/eps-die/read-file";
import type { EpsDieFull, EpsDieInfo } from "@/lib/eps-die/store";
import { buildDraft, type Draft } from "./draft";

const API = "/api/admin/eps-dies";
const MAX_FILE_BYTES = 60 * 1024 * 1024;

/** Товар, к которому можно привязать заготовку. */
export interface DieProduct {
  id: string;
  name: string;
  sku: string;
  /** Размер коробки: «300×200×150», пусто — не указан. */
  size: string;
}

export async function request<T>(url: string, fallback: string, init?: RequestInit): Promise<T> {
  const response = await adminFetch(url, init);
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(adminErrorText(body, fallback));
  return body as T;
}

export const messageOf = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message : fallback;

export const sendJson = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, "ru", { numeric: true });

export function listDies(): Promise<{ dies: EpsDieInfo[]; notice?: string }> {
  return request(API, "Не удалось загрузить штанцы");
}

export async function openDie(id: string): Promise<Draft> {
  const { die } = await request<{ die: EpsDieFull }>(`${API}/${id}`, "Не удалось открыть штанц");
  return buildDraft({
    key: die.id,
    saved: true,
    dirty: false,
    name: die.name,
    fileName: die.fileName,
    source: die.drawing,
    scale: die.scale,
    productIds: die.summary.productIds,
    work: die.summary.work,
    fefco: die.summary.fefco ?? "",
    notes: [],
  });
}

/** id пустой — новая запись, иначе заменяет сохранённую. */
export async function saveDie(draft: Draft, id: string | null): Promise<EpsDieInfo> {
  const { die } = await request<{ die: EpsDieInfo }>(
    id ? `${API}/${id}` : API,
    "Не удалось сохранить штанц",
    sendJson(id ? "PUT" : "POST", {
      name: draft.name,
      fileName: draft.fileName,
      scale: draft.scale,
      drawing: draft.source,
      productIds: draft.productIds,
      work: draft.work,
      fefco: draft.fefco,
    }),
  );
  return die;
}

export async function removeDie(id: string): Promise<void> {
  await request(`${API}/${id}`, "Не удалось удалить штанц", { method: "DELETE" });
}

/** Уже сохранённая заготовка из файла с таким же именем. */
export function sameFileDie(dies: readonly EpsDieInfo[], fileName: string): EpsDieInfo | null {
  return dies.find((die) => die.fileName.toLowerCase() === fileName.toLowerCase()) ?? null;
}

/** Разбирает файл. Ошибка — всегда с понятным человеку текстом. */
export async function readDraft(
  file: File,
  key: string,
  { productIds, work, fefco }: Pick<Draft, "productIds" | "work" | "fefco">,
): Promise<Draft> {
  try {
    if (file.size > MAX_FILE_BYTES) throw new EpsReadError("Файл больше 60 МБ");
    const { drawing, notes } = readEpsFile(new Uint8Array(await file.arrayBuffer()));
    return buildDraft({
      key,
      saved: false,
      dirty: true,
      name: file.name.replace(/\.[^.]+$/, "") || file.name,
      fileName: file.name,
      source: drawing,
      scale: 1,
      productIds,
      work,
      fefco,
      notes,
    });
  } catch (e) {
    if (e instanceof EpsReadError) throw e;
    console.error("[eps-dies]", file.name, e);
    throw new Error("Не удалось прочитать файл");
  }
}
