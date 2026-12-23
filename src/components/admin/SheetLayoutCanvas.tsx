// =========================================================
// FILE: src/components/admin/SheetLayoutCanvas.tsx
// Схема листа с заготовками, которые можно крутить и двигать.
//
//   • нажал на заготовку — она повернулась на 90° на месте;
//   • потянул — подвинулась (прилипает к краю листа и к соседям);
//   • не помещается — выходит за край листа и подсвечена красным.
//
// Общая для «Калькулятора картона» и «Штанцформы». Геометрия —
// src/lib/sheet-manual-layout.ts.
// =========================================================

"use client";

import { useRef, useState, type PointerEvent } from "react";
import {
  moveBlank,
  rotateBlank,
  usableBlanks,
  type SheetBlank,
} from "@/lib/sheet-manual-layout";

const BAD_COLOR = "#c0392b";

type Box = { x: number; y: number; w: number; h: number };

interface DragState {
  index: number;
  pointerId: number;
  /** Точка нажатия в координатах листа. */
  startX: number;
  startY: number;
  /** Где заготовка лежала до перетаскивания. */
  originX: number;
  originY: number;
  /** Сдвинули ли заметно: иначе это нажатие, а не перетаскивание. */
  moved: boolean;
  /** Окно схемы на время перетаскивания не меняется — иначе она прыгает. */
  view: Box;
}

export function SheetLayoutCanvas<T extends SheetBlank>({
  sheetW,
  sheetH,
  gap,
  edge,
  blanks,
  onChange,
  colorOf,
  maxHeight = 480,
}: {
  sheetW: number;
  sheetH: number;
  gap: number;
  edge: number;
  blanks: T[];
  onChange: (next: T[]) => void;
  colorOf: (blank: T) => string;
  maxHeight?: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  // Окно схемы: лист целиком плюс всё, что вышло за его край.
  const pad = Math.max(sheetW, sheetH) * 0.015;
  const left = Math.min(0, ...blanks.map((b) => b.x)) - pad;
  const top = Math.min(0, ...blanks.map((b) => b.y)) - pad;
  const right = Math.max(sheetW, ...blanks.map((b) => b.x + b.w)) + pad;
  const bottom = Math.max(sheetH, ...blanks.map((b) => b.y + b.h)) + pad;
  const view: Box = drag?.view ?? {
    x: left,
    y: top,
    w: right - left,
    h: bottom - top,
  };
  const unit = Math.max(view.w, view.h);
  const usable = usableBlanks(blanks, sheetW, sheetH);

  function toSheet(event: PointerEvent): { x: number; y: number } | null {
    const matrix = svgRef.current?.getScreenCTM();
    if (!matrix) return null;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(
      matrix.inverse(),
    );
    return { x: point.x, y: point.y };
  }

  function handleDown(event: PointerEvent<SVGGElement>, index: number) {
    if (event.button !== 0 || drag) return;
    const point = toSheet(event);
    if (!point) return;
    event.preventDefault();
    svgRef.current?.setPointerCapture(event.pointerId);
    setDrag({
      index,
      pointerId: event.pointerId,
      startX: point.x,
      startY: point.y,
      originX: blanks[index].x,
      originY: blanks[index].y,
      moved: false,
      view,
    });
  }

  function handleMove(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const point = toSheet(event);
    if (!point) return;
    const dx = point.x - drag.startX;
    const dy = point.y - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < unit * 0.012) return;
    if (!drag.moved) setDrag({ ...drag, moved: true });
    onChange(
      moveBlank(
        blanks,
        drag.index,
        { x: drag.originX + dx, y: drag.originY + dy },
        { w: sheetW, h: sheetH, gap, edge },
      ),
    );
  }

  function handleUp(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.moved) {
      onChange(blanks.map((b, i) => (i === drag.index ? rotateBlank(b) : b)));
    }
    setDrag(null);
  }

  return (
    <svg
      ref={svgRef}
      viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      style={{ display: "block", width: "100%", height: "auto", maxHeight }}
      role="img"
      aria-label="Схема раскладки заготовок на листе"
      onPointerMove={handleMove}
      onPointerUp={handleUp}
      onPointerCancel={() => setDrag(null)}
    >
      <rect
        x={0}
        y={0}
        width={sheetW}
        height={sheetH}
        fill="#fff"
      />
      {edge > 0 && sheetW > 2 * edge && sheetH > 2 * edge ? (
        <rect
          x={edge}
          y={edge}
          width={sheetW - 2 * edge}
          height={sheetH - 2 * edge}
          fill="none"
          stroke="#cbd5e1"
          strokeWidth={unit * 0.0012}
          strokeDasharray={`${unit * 0.008} ${unit * 0.005}`}
        />
      ) : null}
      {blanks.map((blank, index) => {
        const color = usable[index] ? colorOf(blank) : BAD_COLOR;
        const label = `${blank.rot ? "⟳ " : ""}${Math.round(blank.w)}×${Math.round(blank.h)}`;
        const font = Math.min(
          unit * 0.024,
          blank.h * 0.4,
          (blank.w * 1.5) / label.length,
        );
        return (
          <g
            key={index}
            onPointerDown={(event) => handleDown(event, index)}
            style={{
              cursor: drag?.moved && drag.index === index ? "grabbing" : "pointer",
              touchAction: "none",
            }}
          >
            <title>Нажмите — повернуть на 90°, потяните — подвинуть</title>
            <rect
              x={blank.x}
              y={blank.y}
              width={blank.w}
              height={blank.h}
              fill={color}
              fillOpacity={0.2}
              stroke={color}
              strokeWidth={unit * 0.002}
            />
            {font > unit * 0.008 ? (
              <text
                x={blank.x + blank.w / 2}
                y={blank.y + blank.h / 2}
                fontSize={font}
                fill={usable[index] ? "#2e2e2a" : BAD_COLOR}
                textAnchor="middle"
                dominantBaseline="middle"
                style={{ pointerEvents: "none", userSelect: "none" }}
              >
                {label}
              </text>
            ) : null}
          </g>
        );
      })}
      {/* Край листа поверх заготовок: видно, насколько они выступают. */}
      <rect
        x={0}
        y={0}
        width={sheetW}
        height={sheetH}
        fill="none"
        stroke="#64748b"
        strokeWidth={unit * 0.0025}
        style={{ pointerEvents: "none" }}
      />
    </svg>
  );
}
