// =========================================================
// FILE: src/lib/eps-die/ps-vm.ts
// PostScript: выполнение программы, контуры, цвет и координаты.
//
// Координаты хранятся с двойной точностью, без привязки к точкам экрана
// или принтера: размеры штанца не округляются.
// =========================================================

import {
  EOF,
  EpsReadError,
  PsArray,
  PsDict,
  PsError,
  PsFile,
  PsMark,
  PsName,
  PsOperator,
  PsString,
  Source,
  keyOf,
  nameOf,
  type PsObject,
} from "./ps-core";

/** Отрезок [x, y] или кривая Безье [x1, y1, x2, y2, x, y]. */
export type PsSegment = number[];

export interface PsSubpath {
  start: [number, number];
  segments: PsSegment[];
  closed: boolean;
}

export interface PsPaint {
  kind: "stroke" | "fill";
  /** Цвет в виде #rrggbb. */
  color: string;
  /** Название краски (Pantone, CutContour…) или пусто. */
  spot: string;
  /** Толщина линии, пункты. */
  width: number;
  /** Штрих, пункты. Пусто — сплошная. */
  dash: number[];
  subpaths: PsSubpath[];
}

/** Делений «устройства» на пункт. Программы иногда округляют координаты
 *  до точек устройства — при таком шаге это меньше микрона. */
export const DEVICE_SCALE = 1000;

const MAX_STEPS = 60_000_000;
const MAX_MS = 20_000;
const MAX_POINTS = 600_000;

export class StopSignal extends Error {}
export class ExitSignal extends Error {}
export class QuitSignal extends Error {}

export type Matrix = [number, number, number, number, number, number];

export const DEFAULT_CTM: Matrix = [DEVICE_SCALE, 0, 0, DEVICE_SCALE, 0, 0];

export function multiply(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
  ];
}

export function invert(m: Matrix): Matrix {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!det) throw new PsError("undefinedresult");
  return [
    m[3] / det,
    -m[1] / det,
    -m[2] / det,
    m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det,
    (m[1] * m[4] - m[0] * m[5]) / det,
  ];
}

export function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export interface PsColor {
  color: string;
  spot: string;
  space: PsObject;
  values: number[];
}

export interface GState {
  ctm: Matrix;
  /** Контур в координатах «устройства». */
  path: PsSubpath[];
  point: [number, number] | null;
  paint: PsColor;
  /** Цвет заливки в командах старого Illustrator (там он отдельный). */
  aiFill: PsColor | null;
  lineWidth: number;
  dash: number[];
  dashOffset: number;
  cap: number;
  join: number;
  miter: number;
  flat: number;
  font: PsDict | null;
}

export const BLACK: PsColor = {
  color: "#000000",
  spot: "",
  space: nameOf("DeviceGray"),
  values: [0],
};

function hex(...rgb: number[]): string {
  return `#${rgb
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, v || 0)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function familyOf(space: PsObject): string {
  const kind = space instanceof PsArray ? space.items[space.offset] : space;
  return kind instanceof PsName ? kind.name : "";
}

export class Vm {
  stack: PsObject[] = [];
  readonly systemdict = new PsDict(1000);
  readonly globaldict = new PsDict(1000);
  readonly userdict = new PsDict(1000);
  dicts: PsDict[] = [this.systemdict, this.globaldict, this.userdict];
  readonly fonts = new PsDict(100);
  readonly resources = new Map<string, PsDict>([["Font", this.fonts]]);
  g: GState = {
    ctm: [...DEFAULT_CTM],
    path: [],
    point: null,
    paint: BLACK,
    aiFill: null,
    lineWidth: 1,
    dash: [],
    dashOffset: 0,
    cap: 0,
    join: 0,
    miter: 10,
    flat: 1,
    font: null,
  };
  gstack: Array<{ state: GState; save: boolean }> = [];
  files: Source[] = [];
  paints: PsPaint[] = [];
  problems = new Map<string, number>();
  textCount = 0;
  packing = false;
  global = false;
  random = 1;
  /** Команды на случай, если имени нет в самом файле. */
  readonly fallback: Record<string, (vm: Vm) => void>;
  private steps = 0;
  private depth = 0;
  private points = 0;
  private readonly started = Date.now();

  constructor(fallback: Record<string, (vm: Vm) => void>) {
    this.fallback = fallback;
  }

  // ─── Стек операндов ──────────────────────────────────────

  push(...values: PsObject[]): void {
    for (const v of values) this.stack.push(v);
  }
  pop(): PsObject {
    if (!this.stack.length) throw new PsError("stackunderflow");
    return this.stack.pop() as PsObject;
  }
  top(): PsObject {
    return this.stack[this.stack.length - 1] ?? null;
  }
  num(): number {
    const v = this.pop();
    if (typeof v !== "number") throw new PsError("typecheck");
    return v;
  }
  /** n чисел в том порядке, в каком они записаны в файле. */
  nums(n: number): number[] {
    const out = new Array<number>(n);
    for (let i = n - 1; i >= 0; i -= 1) out[i] = this.num();
    return out;
  }
  bool(): boolean {
    const v = this.pop();
    if (typeof v !== "boolean") throw new PsError("typecheck");
    return v;
  }
  dict(): PsDict {
    const v = this.pop();
    if (!(v instanceof PsDict)) throw new PsError("typecheck");
    return v;
  }
  array(): PsArray {
    const v = this.pop();
    if (!(v instanceof PsArray)) throw new PsError("typecheck");
    return v;
  }
  string(): PsString {
    const v = this.pop();
    if (!(v instanceof PsString)) throw new PsError("typecheck");
    return v;
  }
  file(): Source {
    const v = this.pop();
    if (!(v instanceof PsFile)) throw new PsError("typecheck");
    return v.source;
  }
  markIndex(): number {
    for (let i = this.stack.length - 1; i >= 0; i -= 1) {
      if (this.stack[i] instanceof PsMark) return i;
    }
    throw new PsError("unmatchedmark");
  }

  // ─── Словари ─────────────────────────────────────────────

  find(name: unknown): PsObject | undefined {
    for (let i = this.dicts.length - 1; i >= 0; i -= 1) {
      const v = this.dicts[i].map.get(name);
      if (v !== undefined) return v;
    }
    return undefined;
  }
  /** Верхний словарь, в котором есть это имя. */
  home(name: unknown): PsDict | undefined {
    for (let i = this.dicts.length - 1; i >= 0; i -= 1) {
      if (this.dicts[i].map.has(name)) return this.dicts[i];
    }
    return undefined;
  }
  lookup = (name: string): PsObject => {
    const v = this.find(name);
    if (v === undefined) throw new PsError("undefined", name);
    return v;
  };
  category(key: unknown): PsDict {
    const name = String(key);
    let found = this.resources.get(name);
    if (!found) {
      found = new PsDict();
      this.resources.set(name, found);
    }
    return found;
  }

  // ─── Выполнение ──────────────────────────────────────────

  private tick(): void {
    this.steps += 1;
    if (
      this.steps > MAX_STEPS ||
      ((this.steps & 0xfff) === 0 && Date.now() - this.started > MAX_MS)
    ) {
      throw new EpsReadError(
        "Файл слишком сложный: чтение заняло больше 20 секунд",
      );
    }
  }

  private call(operator: PsOperator): void {
    this.tick();
    const before = this.stack.slice(-8);
    const size = this.stack.length;
    try {
      (operator.run as (vm: Vm) => void)(this);
    } catch (error) {
      if (!(error instanceof PsError) || error.command) throw error;
      // По правилам языка при ошибке операнды возвращаются на стек.
      const lost = size - this.stack.length;
      if (lost > 0 && lost <= before.length) {
        this.stack.push(...before.slice(before.length - lost));
      }
      throw new PsError(error.errorName, operator.name);
    }
  }

  /** Выполнить объект: имя, процедуру, оператор, строку или поток. */
  execute(value: PsObject): void {
    if (value instanceof PsOperator) this.call(value);
    else if (value instanceof PsName && value.exec) {
      this.tick();
      this.execute(this.lookup(value.name));
    } else if (value instanceof PsArray && value.exec) {
      if (this.depth > 700) throw new PsError("execstackoverflow", "exec");
      this.depth += 1;
      try {
        const { items, offset, length } = value;
        for (let i = offset; i < offset + length; i += 1) {
          const item = items[i];
          // Процедура внутри процедуры — данные, её выполнит if/for/…
          if (item instanceof PsArray) this.stack.push(item);
          else this.execute(item);
        }
      } finally {
        this.depth -= 1;
      }
    } else if (value instanceof PsString && value.exec) {
      this.run(new Source(value.view()), false);
    } else if (value instanceof PsFile && value.exec) {
      this.run(value.source, false);
    } else this.stack.push(value);
  }

  /**
   * Выполнить поток до конца. В основном файле (tolerant) неизвестная
   * команда не останавливает чтение: линии важнее, чем её эффект.
   */
  run(source: Source, tolerant: boolean): void {
    this.files.push(source);
    try {
      for (;;) {
        try {
          const token = source.token(this.lookup);
          if (token === EOF) return;
          if (token instanceof PsArray) this.stack.push(token);
          else if (
            token instanceof PsName &&
            token.exec &&
            token.name in this.fallback &&
            this.find(token.name) === undefined
          ) {
            this.fallback[token.name](this);
          } else this.execute(token);
        } catch (error) {
          if (!tolerant) throw error;
          if (error instanceof ExitSignal || error instanceof StopSignal) continue;
          const text =
            error instanceof PsError
              ? error.message
              : error instanceof RangeError
                ? "limitcheck"
                : null;
          if (text === null) throw error;
          this.problems.set(text, (this.problems.get(text) ?? 0) + 1);
        }
      }
    } finally {
      this.files.pop();
    }
  }

  /** Тело цикла: exit внутри прерывает его. */
  loop(body: () => void): void {
    try {
      body();
    } catch (error) {
      if (!(error instanceof ExitSignal)) throw error;
    }
  }

  // ─── Контур ──────────────────────────────────────────────

  user(x: number, y: number): [number, number] {
    return apply(invert(this.g.ctm), x, y);
  }
  current(): [number, number] {
    if (!this.g.point) throw new PsError("nocurrentpoint");
    return this.user(this.g.point[0], this.g.point[1]);
  }
  moveTo(x: number, y: number): void {
    const { g } = this;
    const point = apply(g.ctm, x, y);
    const last = g.path[g.path.length - 1];
    // Два moveto подряд: первый ничего не нарисовал.
    if (last && !last.segments.length && !last.closed) g.path.pop();
    g.path.push({ start: point, segments: [], closed: false });
    g.point = point;
  }
  private open(): PsSubpath {
    const { path, point } = this.g;
    if (!point) throw new PsError("nocurrentpoint");
    this.points += 1;
    if (this.points > MAX_POINTS) {
      throw new EpsReadError(
        "В файле слишком много линий — это рисунок, а не штанцформа",
      );
    }
    const last = path[path.length - 1];
    if (last && !last.closed) return last;
    const next: PsSubpath = { start: point, segments: [], closed: false };
    path.push(next);
    return next;
  }
  lineTo(x: number, y: number): void {
    const sub = this.open();
    const point = apply(this.g.ctm, x, y);
    sub.segments.push(point);
    this.g.point = point;
  }
  curveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
    const sub = this.open();
    const { ctm } = this.g;
    const point = apply(ctm, x, y);
    sub.segments.push([...apply(ctm, x1, y1), ...apply(ctm, x2, y2), ...point]);
    this.g.point = point;
  }
  closePath(): void {
    const last = this.g.path[this.g.path.length - 1];
    if (!last || last.closed) return;
    last.closed = true;
    this.g.point = last.start;
  }
  newPath(): void {
    this.g.path = [];
    this.g.point = null;
  }
  /** Дуга окружности кривыми Безье, по 45° (ошибка — миллионные радиуса). */
  arc(cx: number, cy: number, r: number, from: number, to: number, clockwise: boolean): void {
    let end = to;
    if (clockwise) while (end > from) end -= 360;
    else while (end < from) end += 360;
    const rad = Math.PI / 180;
    const parts = Math.max(1, Math.ceil(Math.abs(end - from) / 45 - 1e-9));
    const step = ((end - from) / parts) * rad;
    const k = (4 / 3) * Math.tan(step / 4) * r;
    const at = (i: number) => {
      const a = from * rad + i * step;
      const [cos, sin] = [Math.cos(a), Math.sin(a)];
      return { x: cx + r * cos, y: cy + r * sin, dx: -k * sin, dy: k * cos };
    };
    let a = at(0);
    if (this.g.point) this.lineTo(a.x, a.y);
    else this.moveTo(a.x, a.y);
    for (let i = 1; i <= parts; i += 1) {
      const b = at(i);
      this.curveTo(a.x + a.dx, a.y + a.dy, b.x - b.dx, b.y - b.dy, b.x, b.y);
      a = b;
    }
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
  }

  /** Провести линию или залить: запоминаем контур и очищаем его. */
  paint(kind: "stroke" | "fill", paint: PsColor = this.g.paint): void {
    const { path, ctm, lineWidth, dash } = this.g;
    const scale =
      Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])) / DEVICE_SCALE;
    const inPoints = (values: number[]) => values.map((v) => v / DEVICE_SCALE);
    const subpaths = path
      .filter((s) => s.segments.length > 0)
      .map((s) => ({
        start: inPoints(s.start) as [number, number],
        segments: s.segments.map(inPoints),
        closed: s.closed,
      }));
    if (subpaths.length) {
      this.paints.push({
        kind,
        color: paint.color,
        spot: paint.spot,
        width: kind === "stroke" ? lineWidth * scale : 0,
        dash: kind === "stroke" ? dash.map((d) => d * scale) : [],
        subpaths,
      });
    }
    this.newPath();
  }

  copyState(): GState {
    return {
      ...this.g,
      path: this.g.path.map((s) => ({ ...s, segments: s.segments.slice() })),
    };
  }
  gsave(save = false): void {
    if (this.gstack.length > 5000) throw new PsError("limitcheck");
    this.gstack.push({ state: this.copyState(), save });
  }
  grestore(): void {
    const top = this.gstack[this.gstack.length - 1];
    if (!top) return;
    this.g = top.state;
    // Уровень, созданный командой save, снимает только restore.
    if (top.save) top.state = this.copyState();
    else this.gstack.pop();
  }

  // ─── Цвет ────────────────────────────────────────────────

  componentCount(space: PsObject): number {
    const name = familyOf(space);
    if (/RGB|CIEBasedABC|CIEBasedDEF$/.test(name)) return 3;
    if (/CMYK|CIEBasedDEFG/.test(name)) return 4;
    if (name === "Pattern") return 0;
    if (name === "DeviceN" && space instanceof PsArray) {
      const inks = space.items[space.offset + 1];
      return inks instanceof PsArray ? inks.length : 1;
    }
    return 1;
  }

  /** Цвет в цветовом пространстве файла → #rrggbb и название краски. */
  resolve(space: PsObject, values: number[], level = 0): { color: string; spot: string } {
    const name = familyOf(space);
    const [a = 0, b = 0, c = 0, d = 0] = values;
    if (/RGB|CIEBasedABC|CIEBasedDEF$/.test(name)) return { color: hex(a, b, c), spot: "" };
    if (/CMYK|CIEBasedDEFG/.test(name)) {
      return { color: hex(1 - a - d, 1 - b - d, 1 - c - d), spot: "" };
    }
    if (space instanceof PsArray && level < 4) {
      const [, inksOrBase, alternate, table] = space.list();
      if (name === "Separation" || name === "DeviceN") {
        const inks = inksOrBase instanceof PsArray ? inksOrBase.list() : [inksOrBase];
        const used = inks.filter((_, i) => values[i] > 0);
        const spot = (used.length ? used : inks).map((n) => String(keyOf(n))).join(" + ");
        const size = this.stack.length;
        try {
          this.push(...values);
          this.execute(table);
          const out = this.nums(this.componentCount(alternate));
          return { color: this.resolve(alternate, out, level + 1).color, spot };
        } catch (error) {
          if (!(error instanceof PsError)) throw error;
          return { color: hex(1 - a, 1 - a, 1 - a), spot };
        } finally {
          this.stack.length = Math.min(this.stack.length, size);
        }
      }
      if (name === "Indexed" && table instanceof PsString) {
        const n = this.componentCount(inksOrBase);
        const from = Math.round(a) * n;
        const entry = Array.from(table.view().subarray(from, from + n), (v) => v / 255);
        return this.resolve(inksOrBase, entry, level + 1);
      }
    }
    return { color: hex(a, a, a), spot: "" };
  }

  setColor(space: PsObject, values: number[]): void {
    this.g.paint = { ...this.resolve(space, values), space, values };
  }
  rgb(): number[] {
    const { color } = this.g.paint;
    return [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255);
  }
}

export { familyOf };
