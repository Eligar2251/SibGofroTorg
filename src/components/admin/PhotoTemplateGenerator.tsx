// =========================================================
// FILE: src/components/admin/PhotoTemplateGenerator.tsx
// Конструктор шаблонных фото (Figma-подобный): выбор товаров,
// редактор карточки на canvas (фон, элементы, перетаскивание),
// плейсхолдеры {{size}} {{name}} … и генерация по одному фото
// на товар с сохранением в Cloudinary.
//
// Возможности как в Figma:
//  • перетаскивание, вращение, ресайз за углы, стрелки;
//  • мультивыбор (Shift+клик), выравнивание по краям/центру
//    (к холсту или выделению), группировка/разгруппировка (Ctrl+G);
//  • отмена/возврат правок (Ctrl+Z / Ctrl+Shift+Z, Ctrl+Y),
//    дублирование (Ctrl+D), Esc — снять выделение;
//  • отступы текста (padding) с фоном-подложкой — видно расстояние
//    от текста до края блока; кнопки «Подогнать блок» (подложка
//    ровно по тексту) и «В центр холста»;
//  • направляющие при перетаскивании с привязкой к краям/центру
//    холста и соседним элементам + подписи расстояний;
//  • автосейв дизайна копией в библиотеку при переходе на шаг
//    генерации (фото присваиваются товарам там же).
// =========================================================

"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import {
  formatDimensionValues,
  normalizeDimensionValues,
  type DimensionProfile,
} from "@/lib/dimension-profiles";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FilePlus2,
  FolderOpen,
  Group,
  GripVertical,
  ImagePlus,
  Loader2,
  Plus,
  RotateCcw,
  Redo2,
  Search,
  Sparkles,
  Square,
  Save,
  Trash2,
  Undo2,
  Type,
  Ungroup,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import { toSameOriginMediaUrl } from "@/lib/media";
import {
  buildPhotoPlaceholders,
  buildProductTokens,
  cloneTemplate,
  collectDimensionKeys,
  createDefaultTemplate,
  createElementId,
  hasProductDimensions,
  photoFontFamilies,
  substituteTokens,
  type PhotoArrowElement,
  type PhotoGroupElement,
  type PhotoImageElement,
  type PhotoProduct,
  type PhotoRectElement,
  type PhotoTemplate,
  type PhotoTemplateElement,
  type PhotoTextElement,
  type SavedPhotoTemplate,
} from "@/lib/photo-template";

/* ── Drag-based number input (Figma-like) ── */
function DragNumberInput({
  value,
  onChange,
  min = -200,
  max = 200,
  step = 1,
  label,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  label?: string;
}) {
  const dragRef = useRef<{ startX: number; startVal: number } | null>(null);

  function onMouseDown(e: React.MouseEvent) {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startVal: value };
    document.body.style.cursor = "col-resize";
  }

  function onMouseMove(e: React.MouseEvent) {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const newVal = Math.round(Math.max(min, Math.min(max, dragRef.current.startVal + dx * step)) / step) * step;
    onChange(newVal);
  }

  function onMouseUp() {
    dragRef.current = null;
    document.body.style.cursor = "";
  }

  return (
    <div className="ptg-field" style={{ minWidth: 0 }}>
      {label && <label>{label}</label>}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          height: 32,
          padding: "0 8px",
          background: "var(--adm-paper-warm)",
          border: "1px solid var(--adm-border)",
          borderRadius: 6,
          cursor: "col-resize",
          userSelect: "none",
          fontWeight: 600,
        }}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
      >
        <span style={{ color: "var(--adm-ink-muted)", fontSize: 11, letterSpacing: "0.06em" }}>
          ↔
        </span>
        <input
          type="number"
          value={value}
          onChange={(e) => onChange(Number(e.target.value) || 0)}
          min={min}
          max={max}
          style={{
            border: "none",
            background: "transparent",
            width: 48,
            font: "inherit",
            fontWeight: 700,
            color: "var(--adm-ink)",
            textAlign: "right",
            outline: "none",
          }}
        />
      </div>
    </div>
  );
}

/* ─────────────────────────  Canvas helpers  ───────────────────────── */

/* ── Кэш загруженных изображений ── */
const imageCache = new Map<string, HTMLImageElement>();

function loadImage(src: string): Promise<HTMLImageElement> {
  // CSP (src/proxy.ts) разрешает изображения только с собственного домена:
  // img-src 'self' data: blob:. Ссылка вида https://res.cloudinary.com/… не
  // загружается — браузер её блокирует, канвас остаётся пустым, и фото в
  // конструкторе «не появляется», хотя заливка в Cloudinary прошла успешно.
  // Поэтому внешний адрес переводим во внутренний /media/… (тот же модуль, что
  // использует сервер для карточек), а data:/blob: оставляем как есть.
  const url = toSameOriginMediaUrl(src) || src;
  return new Promise((resolve, reject) => {
    if (imageCache.has(url)) {
      const cached = imageCache.get(url)!;
      if (cached.complete && cached.naturalWidth > 0) {
        resolve(cached);
        return;
      }
      cached.onload = () => resolve(cached);
      cached.onerror = () => reject(loadImageError(url));
      return;
    }
    const img = new Image();
    // Тот же источник и в кэше: canvas не «загрязняется», toDataURL работает.
    img.crossOrigin = "anonymous";
    img.onload = () => {
      imageCache.set(url, img);
      resolve(img);
    };
    img.onerror = () => reject(loadImageError(url));
    img.src = url;
  });
}

function loadImageError(url: string): Error {
  if (/^https?:\/\//i.test(url)) {
    const host = url.replace(/^https?:\/\//, "").split("/")[0];
    return new Error(
      `Не удалось загрузить изображение: чужой хост ${host} блокирует политика безопасности сайта. ` +
        "Оставьте ссылку на Cloudinary (она сама пойдёт через /media) или загрузите файл."
    );
  }
  return new Error(
    "Не удалось загрузить изображение через /media: проверьте NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME на сервере и доступность Cloudinary."
  );
}

function applyFont(ctx: CanvasRenderingContext2D, el: PhotoTextElement) {
  ctx.font = `${el.italic ? "italic " : ""}${el.fontWeight} ${el.fontSize}px "${
    el.fontFamily
  }", sans-serif`;
}

function measure(ctx: CanvasRenderingContext2D, text: string, ls: number) {
  if (ls <= 0) return ctx.measureText(text).width;
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    w += ctx.measureText(text[i]).width;
    if (i > 0) w += ls;
  }
  return w;
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  ls: number
): string[] {
  const lines: string[] = [];
  const safe = Math.max(10, maxWidth);
  for (const para of text.split("\n")) {
    if (para === "") {
      lines.push("");
      continue;
    }
    const words = para.split(" ");
    let cur = "";
    for (const w of words) {
      const candidate = cur ? `${cur} ${w}` : w;
      if (cur && measure(ctx, candidate, ls) > safe) {
        lines.push(cur);
        cur = w;
      } else {
        cur = candidate;
      }
    }
    lines.push(cur);
  }
  return lines;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  const scale = Math.max(w / iw, h / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function drawContain(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  const scale = Math.min(w / iw, h / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

/* ── Геометрия: поворот, габариты, AABB ── */

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function rotatePoint(
  cx: number,
  cy: number,
  x: number,
  y: number,
  deg: number
): [number, number] {
  const rad = degToRad(deg);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = x - cx;
  const dy = y - cy;
  return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
}

function normDeg(deg: number): number {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return Math.round(d);
}

interface BoxGeom {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
}

type LeafBoxEl = PhotoTextElement | PhotoRectElement | PhotoImageElement;

/** Размер текстового блока (ширина + высота по переносам). */
function textSize(
  ctx: CanvasRenderingContext2D,
  el: PhotoTextElement,
  tokens: Record<string, string>
): { w: number; h: number } {
  applyFont(ctx, el);
  const lines = wrapText(
    ctx,
    substituteTokens(el.text, tokens),
    el.width,
    el.letterSpacing
  );
  const h = Math.max(el.fontSize, lines.length * el.fontSize * el.lineHeight);
  return { w: el.width, h };
}

/** Габариты «коробочного» элемента (с учётом подложки текста). */
function leafBoxGeom(
  ctx: CanvasRenderingContext2D,
  el: LeafBoxEl,
  tokens: Record<string, string>
): BoxGeom {
  if (el.type === "text") {
    const { w, h } = textSize(ctx, el, tokens);
    if (el.background) {
      const px = el.paddingX ?? 0;
      const py = el.paddingY ?? 0;
      return {
        x: el.x - px,
        y: el.y - py,
        w: w + 2 * px,
        h: h + 2 * py,
        rotation: el.rotation ?? 0,
      };
    }
    return { x: el.x, y: el.y, w, h, rotation: el.rotation ?? 0 };
  }
  return {
    x: el.x,
    y: el.y,
    w: el.width,
    h: el.height,
    rotation: el.rotation ?? 0,
  };
}

/** Мировые координаты четырёх углов повёрнутого бокса. */
function boxCorners(g: BoxGeom): [number, number][] {
  const cx = g.x + g.w / 2;
  const cy = g.y + g.h / 2;
  return [
    rotatePoint(cx, cy, g.x, g.y, g.rotation),
    rotatePoint(cx, cy, g.x + g.w, g.y, g.rotation),
    rotatePoint(cx, cy, g.x + g.w, g.y + g.h, g.rotation),
    rotatePoint(cx, cy, g.x, g.y + g.h, g.rotation),
  ];
}

/** Точка внутри (повёрнутого) прямоугольника. */
function pointInBox(px: number, py: number, g: BoxGeom): boolean {
  const cx = g.x + g.w / 2;
  const cy = g.y + g.h / 2;
  const rad = degToRad(g.rotation);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = px - cx;
  const dy = py - cy;
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  return Math.abs(lx) <= g.w / 2 + 3 && Math.abs(ly) <= g.h / 2 + 3;
}

/** Локальные габариты группы (обёртка всех детей в локальных координатах). */
function groupLocalBounds(
  ctx: CanvasRenderingContext2D,
  tokens: Record<string, string>,
  items: PhotoTemplateElement[]
): { x: number; y: number; w: number; h: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const it of items) {
    if (it.type === "group") {
      const b = groupLocalBounds(ctx, tokens, it.items);
      const g: BoxGeom = { x: it.x, y: it.y, w: b.w, h: b.h, rotation: it.rotation ?? 0 };
      for (const [cx, cy] of boxCorners(g)) {
        minX = Math.min(minX, cx);
        minY = Math.min(minY, cy);
        maxX = Math.max(maxX, cx);
        maxY = Math.max(maxY, cy);
      }
    } else if (it.type === "arrow") {
      minX = Math.min(minX, it.x, it.x2);
      minY = Math.min(minY, it.y, it.y2);
      maxX = Math.max(maxX, it.x, it.x2);
      maxY = Math.max(maxY, it.y, it.y2);
    } else {
      const g = leafBoxGeom(ctx, it, tokens);
      for (const [cx, cy] of boxCorners(g)) {
        minX = Math.min(minX, cx);
        minY = Math.min(minY, cy);
        maxX = Math.max(maxX, cx);
        maxY = Math.max(maxY, cy);
      }
    }
  }
  if (minX === Infinity) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Габариты любого элемента в его собственной (для группы — мировой) системе. */
function elementGeom(
  ctx: CanvasRenderingContext2D,
  el: PhotoTemplateElement,
  tokens: Record<string, string>
): BoxGeom {
  if (el.type === "group") {
    const b = groupLocalBounds(ctx, tokens, el.items);
    return { x: el.x, y: el.y, w: b.w, h: b.h, rotation: el.rotation ?? 0 };
  }
  if (el.type === "arrow") {
    return {
      x: Math.min(el.x, el.x2),
      y: Math.min(el.y, el.y2),
      w: Math.abs(el.x2 - el.x),
      h: Math.abs(el.y2 - el.y),
      rotation: 0,
    };
  }
  return leafBoxGeom(ctx, el, tokens);
}

interface AABB {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Выровненный по осям bounding box элемента (в мировых координатах). */
function elementAABB(
  ctx: CanvasRenderingContext2D,
  el: PhotoTemplateElement,
  tokens: Record<string, string>
): AABB {
  const g = elementGeom(ctx, el, tokens);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [cx, cy] of boxCorners(g)) {
    minX = Math.min(minX, cx);
    minY = Math.min(minY, cy);
    maxX = Math.max(maxX, cx);
    maxY = Math.max(maxY, cy);
  }
  return { minX, minY, maxX, maxY };
}

function selectionAABB(
  ctx: CanvasRenderingContext2D,
  els: PhotoTemplateElement[],
  tokens: Record<string, string>
): AABB {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of els) {
    const b = elementAABB(ctx, el, tokens);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  if (minX === Infinity) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return { minX, minY, maxX, maxY };
}

/** Расстояние от точки до отрезка (хит-тест стрелки). */
function segmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Сдвиг элемента (стрелка — оба конца, группа — только позиция). */
function translateElement(
  el: PhotoTemplateElement,
  dx: number,
  dy: number
): PhotoTemplateElement {
  if (el.type === "arrow") {
    return { ...el, x: el.x + dx, y: el.y + dy, x2: el.x2 + dx, y2: el.y2 + dy };
  }
  return { ...el, x: el.x + dx, y: el.y + dy } as PhotoTemplateElement;
}

/* ── Отрисовка ── */

function drawText(
  ctx: CanvasRenderingContext2D,
  el: PhotoTextElement,
  tokens: Record<string, string>
) {
  const text = substituteTokens(el.text, tokens);
  applyFont(ctx, el);
  const lines = wrapText(ctx, text, el.width, el.letterSpacing);
  const lh = el.fontSize * el.lineHeight;
  const textH = Math.max(el.fontSize, lines.length * lh);
  const px = el.paddingX ?? 0;
  const py = el.paddingY ?? 0;
  const hasBg = !!el.background;
  const blockX = el.x - px;
  const blockY = el.y - py;
  const blockW = el.width + 2 * px;
  const blockH = textH + 2 * py;

  const cx = el.x + el.width / 2;
  const cy = el.y + textH / 2;

  ctx.save();
  if (el.shadow) {
    ctx.shadowColor = el.shadow.color;
    ctx.shadowBlur = el.shadow.blur;
    ctx.shadowOffsetX = el.shadow.x;
    ctx.shadowOffsetY = el.shadow.y;
  }
  if (el.rotation) {
    ctx.translate(cx, cy);
    ctx.rotate(degToRad(el.rotation));
    ctx.translate(-cx, -cy);
  }

  if (hasBg && el.background) {
    ctx.fillStyle = el.background.color;
    if (el.background.radius > 0) {
      roundRectPath(ctx, blockX, blockY, blockW, blockH, el.background.radius);
      ctx.fill();
    } else {
      ctx.fillRect(blockX, blockY, blockW, blockH);
    }
  }

  ctx.textAlign = el.align;
  ctx.textBaseline = "top";
  ctx.fillStyle = el.color;
  lines.forEach((line, i) => {
    const y = el.y + i * lh;
    if (el.letterSpacing > 0) {
      const total = measure(ctx, line, el.letterSpacing);
      let lineX =
        el.align === "left"
          ? el.x
          : el.align === "center"
            ? el.x + (el.width - total) / 2
            : el.x + el.width - total;
      // Символы рисуем по одному с выключкой влево: с общим textAlign
      // «center/right» каждый символ смещался бы вдоль строки — текст
      // «уезжал» внутри своего блока (подложки).
      ctx.textAlign = "left";
      for (const ch of line) {
        ctx.fillText(ch, lineX, y);
        lineX += ctx.measureText(ch).width + el.letterSpacing;
      }
      ctx.textAlign = el.align;
    } else {
      const ax =
        el.align === "left"
          ? el.x
          : el.align === "center"
            ? el.x + el.width / 2
            : el.x + el.width;
      ctx.fillText(line, ax, y);
    }
  });
  ctx.restore();
}

function drawRectEl(ctx: CanvasRenderingContext2D, el: PhotoRectElement) {
  ctx.save();
  if (el.rotation) {
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    ctx.translate(cx, cy);
    ctx.rotate(degToRad(el.rotation));
    ctx.translate(-cx, -cy);
  }
  ctx.fillStyle = el.color;
  if (el.radius > 0) {
    roundRectPath(ctx, el.x, el.y, el.width, el.height, el.radius);
    ctx.fill();
  } else {
    ctx.fillRect(el.x, el.y, el.width, el.height);
  }
  ctx.restore();
}

async function drawImageEl(
  ctx: CanvasRenderingContext2D,
  el: PhotoImageElement
) {
  if (!el.src) return;
  const img = await loadImage(el.src);
  ctx.save();
  if (el.rotation) {
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    ctx.translate(cx, cy);
    ctx.rotate(degToRad(el.rotation));
    ctx.translate(-cx, -cy);
  }
  if (el.radius > 0) {
    roundRectPath(ctx, el.x, el.y, el.width, el.height, el.radius);
    ctx.clip();
  }
  if (el.fit === "cover") drawCover(ctx, img, el.x, el.y, el.width, el.height);
  else drawContain(ctx, img, el.x, el.y, el.width, el.height);
  ctx.restore();
}

function drawArrowEl(ctx: CanvasRenderingContext2D, el: PhotoArrowElement) {
  ctx.save();
  ctx.strokeStyle = el.color;
  ctx.lineWidth = Math.max(1, el.width);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(el.x, el.y);
  ctx.lineTo(el.x2, el.y2);
  ctx.stroke();

  const ang = Math.atan2(el.y2 - el.y, el.x2 - el.x);
  const hs = Math.max(6, el.headSize);
  ctx.beginPath();
  ctx.moveTo(el.x2, el.y2);
  ctx.lineTo(
    el.x2 - hs * Math.cos(ang - Math.PI / 6),
    el.y2 - hs * Math.sin(ang - Math.PI / 6)
  );
  ctx.moveTo(el.x2, el.y2);
  ctx.lineTo(
    el.x2 - hs * Math.cos(ang + Math.PI / 6),
    el.y2 - hs * Math.sin(ang + Math.PI / 6)
  );
  ctx.stroke();
  ctx.restore();
}

async function drawGroup(
  ctx: CanvasRenderingContext2D,
  el: PhotoGroupElement,
  tokens: Record<string, string>
) {
  const b = groupLocalBounds(ctx, tokens, el.items);
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  ctx.save();
  ctx.translate(el.x - b.x, el.y - b.y);
  ctx.translate(cx, cy);
  ctx.rotate(degToRad(el.rotation ?? 0));
  ctx.translate(-cx, -cy);
  for (const it of el.items) {
    await drawElement(ctx, it, tokens);
  }
  ctx.restore();
}

async function drawElement(
  ctx: CanvasRenderingContext2D,
  el: PhotoTemplateElement,
  tokens: Record<string, string>
) {
  if (el.type === "rect") drawRectEl(ctx, el);
  else if (el.type === "text") drawText(ctx, el, tokens);
  else if (el.type === "arrow") drawArrowEl(ctx, el);
  else if (el.type === "group") await drawGroup(ctx, el, tokens);
  else if (el.type === "image") {
    try {
      await drawImageEl(ctx, el);
    } catch {
      /* битая картинка — просто пропускаем */
    }
  }
}

async function renderTemplate(
  canvas: HTMLCanvasElement,
  template: PhotoTemplate,
  tokens: Record<string, string>
) {
  canvas.width = template.width;
  canvas.height = template.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  if (template.background.type === "color") {
    ctx.fillStyle = template.background.color;
    ctx.fillRect(0, 0, template.width, template.height);
  } else if (template.background.src) {
    try {
      const img = await loadImage(template.background.src);
      if (template.background.fit === "cover")
        drawCover(ctx, img, 0, 0, template.width, template.height);
      else drawContain(ctx, img, 0, 0, template.width, template.height);
    } catch {
      ctx.fillStyle = "#f4f1ea";
      ctx.fillRect(0, 0, template.width, template.height);
    }
  }

  for (const el of template.elements) {
    await drawElement(ctx, el, tokens);
  }
}

/* ── Выделение и направляющие ── */

interface Guide {
  v: { x: number; label: string }[];
  h: { y: number; label: string }[];
}

function drawGuides(canvas: HTMLCanvasElement, guides: Guide) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.save();
  ctx.strokeStyle = "#ff3b6b";
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 4]);
  ctx.fillStyle = "#ff3b6b";
  ctx.font = "11px Inter, sans-serif";
  ctx.textBaseline = "top";
  for (const g of guides.v) {
    ctx.beginPath();
    ctx.moveTo(g.x, 0);
    ctx.lineTo(g.x, canvas.height);
    ctx.stroke();
    if (g.label) ctx.fillText(g.label, g.x + 4, 4);
  }
  for (const g of guides.h) {
    ctx.beginPath();
    ctx.moveTo(0, g.y);
    ctx.lineTo(canvas.width, g.y);
    ctx.stroke();
    if (g.label) ctx.fillText(g.label, 4, g.y + 4);
  }
  ctx.restore();
}

function drawSelection(
  canvas: HTMLCanvasElement,
  template: PhotoTemplate,
  selectedIds: string[],
  tokens: Record<string, string>,
  guides: Guide
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const els = template.elements.filter((e) => selectedIds.includes(e.id));
  const handle = Math.max(9, template.width / 60);

  ctx.save();
  ctx.strokeStyle = "#2563eb";
  ctx.fillStyle = "#ffffff";
  ctx.lineWidth = Math.max(1.5, template.width / 500);

  for (const el of els) {
    if (el.type === "arrow") {
      const g = elementGeom(ctx, el, tokens);
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(g.x - 8, g.y - 8, g.w + 16, g.h + 16);
      ctx.setLineDash([]);
      if (els.length === 1) {
        for (const [hx, hy] of [
          [el.x, el.y],
          [el.x2, el.y2],
        ] as [number, number][]) {
          ctx.fillRect(hx - handle / 2, hy - handle / 2, handle, handle);
          ctx.strokeRect(hx - handle / 2, hy - handle / 2, handle, handle);
        }
      }
      continue;
    }

    const g = elementGeom(ctx, el, tokens);
    const corners = boxCorners(g);

    ctx.beginPath();
    corners.forEach((c, i) => {
      if (i === 0) ctx.moveTo(c[0], c[1]);
      else ctx.lineTo(c[0], c[1]);
    });
    ctx.closePath();
    ctx.stroke();

    if (els.length === 1) {
      // Угловые ручки ресайза (кроме групп)
      if (el.type !== "group") {
        for (const [hx, hy] of corners) {
          ctx.fillRect(hx - handle / 2, hy - handle / 2, handle, handle);
          ctx.strokeRect(hx - handle / 2, hy - handle / 2, handle, handle);
        }
      }

      // Ручка вращения — над верхней гранью
      const cx = g.x + g.w / 2;
      const cy = g.y + g.h / 2;
      const topCenter = rotatePoint(cx, cy, cx, g.y, g.rotation);
      const rotHandle = rotatePoint(cx, cy, cx, g.y - 34, g.rotation);
      ctx.beginPath();
      ctx.moveTo(topCenter[0], topCenter[1]);
      ctx.lineTo(rotHandle[0], rotHandle[1]);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(rotHandle[0], rotHandle[1], handle * 0.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();

  drawGuides(canvas, guides);
}

/* ─────────────────────────  Factories  ───────────────────────── */

function makeText(partial: Partial<PhotoTextElement> = {}): PhotoTextElement {
  return {
    id: createElementId(),
    type: "text",
    x: 60,
    y: 60,
    text: "Текст",
    fontSize: 48,
    fontFamily: "Oswald",
    color: "#1e4d38",
    fontWeight: 700,
    italic: false,
    align: "left",
    width: 500,
    lineHeight: 1.1,
    letterSpacing: 0,
    background: null,
    paddingX: 24,
    paddingY: 16,
    ...partial,
  };
}

function makeRect(partial: Partial<PhotoRectElement> = {}): PhotoRectElement {
  return {
    id: createElementId(),
    type: "rect",
    x: 100,
    y: 100,
    width: 300,
    height: 180,
    color: "#2d6a4f",
    radius: 12,
    ...partial,
  };
}

function makeImage(partial: Partial<PhotoImageElement> = {}): PhotoImageElement {
  return {
    id: createElementId(),
    type: "image",
    x: 100,
    y: 100,
    width: 300,
    height: 300,
    src: "",
    fit: "cover",
    radius: 0,
    ...partial,
  };
}

function makeArrow(partial: Partial<PhotoArrowElement> = {}): PhotoArrowElement {
  return {
    id: createElementId(),
    type: "arrow",
    x: 160,
    y: 180,
    x2: 460,
    y2: 180,
    color: "#dc2626",
    width: 6,
    headSize: 18,
    ...partial,
  };
}

/** Глубокое клонирование элемента с новыми id (для групп — рекурсивно). */
function cloneElementDeep(el: PhotoTemplateElement): PhotoTemplateElement {
  if (el.type === "group") {
    return {
      ...el,
      id: createElementId(),
      items: el.items.map(cloneElementDeep),
    };
  }
  return { ...el, id: createElementId() };
}

/** Перевод элемента в локальные координаты группы (вычитание ox, oy). */
function localizeElement(
  el: PhotoTemplateElement,
  ox: number,
  oy: number
): PhotoTemplateElement {
  if (el.type === "arrow") {
    return { ...el, x: el.x - ox, y: el.y - oy, x2: el.x2 - ox, y2: el.y2 - oy };
  }
  return { ...el, x: el.x - ox, y: el.y - oy } as PhotoTemplateElement;
}

/* ─────────────────────────  Component  ───────────────────────── */

const SAMPLE_PRODUCT: PhotoProduct = {
  id: "sample",
  name: "Гофрокороб Т-23",
  sku: "Т-23",
  price: 35,
  categoryId: null,
  dimensionLength: 600,
  dimensionWidth: 400,
  dimensionHeight: 400,
  dimensionUnit: "мм",
  material: "3-слойный",
  volume: 96,
  barcode: "2000000000007",
  imageUrl: null,
};

function formatDims(p: PhotoProduct): string {
  const byProfile = formatDimensionValues(normalizeDimensionValues(p.dimensionValues));
  if (byProfile) return byProfile;
  const dims = [p.dimensionLength, p.dimensionWidth, p.dimensionHeight]
    .filter((v): v is number => v != null && v > 0)
    .map((v) => String(Math.round(v * 1000) / 1000));
  return dims.length ? `${dims.join("×")} ${p.dimensionUnit || "мм"}` : "—";
}

interface ResultItem {
  productId: string;
  name: string;
  url: string | null;
  ok: boolean;
  error?: string;
}

/** Привязка к краям/центру холста и соседним элементам. */
const SNAP_TOLERANCE = 6;

function computeSnap(
  ctx: CanvasRenderingContext2D,
  aabb: AABB,
  others: PhotoTemplateElement[],
  tokens: Record<string, string>,
  W: number,
  H: number
): { dx: number; dy: number; v: Guide["v"][number] | null; h: Guide["h"][number] | null } {
  const vCands: { x: number; label: string }[] = [
    { x: 0, label: "0" },
    { x: Math.round(W / 2), label: "центр" },
    { x: Math.round(W), label: String(Math.round(W)) },
  ];
  const hCands: { y: number; label: string }[] = [
    { y: 0, label: "0" },
    { y: Math.round(H / 2), label: "центр" },
    { y: Math.round(H), label: String(Math.round(H)) },
  ];
  for (const o of others) {
    const b = elementAABB(ctx, o, tokens);
    vCands.push(
      { x: Math.round(b.minX), label: "" },
      { x: Math.round(b.maxX), label: "" },
      { x: Math.round((b.minX + b.maxX) / 2), label: "" }
    );
    hCands.push(
      { y: Math.round(b.minY), label: "" },
      { y: Math.round(b.maxY), label: "" },
      { y: Math.round((b.minY + b.maxY) / 2), label: "" }
    );
  }

  const srcV = [aabb.minX, (aabb.minX + aabb.maxX) / 2, aabb.maxX];
  const srcH = [aabb.minY, (aabb.minY + aabb.maxY) / 2, aabb.maxY];

  let bestVD = SNAP_TOLERANCE + 1;
  let bestHD = SNAP_TOLERANCE + 1;
  let bestV: { x: number; label: string } | null = null;
  let bestH: { y: number; label: string } | null = null;

  for (const s of srcV) {
    for (const c of vCands) {
      const d = c.x - s;
      if (Math.abs(d) <= SNAP_TOLERANCE && Math.abs(d) < Math.abs(bestVD)) {
        bestVD = d;
        bestV = c;
      }
    }
  }
  for (const s of srcH) {
    for (const c of hCands) {
      const d = c.y - s;
      if (Math.abs(d) <= SNAP_TOLERANCE && Math.abs(d) < Math.abs(bestHD)) {
        bestHD = d;
        bestH = c;
      }
    }
  }

  return {
    dx: bestVD <= SNAP_TOLERANCE ? bestVD : 0,
    dy: bestHD <= SNAP_TOLERANCE ? bestHD : 0,
    v: bestV,
    h: bestH,
  };
}

export function PhotoTemplateGenerator({
  products,
  categories,
  dimensionProfiles = [],
  adminPath,
}: {
  products: PhotoProduct[];
  categories: { id: string; name: string }[];
  dimensionProfiles?: DimensionProfile[];
  adminPath: string;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [catFilter, setCatFilter] = useState("all");

  const [template, setTemplate] = useState<PhotoTemplate>(() =>
    createDefaultTemplate()
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [previewProductId, setPreviewProductId] = useState<string | null>(null);
  const [guides, setGuides] = useState<Guide>({ v: [], h: [] });

  // ── Библиотека шаблонов: применить / сохранить / копировать ──
  const [savedTemplates, setSavedTemplates] = useState<SavedPhotoTemplate[]>([]);
  const [currentTemplateId, setCurrentTemplateId] = useState<string | null>(null);
  const [templateName, setTemplateName] = useState("Мой шаблон");
  const [templatesBusy, setTemplatesBusy] = useState(false);
  // Автосейв дизайна в новое сохранение при переходе на шаг генерации.
  const autoSavedForRef = useRef<string | null>(null);
  const [autoSaveNote, setAutoSaveNote] = useState<string | null>(null);

  const [generating, setGenerating] = useState(false);
  // По умолчанию заменяем фото товара: сгенерированная карточка —
  // это и есть главное фото, вторым экземпляром оно не нужно.
  const [replaceImages, setReplaceImages] = useState(true);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<ResultItem[]>([]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<
    | {
        mode: "move";
        ids: string[];
        origEls: PhotoTemplateElement[];
        startX: number;
        startY: number;
      }
    | {
        mode: "resize" | "rotate" | "arrow-end";
        elementId: string;
        origEl: PhotoTemplateElement;
        startX: number;
        startY: number;
        cx: number;
        cy: number;
        startAngle: number;
        which: "start" | "end";
      }
    | null
  >(null);
  const [dragLayerIndex, setDragLayerIndex] = useState<number | null>(null);
  const [overLayerIndex, setOverLayerIndex] = useState<number | null>(null);

  // ── История правок: Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y), как в Figma ──
  const historyRef = useRef<{ past: PhotoTemplate[]; future: PhotoTemplate[] }>({
    past: [],
    future: [],
  });
  const lastPushRef = useRef<{ key: string; at: number } | null>(null);
  // Шаблон на момент начала перетаскивания — фиксируем в историю на
  // pointerup, чтобы одно движение мыши не растащило историю на шаги.
  const dragStartTemplateRef = useRef<PhotoTemplate | null>(null);
  // Тик — чтобы кнопки Undo/Redo пересчитывали disabled-состояние.
  const [historyTick, setHistoryTick] = useState(0);

  /** Снимок текущего шаблона в историю (до правки). coalesceKey склеивает
   *  поток однотипных правок (например, ввод текста) в один шаг отмены. */
  function pushHistory(coalesceKey?: string) {
    const now = Date.now();
    if (
      coalesceKey &&
      lastPushRef.current?.key === coalesceKey &&
      now - lastPushRef.current.at < 800
    ) {
      lastPushRef.current = { key: coalesceKey, at: now };
      return;
    }
    lastPushRef.current = { key: coalesceKey || "", at: now };
    const snap = JSON.stringify(template);
    const h = historyRef.current;
    if (h.past.length && JSON.stringify(h.past[h.past.length - 1]) === snap) return;
    h.past.push(template);
    if (h.past.length > 80) h.past.shift();
    h.future = [];
    setHistoryTick((v) => v + 1);
  }

  function undo() {
    const h = historyRef.current;
    const cur = JSON.stringify(template);
    // «Пустые» шаги (снимок совпал с текущим состоянием) пропускаем.
    while (h.past.length && JSON.stringify(h.past[h.past.length - 1]) === cur) {
      h.past.pop();
    }
    if (!h.past.length) {
      setHistoryTick((v) => v + 1);
      return;
    }
    const prev = h.past.pop()!;
    h.future.push(template);
    lastPushRef.current = null;
    setTemplate(prev);
    setSelectedIds((ids) =>
      ids.filter((id) => prev.elements.some((el) => el.id === id))
    );
    setHistoryTick((v) => v + 1);
  }

  function redo() {
    const h = historyRef.current;
    const cur = JSON.stringify(template);
    while (h.future.length && JSON.stringify(h.future[h.future.length - 1]) === cur) {
      h.future.pop();
    }
    if (!h.future.length) {
      setHistoryTick((v) => v + 1);
      return;
    }
    const next = h.future.pop()!;
    h.past.push(template);
    lastPushRef.current = null;
    setTemplate(next);
    setSelectedIds((ids) =>
      ids.filter((id) => next.elements.some((el) => el.id === id))
    );
    setHistoryTick((v) => v + 1);
  }

  const productById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products]
  );

  const categoryName = useMemo(() => {
    const m = new Map(categories.map((c) => [c.id, c.name]));
    return (id: string | null) => (id ? m.get(id) || "—" : "—");
  }, [categories]);

  const filteredProducts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return products.filter((p) => {
      if (catFilter !== "all" && p.categoryId !== catFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.sku || "").toLowerCase().includes(q)
      );
    });
  }, [products, query, catFilter]);

  const placeholders = useMemo(
    () => buildPhotoPlaceholders(dimensionProfiles),
    [dimensionProfiles]
  );

  const knownDimKeys = useMemo(
    () => collectDimensionKeys(dimensionProfiles, products),
    [dimensionProfiles, products]
  );

  const previewProduct = useMemo(() => {
    if (previewProductId && productById.has(previewProductId)) {
      return productById.get(previewProductId)!;
    }
    const firstWithDims = products.find(
      (p) => selected.has(p.id) && hasProductDimensions(p)
    );
    if (firstWithDims) return firstWithDims;
    const anySelected = products.find((p) => selected.has(p.id));
    if (anySelected) return anySelected;
    return SAMPLE_PRODUCT;
  }, [previewProductId, productById, products, selected]);

  const tokens = useMemo(
    () => buildProductTokens(previewProduct, knownDimKeys),
    [previewProduct, knownDimKeys]
  );

  const renderTokenRef = useRef(0);

  /* ── Отрисовка превью ── */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const token = ++renderTokenRef.current;
    (async () => {
      try {
        const tempCanvas = document.createElement("canvas");
        await renderTemplate(tempCanvas, template, tokens);
        if (token !== renderTokenRef.current) return;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          canvas.width = tempCanvas.width;
          canvas.height = tempCanvas.height;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(tempCanvas, 0, 0);
        }
        if (token === renderTokenRef.current) {
          drawSelection(canvas, template, selectedIds, tokens, guides);
        }
      } catch (err) {
        console.error(err);
      }
    })();
    return () => {
      // Отмена происходит через token — старые рендеры не пишут в основной canvas
    };
  }, [template, tokens, selectedIds, guides]);

  /* ── Выбор элементов на холсте ── */
  const clientToCanvas = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height,
    };
  }, []);

  const hitTest = useCallback(
    (px: number, py: number): PhotoTemplateElement | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      for (let i = template.elements.length - 1; i >= 0; i--) {
        const el = template.elements[i];
        if (el.type === "arrow") {
          if (
            segmentDistance(px, py, el.x, el.y, el.x2, el.y2) <=
            Math.max(el.width / 2 + 8, 12)
          ) {
            return el;
          }
          continue;
        }
        const g = elementGeom(ctx, el, tokens);
        if (pointInBox(px, py, g)) return el;
      }
      return null;
    },
    [template, tokens]
  );

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { x, y } = clientToCanvas(e.clientX, e.clientY);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const handle = Math.max(9, template.width / 60);
    // Запоминаем шаблон до манипуляции — в историю Undo попадёт одним шагом.
    dragStartTemplateRef.current = template;

    // Ручки у единственного выбранного элемента
    if (selectedIds.length === 1) {
      const sel = template.elements.find((el) => el.id === selectedIds[0]);
      if (sel) {
        if (sel.type === "arrow") {
          const ends: ["start" | "end", number, number][] = [
            ["start", sel.x, sel.y],
            ["end", sel.x2, sel.y2],
          ];
          for (const [which, hx, hy] of ends) {
            if (Math.abs(x - hx) <= handle && Math.abs(y - hy) <= handle) {
              dragRef.current = {
                mode: "arrow-end",
                elementId: sel.id,
                origEl: { ...sel },
                startX: x,
                startY: y,
                cx: 0,
                cy: 0,
                startAngle: 0,
                which,
              };
              (e.target as HTMLElement).setPointerCapture(e.pointerId);
              return;
            }
          }
        } else {
          const g = elementGeom(ctx, sel, tokens);
          const cx = g.x + g.w / 2;
          const cy = g.y + g.h / 2;

          // Ручка вращения
          const [rhx, rhy] = rotatePoint(cx, cy, cx, g.y - 34, g.rotation);
          if (Math.hypot(x - rhx, y - rhy) <= handle * 1.2) {
            dragRef.current = {
              mode: "rotate",
              elementId: sel.id,
              origEl: { ...sel },
              startX: x,
              startY: y,
              cx,
              cy,
              startAngle: (Math.atan2(y - cy, x - cx) * 180) / Math.PI,
              which: "start",
            };
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
            return;
          }

          // Угловые ручки ресайза (группы не ресайзятся)
          if (sel.type !== "group") {
            for (const [hx, hy] of boxCorners(g)) {
              if (Math.abs(x - hx) <= handle && Math.abs(y - hy) <= handle) {
                dragRef.current = {
                  mode: "resize",
                  elementId: sel.id,
                  origEl: { ...sel },
                  startX: x,
                  startY: y,
                  cx,
                  cy,
                  startAngle: 0,
                  which: "start",
                };
                (e.target as HTMLElement).setPointerCapture(e.pointerId);
                return;
              }
            }
          }
        }
      }
    }

    const hit = hitTest(x, y);
    if (hit) {
      if (e.shiftKey) {
        setSelectedIds((prev) =>
          prev.includes(hit.id)
            ? prev.filter((id) => id !== hit.id)
            : [...prev, hit.id]
        );
        return;
      }
      const alreadySelected = selectedIds.includes(hit.id);
      if (!alreadySelected) setSelectedIds([hit.id]);
      const moveIds = alreadySelected ? selectedIds : [hit.id];
      const origEls = moveIds
        .map((id) => template.elements.find((el) => el.id === id))
        .filter((el): el is PhotoTemplateElement => Boolean(el));
      dragRef.current = {
        mode: "move",
        ids: moveIds,
        origEls,
        startX: x,
        startY: y,
      };
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    } else {
      if (!e.shiftKey) setSelectedIds([]);
      setGuides({ v: [], h: [] });
    }
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const { x, y } = clientToCanvas(e.clientX, e.clientY);
    const dx = x - drag.startX;
    const dy = y - drag.startY;

    if (drag.mode === "move") {
      const ctx = canvasRef.current?.getContext("2d") || null;
      let adjX = dx;
      let adjY = dy;
      let nextGuides: Guide = { v: [], h: [] };
      if (ctx) {
        const base = selectionAABB(ctx, drag.origEls, tokens);
        const proposed: AABB = {
          minX: base.minX + dx,
          minY: base.minY + dy,
          maxX: base.maxX + dx,
          maxY: base.maxY + dy,
        };
        const others = template.elements.filter(
          (el) => !drag.ids.includes(el.id)
        );
        const snap = computeSnap(
          ctx,
          proposed,
          others,
          tokens,
          template.width,
          template.height
        );
        adjX = dx + snap.dx;
        adjY = dy + snap.dy;
        nextGuides = {
          v: snap.v ? [snap.v] : [],
          h: snap.h ? [snap.h] : [],
        };
      }
      setGuides(nextGuides);
      setTemplate((t) => ({
        ...t,
        elements: t.elements.map((el) => {
          const idx = drag.ids.indexOf(el.id);
          if (idx < 0) return el;
          return translateElement(drag.origEls[idx], adjX, adjY);
        }),
      }));
      return;
    }

    setGuides({ v: [], h: [] });
    setTemplate((t) => ({
      ...t,
      elements: t.elements.map((el) => {
        if (el.id !== drag.elementId) return el;
        if (drag.mode === "arrow-end") {
          const orig = drag.origEl as PhotoArrowElement;
          if (drag.which === "end") {
            return { ...orig, x2: x, y2: y };
          }
          return { ...orig, x, y };
        }
        if (drag.mode === "rotate") {
          const angle = (Math.atan2(y - drag.cy, x - drag.cx) * 180) / Math.PI;
          const base = drag.origEl as
            | PhotoTextElement
            | PhotoRectElement
            | PhotoImageElement
            | PhotoGroupElement;
          const rotation = normDeg(
            (base.rotation ?? 0) + (angle - drag.startAngle)
          );
          return { ...base, rotation } as PhotoTemplateElement;
        }
        // resize: симметрично вокруг центра (в локальных осях элемента)
        const orig = drag.origEl as
          | PhotoTextElement
          | PhotoRectElement
          | PhotoImageElement;
        const rot = orig.rotation ?? 0;
        const rad = degToRad(rot);
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const ddx = x - drag.cx;
        const ddy = y - drag.cy;
        const lx = ddx * cos + ddy * sin;
        const ly = -ddx * sin + ddy * cos;
        if (orig.type === "text") {
          const w = Math.max(20, Math.round(2 * Math.abs(lx)));
          return { ...orig, width: w, x: drag.cx - w / 2 } as PhotoTemplateElement;
        }
        const w = Math.max(10, Math.round(2 * Math.abs(lx)));
        const h = Math.max(10, Math.round(2 * Math.abs(ly)));
        return {
          ...orig,
          width: w,
          height: h,
          x: drag.cx - w / 2,
          y: drag.cy - h / 2,
        } as PhotoTemplateElement;
      }),
    }));
  }

  function onPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (dragRef.current) {
      dragRef.current = null;
      // Одно перетаскивание — один шаг истории (снимок на момент старта).
      const start = dragStartTemplateRef.current;
      dragStartTemplateRef.current = null;
      if (start && JSON.stringify(start) !== JSON.stringify(template)) {
        const h = historyRef.current;
        const snap = JSON.stringify(start);
        if (!h.past.length || JSON.stringify(h.past[h.past.length - 1]) !== snap) {
          h.past.push(start);
          if (h.past.length > 80) h.past.shift();
          h.future = [];
          setHistoryTick((v) => v + 1);
        }
      }
      setGuides({ v: [], h: [] });
      try {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
  }

  /* ── Клавиатура (глобально на шаге дизайна): стрелки, Delete, Esc,
        Ctrl+Z / Ctrl+Shift+Z, Ctrl+Y, Ctrl+D, Ctrl+G — как в Figma ── */
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (step !== 2) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable
      ) {
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && (k === "z" || k === "я")) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && (k === "y" || k === "н")) {
        e.preventDefault();
        redo();
        return;
      }
      if (mod && (k === "d" || k === "в")) {
        e.preventDefault();
        selectedIds.forEach((id) => {
          if (template.elements.some((el) => el.id === id)) duplicateElement(id);
        });
        return;
      }
      if (mod && (k === "g" || k === "п")) {
        e.preventDefault();
        if (e.shiftKey) ungroupSelected();
        else groupSelected();
        return;
      }
      if (e.key === "Escape") {
        setSelectedIds([]);
        setGuides({ v: [], h: [] });
        return;
      }
      if (!selectedIds.length) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        removeSelected();
        return;
      }
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
        e.preventDefault();
        pushHistory("nudge");
        const stepPx = e.shiftKey ? 10 : 1;
        const dx =
          e.key === "ArrowLeft" ? -stepPx : e.key === "ArrowRight" ? stepPx : 0;
        const dy =
          e.key === "ArrowUp" ? -stepPx : e.key === "ArrowDown" ? stepPx : 0;
        setTemplate((t) => ({
          ...t,
          elements: t.elements.map((el) =>
            selectedIds.includes(el.id) ? translateElement(el, dx, dy) : el
          ),
        }));
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  /* ── Операции с элементами ── */
  function updateElement(id: string, patch: Record<string, unknown>) {
    // Одинаковые поля правим серией (ввод текста) — склеиваем в один шаг Undo.
    pushHistory(`${id}:${Object.keys(patch).sort().join(",")}`);
    setTemplate((t) => ({
      ...t,
      elements: t.elements.map((el) =>
        el.id === id ? ({ ...el, ...patch } as PhotoTemplateElement) : el
      ),
    }));
  }

  function removeSelected() {
    pushHistory();
    setTemplate((t) => ({
      ...t,
      elements: t.elements.filter((el) => !selectedIds.includes(el.id)),
    }));
    setSelectedIds([]);
  }

  function duplicateElement(id: string) {
    pushHistory("dup");
    setTemplate((t) => {
      const idx = t.elements.findIndex((el) => el.id === id);
      if (idx < 0) return t;
      const src = t.elements[idx];
      const copy = cloneElementDeep(src);
      if (copy.type === "arrow") {
        copy.x += 24;
        copy.y += 24;
        copy.x2 += 24;
        copy.y2 += 24;
      } else {
        copy.x += 24;
        copy.y += 24;
      }
      const next = [...t.elements];
      next.splice(idx + 1, 0, copy);
      setSelectedIds([copy.id]);
      return { ...t, elements: next };
    });
  }

  function moveElement(id: string, dir: -1 | 1) {
    pushHistory("reorder");
    setTemplate((t) => {
      const idx = t.elements.findIndex((el) => el.id === id);
      if (idx < 0) return t;
      const target = idx + dir;
      if (target < 0 || target >= t.elements.length) return t;
      const next = [...t.elements];
      const [el] = next.splice(idx, 1);
      next.splice(target, 0, el);
      return { ...t, elements: next };
    });
  }

  function addElement(el: PhotoTemplateElement) {
    pushHistory();
    setTemplate((t) => ({ ...t, elements: [...t.elements, el] }));
    setSelectedIds([el.id]);
  }

  /* ── Выравнивание ── */
  type AlignMode =
    | "left"
    | "centerH"
    | "right"
    | "top"
    | "middle"
    | "bottom";

  function alignSelected(mode: AlignMode) {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx || selectedIds.length === 0) return;
    pushHistory("align");
    const els = template.elements.filter((el) => selectedIds.includes(el.id));
    const single = els.length === 1;

    let target: { minX: number; maxX: number; minY: number; maxY: number; cx: number; cy: number };
    if (single) {
      target = {
        minX: 0,
        maxX: template.width,
        minY: 0,
        maxY: template.height,
        cx: template.width / 2,
        cy: template.height / 2,
      };
    } else {
      const b = selectionAABB(ctx, els, tokens);
      target = {
        minX: b.minX,
        maxX: b.maxX,
        minY: b.minY,
        maxY: b.maxY,
        cx: (b.minX + b.maxX) / 2,
        cy: (b.minY + b.maxY) / 2,
      };
    }

    setTemplate((t) => ({
      ...t,
      elements: t.elements.map((el) => {
        if (!selectedIds.includes(el.id)) return el;
        const b = elementAABB(ctx, el, tokens);
        let dx = 0;
        let dy = 0;
        if (mode === "left") dx = target.minX - b.minX;
        else if (mode === "centerH") dx = target.cx - (b.minX + b.maxX) / 2;
        else if (mode === "right") dx = target.maxX - b.maxX;
        else if (mode === "top") dy = target.minY - b.minY;
        else if (mode === "middle") dy = target.cy - (b.minY + b.maxY) / 2;
        else if (mode === "bottom") dy = target.maxY - b.maxY;
        return translateElement(el, Math.round(dx), Math.round(dy));
      }),
    }));
  }

  /**
   * «Подогнать блок»: ширина текста (и подложки) — ровно по самой широкой
   * строке. После этого текст с фоном центрируются как единое целое —
   * кнопками ⟵ ↔ ⟶ (текст в блоке) и «В центр холста».
   */
  function hugSelectedText() {
    const ctx = canvasRef.current?.getContext("2d");
    const el = selectedEl;
    if (!ctx || !el || el.type !== "text") return;
    applyFont(ctx, el);
    const lines = wrapText(
      ctx,
      substituteTokens(el.text, tokens),
      Math.max(10, el.width),
      el.letterSpacing
    );
    let maxW = 20;
    for (const line of lines) {
      maxW = Math.max(maxW, measure(ctx, line, el.letterSpacing));
    }
    const w = Math.ceil(maxW);
    // Ширину меняем вокруг центра блока — он не «прыгает» при подгонке.
    // Шаг истории фиксирует updateElement ниже.
    const cx = el.x + el.width / 2;
    updateElement(el.id, { width: w, x: Math.round(cx - w / 2) });
  }

  /** Текст с подложкой — строго в центр холста (по горизонтали и вертикали). */
  function centerSelectedOnCanvas() {
    if (!selectedIds.length) return;
    alignSelected("centerH");
    alignSelected("middle");
  }

  /* ── Группы ── */
  function groupLocalToWorld(
    ctx: CanvasRenderingContext2D,
    g: PhotoGroupElement,
    lx: number,
    ly: number
  ): [number, number] {
    const b = groupLocalBounds(ctx, tokens, g.items);
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const [rx, ry] = rotatePoint(0, 0, lx - cx, ly - cy, g.rotation ?? 0);
    return [g.x - b.x + cx + rx, g.y - b.y + cy + ry];
  }

  function groupSelected() {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    pushHistory("group");
    const idxs = selectedIds
      .map((id) => template.elements.findIndex((el) => el.id === id))
      .filter((i) => i >= 0)
      .sort((a, b) => a - b);
    if (idxs.length < 2) return;

    const els = idxs.map((i) => template.elements[i]);
    const b = selectionAABB(ctx, els, tokens);
    const gx = Math.round(b.minX);
    const gy = Math.round(b.minY);
    const group: PhotoGroupElement = {
      id: createElementId(),
      type: "group",
      x: gx,
      y: gy,
      rotation: 0,
      items: els.map((el) => localizeElement(el, gx, gy)),
    };

    const next = [...template.elements];
    for (const i of [...idxs].reverse()) next.splice(i, 1);
    next.splice(idxs[0], 0, group);
    setTemplate((t) => ({ ...t, elements: next }));
    setSelectedIds([group.id]);
  }

  function ungroupItems(
    ctx: CanvasRenderingContext2D,
    g: PhotoGroupElement
  ): PhotoTemplateElement[] {
    const out: PhotoTemplateElement[] = [];
    for (const it of g.items) {
      if (it.type === "group") {
        const [wx, wy] = groupLocalToWorld(ctx, g, it.x, it.y);
        out.push({
          ...it,
          x: wx,
          y: wy,
          rotation: (it.rotation ?? 0) + (g.rotation ?? 0),
        });
      } else if (it.type === "arrow") {
        const [wx, wy] = groupLocalToWorld(ctx, g, it.x, it.y);
        const [wx2, wy2] = groupLocalToWorld(ctx, g, it.x2, it.y2);
        out.push({ ...it, x: wx, y: wy, x2: wx2, y2: wy2 });
      } else {
        const [wx, wy] = groupLocalToWorld(ctx, g, it.x, it.y);
        out.push({
          ...it,
          x: wx,
          y: wy,
          rotation: (it.rotation ?? 0) + (g.rotation ?? 0),
        } as PhotoTemplateElement);
      }
    }
    return out;
  }

  function ungroupSelected() {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    pushHistory("ungroup");
    const groups = template.elements.filter(
      (el) => selectedIds.includes(el.id) && el.type === "group"
    ) as PhotoGroupElement[];
    if (groups.length === 0) return;

    const groupIds = new Set(groups.map((g) => g.id));
    const out: PhotoTemplateElement[] = [];
    const newSel: string[] = [];
    for (const el of template.elements) {
      if (groupIds.has(el.id)) {
        const items = ungroupItems(ctx, el as PhotoGroupElement);
        for (const it of items) {
          out.push(it);
          newSel.push(it.id);
        }
      } else {
        out.push(el);
      }
    }
    setTemplate((t) => ({ ...t, elements: out }));
    setSelectedIds(newSel);
  }

  /* ── Слои ── */
  const displayedLayers = useMemo(
    () => [...template.elements].reverse(),
    [template.elements]
  );

  function reorderLayer(targetIndex: number) {
    if (dragLayerIndex == null || dragLayerIndex === targetIndex) return;
    pushHistory("reorder");
    const next = [...displayedLayers];
    const [moved] = next.splice(dragLayerIndex, 1);
    next.splice(targetIndex, 0, moved);
    setTemplate((t) => ({ ...t, elements: [...next].reverse() }));
  }

  /* ── Библиотека шаблонов ── */
  useEffect(() => {
    let cancelled = false;
    fetch("/api/admin/photo-templates")
      .then((r) => r.json())
      .then((data) => {
        if (cancelled || !Array.isArray(data?.templates)) return;
        setSavedTemplates(data.templates);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  /** Загружает сохранённый шаблон в редактор (копией, оригинал не трогаем). */
  function applyTemplate(id: string) {
    const saved = savedTemplates.find((t) => t.id === id);
    if (!saved) return;
    pushHistory("apply");
    setTemplate(cloneTemplate(saved.template));
    setSelectedIds([]);
    setCurrentTemplateId(saved.id);
    setTemplateName(saved.name);
  }

  /** Сохранение: обновляет выбранный шаблон или создаёт новый. */
  async function saveTemplate(mode: "update" | "new") {
    const name = templateName.trim() || "Без названия";
    setTemplatesBusy(true);
    try {
      const isUpdate = mode === "update" && currentTemplateId;
      const res = await fetch(
        isUpdate
          ? `/api/admin/photo-templates/${currentTemplateId}`
          : "/api/admin/photo-templates",
        {
          method: isUpdate ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, template }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.template) {
        alert(data?.error || "Не удалось сохранить шаблон");
        setTemplatesBusy(false);
        return;
      }
      const saved: SavedPhotoTemplate = data.template;
      setSavedTemplates((prev) => {
        const rest = prev.filter((t) => t.id !== saved.id);
        return [saved, ...rest];
      });
      setCurrentTemplateId(saved.id);
      setTemplateName(saved.name);
    } catch {
      alert("Ошибка сети при сохранении шаблона");
    }
    setTemplatesBusy(false);
  }

  /** Копия шаблона: тот же дизайн под новым именем — правим и сохраняем. */
  async function duplicateTemplate(id?: string) {
    const source = id
      ? savedTemplates.find((t) => t.id === id)
      : currentTemplateId
        ? savedTemplates.find((t) => t.id === currentTemplateId)
        : null;
    const baseTemplate = source ? cloneTemplate(source.template) : cloneTemplate(template);
    const baseName = source ? source.name : templateName.trim() || "Без названия";
    const name = `${baseName} (копия)`.slice(0, 120);

    setTemplatesBusy(true);
    try {
      const res = await fetch("/api/admin/photo-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, template: baseTemplate }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.template) {
        alert(data?.error || "Не удалось скопировать шаблон");
        setTemplatesBusy(false);
        return;
      }
      const saved: SavedPhotoTemplate = data.template;
      setSavedTemplates((prev) => [saved, ...prev]);
      // Сразу открываем копию в редакторе — её и дорабатываем.
      setTemplate(cloneTemplate(saved.template));
      setSelectedIds([]);
      setCurrentTemplateId(saved.id);
      setTemplateName(saved.name);
    } catch {
      alert("Ошибка сети при копировании шаблона");
    }
    setTemplatesBusy(false);
  }

  async function deleteTemplate() {
    if (!currentTemplateId) return;
    const saved = savedTemplates.find((t) => t.id === currentTemplateId);
    if (!confirm(`Удалить шаблон «${saved?.name || ""}»?`)) return;
    setTemplatesBusy(true);
    try {
      const res = await fetch(`/api/admin/photo-templates/${currentTemplateId}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setSavedTemplates((prev) => prev.filter((t) => t.id !== currentTemplateId));
        setCurrentTemplateId(null);
      } else {
        alert("Не удалось удалить шаблон");
      }
    } catch {
      alert("Ошибка сети при удалении шаблона");
    }
    setTemplatesBusy(false);
  }

  /* ── Автосейв при переходе к генерации (шаг 3) ── */
  // Снимок текущего дизайна сохраняется ОТДЕЛЬНОЙ новой записью библиотеки,
  // чтобы работа над карточкой не потерялась при генерации и присвоении фото.
  async function autoSaveSnapshot() {
    if (template.elements.length === 0) return;
    const snap = JSON.stringify(template);
    if (autoSavedForRef.current === snap) return; // тот же дизайн уже сохранён
    autoSavedForRef.current = snap;
    const now = new Date();
    const stamp = `${String(now.getDate()).padStart(2, "0")}.${String(
      now.getMonth() + 1
    ).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(
      now.getMinutes()
    ).padStart(2, "0")}`;
    const name = `${templateName.trim() || "Черновик"} (автосейв ${stamp})`.slice(
      0,
      120
    );
    try {
      const res = await fetch("/api/admin/photo-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, template }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.template) {
        const saved: SavedPhotoTemplate = data.template;
        setSavedTemplates((prev) => [saved, ...prev]);
        setAutoSaveNote(saved.name);
        window.setTimeout(() => setAutoSaveNote(null), 8000);
      }
    } catch {
      /* автосейв не должен мешать переходу к генерации */
    }
  }

  /** Переход к генерации: сначала фиксируем дизайн в новое сохранение. */
  function goStep3() {
    void autoSaveSnapshot();
    setStep(3);
  }

  async function uploadFile(file: File): Promise<string | null> {
    const fd = new FormData();
    fd.append("file", file);
    try {
      const res = await fetch("/api/admin/upload", { method: "POST", body: fd });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.url) throw new Error(data?.error || "Ошибка");
      return data.url as string;
    } catch (err) {
      alert(err instanceof Error ? err.message : "Не удалось загрузить файл");
      return null;
    }
  }

  /* ── Выбор товаров ── */
  function toggleProduct(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectAllFiltered() {
    setSelected((prev) => {
      const next = new Set(prev);
      filteredProducts.forEach((p) => next.add(p.id));
      return next;
    });
  }

  function clearSelection() {
    setSelected(new Set());
  }

  /* ── Генерация ── */
  async function renderToDataUrl(product: PhotoProduct): Promise<string> {
    const canvas = document.createElement("canvas");
    try {
      await document.fonts.ready;
    } catch {
      /* шрифты ещё грузятся — не критично */
    }
    await renderTemplate(canvas, template, buildProductTokens(product, knownDimKeys));
    return canvas.toDataURL("image/png");
  }

  async function handleGenerate() {
    const ids = Array.from(selected);
    if (!ids.length || generating) return;
    setGenerating(true);
    setResults([]);
    setProgress({ done: 0, total: ids.length });

    const nextResults: ResultItem[] = [];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const product = productById.get(id);
      const name = product?.name || id;
      try {
        const image = await renderToDataUrl(product ?? SAMPLE_PRODUCT);
        const res = await fetch("/api/admin/products/generate-images", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            productId: id,
            image,
            replace: replaceImages,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
          throw new Error(data?.error || "Ошибка сохранения");
        }
        nextResults.push({ productId: id, name, url: data.url, ok: true });
      } catch (err) {
        nextResults.push({
          productId: id,
          name,
          url: null,
          ok: false,
          error: err instanceof Error ? err.message : "Ошибка",
        });
      }
      setProgress({ done: i + 1, total: ids.length });
      setResults([...nextResults]);
    }
    setGenerating(false);
  }

  const selectedWithDims = useMemo(
    () =>
      products.filter(
        (p) => selected.has(p.id) && hasProductDimensions(p)
      ).length,
    [products, selected]
  );

  const selectedEl =
    selectedIds.length === 1
      ? template.elements.find((el) => el.id === selectedIds[0]) || null
      : null;

  // historyTick «подкидывает» рендер — сама история живёт в ref.
  const canUndo = historyTick >= 0 && historyRef.current.past.length > 0;
  const canRedo = historyTick >= 0 && historyRef.current.future.length > 0;

  const alignButtons: { mode: AlignMode; icon: typeof AlignStartHorizontal; title: string }[] = [
    { mode: "left", icon: AlignStartHorizontal, title: "По левому краю" },
    { mode: "centerH", icon: AlignCenterHorizontal, title: "По центру (горизонталь)" },
    { mode: "right", icon: AlignEndHorizontal, title: "По правому краю" },
    { mode: "top", icon: AlignStartVertical, title: "По верхнему краю" },
    { mode: "middle", icon: AlignCenterVertical, title: "По центру (вертикаль)" },
    { mode: "bottom", icon: AlignEndVertical, title: "По нижнему краю" },
  ];

  return (
    <div className="ptg">
      {/* ── Шаги ── */}
      <div className="ptg-steps">
        <button
          type="button"
          className={`ptg-step${step === 1 ? " ptg-step--active" : ""}${step > 1 ? " ptg-step--done" : ""}`}
          onClick={() => setStep(1)}
        >
          <span className="ptg-step__num">1</span>
          <span>Товары</span>
        </button>
        <button
          type="button"
          className={`ptg-step${step === 2 ? " ptg-step--active" : ""}${step > 2 ? " ptg-step--done" : ""}`}
          onClick={() => setStep(2)}
        >
          <span className="ptg-step__num">2</span>
          <span>Дизайн карточки</span>
        </button>
        <button
          type="button"
          className={`ptg-step${step === 3 ? " ptg-step--active" : ""}`}
          onClick={goStep3}
          title="Перед генерацией дизайн автоматически сохраняется копией в библиотеку"
        >
          <span className="ptg-step__num">3</span>
          <span>Генерация</span>
        </button>
        <div className="ptg-steps__count">
          Выбрано товаров: <strong>{selected.size}</strong>
          {selectedWithDims > 0 && (
            <span className="ptg-steps__hint"> · с размерами: {selectedWithDims}</span>
          )}
        </div>
      </div>

      {/* ═════════ ШАГ 1 — выбор товаров ═════════ */}
      {step === 1 && (
        <div className="ptg-panel">
          <div className="ptg-toolbar">
            <div className="ptg-search">
              <Search size={15} />
              <input
                type="text"
                placeholder="Поиск по названию или артикулу…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              className="admin-select"
              style={{ minWidth: 200 }}
            >
              <option value="all">Все категории</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="admin-btn admin-btn--ghost"
              onClick={selectAllFiltered}
            >
              <Check size={14} /> Выбрать все (фильтр)
            </button>
            <button
              type="button"
              className="admin-btn admin-btn--ghost"
              onClick={clearSelection}
            >
              <X size={14} /> Сбросить
            </button>
          </div>

          <div className="ptg-list">
            {filteredProducts.length === 0 ? (
              <div className="ptg-empty">Ничего не найдено</div>
            ) : (
              filteredProducts.map((p) => {
                const isSel = selected.has(p.id);
                return (
                  <label key={p.id} className={`ptg-item${isSel ? " ptg-item--on" : ""}`}>
                    <input
                      type="checkbox"
                      checked={isSel}
                      onChange={() => toggleProduct(p.id)}
                    />
                    <div className="ptg-item__thumb">
                      {p.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={toSameOriginMediaUrl(p.imageUrl)} alt="" loading="lazy" decoding="async" />
                      ) : (
                        <span>📦</span>
                      )}
                    </div>
                    <div className="ptg-item__body">
                      <div className="ptg-item__name">{p.name}</div>
                      <div className="ptg-item__meta">
                        {p.sku || "—"} · {categoryName(p.categoryId)}
                      </div>
                    </div>
                    <div className="ptg-item__dims" title="Размер на карточке">
                      {formatDims(p)}
                    </div>
                  </label>
                );
              })
            )}
          </div>

          <div className="ptg-footer">
            <span className="admin-sub">
              Для шаблонного размера выбирайте товары с заполненными
              габаритами (колонка справа).
            </span>
            <button
              type="button"
              className="admin-btn admin-btn--primary"
              disabled={selected.size === 0}
              onClick={() => setStep(2)}
            >
              Далее: дизайн карточки <ChevronRight size={15} />
            </button>
          </div>
        </div>
      )}

      {/* ═════════ ШАГ 2 — конструктор ═════════ */}
      {step === 2 && (
        <div className="ptg-designer">
          {/* Библиотека шаблонов: применить · сохранить · копировать */}
          <div className="ptg-toolbar ptg-toolbar--design ptg-templates">
            <div className="ptg-tools">
              <FolderOpen size={15} className="ptg-templates__icon" />
              <select
                className="admin-select"
                style={{ minWidth: 220 }}
                value={currentTemplateId || ""}
                onChange={(e) => {
                  if (e.target.value) applyTemplate(e.target.value);
                  else setCurrentTemplateId(null);
                }}
                disabled={templatesBusy}
              >
                <option value="">
                  {savedTemplates.length
                    ? "— выбрать сохранённый шаблон —"
                    : "Сохранённых шаблонов пока нет"}
                </option>
                {savedTemplates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.updatedAt
                      ? ` · ${new Date(t.updatedAt).toLocaleDateString("ru-RU")}`
                      : ""}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="admin-input"
                style={{ maxWidth: 220 }}
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                placeholder="Название шаблона"
              />
            </div>
            <div className="ptg-tools">
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={() => duplicateTemplate()}
                disabled={templatesBusy}
                title="Создать копию шаблона и сразу открыть её для доработки"
              >
                {templatesBusy ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Copy size={14} />
                )}
                Копировать шаблон
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={() => saveTemplate("new")}
                disabled={templatesBusy}
                title="Сохранить текущий дизайн как новый шаблон"
              >
                <FilePlus2 size={14} /> Сохранить как новый
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--primary"
                onClick={() => saveTemplate("update")}
                disabled={templatesBusy || !currentTemplateId}
                title={
                  currentTemplateId
                    ? "Перезаписать выбранный шаблон"
                    : "Сначала выберите шаблон или сохраните как новый"
                }
              >
                <Save size={14} /> Сохранить
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={deleteTemplate}
                disabled={templatesBusy || !currentTemplateId}
                title="Удалить выбранный шаблон"
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>

          {/* Панель инструментов */}
          <div className="ptg-toolbar ptg-toolbar--design">
            <div className="ptg-tools">
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={() => addElement(makeText({ text: "{{size}}", fontSize: 88, align: "center", width: 900, x: 50 }))}
                title="Добавить размер — подставится из карточки товара"
              >
                <Wand2 size={14} /> Размер
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={() => addElement(makeText({ text: "{{name}}", fontSize: 56 }))}
              >
                <Type size={14} /> Название
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={() => addElement(makeText({ text: "{{price}}", fontSize: 64 }))}
              >
                <Type size={14} /> Цена
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={() => addElement(makeText())}
              >
                <Type size={14} /> Текст
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={() => addElement(makeRect())}
              >
                <Square size={14} /> Прямоугольник
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={() => addElement(makeImage())}
              >
                <ImagePlus size={14} /> Картинка
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={() => addElement(makeArrow())}
                title="Стрелка — тяните за концы, чтобы растянуть/уменьшить"
              >
                <ArrowRight size={14} /> Стрелка
              </button>
            </div>
            <div className="ptg-tools">
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={undo}
                disabled={!canUndo}
                title="Отменить (Ctrl+Z)"
              >
                <Undo2 size={14} />
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={redo}
                disabled={!canRedo}
                title="Вернуть (Ctrl+Shift+Z / Ctrl+Y)"
              >
                <Redo2 size={14} />
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                disabled={selectedIds.length === 0}
                onClick={() =>
                  selectedIds.forEach((id) => {
                    if (template.elements.some((el) => el.id === id)) {
                      duplicateElement(id);
                    }
                  })
                }
                title="Дублировать выделенное (Ctrl+D)"
              >
                <Copy size={14} /> Копия
              </button>
            </div>
            <button
              type="button"
              className="admin-btn admin-btn--ghost"
              onClick={() => {
                if (confirm("Сбросить шаблон к исходному виду?")) {
                  pushHistory("reset");
                  setTemplate(createDefaultTemplate());
                  setSelectedIds([]);
                }
              }}
            >
              <RotateCcw size={14} /> Сбросить шаблон
            </button>
          </div>

          {/* Выравнивание + группы */}
          {selectedIds.length > 0 && (
            <div className="ptg-toolbar ptg-toolbar--design">
              <div className="ptg-tools">
                <span className="ptg-align-label">Выравнивание:</span>
                {alignButtons.map((b) => (
                  <button
                    key={b.mode}
                    type="button"
                    className="admin-btn admin-btn--ghost"
                    title={b.title}
                    onClick={() => alignSelected(b.mode)}
                  >
                    <b.icon size={15} />
                  </button>
                ))}
              </div>
              <div className="ptg-tools">
                <button
                  type="button"
                  className="admin-btn admin-btn--ghost"
                  disabled={selectedIds.length < 2}
                  onClick={groupSelected}
                  title="Объединить в группу (Ctrl+G)"
                >
                  <Group size={14} /> Группа
                </button>
                <button
                  type="button"
                  className="admin-btn admin-btn--ghost"
                  disabled={!selectedIds.some((id) =>
                    template.elements.some((el) => el.id === id && el.type === "group")
                  )}
                  onClick={ungroupSelected}
                  title="Разгруппировать (Ctrl+Shift+G)"
                >
                  <Ungroup size={14} /> Разгруппировать
                </button>
                <span className="ptg-align-label ptg-align-label--hint">
                  Shift+клик — несколько элементов
                </span>
              </div>
            </div>
          )}

          <div className="ptg-designer__grid">
            {/* Левая колонка: холст + параметры фона */}
            <div className="ptg-canvas-col">
              <div
                ref={wrapRef}
                className="ptg-canvas-wrap"
                tabIndex={0}
                title="Ctrl+Z — отменить · Ctrl+Shift+Z — вернуть · Ctrl+D — копия · Ctrl+G — группа · стрелки — сдвиг · Esc — снять выделение"
              >
                <canvas
                  ref={canvasRef}
                  className="ptg-canvas"
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  onPointerCancel={onPointerUp}
                />
              </div>

              <div className="ptg-canvas-settings">
                <div className="ptg-field">
                  <label>Ширина (px)</label>
                  <input
                    type="number"
                    min={200}
                    max={2000}
                    value={template.width}
                    onChange={(e) =>
                      setTemplate((t) => ({
                        ...t,
                        width: Math.max(200, Number(e.target.value) || 1000),
                      }))
                    }
                  />
                </div>
                <div className="ptg-field">
                  <label>Высота (px)</label>
                  <input
                    type="number"
                    min={200}
                    max={2000}
                    value={template.height}
                    onChange={(e) =>
                      setTemplate((t) => ({
                        ...t,
                        height: Math.max(200, Number(e.target.value) || 1000),
                      }))
                    }
                  />
                </div>
                <div className="ptg-field">
                  <label>Фон — цвет</label>
                  <input
                    type="color"
                    value={
                      template.background.type === "color"
                        ? template.background.color
                        : "#f4f1ea"
                    }
                    onChange={(e) =>
                      setTemplate((t) => ({
                        ...t,
                        background: { type: "color", color: e.target.value },
                      }))
                    }
                  />
                </div>
                <div className="ptg-field ptg-field--grow">
                  <label>Фон — картинка (URL)</label>
                  <input
                    type="text"
                    placeholder="https://… (или загрузите файл)"
                    value={
                      template.background.type === "image"
                        ? template.background.src
                        : ""
                    }
                    onChange={(e) =>
                      setTemplate((t) => ({
                        ...t,
                        background: {
                          type: "image",
                          src: e.target.value,
                          fit:
                            t.background.type === "image"
                              ? t.background.fit
                              : "cover",
                        },
                      }))
                    }
                  />
                </div>
                <label className="ptg-upload-mini">
                  <Upload size={13} /> Загрузить фон
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    style={{ display: "none" }}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        const url = await uploadFile(file);
                        if (url)
                          setTemplate((t) => ({
                            ...t,
                            background: { type: "image", src: url, fit: "cover" },
                          }));
                      }
                    }}
                  />
                </label>
                <label className="ptg-check">
                  <input
                    type="checkbox"
                    checked={template.background.type === "color"}
                    onChange={(e) =>
                      setTemplate((t) => ({
                        ...t,
                        background: e.target.checked
                          ? { type: "color", color: "#f4f1ea" }
                          : { type: "image", src: "", fit: "cover" },
                      }))
                    }
                  />
                  <span>Сплошной цвет</span>
                </label>
              </div>
            </div>

            {/* Правая колонка: свойства + слои */}
            <div className="ptg-side">
              <div className="ptg-side__block">
                <div className="ptg-side__title">Предпросмотр на товаре</div>
                <select
                  className="admin-select"
                  value={previewProductId || ""}
                  onChange={(e) => setPreviewProductId(e.target.value || null)}
                >
                  <option value="">— образец —</option>
                  {products
                    .filter((p) => selected.has(p.id))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </div>

              {/* Мультивыбор */}
              {selectedIds.length > 1 && (
                <div className="ptg-side__block">
                  <div className="ptg-side__title">
                    Выбрано элементов: {selectedIds.length}
                  </div>
                  <div className="ptg-actions">
                    <button
                      type="button"
                      className="admin-btn admin-btn--ghost"
                      onClick={groupSelected}
                    >
                      <Group size={14} /> Сгруппировать
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-btn--danger"
                      onClick={removeSelected}
                    >
                      <Trash2 size={14} /> Удалить
                    </button>
                  </div>
                </div>
              )}

              {/* Свойства выбранного элемента */}
              {selectedEl && (
                <div className="ptg-side__block">
                  <div className="ptg-side__title">
                    {selectedEl.type === "text"
                      ? "Текст"
                      : selectedEl.type === "rect"
                        ? "Прямоугольник"
                        : selectedEl.type === "arrow"
                          ? "Стрелка"
                          : selectedEl.type === "group"
                            ? "Группа"
                            : "Картинка"}
                  </div>

                  {selectedEl.type === "group" && (
                    <div className="ptg-grid2">
                      <div className="ptg-field">
                        <label>X</label>
                        <input
                          type="number"
                          value={Math.round(selectedEl.x)}
                          onChange={(e) =>
                            updateElement(selectedEl.id, { x: Number(e.target.value) || 0 })
                          }
                        />
                      </div>
                      <div className="ptg-field">
                        <label>Y</label>
                        <input
                          type="number"
                          value={Math.round(selectedEl.y)}
                          onChange={(e) =>
                            updateElement(selectedEl.id, { y: Number(e.target.value) || 0 })
                          }
                        />
                      </div>
                      <div className="ptg-field">
                        <label>Поворот (°)</label>
                        <input
                          type="number"
                          value={Math.round(selectedEl.rotation ?? 0)}
                          onChange={(e) =>
                            updateElement(selectedEl.id, { rotation: Number(e.target.value) || 0 })
                          }
                        />
                      </div>
                      <div className="ptg-field">
                        <label>Элементов</label>
                        <input type="text" readOnly value={selectedEl.items.length} />
                      </div>
                    </div>
                  )}

                  {selectedEl.type === "arrow" && (
                    <>
                      <div className="ptg-grid2">
                        <div className="ptg-field">
                          <label>X1</label>
                          <input
                            type="number"
                            value={Math.round(selectedEl.x)}
                            onChange={(e) =>
                              updateElement(selectedEl.id, { x: Number(e.target.value) || 0 })
                            }
                          />
                        </div>
                        <div className="ptg-field">
                          <label>Y1</label>
                          <input
                            type="number"
                            value={Math.round(selectedEl.y)}
                            onChange={(e) =>
                              updateElement(selectedEl.id, { y: Number(e.target.value) || 0 })
                            }
                          />
                        </div>
                      </div>
                      <div className="ptg-grid2">
                        <div className="ptg-field">
                          <label>X2</label>
                          <input
                            type="number"
                            value={Math.round(selectedEl.x2)}
                            onChange={(e) =>
                              updateElement(selectedEl.id, { x2: Number(e.target.value) || 0 })
                            }
                          />
                        </div>
                        <div className="ptg-field">
                          <label>Y2</label>
                          <input
                            type="number"
                            value={Math.round(selectedEl.y2)}
                            onChange={(e) =>
                              updateElement(selectedEl.id, { y2: Number(e.target.value) || 0 })
                            }
                          />
                        </div>
                      </div>
                      <div className="ptg-grid2">
                        <div className="ptg-field">
                          <label>Цвет</label>
                          <input
                            type="color"
                            value={selectedEl.color}
                            onChange={(e) =>
                              updateElement(selectedEl.id, { color: e.target.value })
                            }
                          />
                        </div>
                        <div className="ptg-field">
                          <label>Толщина</label>
                          <input
                            type="number"
                            min={1}
                            value={selectedEl.width}
                            onChange={(e) =>
                              updateElement(selectedEl.id, {
                                width: Math.max(1, Number(e.target.value) || 1),
                              })
                            }
                          />
                        </div>
                      </div>
                      <div className="ptg-field">
                        <label>Наконечник (px)</label>
                        <input
                          type="number"
                          min={6}
                          value={selectedEl.headSize}
                          onChange={(e) =>
                            updateElement(selectedEl.id, {
                              headSize: Math.max(6, Number(e.target.value) || 6),
                            })
                          }
                        />
                      </div>
                    </>
                  )}

                  {selectedEl.type === "text" && (
                    <>
                      <div className="ptg-field">
                        <label>Содержимое</label>
                        <textarea
                          rows={2}
                          value={selectedEl.text}
                          onChange={(e) =>
                            updateElement(selectedEl.id, { text: e.target.value })
                          }
                        />
                      </div>
                      <div className="ptg-placeholders">
                        <span>Подставить:</span>
                        {placeholders.map((ph) => (
                          <button
                            key={ph.token}
                            type="button"
                            title={ph.label}
                            onClick={() => {
                              const el = selectedEl as PhotoTextElement;
                              updateElement(selectedEl.id, {
                                text: el.text + ph.token,
                              });
                            }}
                          >
                            {ph.token}
                          </button>
                        ))}
                      </div>

                      {/* Отступы + подложка */}
                      <div className="ptg-side__title" style={{ marginTop: 4 }}>
                        Блок (отступы от текста)
                      </div>
                      <label className="ptg-check" style={{ padding: 0 }}>
                        <input
                          type="checkbox"
                          checked={!!selectedEl.background}
                          onChange={(e) =>
                            updateElement(selectedEl.id, {
                              background: e.target.checked
                                ? { color: "#2d6a4f", radius: 12 }
                                : null,
                            })
                          }
                        />
                        <span>Фон-подложка</span>
                      </label>
                      {selectedEl.background && (
                        <div className="ptg-grid2">
                          <div className="ptg-field">
                            <label>Цвет фона</label>
                            <input
                              type="color"
                              value={selectedEl.background.color}
                              onChange={(e) =>
                                updateElement(selectedEl.id, {
                                  background: { ...selectedEl.background!, color: e.target.value },
                                })
                              }
                            />
                          </div>
                          <div className="ptg-field">
                            <label>Скругление</label>
                            <input
                              type="number"
                              value={selectedEl.background.radius}
                              onChange={(e) =>
                                updateElement(selectedEl.id, {
                                  background: {
                                    ...selectedEl.background!,
                                    radius: Math.max(0, Number(e.target.value) || 0),
                                  },
                                })
                              }
                            />
                          </div>
                        </div>
                      )}
                      <div className="ptg-grid2">
                        <div className="ptg-field">
                          <label>Отступ по X (px)</label>
                          <input
                            type="number"
                            min={0}
                            value={Math.round(selectedEl.paddingX ?? 0)}
                            onChange={(e) =>
                              updateElement(selectedEl.id, {
                                paddingX: Math.max(0, Number(e.target.value) || 0),
                              })
                            }
                          />
                        </div>
                        <div className="ptg-field">
                          <label>Отступ по Y (px)</label>
                          <input
                            type="number"
                            min={0}
                            value={Math.round(selectedEl.paddingY ?? 0)}
                            onChange={(e) =>
                              updateElement(selectedEl.id, {
                                paddingY: Math.max(0, Number(e.target.value) || 0),
                              })
                            }
                          />
                        </div>
                      </div>
                    </>
                  )}

                  {selectedEl.type !== "arrow" && selectedEl.type !== "group" && (
                    <>
                      <div className="ptg-grid2">
                        <div className="ptg-field">
                          <label>X</label>
                          <input
                            type="number"
                            value={Math.round(selectedEl.x)}
                            onChange={(e) =>
                              updateElement(selectedEl.id, { x: Number(e.target.value) || 0 })
                            }
                          />
                        </div>
                        <div className="ptg-field">
                          <label>Y</label>
                          <input
                            type="number"
                            value={Math.round(selectedEl.y)}
                            onChange={(e) =>
                              updateElement(selectedEl.id, { y: Number(e.target.value) || 0 })
                            }
                          />
                        </div>
                      </div>

                      {selectedEl.type === "rect" || selectedEl.type === "image" ? (
                        <div className="ptg-grid2">
                          <div className="ptg-field">
                            <label>Ширина</label>
                            <input
                              type="number"
                              value={Math.round(selectedEl.width)}
                              onChange={(e) =>
                                updateElement(selectedEl.id, {
                                  width: Math.max(1, Number(e.target.value) || 0),
                                })
                              }
                            />
                          </div>
                          <div className="ptg-field">
                            <label>Высота</label>
                            <input
                              type="number"
                              value={Math.round(selectedEl.height)}
                              onChange={(e) =>
                                updateElement(selectedEl.id, {
                                  height: Math.max(1, Number(e.target.value) || 0),
                                })
                              }
                            />
                          </div>
                        </div>
                      ) : null}
                    </>
                  )}

                  {selectedEl.type === "text" && (
                    <>
                      <div className="ptg-grid2">
                        <div className="ptg-field">
                          <label>Размер шрифта</label>
                          <input
                            type="number"
                            value={selectedEl.fontSize}
                            onChange={(e) =>
                              updateElement(selectedEl.id, {
                                fontSize: Math.max(6, Number(e.target.value) || 12),
                              })
                            }
                          />
                        </div>
                        <div className="ptg-field">
                          <label>Шрифт</label>
                          <select
                            value={selectedEl.fontFamily}
                            onChange={(e) =>
                              updateElement(selectedEl.id, { fontFamily: e.target.value })
                            }
                          >
                            {photoFontFamilies().map((f) => (
                              <option key={f} value={f}>
                                {f}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div className="ptg-grid2">
                        <div className="ptg-field">
                          <label>Ширина текста</label>
                          <input
                            type="number"
                            value={Math.round(selectedEl.width)}
                            onChange={(e) =>
                              updateElement(selectedEl.id, {
                                width: Math.max(20, Number(e.target.value) || 0),
                              })
                            }
                          />
                        </div>
                        <div className="ptg-field">
                          <label>Межстрочный ×</label>
                          <input
                            type="number"
                            step={0.1}
                            value={selectedEl.lineHeight}
                            onChange={(e) =>
                              updateElement(selectedEl.id, {
                                lineHeight: Math.max(0.5, Number(e.target.value) || 1),
                              })
                            }
                          />
                        </div>
                      </div>
                      <div className="ptg-grid2">
                        <div className="ptg-field">
                          <label>Трекинг (px)</label>
                          <input
                            type="number"
                            value={selectedEl.letterSpacing}
                            onChange={(e) =>
                              updateElement(selectedEl.id, {
                                letterSpacing: Math.max(0, Number(e.target.value) || 0),
                              })
                            }
                          />
                        </div>
                        <div className="ptg-field">
                          <label>Цвет</label>
                          <input
                            type="color"
                            value={selectedEl.color}
                            onChange={(e) =>
                              updateElement(selectedEl.id, { color: e.target.value })
                            }
                          />
                        </div>
                      </div>
                      <div className="ptg-row">
                        <button
                          type="button"
                          className={`ptg-chip${selectedEl.fontWeight >= 700 ? " ptg-chip--on" : ""}`}
                          onClick={() =>
                            updateElement(selectedEl.id, {
                              fontWeight: selectedEl.fontWeight >= 700 ? 400 : 700,
                            })
                          }
                        >
                          <strong>Ж</strong>
                        </button>
                        <button
                          type="button"
                          className={`ptg-chip${selectedEl.italic ? " ptg-chip--on" : ""}`}
                          onClick={() =>
                            updateElement(selectedEl.id, { italic: !selectedEl.italic })
                          }
                        >
                          <em>К</em>
                        </button>
                        {(["left", "center", "right"] as const).map((a) => (
                          <button
                            key={a}
                            type="button"
                            className={`ptg-chip${selectedEl.align === a ? " ptg-chip--on" : ""}`}
                            onClick={() => updateElement(selectedEl.id, { align: a })}
                          >
                            {a === "left" ? "⟵" : a === "center" ? "↔" : "⟶"}
                          </button>
                        ))}
                      </div>

                      {/* Центрирование текста вместе с подложкой */}
                      <div className="ptg-row">
                        <button
                          type="button"
                          className="ptg-chip"
                          style={{ flex: 1 }}
                          title="Подогнать ширину блока (подложку) под самую широкую строку текста"
                          onClick={hugSelectedText}
                        >
                          ↔ Подогнать блок
                        </button>
                        <button
                          type="button"
                          className="ptg-chip"
                          style={{ flex: 1 }}
                          title="Поставить текст с подложкой строго в центр холста"
                          onClick={centerSelectedOnCanvas}
                        >
                          ⊙ В центр холста
                        </button>
                      </div>
                      <p
                        className="ptg-side__hint"
                        style={{ margin: 0, fontSize: 11 }}
                      >
                        Кнопки ⟵ ↔ ⟶ центрируют текст внутри блока; подложка
                        идёт ровно по отступам от текста.
                      </p>

                      {/* Тень текста (drag-based) */}
                      <div className="ptg-side__title" style={{ marginTop: 8, fontSize: 12, color: "var(--adm-ink-muted)" }}>
                        Тень (drag для смещения)
                      </div>
                      <div className="ptg-grid2">
                        <DragNumberInput
                          label="X"
                          value={(selectedEl as PhotoTextElement).shadow?.x ?? 0}
                          onChange={(v) => updateElement(selectedEl.id, {
                            shadow: {
                              x: v,
                              y: (selectedEl as PhotoTextElement).shadow?.y ?? 4,
                              blur: (selectedEl as PhotoTextElement).shadow?.blur ?? 8,
                              color: (selectedEl as PhotoTextElement).shadow?.color ?? "rgba(0,0,0,0.35)",
                            }
                          })}
                          min={-60}
                          max={60}
                          step={1}
                        />
                        <DragNumberInput
                          label="Y"
                          value={(selectedEl as PhotoTextElement).shadow?.y ?? 4}
                          onChange={(v) => updateElement(selectedEl.id, {
                            shadow: {
                              x: (selectedEl as PhotoTextElement).shadow?.x ?? 0,
                              y: v,
                              blur: (selectedEl as PhotoTextElement).shadow?.blur ?? 8,
                              color: (selectedEl as PhotoTextElement).shadow?.color ?? "rgba(0,0,0,0.35)",
                            }
                          })}
                          min={-60}
                          max={60}
                          step={1}
                        />
                      </div>
                      <div className="ptg-grid2">
                        <div className="ptg-field">
                          <label>Размытие</label>
                          <input
                            type="number"
                            min={0}
                            max={80}
                            value={(selectedEl as PhotoTextElement).shadow?.blur ?? 8}
                            onChange={(e) => updateElement(selectedEl.id, {
                              shadow: {
                                x: (selectedEl as PhotoTextElement).shadow?.x ?? 0,
                                y: (selectedEl as PhotoTextElement).shadow?.y ?? 4,
                                blur: Math.max(0, Number(e.target.value) || 0),
                                color: (selectedEl as PhotoTextElement).shadow?.color ?? "rgba(0,0,0,0.35)",
                              }
                            })}
                          />
                        </div>
                        <div className="ptg-field">
                          <label>Цвет тени</label>
                          <input
                            type="color"
                            value={(selectedEl as PhotoTextElement).shadow?.color ?? "#000000"}
                            onChange={(e) => updateElement(selectedEl.id, {
                              shadow: {
                                x: (selectedEl as PhotoTextElement).shadow?.x ?? 0,
                                y: (selectedEl as PhotoTextElement).shadow?.y ?? 4,
                                blur: (selectedEl as PhotoTextElement).shadow?.blur ?? 8,
                                color: e.target.value + (e.target.value.length === 7 ? "59" : ""),
                              }
                            })}
                          />
                        </div>
                      </div>
                      <label className="ptg-check" style={{ marginTop: 2 }}>
                        <input
                          type="checkbox"
                          checked={!!(selectedEl as PhotoTextElement).shadow}
                          onChange={(e) => updateElement(selectedEl.id, {
                            shadow: e.target.checked ? { x: 0, y: 4, blur: 8, color: "rgba(0,0,0,0.35)" } : null,
                          })}
                        />
                        <span>Включить тень</span>
                      </label>
                    </>
                  )}

                  {selectedEl.type === "rect" && (
                    <div className="ptg-grid2">
                      <div className="ptg-field">
                        <label>Цвет</label>
                        <input
                          type="color"
                          value={selectedEl.color}
                          onChange={(e) =>
                            updateElement(selectedEl.id, { color: e.target.value })
                          }
                        />
                      </div>
                      <div className="ptg-field">
                        <label>Скругление</label>
                        <input
                          type="number"
                          value={selectedEl.radius}
                          onChange={(e) =>
                            updateElement(selectedEl.id, {
                              radius: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                        />
                      </div>
                    </div>
                  )}

                  {selectedEl.type === "image" && (
                    <>
                      <div className="ptg-field">
                        <label>Ссылка на картинку</label>
                        <input
                          type="text"
                          placeholder="https://…"
                          value={selectedEl.src}
                          onChange={(e) =>
                            updateElement(selectedEl.id, { src: e.target.value })
                          }
                        />
                      </div>
                      <div className="ptg-row">
                        <label className="ptg-upload-mini">
                          <Upload size={13} /> Загрузить файл
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            style={{ display: "none" }}
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              if (file) {
                                const url = await uploadFile(file);
                                if (url) updateElement(selectedEl.id, { src: url });
                              }
                            }}
                          />
                        </label>
                        <select
                          className="admin-select"
                          value={selectedEl.fit}
                          onChange={(e) =>
                            updateElement(selectedEl.id, {
                              fit: e.target.value as "cover" | "contain",
                            })
                          }
                        >
                          <option value="cover">cover (заполнить)</option>
                          <option value="contain">contain (вписать)</option>
                        </select>
                      </div>
                      <div className="ptg-field">
                        <label>Скругление</label>
                        <input
                          type="number"
                          value={selectedEl.radius}
                          onChange={(e) =>
                            updateElement(selectedEl.id, {
                              radius: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                        />
                      </div>
                    </>
                  )}

                  {selectedEl.type !== "group" && (
                    <div className="ptg-row">
                      <div className="ptg-field" style={{ minWidth: 120 }}>
                        <label>Поворот (°)</label>
                        <input
                          type="number"
                          value={Math.round((selectedEl as any).rotation ?? 0)}
                          onChange={(e) =>
                            updateElement(selectedEl.id, {
                              rotation: Number(e.target.value) || 0,
                            })
                          }
                        />
                      </div>
                      {(selectedEl as any).rotation ? (
                        <button
                          type="button"
                          className="admin-btn admin-btn--ghost"
                          style={{ alignSelf: "flex-end" }}
                          onClick={() => updateElement(selectedEl.id, { rotation: 0 })}
                        >
                          Сбросить
                        </button>
                      ) : null}
                    </div>
                  )}

                  <div className="ptg-actions">
                    <button
                      type="button"
                      className="admin-btn admin-btn--ghost"
                      onClick={() => duplicateElement(selectedEl.id)}
                    >
                      <Copy size={14} /> Копия
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-btn--danger"
                      onClick={() => {
                        setSelectedIds([selectedEl.id]);
                        removeSelected();
                      }}
                    >
                      <Trash2 size={14} /> Удалить
                    </button>
                  </div>
                </div>
              )}

              {/* Слои */}
              <div className="ptg-side__block">
                <div className="ptg-side__title">Слои</div>
                <div className="ptg-side__hint">
                  Перетаскивайте слои, чтобы менять порядок наложения
                </div>
                <div className="ptg-layers">
                  {displayedLayers.map((el, i) => (
                    <div
                      key={el.id}
                      draggable
                      onDragStart={(e) => {
                        setDragLayerIndex(i);
                        e.dataTransfer.effectAllowed = "move";
                        try {
                          e.dataTransfer.setData("text/plain", el.id);
                        } catch {
                          /* drag API без данных */
                        }
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        if (overLayerIndex !== i) setOverLayerIndex(i);
                      }}
                      onDragLeave={() => {
                        if (overLayerIndex === i) setOverLayerIndex(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        reorderLayer(i);
                        setDragLayerIndex(null);
                        setOverLayerIndex(null);
                      }}
                      onDragEnd={() => {
                        setDragLayerIndex(null);
                        setOverLayerIndex(null);
                      }}
                      className={`ptg-layer${selectedIds.includes(el.id) ? " ptg-layer--on" : ""}${overLayerIndex === i && dragLayerIndex !== i ? " ptg-layer--over" : ""}${dragLayerIndex === i ? " ptg-layer--drag" : ""}`}
                      onClick={(e) => {
                        if (e.shiftKey) {
                          setSelectedIds((prev) =>
                            prev.includes(el.id)
                              ? prev.filter((id) => id !== el.id)
                              : [...prev, el.id]
                          );
                        } else {
                          setSelectedIds([el.id]);
                        }
                      }}
                    >
                      <GripVertical size={13} className="ptg-layer__grip" />
                      <span className="ptg-layer__name">
                        {el.type === "text"
                          ? (el.text || "пустой текст").slice(0, 30)
                          : el.type === "rect"
                            ? "Прямоугольник"
                            : el.type === "arrow"
                              ? "Стрелка"
                              : el.type === "group"
                                ? `Группа (${el.items.length})`
                                : "Картинка"}
                      </span>
                      <span className="ptg-layer__btns">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            moveElement(el.id, -1);
                          }}
                          title="Выше"
                        >
                          <ArrowUp size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            moveElement(el.id, 1);
                          }}
                          title="Ниже"
                        >
                          <ArrowDown size={12} />
                        </button>
                      </span>
                    </div>
                  ))}
                  {template.elements.length === 0 && (
                    <div className="ptg-empty">Элементов пока нет</div>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="ptg-footer">
            <button
              type="button"
              className="admin-btn admin-btn--ghost"
              onClick={() => setStep(1)}
            >
              <ChevronLeft size={15} /> Назад
            </button>
            <button
              type="button"
              className="admin-btn admin-btn--primary"
              onClick={goStep3}
              title="Дизайн будет автоматически сохранён копией в библиотеку шаблонов"
            >
              Далее: генерация <ChevronRight size={15} />
            </button>
          </div>
        </div>
      )}

      {/* ═════════ ШАГ 3 — генерация ═════════ */}
      {step === 3 && (
        <div className="ptg-panel">
          <div className="ptg-summary">
            <div className="ptg-summary__card">
              <strong>{selected.size}</strong>
              <span>товаров выбрано</span>
            </div>
            <div className="ptg-summary__card">
              <strong>{selectedWithDims}</strong>
              <span>с заполненным размером</span>
            </div>
            <div className="ptg-summary__card">
              <strong>
                {template.width}×{template.height}
              </strong>
              <span>размер карточки</span>
            </div>
          </div>

          {autoSaveNote && (
            <div className="ptg-autosave-note">
              <Check size={14} /> Дизайн сохранён копией: «{autoSaveNote}» —
              найдёте в списке шаблонов на шаге «Дизайн карточки».
            </div>
          )}

          <div className="ptg-options">
            <label className="ptg-check">
              <input
                type="checkbox"
                checked={replaceImages}
                onChange={(e) => setReplaceImages(e.target.checked)}
              />
              <span>
                Заменить фото товара (по умолчанию) — снимите галочку, если
                нужно оставить старые фото в галерее
              </span>
            </label>
          </div>

          {!generating && results.length === 0 && (
            <div className="ptg-footer">
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={() => setStep(2)}
              >
                <ChevronLeft size={15} /> Назад к дизайну
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--primary"
                disabled={selected.size === 0}
                onClick={handleGenerate}
              >
                <Sparkles size={15} /> Сгенерировать {selected.size} фото
              </button>
            </div>
          )}

          {(generating || results.length > 0) && (
            <div className="ptg-progress">
              <div className="ptg-progress__head">
                <span>
                  {generating
                    ? `Генерация: ${progress.done} из ${progress.total}`
                    : `Готово: ${results.filter((r) => r.ok).length} из ${results.length}`}
                </span>
                {generating && <Loader2 size={15} className="animate-spin" />}
              </div>
              <div className="ptg-progress__bar">
                <div
                  className="ptg-progress__fill"
                  style={{
                    width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%`,
                  }}
                />
              </div>
              <div className="ptg-results">
                {results.map((r) => (
                  <div
                    key={r.productId}
                    className={`ptg-result${r.ok ? " ptg-result--ok" : " ptg-result--err"}`}
                  >
                    {r.ok ? <Check size={14} /> : <X size={14} />}
                    <span className="ptg-result__name">{r.name}</span>
                    {r.ok && r.url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={toSameOriginMediaUrl(r.url)} alt="" loading="lazy" decoding="async" />
                    ) : (
                      <span className="ptg-result__errtext">{r.error}</span>
                    )}
                  </div>
                ))}
              </div>
              {!generating && (
                <div className="ptg-footer" style={{ border: 0, padding: 0 }}>
                  <Link
                    href={`/${adminPath}/products`}
                    className="admin-btn admin-btn--primary"
                    prefetch={false}
                  >
                    Готово — к товарам <ChevronRight size={15} />
                  </Link>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
