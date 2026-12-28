// =========================================================
// FILE: src/components/custom-boxes/BoxModelViewer.tsx
// Модель коробки на странице самосборных: тот же движок, что
// в CAD (public/carton-cad: fold.js — сборка по биговкам,
// view3d.js — WebGL, templates.js/resize.js/wrap.js — геометрия).
//   • привязанный штанц из CAD (dieModel) — его развёртка,
//    prepare() ставит дно и сгибы, detect()+resize() приводят
//     размеры к выбранным клиентом;
//   • без штанца — встроенный шаблон CAD по коду FEFCO;
//   • WebGL недоступен — та же собранная модель рисуется 2D-
//     проекцией (коробка с открытой крышкой);
//   • геометрии нет — общая 2D-схема открытой коробки по размерам.
// =========================================================

"use client";

import { useEffect, useRef, useState } from "react";
import type { CadEnt } from "@/lib/carton-cad/cad-adapter";
import "./box-model.css";

type Mods = {
  templates: any;
  fold: any;
  view3d: any;
  resize: any;
  wrap: any;
  geom: any;
};

type Palette = { inC: [number, number, number]; outC: [number, number, number]; edgeC: [number, number, number] };

/**
 * Цвета сторон картона в рендере CAD: inC красит грани, обращённые
 * внутрь коробки, outC — наружу (проверено визуально). Бурый картон —
 * прежние тона CAD; белый топ-лайнер: снаружи белый, внутри бурый.
 */
function paletteFor(light: boolean): Palette {
  return light
    ? { inC: [0.8, 0.61, 0.38], outC: [0.96, 0.95, 0.93], edgeC: [0.86, 0.79, 0.66] }
    : { inC: [0.93, 0.79, 0.58], outC: [0.8, 0.61, 0.38], edgeC: [0.6, 0.43, 0.25] };
}

let modsPromise: Promise<Mods> | null = null;
function loadMods(): Promise<Mods> {
  if (!modsPromise) {
    const imp = (path: string) =>
      import(/* webpackIgnore: true */ path) as Promise<any>;
    modsPromise = Promise.all([
      imp("/carton-cad/src/templates.js"),
      imp("/carton-cad/src/fold.js"),
      imp("/carton-cad/src/view3d.js"),
      imp("/carton-cad/src/resize.js"),
      imp("/carton-cad/src/wrap.js"),
      imp("/carton-cad/src/geom.js"),
    ]).then(([templates, fold, view3d, resize, wrap, geom]) => ({
      templates,
      fold,
      view3d,
      resize,
      wrap,
      geom,
    }));
  }
  return modsPromise;
}

export interface BoxDieModel {
  ents: CadEnt[];
  name?: string;
  w?: number;
  h?: number;
}

type ViewerMode = "loading" | "3d" | "2d" | "generic";

const YAW = -0.75;
const PITCH = 0.6;

function axes() {
  const cp = Math.cos(PITCH);
  const sp = Math.sin(PITCH);
  const cy = Math.cos(YAW);
  const sy = Math.sin(YAW);
  return {
    back: [cp * cy, cp * sy, sp],
    r: [-sy, cy, 0],
    u: [-sp * cy, -sp * sy, cp],
  };
}

type Tri3 = { p: [number, number, number][]; c: [number, number, number] };

/** Орто-проекция треугольников с освещением и сортировкой по глубине. */
function drawTris2D(
  ctx: CanvasRenderingContext2D,
  tris: Tri3[],
  center: [number, number, number],
  scale: number,
  ox: number,
  oy: number,
) {
  const { back, r, u } = axes();
  const items = tris.map((t) => {
    const [a, p, q] = t.p;
    const ux = p[0] - a[0];
    const uy = p[1] - a[1];
    const uz = p[2] - a[2];
    const vx = q[0] - a[0];
    const vy = q[1] - a[1];
    const vz = q[2] - a[2];
    let n: [number, number, number] = [
      uy * vz - uz * vy,
      uz * vx - ux * vz,
      ux * vy - uy * vx,
    ];
    const nl = Math.hypot(...n) || 1;
    n = [n[0] / nl, n[1] / nl, n[2] / nl];
    const facing = n[0] * back[0] + n[1] * back[1] + n[2] * back[2];
    if (facing < 0) n = [-n[0], -n[1], -n[2]];
    const light = Math.max(
      0,
      0.62 +
        0.32 * Math.max(0, n[0] * 0.35 + n[1] * -0.5 + n[2] * 0.85) +
        0.14 * Math.max(0, n[0] * 0.8 + n[1] * 0.4 + n[2] * 0.1),
    );
    const proj = t.p.map((v) => {
      const dx = v[0] - center[0];
      const dy = v[1] - center[1];
      const dz = v[2] - center[2];
      return {
        x: ox + (dx * r[0] + dy * r[1] + dz * r[2]) * scale,
        y: oy - (dx * u[0] + dy * u[1] + dz * u[2]) * scale,
        depth: dx * back[0] + dy * back[1] + dz * back[2],
      };
    });
    return { proj, c: t.c, light, depth: (proj[0].depth + proj[1].depth + proj[2].depth) / 3 };
  });
  items.sort((a, b) => a.depth - b.depth);
  for (const it of items) {
    ctx.beginPath();
    ctx.moveTo(it.proj[0].x, it.proj[0].y);
    ctx.lineTo(it.proj[1].x, it.proj[1].y);
    ctx.lineTo(it.proj[2].x, it.proj[2].y);
    ctx.closePath();
    ctx.fillStyle = `rgb(${Math.round(it.c[0] * 255 * it.light)},${Math.round(
      it.c[1] * 255 * it.light,
    )},${Math.round(it.c[2] * 255 * it.light)})`;
    ctx.fill();
    ctx.strokeStyle = "rgba(112,80,44,0.35)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  return items;
}

/** Цвета граней берутся из палитры выбранного картона (см. props). */

/** Собранная модель в 2D: те же треугольники, что рисует WebGL-вьюер CAD. */
function drawFolded2D(
  ctx: CanvasRenderingContext2D,
  mods: Mods,
  an: any,
  thickness: number,
  palette: Palette,
  lidOpen: boolean,
) {
  const { pose, bounds, tris, app } = mods.fold;
  pose(an, { T: 1, open: lidOpen ? 62 : 0, d: thickness });
  const b = bounds(an, thickness);
  const center: [number, number, number] = b.lo.map((v: number, i: number) => (v + b.hi[i]) / 2) as any;
  const tris3: Tri3[] = [];
  const spans: { a: number[]; p: number[]; crease: boolean }[] = [];
  for (const part of an.parts) {
    for (const f of part.order) {
      const m = f.M;
      for (const [a, p, q] of tris(f)) {
        tris3.push({ p: [app(m, a[0], a[1], 0), app(m, p[0], p[1], 0), app(m, q[0], q[1], 0)], c: palette.inC });
        tris3.push({ p: [app(m, a[0], a[1], -thickness), app(m, q[0], q[1], -thickness), app(m, p[0], p[1], -thickness)], c: palette.outC });
      }
      for (const r of f.rings) {
        r.pts.forEach((pt: number[], i: number) => {
          const nx = r.pts[(i + 1) % r.pts.length];
          spans.push({ a: app(m, pt[0], pt[1], 0), p: app(m, nx[0], nx[1], 0), crease: Boolean(r.cre?.[i]) });
        });
      }
    }
  }
  if (!tris3.length) return false;
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const size = Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2], 1);
  const scale = (Math.min(W, H) * 0.82) / size;
  ctx.clearRect(0, 0, W, H);
  drawTris2D(ctx, tris3, center, scale, W / 2, H / 2);
  // Линии реза и биговки поверх граней
  const { back, r, u } = axes();
  const proj = (v: number[]) => ({
    x: W / 2 + ((v[0] - center[0]) * r[0] + (v[1] - center[1]) * r[1] + (v[2] - center[2]) * r[2]) * scale,
    y: H / 2 - ((v[0] - center[0]) * u[0] + (v[1] - center[1]) * u[1] + (v[2] - center[2]) * u[2]) * scale,
    depth: (v[0] - center[0]) * back[0] + (v[1] - center[1]) * back[1] + (v[2] - center[2]) * back[2],
  });
  spans.sort((x, y) => proj(x.a).depth - proj(y.a).depth);
  ctx.lineWidth = Math.max(1, W / 600);
  for (const s of spans) {
    if (!s.crease) continue;
    const A = proj(s.a);
    const B = proj(s.p);
    ctx.beginPath();
    ctx.moveTo(A.x, A.y);
    ctx.lineTo(B.x, B.y);
    ctx.strokeStyle = "rgba(38,116,217,0.35)";
    ctx.stroke();
  }
  return true;
}

/** Общая открытая коробка по размерам — когда геометрии конструкции нет. */
function drawGeneric2D(
  ctx: CanvasRenderingContext2D,
  L: number,
  Wd: number,
  H: number,
  palette: Palette,
  lidOpen: boolean,
) {
  const x = L / 2;
  const y = Wd / 2;
  const z = H;
  const quad = (a: number[], b: number[], c: number[], d: number[], col: [number, number, number]): Tri3[] => [
    { p: [a, b, c] as any, c: col },
    { p: [a, c, d] as any, c: col },
  ];
  const lidFar = (sx: number): number[] =>
    lidOpen ? [sx * x, -y - Wd * 0.42, z + Wd * 0.82] : [sx * x, y, z];
  const tris3: Tri3[] = [
    // дно — внутренняя сторона (inC), стены и верх крышки — наружная (outC)
    ...quad([-x, -y, 0], [x, -y, 0], [x, y, 0], [-x, y, 0], palette.inC),
    ...quad([-x, y, 0], [x, y, 0], [x, y, z], [-x, y, z], palette.outC), // передняя
    ...quad([x, -y, 0], [-x, -y, 0], [-x, -y, z], [x, -y, z], palette.outC), // задняя
    ...quad([-x, -y, 0], [-x, y, 0], [-x, y, z], [-x, -y, z], palette.outC), // левая
    ...quad([x, y, 0], [x, -y, 0], [x, -y, z], [x, y, z], palette.outC), // правая
    // открытая крышка на задней стенке
    ...quad([-x, -y, z], [x, -y, z], lidFar(1), lidFar(-1), palette.outC),
    ...quad([x, -y, z], [-x, -y, z], lidFar(-1), lidFar(1), palette.inC),
  ];
  const W = ctx.canvas.width;
  const Hc = ctx.canvas.height;
  const size = Math.max(L, Wd, H + Wd * 0.9, 1);
  const scale = (Math.min(W, Hc) * 0.8) / size;
  ctx.clearRect(0, 0, W, Hc);
  drawTris2D(ctx, tris3, [0, 0, z / 2], scale, W / 2, Hc / 2);
}

export function BoxModelViewer({
  code,
  dieModel,
  L,
  W,
  H,
  thicknessMm,
  lightCardboard = false,
  onBlank,
}: {
  code: string;
  dieModel?: BoxDieModel | null;
  L: number;
  W: number;
  H: number;
  thicknessMm: number;
  /** Белый картон: внешняя сторона светлая (по цвету/марке из админки). */
  lightCardboard?: boolean;
  /** Габарит развёртки после пересборки под размеры клиента (для расчёта листа). */
  onBlank?: (w: number, h: number) => void;
}) {
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const flatCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewerRef = useRef<any>(null);
  const glFailedRef = useRef(false);
  const [mode, setMode] = useState<ViewerMode>("loading");
  const [lidOpen, setLidOpen] = useState(true);
  const onBlankRef = useRef(onBlank);
  useEffect(() => {
    onBlankRef.current = onBlank;
  }, [onBlank]);
  const palette = paletteFor(lightCardboard);

  // Геометрия: сначала развёртка, потом сборка — как при импорте EPS в CAD.
  const buildAn = async (mods: Mods) => {
    const { templates, fold, resize, wrap } = mods;
    let ents: CadEnt[] | null = null;
    if (dieModel && dieModel.ents?.length) {
      try {
        let base = dieModel.ents;
        const prepared = wrap.prepare(base, fold.analyze(base));
        if (prepared?.ents) base = prepared.ents;
        let R = resize.detect(base, fold.analyze(base), thicknessMm);
        if (R && !R.err) {
          for (const [dim, target] of [
            ["L", L],
            ["W", W],
            ["H", H],
          ] as const) {
            if (target > 0 && Math.abs((R[dim] ?? 0) - target) > 0.5) {
              const rr = resize.resize(base, R, dim, target);
              if (rr && !rr.err) {
                base = rr.ents;
                R = rr.R;
              }
            }
          }
        }
        ents = base;
      } catch {
        ents = dieModel.ents;
      }
    } else if (templates.STYLES?.[code]) {
      try {
        ents = templates.build({ style: code, L, W, H, d: thicknessMm });
      } catch {
        ents = null;
      }
    }
    if (!ents?.length) return null;
    const an = fold.analyze(ents);
    if (!an?.parts?.length) return null;
    const bb = mods.geom?.solidBox ? mods.geom.solidBox(ents) : null;
    return { an, blankW: bb && !bb.empty ? bb.w : 0, blankH: bb && !bb.empty ? bb.h : 0 };
  };

  // WebGL-вьюер создаём один раз на canvas.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const mods = await loadMods();
        if (cancelled || !glCanvasRef.current || viewerRef.current) return;
        const v3 = new mods.view3d.View3D(glCanvasRef.current, () => {
          glFailedRef.current = true;
        });
        viewerRef.current = v3;
        if (!v3.gl) glFailedRef.current = true;
      } catch {
        glFailedRef.current = true;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const flat = flatCanvasRef.current;
      const sizeFlat = () => {
        if (!flat) return null;
        const rect = flat.getBoundingClientRect();
        const k = Math.min(2, window.devicePixelRatio || 1);
        flat.width = Math.max(1, Math.round(rect.width * k));
        flat.height = Math.max(1, Math.round(rect.height * k));
        return flat.getContext("2d");
      };
      let mods: Mods;
      try {
        mods = await loadMods();
      } catch {
        const ctx = sizeFlat();
        if (ctx && !cancelled) {
          drawGeneric2D(ctx, L || 320, W || 240, H || 120, palette, lidOpen);
          setMode("generic");
        }
        return;
      }
      if (cancelled) return;
      const built = await buildAn(mods).catch(() => null);
      if (cancelled) return;
      if (!built) {
        const ctx = sizeFlat();
        if (ctx) {
          drawGeneric2D(ctx, L || 320, W || 240, H || 120, palette, lidOpen);
          setMode("generic");
        }
        return;
      }
      if (built.blankW > 0 && built.blankH > 0) {
        onBlankRef.current?.(built.blankW, built.blankH);
      }
      const an = built.an;
      const v3 = viewerRef.current;
      if (v3 && v3.gl && !glFailedRef.current) {
        try {
          const b = v3.show(an, {
            T: 1,
            open: lidOpen ? 55 : 0,
            d: thicknessMm,
            lines: false,
            inCol: palette.inC,
            outCol: palette.outC,
            edgeCol: palette.edgeC,
          });
          v3.fit(b);
          setMode("3d");
          return;
        } catch {
          glFailedRef.current = true;
        }
      }
      const ctx = sizeFlat();
      if (ctx && drawFolded2D(ctx, mods, an, thicknessMm, palette, lidOpen)) {
        setMode("2d");
      } else {
        const ctx2 = sizeFlat();
        if (ctx2) {
          drawGeneric2D(ctx2, L || 320, W || 240, H || 120, palette, lidOpen);
          setMode("generic");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, dieModel, L, W, H, thicknessMm, lidOpen, lightCardboard]);

  return (
    <div className="cbx-model" aria-label={`Модель коробки FEFCO ${code}`}>
      <canvas ref={glCanvasRef} className="cbx-model__gl" style={{ display: mode === "3d" ? "block" : "none" }} />
      <canvas ref={flatCanvasRef} className="cbx-model__flat" style={{ display: mode === "3d" ? "none" : "block" }} />
      <div className="cbx-model__lid" role="group" aria-label="Крышка коробки">
        <button
          type="button"
          aria-pressed={!lidOpen}
          className={!lidOpen ? "is-active" : ""}
          onClick={() => setLidOpen(false)}
        >
          Закрытая крышка
        </button>
        <button
          type="button"
          aria-pressed={lidOpen}
          className={lidOpen ? "is-active" : ""}
          onClick={() => setLidOpen(true)}
        >
          Открытая крышка
        </button>
      </div>
      {mode !== "loading" && (
        <span className="cbx-model__badge">
          {mode === "3d" ? "3D · вращайте мышью" : mode === "2d" ? "2D · по развёртке" : "2D-схема"}
        </span>
      )}
    </div>
  );
}
