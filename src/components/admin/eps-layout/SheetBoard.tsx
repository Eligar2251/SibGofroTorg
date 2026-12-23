// =========================================================
// FILE: src/components/admin/eps-layout/SheetBoard.tsx
// Лист с заготовками: выбор, перетаскивание, управление с клавиатуры.
// =========================================================

"use client";

import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { Piece, Sheet } from "@/lib/eps-layout/layout";
import type { Sample } from "./sample";

const STEP: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export function SheetBoard({
  sheet,
  samples,
  pieces,
  bad,
  selectedId,
  showCreases,
  showGrid,
  onSelect,
  onMove,
  onDrop,
  onNudge,
  onRotate,
  onRemove,
}: {
  sheet: Sheet;
  samples: readonly Sample[];
  pieces: readonly Piece[];
  /** Наложились или не помещаются. */
  bad: ReadonlySet<string>;
  selectedId: string | null;
  showCreases: boolean;
  showGrid: boolean;
  onSelect: (id: string | null) => void;
  onMove: (id: string, x: number, y: number) => void;
  onDrop: (id: string) => void;
  onNudge: (dx: number, dy: number) => void;
  onRotate: () => void;
  onRemove: () => void;
}) {
  const board = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: string; dx: number; dy: number; x: number; y: number; moved: boolean } | null>(null);
  const byKey = new Map(samples.map((s, i) => [s.id, { sample: s, number: i + 1 }]));

  const pointAt = (e: PointerEvent): DOMPoint | null => {
    const matrix = board.current?.getScreenCTM();
    return matrix ? new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse()) : null;
  };
  const start = (e: PointerEvent<SVGGElement>, piece: Piece) => {
    if (e.button) return;
    e.stopPropagation();
    onSelect(piece.id);
    const p = pointAt(e);
    if (!p) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      id: piece.id,
      dx: p.x - piece.x,
      dy: p.y - piece.y,
      x: e.clientX,
      y: e.clientY,
      moved: false,
    };
  };
  const move = (e: PointerEvent) => {
    const from = drag.current;
    if (!from) return;
    // Простое нажатие только выбирает заготовку и не сдвигает её.
    if (!from.moved && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 4) return;
    from.moved = true;
    const p = pointAt(e);
    if (p) onMove(from.id, p.x - from.dx, p.y - from.dy);
  };
  const end = () => {
    const from = drag.current;
    drag.current = null;
    if (from?.moved) onDrop(from.id);
  };
  const press = (e: KeyboardEvent) => {
    if (!selectedId || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = STEP[e.key];
    if (step) onNudge(step[0] * (e.shiftKey ? 10 : 1), step[1] * (e.shiftKey ? 10 : 1));
    else if (e.key === "Delete" || e.key === "Backspace") onRemove();
    else if (e.code === "KeyR") onRotate();
    else if (e.key === "Escape") onSelect(null);
    else return;
    e.preventDefault();
  };

  return (
    <div
      className="epl-canvas"
      tabIndex={0}
      role="application"
      aria-label="Лист с заготовками. Стрелки двигают выбранную, R поворачивает, Delete убирает."
      onKeyDown={press}
    >
      <svg
        ref={board}
        viewBox={`0 0 ${sheet.w} ${sheet.h}`}
        style={{ width: `min(100%, calc(74vh * ${sheet.w / sheet.h}))` }}
        onPointerDown={() => onSelect(null)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <defs>
          <pattern id="epl-minor" width="10" height="10" patternUnits="userSpaceOnUse">
            <path d="M10 0H0V10" className="epl-grid" />
          </pattern>
          <pattern id="epl-major" width="50" height="50" patternUnits="userSpaceOnUse">
            <rect width="50" height="50" fill="url(#epl-minor)" />
            <path d="M50 0H0V50" className="epl-grid epl-grid--major" />
          </pattern>
        </defs>
        <rect className="epl-sheet" width={sheet.w} height={sheet.h} />
        {showGrid && <rect width={sheet.w} height={sheet.h} fill="url(#epl-major)" />}
        {sheet.edge > 0 && sheet.w > 2 * sheet.edge && sheet.h > 2 * sheet.edge && (
          <rect
            className="epl-edge"
            x={sheet.edge}
            y={sheet.edge}
            width={sheet.w - 2 * sheet.edge}
            height={sheet.h - 2 * sheet.edge}
          />
        )}
        {pieces.map((piece) => {
          const { sample, number } = byKey.get(piece.blankId) ?? {};
          if (!sample?.blank) return null;
          const { cut, crease, shapes } = sample.blank;
          const shape = shapes[piece.rotation];
          const state = [
            "epl-piece",
            piece.id === selectedId ? "epl-piece--selected" : "",
            bad.has(piece.id) ? "epl-piece--bad" : "",
          ].join(" ");
          return (
            <g
              key={piece.id}
              className={state}
              transform={`translate(${piece.x} ${piece.y})`}
              onPointerDown={(e) => start(e, piece)}
            >
              <path
                className="epl-area"
                d={shape.area || `M0 0H${shape.w}V${shape.h}H0Z`}
                style={{ fill: bad.has(piece.id) ? undefined : sample.color }}
              />
              <g transform={shape.transform}>
                {showCreases && crease.length > 0 && <path className="epl-crease" d={crease.join("")} />}
                <path className="epl-cut" d={cut.join("")} />
              </g>
              <text
                x={shape.w / 2}
                y={shape.h / 2}
                fontSize={Math.min(Math.max(sheet.w, sheet.h) / 40, Math.min(shape.w, shape.h) / 2)}
                textAnchor="middle"
                dominantBaseline="central"
              >
                {number}
              </text>
            </g>
          );
        })}
      </svg>
      {!pieces.length && <p className="epl-empty">Откройте EPS или сохранённую заготовку</p>}
    </div>
  );
}
