// =========================================================
// FILE: src/components/admin/eps-dies/draft.ts
// Открытая на экране штанцформа: новая (из файла) или сохранённая.
// =========================================================

import {
  roleOf,
  scaleDrawing,
  styleKey,
  type DieDrawing,
  type LineRole,
} from "@/lib/eps-die/die";
import { measureDie, type DieGeometry } from "@/lib/eps-die/die-geometry";

export interface Draft {
  /** Для сохранённой — её id в базе. */
  key: string;
  saved: boolean;
  /** Есть правки, которых нет в базе. */
  dirty: boolean;
  name: string;
  fileName: string;
  /** Линии в размерах файла. */
  source: DieDrawing;
  scale: number;
  /** Товары, для которых эта заготовка. */
  productIds: string[];
  /** Работа за одну коробку, ₽. */
  work: number;
  /** Номер FEFCO конструкции, пусто — не задан. */
  fefco: string;
  /** Линии в настоящих размерах, мм. */
  drawing: DieDrawing;
  geometry: DieGeometry;
  notes: string[];
}

type Core = Omit<Draft, "drawing" | "geometry">;

export function buildDraft(core: Core): Draft {
  const drawing = scaleDrawing(core.source, core.scale);
  return { ...core, drawing, geometry: measureDie(drawing) };
}

/** Назначить весь вид линий. Правки отдельных линий этого вида снимаются. */
export function withStyleRole(draft: Draft, style: number, role: LineRole): Draft {
  return buildDraft({
    ...draft,
    dirty: true,
    source: {
      ...draft.source,
      styles: draft.source.styles.map((s, i) => (i === style ? { ...s, role } : s)),
      lines: draft.source.lines.map((l) => (l.s === style ? { s: l.s, d: l.d } : l)),
    },
  });
}

export function withLineRole(draft: Draft, line: number, role: LineRole): Draft {
  return buildDraft({
    ...draft,
    dirty: true,
    source: {
      ...draft.source,
      lines: draft.source.lines.map((l, i) => {
        if (i !== line) return l;
        const usual = draft.source.styles[l.s].role === role;
        return usual ? { s: l.s, d: l.d } : { s: l.s, d: l.d, role };
      }),
    },
  });
}

export function withScale(draft: Draft, scale: number): Draft {
  return buildDraft({ ...draft, dirty: true, scale });
}

/** Перенести назначение цветов на другой файл с такими же линиями. */
export function withRolesFrom(draft: Draft, sample: Draft): Draft {
  const roles = new Map(sample.source.styles.map((s) => [styleKey(s), s.role]));
  let changed = false;
  const styles = draft.source.styles.map((style) => {
    const role = roles.get(styleKey(style));
    if (!role || role === style.role) return style;
    changed = true;
    return { ...style, role };
  });
  if (!changed) return draft;
  return buildDraft({ ...draft, dirty: true, source: { ...draft.source, styles } });
}

/** Сколько линий каждого вида и сколько из них назначены отдельно. */
export function styleCounts(drawing: DieDrawing): Array<{ total: number; own: number }> {
  const counts = drawing.styles.map(() => ({ total: 0, own: 0 }));
  for (const line of drawing.lines) {
    counts[line.s].total += 1;
    if (roleOf(drawing, line) !== drawing.styles[line.s].role) counts[line.s].own += 1;
  }
  return counts;
}

const NUMBER = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2, useGrouping: false });
export const mm = (value: number) => NUMBER.format(value);

/** Отступы биговок → размеры панелей между ними. */
export function panels(positions: readonly number[], size: number): string {
  const edges = [0, ...positions, size];
  return edges
    .slice(1)
    .map((v, i) => mm(Math.round((v - edges[i]) * 100) / 100))
    .join(" | ");
}

export function sizeText(w: number, h: number): string {
  return `${mm(w)} × ${mm(h)} мм`;
}
