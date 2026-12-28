// =========================================================
// FILE: src/lib/carton-cad/cad-adapter.ts
// Адаптер между мини-CAD из архива cad.zip (CartonLab) и базой
// штанцев сайта. Чистые функции без React и без базы — их
// проверяют тесты (tests/carton-cad.test.mjs).
//
// CAD хранит чертёж сущностями {id, k:'l'|'c'|'m', t:'cut'|
// 'crease'|'guide', p:[...]} в миллиметрах. База сайта хранит
// DieDrawing (стили + SVG-пути). Здесь — перевод в обе стороны:
//   CAD → база: cadEntsToDrawing (метки дна и вспомогательные
//               линии не переносятся: в базе это не линии реза);
//   база → CAD: drawingToCadEnts (каждая линия — ломаная из
//               отрезков; перфорация в CAD становится резом,
//               отдельных типов у CAD нет).
// =========================================================

import type { CartonDie } from "../carton-calc/types";
import {
  createBoxDieEntryId,
  sanitizeBoxDieRegistry,
  type BoxDieRegistry,
} from "../box-die-registry";
import { roleOf, type DieDrawing, type DieStyle, type LineRole } from "../eps-die/die-types";

/** Одна сущность чертежа CartonLab (см. public/carton-cad/src/geom.js). */
export interface CadEnt {
  id?: string;
  /** l — отрезок, c — кубическая Безье, m — метка (дно/крышка). */
  k: "l" | "c" | "m";
  t: "cut" | "crease" | "guide" | "perf";
  p: number[];
  [key: string]: unknown;
}

export interface CadDesignSnapshot {
  id?: string;
  name?: string;
  /** Толщина картона, мм. */
  d?: number;
  /** Параметры шаблона FEFCO, если чертёж построен по шаблону. */
  P?: { style?: string; L?: number; W?: number; H?: number; [key: string]: unknown } | null;
  R?: { L?: number; W?: number; H?: number; [key: string]: unknown } | null;
  edited?: boolean;
  ents: CadEnt[];
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000 || 0;
const num = (n: number): string => String(round3(n));

const ROLE_STYLE: Record<Exclude<LineRole, "skip">, Omit<DieStyle, "role"> & { role: LineRole }> = {
  cut: { color: "#e23b3b", spot: "", width: 0.25, dash: [], fill: false, role: "cut" },
  crease: { color: "#2674d9", spot: "", width: 0.25, dash: [3, 1.8], fill: false, role: "crease" },
  perf: { color: "#c026d3", spot: "", width: 0.25, dash: [4, 2], fill: false, role: "perf" },
};

/** Сущности CAD → чертёж базы сайта. Вспомогательные линии и метки пропускаются. */
/** Ключ отрезка для метаданных сгибов: концы без порядка, до тысячных. */
function segKey(x1: number, y1: number, x2: number, y2: number): string {
  const a = [round3(x1), round3(y1)];
  const b = [round3(x2), round3(y2)];
  const [p, q] =
    a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]) ? [a, b] : [b, a];
  return `${p[0]},${p[1]}|${q[0]},${q[1]}`;
}

export function cadEntsToDrawing(
  ents: readonly CadEnt[],
  opts?: { viewOpen?: number },
): DieDrawing {
  const styles: DieStyle[] = [];
  const styleIndex = new Map<LineRole, number>();
  const lines: DieDrawing["lines"] = [];
  const entPath = (e: CadEnt): string => {
    const p = e.p;
    if (e.k === "c" && p.length >= 8) {
      return `M${num(p[0])} ${num(p[1])}C${num(p[2])} ${num(p[3])} ${num(p[4])} ${num(p[5])} ${num(p[6])} ${num(p[7])}`;
    }
    if (p.length >= 4) return `M${num(p[0])} ${num(p[1])}L${num(p[2])} ${num(p[3])}`;
    return "";
  };
  const creaseMeta: NonNullable<DieDrawing["creaseMeta"]> = [];
  for (const e of ents) {
    if (e.k === "m" || e.t === "guide") continue;
    const role: LineRole = e.t === "cut" || e.t === "crease" || e.t === "perf" ? e.t : "skip";
    if (role === "skip") continue;
    const d = entPath(e);
    if (!d) continue;
    // Ручные углы/очередь/крышку биговки пишем рядом с чертежом —
    // без этого сохранение в базу их теряло.
    if (role === "crease" && e.k === "l" && e.p.length >= 4) {
      const angle = typeof e.angle === "number" && Number.isFinite(e.angle) ? e.angle : undefined;
      const stage = typeof e.stage === "number" && Number.isFinite(e.stage) ? e.stage : undefined;
      const lid = typeof e.lid === "boolean" ? e.lid : undefined;
      if (angle !== undefined || stage !== undefined || lid !== undefined) {
        creaseMeta.push({
          x1: round3(e.p[0]), y1: round3(e.p[1]),
          x2: round3(e.p[2]), y2: round3(e.p[3]),
          ...(angle !== undefined ? { angle } : {}),
          ...(stage !== undefined ? { stage } : {}),
          ...(lid !== undefined ? { lid } : {}),
        });
      }
    }
    let s = styleIndex.get(role);
    if (s === undefined) {
      s = styles.length;
      styleIndex.set(role, s);
      styles.push({ ...ROLE_STYLE[role] });
    }
    lines.push({ s, d });
  }
  const viewOpen =
    opts?.viewOpen !== undefined && Number.isFinite(opts.viewOpen)
      ? Math.min(120, Math.max(0, opts.viewOpen))
      : undefined;
  return {
    version: 1,
    styles,
    lines,
    ...(creaseMeta.length ? { creaseMeta } : {}),
    ...(viewOpen !== undefined ? { viewOpen } : {}),
  };
}

/** Чертёж базы сайта → сущности CAD (для «открыть в CAD»). */
export function drawingToCadEnts(drawing: DieDrawing): CadEnt[] {
  const ents: CadEnt[] = [];
  const metaBySeg = new Map<string, NonNullable<DieDrawing["creaseMeta"]>[number]>();
  for (const m of drawing.creaseMeta ?? []) {
    metaBySeg.set(segKey(m.x1, m.y1, m.x2, m.y2), m);
  }
  drawing.lines.forEach((line, li) => {
    const role = roleOf(drawing, line);
    if (role === "skip") return;
    // У CAD нет перфорации — она уходит в рез (пунктир CAD не рисует).
    const t: CadEnt["t"] = role === "crease" ? "crease" : "cut";
    // Парсинг как в CAD (parseEps): кривые остаются кривыми Безье,
    // подпути не соединяются отрезком между собой.
    let cur: [number, number] | null = null;
    let start: [number, number] | null = null;
    let seq = 0;
    const seg = (k: "l" | "c", p: number[]) => {
      if (k === "c" || Math.hypot(p[2] - p[0], p[3] - p[1]) > 1e-4) {
        const ent: CadEnt = { id: `cad-${li}-${seq++}`, k, t, p };
        if (t === "crease" && k === "l") {
          const m = metaBySeg.get(segKey(p[0], p[1], p[2], p[3]));
          if (m) {
            if (m.angle !== undefined) ent.angle = m.angle;
            if (m.stage !== undefined) ent.stage = m.stage;
            if (m.lid !== undefined) ent.lid = m.lid;
          }
        }
        ents.push(ent);
      }
    };
    for (const m of String(line.d).matchAll(/([MLCZ])([^MLCZ]*)/g)) {
      const cmd = m[1];
      const n = m[2].trim() ? m[2].trim().split(/\s+/).map(Number) : [];
      if (cmd === "M" && n.length >= 2) { cur = start = [n[0], n[1]]; }
      else if (cmd === "L" && cur && n.length >= 2) { seg("l", [...cur, n[0], n[1]]); cur = [n[0], n[1]]; }
      else if (cmd === "C" && cur && n.length >= 6) { seg("c", [...cur, ...n.slice(0, 6)]); cur = [n[4], n[5]]; }
      else if (cmd === "Z" && cur && start) { seg("l", [...cur, ...start]); cur = start; }
    }
  });
  // Начало координат — в левом верхнем углу габарита, как в CAD при импорте EPS.
  const box = cadSolidBox(ents);
  if (!box.empty && (box.x !== 0 || box.y !== 0)) {
    for (const e of ents) {
      for (let i = 0; i + 1 < e.p.length; i += 2) { e.p[i] -= box.x; e.p[i + 1] -= box.y; }
    }
  }
  return ents;
}

/** Точка кубической Безье: габарит CAD считает кривые по сэмплам (`flat` в geom.js). */
function bezPoint(p: readonly number[], t: number): [number, number] {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return [a * p[0] + b * p[2] + c * p[4] + d * p[6], a * p[1] + b * p[3] + c * p[5] + d * p[7]];
}

/** Габарит готовых линий CAD (без вспомогательных и меток), мм. */
export function cadSolidBox(
  ents: readonly CadEnt[],
): { x: number; y: number; w: number; h: number; empty: boolean } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const eat = (x: number, y: number) => {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  };
  for (const e of ents) {
    if (e.k === "m" || e.t === "guide") continue;
    if (e.k === "c" && e.p.length >= 8) {
      let len = 0;
      for (let i = 2; i < 8; i += 2) len += Math.hypot(e.p[i] - e.p[i - 2], e.p[i + 1] - e.p[i - 1]);
      const n = Math.max(5, Math.min(60, Math.ceil(1.6 * Math.sqrt(len))));
      for (let i = 0; i <= n; i += 1) {
        const [x, y] = bezPoint(e.p, i / n);
        eat(x, y);
      }
    } else {
      for (let i = 0; i + 1 < e.p.length; i += 2) eat(e.p[i], e.p[i + 1]);
    }
  }
  if (x0 === Infinity) return { x: 0, y: 0, w: 0, h: 0, empty: true };
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, empty: false };
}

/** Номер FEFCO из шаблона чертежа, иначе — из его названия («FEFCO 0427»). */
export function cadDesignFefco(design: Pick<CadDesignSnapshot, "name" | "P">): string {
  const style = typeof design.P?.style === "string" ? design.P.style.trim() : "";
  if (style) return style.slice(0, 24);
  const m = String(design.name ?? "").match(/FEFCO[^0-9]{0,4}(\d{3,4})/i);
  return m ? m[1] : "";
}

/** Id штанцформы в базе калькулятора картона для сохранённого штанца. */
export function cadCartonDieId(epsDieId: string): string {
  return `cad-${String(epsDieId ?? "").trim()}`.slice(0, 120);
}

export function cartonDieFromEpsDie(die: {
  id: string;
  name: string;
  w: number;
  h: number;
  fefco?: string | null;
}): CartonDie {
  const fefco = String(die.fefco ?? "").trim();
  const w = Math.round(die.w);
  const h = Math.round(die.h);
  const note = [
    `Развёртка ${w}×${h} мм`,
    fefco ? `FEFCO ${fefco}` : "",
    `eps:${die.id}`,
  ]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 240);
  return {
    id: cadCartonDieId(die.id),
    name: (fefco ? `FEFCO ${fefco} · ${die.name}` : die.name).slice(0, 120),
    a: w,
    b: h,
    note,
    ...(fefco ? { fefco } : {}),
    epsDieId: die.id,
  };
}

export interface RegistryProductInfo {
  id: string;
  name: string;
  lengthMm?: number;
  widthMm?: number;
  heightMm?: number;
}

/**
 * Вписывает развёртку штанца в реестр «товар → FEFCO + габарит»:
 * по записи на каждый товар. Существующий номер FEFCO товара не
 * затирается пустой строкой, id записи сохраняется.
 */
export function upsertRegistryEntriesForDie(
  registry: BoxDieRegistry,
  die: {
    name: string;
    w: number;
    h: number;
    fefco?: string | null;
    productIds: readonly string[];
    products?: ReadonlyMap<string, RegistryProductInfo> | readonly RegistryProductInfo[];
  },
): BoxDieRegistry {
  const byId = new Map<string, RegistryProductInfo>();
  if (die.products instanceof Map) {
    for (const [id, p] of die.products) byId.set(id, p);
  } else if (Array.isArray(die.products)) {
    for (const p of die.products) byId.set(p.id, p);
  }
  const entries = registry.entries.map((e) => ({ ...e }));
  const fefco = String(die.fefco ?? "").trim().slice(0, 24);
  for (const productId of die.productIds) {
    const targetId = String(productId ?? "").trim();
    if (!targetId) continue;
    const product = byId.get(targetId);
    const idx = entries.findIndex((e) => e.target === "product" && e.targetId === targetId);
    const existing = idx >= 0 ? entries[idx] : null;
    const notePart = `Развёртка: ${die.name}`;
    const note = !existing?.note
      ? notePart
      : existing.note.includes(notePart)
        ? existing.note
        : `${existing.note} · ${notePart}`.slice(0, 200);
    const entry = {
      id: existing?.id ?? createBoxDieEntryId(),
      target: "product" as const,
      targetId,
      title: product?.name || existing?.title || die.name,
      lengthMm: Math.round(product?.lengthMm ?? existing?.lengthMm ?? 0) || 0,
      widthMm: Math.round(product?.widthMm ?? existing?.widthMm ?? 0) || 0,
      heightMm: Math.round(product?.heightMm ?? existing?.heightMm ?? 0) || 0,
      fefco: fefco || existing?.fefco || "",
      dieA: Math.round(die.w),
      dieB: Math.round(die.h),
      note,
    };
    if (idx >= 0) entries[idx] = entry;
    else entries.push(entry);
  }
  return sanitizeBoxDieRegistry({ version: 1, entries });
}
