// =========================================================
// FILE: src/lib/eps-die/die-types.ts
// Развёртка штанцформы: виды линий и их назначение.
// =========================================================

/** Рез, биговка, перфорация или «не учитывать» (размеры, текст, рамка). */
export type LineRole = "cut" | "crease" | "perf" | "skip";

export const LINE_ROLES: ReadonlyArray<{ id: LineRole; label: string }> = [
  { id: "cut", label: "Рез" },
  { id: "crease", label: "Биговка" },
  { id: "perf", label: "Перфорация" },
  { id: "skip", label: "Не учитывать" },
];

/** Вид линии в файле: цвет, краска, толщина, штрих. */
export interface DieStyle {
  color: string;
  spot: string;
  /** Толщина, мм. */
  width: number;
  /** Штрих, мм. Пусто — сплошная. */
  dash: number[];
  fill: boolean;
  role: LineRole;
}

export interface DieLine {
  /** Номер вида линии. */
  s: number;
  /** Путь в записи SVG, миллиметры, до тысячных. */
  d: string;
  /** Назначение, если оно не такое, как у всего вида. */
  role?: LineRole;
}

export interface DieDrawing {
  version: 1;
  styles: DieStyle[];
  lines: DieLine[];
  /**
   * Ручные настройки сгибов в CAD по отрезкам биговки (градус, очередь,
   * крышка) — иначе при сохранении в базу они терялись, и повторное
   * открытие пересчитывало углы автоматически.
   */
  creaseMeta?: DieCreaseMeta[];
  /** Угол открывания крышки в CAD (ползунок «Крышка»), ° (0–120). */
  viewOpen?: number;
}

/** Настройки одного отрезка биговки из CAD (координаты чертежа, мм). */
export interface DieCreaseMeta {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  angle?: number;
  stage?: number;
  lid?: boolean;
}

export function roleOf(drawing: DieDrawing, line: DieLine): LineRole {
  return line.role ?? drawing.styles[line.s]?.role ?? "skip";
}

/** Ключ вида линии: по нему выбор человека переносится на другие файлы. */
export function styleKey(style: DieStyle): string {
  return [
    style.fill ? "fill" : "line",
    style.color,
    style.spot.toLowerCase(),
    style.width.toFixed(2),
    style.dash.map((d) => d.toFixed(1)).join(","),
  ].join("|");
}
