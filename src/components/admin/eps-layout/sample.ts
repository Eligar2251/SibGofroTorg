// =========================================================
// FILE: src/components/admin/eps-layout/sample.ts
// Образец на странице раскладки: открытая заготовка, её контур и сколько
// штук нужно на листе.
// =========================================================

import { buildBlank, type Blank } from "@/lib/eps-layout/layout";
import type { Draft } from "../eps-dies/draft";

export interface Sample {
  /** Не меняется при сохранении, в отличие от draft.key. */
  id: string;
  draft: Draft;
  /** Сколько нужно на листе. */
  count: number;
  color: string;
  /** null — в линиях реза нет контура, причина в problem. */
  blank: Blank | null;
  problem: string;
}

const COLORS = [
  "#d69a3a",
  "#3f88b5",
  "#6f9a4a",
  "#b0608a",
  "#7d6cc0",
  "#c0603a",
  "#2f9385",
  "#8c7b3e",
];

export function toSample(id: string, draft: Draft, taken: readonly Sample[]): Sample {
  const color =
    COLORS.find((c) => !taken.some((s) => s.color === c)) ?? COLORS[taken.length % COLORS.length];
  return withDraft({ id, draft, count: 1, color, blank: null, problem: "" }, draft);
}

/** Меняет заготовку. Контур пересчитываем, только если изменились линии. */
export function withDraft(sample: Sample, draft: Draft): Sample {
  if (sample.blank && sample.draft.drawing === draft.drawing) return { ...sample, draft };
  try {
    return { ...sample, draft, blank: buildBlank(draft.drawing), problem: "" };
  } catch (e) {
    return { ...sample, draft, blank: null, problem: e instanceof Error ? e.message : "Нет контура" };
  }
}
