// =========================================================
// FILE: src/components/admin/eps-dies/EpsDieView.tsx
// Чертёж штанцформы: рез, биговка, габарит. Колесо — масштаб,
// перетаскивание — сдвиг, нажатие на линию — выбор этой линии.
// =========================================================

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Maximize, ZoomIn, ZoomOut } from "lucide-react";
import { roleOf, type LineRole } from "@/lib/eps-die/die";
import { flattenLine } from "@/lib/eps-die/die-geometry";
import { mm, type Draft } from "./draft";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const ORDER: LineRole[] = ["skip", "crease", "perf", "cut"];
/** Насколько близко к линии нужно попасть, пиксели экрана. */
const HIT_PX = 9;

function distance(points: readonly number[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 2; i < points.length; i += 2) {
    const [ax, ay] = [points[i - 2], points[i - 1]];
    const [dx, dy] = [points[i] - ax, points[i + 1] - ay];
    const length = dx * dx + dy * dy;
    const t = length ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
    best = Math.min(best, Math.hypot(ax + dx * t - x, ay + dy * t - y));
  }
  return best;
}

export function EpsDieView({
  draft,
  selected,
  onSelect,
}: {
  draft: Draft;
  selected: number | null;
  onSelect: (line: number | null) => void;
}) {
  const { drawing, geometry } = draft;
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; view: Box; moved: boolean } | null>(null);
  const [zoomed, setZoomed] = useState<Box | null>(null);

  const flat = useMemo(() => drawing.lines.map((line) => flattenLine(line.d)), [drawing]);
  const full = useMemo<Box>(() => {
    let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const points of flat) {
      for (let i = 0; i < points.length; i += 2) {
        x1 = Math.min(x1, points[i]);
        x2 = Math.max(x2, points[i]);
        y1 = Math.min(y1, points[i + 1]);
        y2 = Math.max(y2, points[i + 1]);
      }
    }
    const pad = Math.max(x2 - x1, y2 - y1, 1) * 0.07;
    return { x: x1 - pad, y: y1 - pad, w: x2 - x1 + pad * 2, h: y2 - y1 + pad * 2 };
  }, [flat]);
  const paths = useMemo(() => {
    const out: Record<LineRole, string> = { cut: "", crease: "", perf: "", skip: "" };
    for (const line of drawing.lines) out[roleOf(drawing, line)] += line.d;
    return out;
  }, [drawing]);

  const view = zoomed ?? full;
  const fontSize = Math.max(view.w, view.h) / 42;

  const pointAt = (clientX: number, clientY: number): [number, number, number] | null => {
    const matrix = svg.current?.getScreenCTM();
    if (!matrix) return null;
    const p = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
    return [p.x, p.y, matrix.a];
  };
  const zoom = (k: number, x = view.x + view.w / 2, y = view.y + view.h / 2) => {
    const w = Math.min(full.w * 2, Math.max(full.w / 400, view.w * k));
    const real = w / view.w;
    setZoomed({ x: x - (x - view.x) * real, y: y - (y - view.y) * real, w, h: view.h * real });
  };

  // Колесо слушаем напрямую: React вешает его без права остановить прокрутку.
  const wheel = useRef<(event: WheelEvent) => void>(() => undefined);
  useEffect(() => {
    wheel.current = (event) => {
      event.preventDefault();
      const p = pointAt(event.clientX, event.clientY);
      if (p) zoom(event.deltaY > 0 ? 1.2 : 1 / 1.2, p[0], p[1]);
    };
  });
  useEffect(() => {
    const node = svg.current;
    const listener = (event: WheelEvent) => wheel.current(event);
    node?.addEventListener("wheel", listener, { passive: false });
    return () => node?.removeEventListener("wheel", listener);
  }, []);

  const click = (clientX: number, clientY: number) => {
    const p = pointAt(clientX, clientY);
    if (!p) return;
    let best = -1;
    let near = HIT_PX / p[2];
    flat.forEach((points, i) => {
      const d = distance(points, p[0], p[1]);
      if (d < near) [best, near] = [i, d];
    });
    onSelect(best >= 0 ? best : null);
  };

  return (
    <div className="epd-view">
      <div className="epd-view__tools">
        <button type="button" className="admin-btn admin-btn--outline admin-btn--icon" onClick={() => zoom(1 / 1.5)} aria-label="Приблизить">
          <ZoomIn size={16} />
        </button>
        <button type="button" className="admin-btn admin-btn--outline admin-btn--icon" onClick={() => zoom(1.5)} aria-label="Отдалить">
          <ZoomOut size={16} />
        </button>
        <button type="button" className="admin-btn admin-btn--outline admin-btn--icon" onClick={() => setZoomed(null)} aria-label="Показать целиком">
          <Maximize size={16} />
        </button>
      </div>
      <svg
        ref={svg}
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        role="img"
        aria-label={`Чертёж ${draft.name}`}
        onPointerDown={(e) => {
          if (e.button) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, view, moved: false };
        }}
        onPointerMove={(e) => {
          const start = drag.current;
          const k = svg.current?.getScreenCTM()?.a;
          if (!start || !k) return;
          const [dx, dy] = [e.clientX - start.x, e.clientY - start.y];
          if (!start.moved && Math.hypot(dx, dy) < 4) return;
          start.moved = true;
          setZoomed({ ...start.view, x: start.view.x - dx / k, y: start.view.y - dy / k });
        }}
        onPointerUp={(e) => {
          const start = drag.current;
          drag.current = null;
          if (start && !start.moved) click(e.clientX, e.clientY);
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        {geometry.blanks.map((blank, i) => (
          <g key={i}>
            {blank.outline && <path className="epd-blank" d={blank.outline} />}
            <text
              className="epd-size"
              x={blank.x + blank.w / 2}
              y={blank.y - fontSize * 0.5}
              fontSize={fontSize}
              textAnchor="middle"
            >
              {mm(blank.w)}
            </text>
            <text
              className="epd-size"
              transform={`translate(${blank.x - fontSize * 0.5} ${blank.y + blank.h / 2}) rotate(-90)`}
              fontSize={fontSize}
              textAnchor="middle"
            >
              {mm(blank.h)}
            </text>
          </g>
        ))}
        {ORDER.map((role) =>
          paths[role] ? <path key={role} className={`epd-line epd-line--${role}`} d={paths[role]} /> : null,
        )}
        {selected !== null && drawing.lines[selected] && (
          <path className="epd-line epd-line--selected" d={drawing.lines[selected].d} />
        )}
      </svg>
      <div className="epd-legend">
        <span className="epd-legend__item epd-legend__item--cut">Рез</span>
        <span className="epd-legend__item epd-legend__item--crease">Биговка</span>
        <span className="epd-legend__item epd-legend__item--perf">Перфорация</span>
        <span className="epd-legend__item epd-legend__item--skip">Не учитывается</span>
      </div>
    </div>
  );
}
