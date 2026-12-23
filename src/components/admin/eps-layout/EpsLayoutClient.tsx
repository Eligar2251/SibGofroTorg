// =========================================================
// FILE: src/components/admin/eps-layout/EpsLayoutClient.tsx
// Вкладка «Раскладка из EPS»: заготовка берётся из файла EPS, копии
// расставляются на листе вручную — перетаскиванием, поворотом и
// прилипанием линий реза с заданным зазором.
// =========================================================

"use client";

import { useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Copy, Download, FileUp, LayoutGrid, RotateCcw, RotateCw, Trash2 } from "lucide-react";
import { EpsReadError } from "@/lib/eps-die/ps-core";
import { guessLayers, readEpsLayers, type EpsLayer } from "@/lib/eps-layout/layers";
import {
  ROTATIONS,
  arrange,
  bestGrid,
  buildBlank,
  findCollisions,
  freeSpot,
  isOnSheet,
  layoutToSvg,
  snapPiece,
  type Blank,
  type Piece,
  type Sheet,
} from "@/lib/eps-layout/layout";
import "./eps-layout.css";

const NUMBER = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1, useGrouping: false });
const mm = (v: number) => NUMBER.format(v);
const MAX_FILE_BYTES = 60 * 1024 * 1024;
const MAX_PIECES = 300;

/** Поле числа: пока его правят, может быть пустым. */
function NumberField({
  label,
  value,
  min,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  return (
    <label className="epl-field">
      <span>{label}</span>
      <input
        className="epl-input"
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const next = Number(e.target.value.trim().replace(",", ".") || NaN);
          if (next >= min && next <= 10_000) onChange(next);
        }}
        onBlur={() => setText(String(value).replace(".", ","))}
      />
    </label>
  );
}

function Metric({ label, value, hint }: { label: string; value: ReactNode; hint: string }) {
  return (
    <div className="epl-metric">
      <small>{label}</small>
      <strong>{value}</strong>
      <span>{hint}</span>
    </div>
  );
}

interface View {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Видимая область: лист и всё, что лежит за его краями. */
function viewOf(pieces: readonly Piece[], blank: Blank | null, sheet: Sheet): View {
  let [left, top, right, bottom] = [0, 0, sheet.w, sheet.h];
  for (const p of blank ? pieces : []) {
    const { w, h } = blank!.shapes[p.rotation];
    left = Math.min(left, p.x);
    top = Math.min(top, p.y);
    right = Math.max(right, p.x + w);
    bottom = Math.max(bottom, p.y + h);
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

export function EpsLayoutClient() {
  const [fileName, setFileName] = useState("");
  const [layers, setLayers] = useState<EpsLayer[]>([]);
  const [cutLayer, setCutLayer] = useState("");
  const [creaseLayer, setCreaseLayer] = useState("");
  const [blank, setBlank] = useState<Blank | null>(null);
  const [sheet, setSheet] = useState<Sheet>({ w: 1000, h: 700, gap: 5 });
  const [pieces, setPieces] = useState<Piece[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showCreases, setShowCreases] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  /** Пока заготовку тянут, масштаб не меняется. */
  const [frozenView, setFrozenView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const board = useRef<SVGSVGElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const nextId = useRef(1);
  const drag = useRef<{ id: string; dx: number; dy: number; x: number; y: number; moved: boolean } | null>(null);

  const crease = layers.find((l) => l.name === creaseLayer)?.lines ?? [];
  const cutPath = useMemo(() => blank?.cut.join("") ?? "", [blank]);
  const creasePath = crease.join("");
  const collisions = useMemo(
    () => (blank ? findCollisions(pieces, blank, sheet.gap) : new Set<string>()),
    [pieces, blank, sheet.gap],
  );
  const view = frozenView ?? viewOf(pieces, blank, sheet);
  const isGood = (piece: Piece) =>
    Boolean(blank && isOnSheet(piece, blank, sheet) && !collisions.has(piece.id));
  const good = pieces.filter(isGood).length;
  const grid = blank ? bestGrid(blank, sheet) : null;
  const selected = pieces.find((p) => p.id === selectedId) ?? null;
  const newId = () => `piece-${nextId.current++}`;

  /** Берёт контур из слоя и начинает раскладку заново. */
  const startLayout = (from: EpsLayer[], name: string) => {
    const layer = from.find((l) => l.name === name);
    if (!layer) throw new Error("В файле нет линий реза");
    const next = buildBlank(layer);
    const first: Piece = { id: newId(), ...(freeSpot([], next, sheet) ?? { x: 0, y: 0, rotation: 0 }) };
    setBlank(next);
    setCutLayer(name);
    setPieces([first]);
    setSelectedId(first.id);
    setStatus("");
  };

  const openFile = async (file: File) => {
    setError("");
    try {
      if (file.size > MAX_FILE_BYTES) throw new EpsReadError("Файл больше 60 МБ");
      const next = readEpsLayers(new Uint8Array(await file.arrayBuffer()));
      const guess = guessLayers(next);
      // Если в угаданном слое нет контура, другой можно выбрать вручную.
      setLayers(next);
      setCutLayer(guess.cut);
      setCreaseLayer(guess.crease);
      setFileName(file.name);
      setBlank(null);
      setPieces([]);
      setSelectedId(null);
      setStatus("");
      startLayout(next, guess.cut);
    } catch (e) {
      setError(`${file.name}: ${e instanceof Error ? e.message : "не удалось прочитать файл"}`);
    }
  };

  const changeCutLayer = (name: string) => {
    setError("");
    try {
      startLayout(layers, name);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось сменить слой");
    }
  };

  const addCopy = () => {
    if (!blank) return;
    const spot = freeSpot(pieces, blank, sheet);
    const piece: Piece = {
      id: newId(),
      ...(spot ?? { x: 20 + (pieces.length % 20) * 12, y: 20 + (pieces.length % 20) * 12, rotation: 0 }),
    };
    setPieces([...pieces, piece]);
    setSelectedId(piece.id);
    setStatus(
      spot ? "" : "Свободного прямоугольного места нет. Копия лежит поверх остальных — подвиньте её вручную.",
    );
  };

  const autoArrange = () => {
    if (!blank || !grid) return;
    setPieces(arrange(pieces, blank, sheet));
    const extra = pieces.length - grid.cols * grid.rows;
    setStatus(
      extra > 0
        ? `По прямоугольной сетке не поместилось: ${extra}. Попробуйте вложить их вручную с поворотом.`
        : "Заготовки расставлены прямоугольной сеткой.",
    );
  };

  const rotate = (step: 1 | -1) => {
    if (!blank || !selected) return;
    const before = blank.shapes[selected.rotation];
    const rotation = ROTATIONS[(ROTATIONS.indexOf(selected.rotation) + step + 4) % 4];
    const after = blank.shapes[rotation];
    // Поворот вокруг середины заготовки.
    const turned = {
      ...selected,
      rotation,
      x: selected.x + (before.w - after.w) / 2,
      y: selected.y + (before.h - after.h) / 2,
    };
    setPieces(pieces.map((p) => (p.id === selected.id ? turned : p)));
    setStatus("");
  };

  const remove = () => {
    setPieces(pieces.filter((p) => p.id !== selectedId));
    setSelectedId(null);
    setStatus("");
  };

  const exportSvg = () => {
    if (!blank) return;
    const svg = layoutToSvg(pieces, blank, showCreases ? crease : [], sheet);
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `Раскладка ${fileName.replace(/\.[^.]+$/, "")}.svg`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const pointAt = (e: PointerEvent): DOMPoint | null => {
    const matrix = board.current?.getScreenCTM();
    return matrix ? new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse()) : null;
  };
  const startDrag = (e: PointerEvent<SVGGElement>, piece: Piece) => {
    if (e.button) return;
    e.stopPropagation();
    setSelectedId(piece.id);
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
  const moveDrag = (e: PointerEvent) => {
    const start = drag.current;
    if (!start) return;
    // Простое нажатие только выбирает заготовку и не сдвигает её.
    if (!start.moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4) return;
    if (!start.moved) {
      start.moved = true;
      setFrozenView(view);
      setStatus("");
    }
    const p = pointAt(e);
    if (!p) return;
    const [x, y] = [p.x - start.dx, p.y - start.dy];
    setPieces((list) => list.map((item) => (item.id === start.id ? { ...item, x, y } : item)));
  };
  const endDrag = () => {
    const start = drag.current;
    drag.current = null;
    setFrozenView(null);
    if (!start?.moved || !blank) return;
    setPieces((list) =>
      list.map((item) => (item.id === start.id ? snapPiece(item, list, blank, sheet.gap) : item)),
    );
  };

  return (
    <div className="epl-layout">
      <aside className="epl-panel epl-controls">
        <div>
          <h1 className="epl-title">Раскладка из EPS</h1>
          <p className="epl-hint">
            Размер заготовки считается по линиям реза, рамка штанцформы в него не входит.
          </p>
        </div>

        <section>
          <h2>Файл</h2>
          <button type="button" className="epl-btn epl-btn--primary" onClick={() => input.current?.click()}>
            <FileUp size={16} /> {blank ? "Открыть другой EPS" : "Открыть EPS"}
          </button>
          <input
            ref={input}
            type="file"
            accept=".eps,.epsf,.ps,.ai"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void openFile(file);
            }}
          />
          {fileName && <p className="epl-file">{fileName}</p>}
          {error && (
            <p className="epl-error" role="alert">
              {error}
            </p>
          )}
          {layers.length > 0 && (
            <div className="epl-pair">
              <label className="epl-field">
                <span>Слой реза</span>
                <select className="epl-input" value={cutLayer} onChange={(e) => changeCutLayer(e.target.value)}>
                  {layers.map((l) => (
                    <option key={l.name}>{l.name}</option>
                  ))}
                </select>
              </label>
              <label className="epl-field">
                <span>Слой биговки</span>
                <select className="epl-input" value={creaseLayer} onChange={(e) => setCreaseLayer(e.target.value)}>
                  <option value="">Не показывать</option>
                  {layers.map((l) => (
                    <option key={l.name}>{l.name}</option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </section>

        <section>
          <h2>Лист и зазор</h2>
          <div className="epl-pair">
            <NumberField label="Ширина листа, мм" value={sheet.w} min={1} onChange={(w) => setSheet({ ...sheet, w })} />
            <NumberField label="Длина листа, мм" value={sheet.h} min={1} onChange={(h) => setSheet({ ...sheet, h })} />
          </div>
          <NumberField
            label="Зазор между линиями реза, мм"
            value={sheet.gap}
            min={0}
            onChange={(gap) => setSheet({ ...sheet, gap })}
          />
        </section>

        <section>
          <h2>Заготовки</h2>
          <div className="epl-buttons">
            <button
              type="button"
              className="epl-btn epl-btn--primary epl-btn--wide"
              disabled={!blank || pieces.length >= MAX_PIECES}
              onClick={addCopy}
            >
              <Copy size={16} /> Добавить копию
            </button>
            <button type="button" className="epl-btn" disabled={!pieces.length} onClick={autoArrange}>
              <LayoutGrid size={16} /> Автораскладка
            </button>
            <button type="button" className="epl-btn" disabled={!selected} onClick={() => rotate(-1)}>
              <RotateCcw size={16} /> Влево 90°
            </button>
            <button type="button" className="epl-btn" disabled={!selected} onClick={() => rotate(1)}>
              <RotateCw size={16} /> Вправо 90°
            </button>
            <button type="button" className="epl-btn" disabled={!selected} onClick={remove}>
              <Trash2 size={16} /> Удалить
            </button>
          </div>
          <p className="epl-hint">
            Перетаскивайте заготовку мышью. Рядом с соседней она сама встанет ровно на заданный зазор.
          </p>
          <div aria-live="polite">{status && <p className="epl-status">{status}</p>}</div>
        </section>

        {blank && grid && (
          <div className="epl-metrics">
            <Metric label="Заготовка" value={`${mm(blank.w)} × ${mm(blank.h)}`} hint="мм, по линиям реза" />
            <Metric label="Годных на листе" value={`${good} из ${pieces.length}`} hint="целиком на листе, с зазором" />
            <Metric label="Сеткой войдёт" value={grid.cols * grid.rows} hint="без вложения клапанов" />
          </div>
        )}

        <section className="epl-checks">
          <label>
            <input type="checkbox" checked={showCreases} onChange={(e) => setShowCreases(e.target.checked)} />
            Показывать биговку
          </label>
          <label>
            <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} />
            Сетка 10 и 50 мм
          </label>
        </section>
      </aside>

      <section className="epl-panel epl-board">
        <header>
          <div>
            <h2>
              Лист {mm(sheet.w)} × {mm(sheet.h)} мм
            </h2>
            <p className="epl-hint">
              {selected && blank
                ? `Выбрана № ${pieces.indexOf(selected) + 1}: отступ слева ${mm(selected.x)}, сверху ${mm(selected.y)} мм, поворот ${selected.rotation}°`
                : "Нажмите на заготовку, чтобы выбрать её"}
            </p>
          </div>
          <button type="button" className="epl-btn" disabled={!pieces.length} onClick={exportSvg}>
            <Download size={16} /> Скачать SVG
          </button>
        </header>

        <div className="epl-canvas">
          <svg
            ref={board}
            viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
            style={{ width: `min(100%, calc(76vh * ${view.w / view.h}))` }}
            onPointerDown={() => setSelectedId(null)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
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
            {blank &&
              pieces.map((piece, i) => {
                const shape = blank.shapes[piece.rotation];
                const state = [
                  "epl-piece",
                  piece.id === selectedId ? "epl-piece--selected" : "",
                  isGood(piece) ? "" : "epl-piece--bad",
                ].join(" ");
                return (
                  <g
                    key={piece.id}
                    className={state}
                    transform={`translate(${piece.x} ${piece.y})`}
                    onPointerDown={(e) => startDrag(e, piece)}
                  >
                    <path className="epl-area" d={shape.area || `M0 0H${shape.w}V${shape.h}H0Z`} />
                    <g transform={shape.transform}>
                      {showCreases && creasePath && <path className="epl-crease" d={creasePath} />}
                      <path className="epl-cut" d={cutPath} />
                    </g>
                    <text
                      x={shape.w / 2}
                      y={shape.h / 2}
                      fontSize={Math.max(sheet.w, sheet.h) / 45}
                      textAnchor="middle"
                      dominantBaseline="central"
                    >
                      {i + 1}
                    </text>
                  </g>
                );
              })}
          </svg>
          {!blank && <p className="epl-empty">Откройте EPS, чтобы начать раскладку</p>}
        </div>
        <div className="epl-legend">
          <span className="epl-legend--cut">Рез</span>
          <span className="epl-legend--crease">Биговка</span>
          <span className="epl-legend--bad">Наложение, малый зазор или выход за лист</span>
        </div>
      </section>
    </div>
  );
}
