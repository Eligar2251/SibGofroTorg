"use client";

// =========================================================
// FILE: src/components/admin/ImageCropModal.tsx
// Кадрирование фото перед загрузкой: рамка 16:10, зум кнопками
// и ползунком («отдалить / приблизить»), перетаскивание мышью.
// Результат — PNG (прозрачность сохраняется).
//
// Зум НЕ привязан к размеру фото: отдалять можно меньше «вписания
// в кадр» — картинка уменьшается вплоть до полей за рамкой (для PNG
// с прозрачным фоном это нормально, поля остаются прозрачными).
// =========================================================

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Minus, Plus, X } from "lucide-react";

/** Логический размер кадра (совпадает с превью 16:10 в редакторе). */
const FRAME_W = 480;
const FRAME_H = 300;
/** Размер результата, px. */
const OUT_W = 1600;
const OUT_H = 1000;
// Фиксированный предел отдаления, без привязки к размеру фото:
// на 20% картинка спокойно меньше кадра, поля остаются прозрачными.
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 4;

/**
 * Позиция картинки по одной оси: картинка может быть и больше, и меньше
 * кадра. Держим её в пределах кадра, но не заставляем закрывать его целиком.
 */
function clampAxis(pos: number, frameLen: number, drawLen: number): number {
  const lo = Math.min(0, frameLen - drawLen);
  const hi = Math.max(0, frameLen - drawLen);
  return Math.min(hi, Math.max(lo, pos));
}

/** Размеры картинки на холсте при данном зуме. */
function drawSize(img: HTMLImageElement, zoom: number) {
  // base — «cover»-масштаб: при zoom=1 картинка закрывает кадр. Зум
  // масштабируется вокруг него, но вниз не ограничен «вписанием».
  const base = Math.max(FRAME_W / img.naturalWidth, FRAME_H / img.naturalHeight);
  const scale = base * zoom;
  return { dw: img.naturalWidth * scale, dh: img.naturalHeight * scale };
}

interface Point {
  x: number;
  y: number;
}

export function ImageCropModal({
  file,
  title,
  onConfirm,
  onCancel,
}: {
  file: File;
  title?: string;
  onConfirm: (cropped: File) => void;
  onCancel: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<{ origin: Point; offset: Point } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<Point>({ x: 0, y: 0 });
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img || !img.naturalWidth) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { dw, dh } = drawSize(img, zoom);
    const ox = clampAxis(offset.x, FRAME_W, dw);
    const oy = clampAxis(offset.y, FRAME_H, dh);
    ctx.clearRect(0, 0, FRAME_W, FRAME_H);
    ctx.drawImage(img, ox, oy, dw, dh);
  }, [zoom, offset]);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      setZoom(1);
      setOffset({ x: 0, y: 0 });
      draw();
    };
    img.onerror = () => setLoadError(true);
    img.src = url;
    return () => {
      URL.revokeObjectURL(url);
      imgRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  useEffect(() => {
    draw();
  }, [draw]);

  function clampOffset(next: Point, z: number): Point {
    const img = imgRef.current;
    if (!img) return next;
    const { dw, dh } = drawSize(img, z);
    return {
      x: clampAxis(next.x, FRAME_W, dw),
      y: clampAxis(next.y, FRAME_H, dh),
    };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
    dragRef.current = { origin: { x: e.clientX, y: e.clientY }, offset };
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    setOffset(
      clampOffset(
        {
          x: drag.offset.x + (e.clientX - drag.origin.x),
          y: drag.offset.y + (e.clientY - drag.origin.y),
        },
        zoom
      )
    );
  }

  function handlePointerUp() {
    dragRef.current = null;
  }

  function changeZoom(next: number) {
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(next * 100) / 100));
    setZoom(clamped);
    setOffset((prev) => clampOffset(prev, clamped));
  }

  function handleConfirm() {
    const img = imgRef.current;
    if (!img || !img.naturalWidth) return;
    setBusy(true);
    try {
      const base = Math.max(FRAME_W / img.naturalWidth, FRAME_H / img.naturalHeight);
      const s = base * zoom;
      const ox = clampAxis(offset.x, FRAME_W, img.naturalWidth * s);
      const oy = clampAxis(offset.y, FRAME_H, img.naturalHeight * s);
      const out = document.createElement("canvas");
      out.width = OUT_W;
      out.height = OUT_H;
      const ctx = out.getContext("2d");
      if (!ctx) return;
      // Регион кадра в пикселях исходника.
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(
        img,
        -ox / s,
        -oy / s,
        FRAME_W / s,
        FRAME_H / s,
        0,
        0,
        OUT_W,
        OUT_H
      );
      out.toBlob(
        (blob) => {
          setBusy(false);
          if (!blob) return;
          const baseName = (file.name || "image").replace(/\.[a-z0-9]+$/i, "");
          onConfirm(new File([blob], `${baseName}-crop.png`, { type: "image/png" }));
        },
        "image/png"
      );
    } catch {
      setBusy(false);
    }
  }

  return (
    <div className="cbxa-modal-overlay" role="dialog" aria-modal="true">
      <div className="cbxa-modal">
        <div className="cbxa-modal__head">
          <h3>{title || "Кадрирование фото"}</h3>
          <button
            type="button"
            className="cbxa-btn cbxa-btn--icon"
            aria-label="Закрыть"
            onClick={onCancel}
          >
            <X size={15} />
          </button>
        </div>

        {loadError ? (
          <p className="cbxa-modal__hint">
            Не удалось открыть изображение. Попробуйте другой файл.
          </p>
        ) : (
          <>
            <div className="cbxa-crop-stage">
              <canvas
                ref={canvasRef}
                width={FRAME_W}
                height={FRAME_H}
                className="cbxa-crop-canvas"
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
              />
            </div>

            <div className="cbxa-crop-zoom">
              <button
                type="button"
                className="cbxa-btn cbxa-btn--icon"
                aria-label="Отдалить"
                title="Отдалить"
                onClick={() => changeZoom(zoom - 0.1)}
                disabled={zoom <= MIN_ZOOM}
              >
                <Minus size={14} />
              </button>
              <input
                type="range"
                min={MIN_ZOOM}
                max={MAX_ZOOM}
                step={0.01}
                value={zoom}
                aria-label="Масштаб"
                onChange={(e) => changeZoom(Number(e.target.value))}
              />
              <button
                type="button"
                className="cbxa-btn cbxa-btn--icon"
                aria-label="Приблизить"
                title="Приблизить"
                onClick={() => changeZoom(zoom + 0.1)}
                disabled={zoom >= MAX_ZOOM}
              >
                <Plus size={14} />
              </button>
              <span className="cbxa-crop-zoom__val">{Math.round(zoom * 100)}%</span>
            </div>

            <p className="cbxa-modal__hint">
              Ползунок или кнопки «− / +» — отдалить или приблизить фото,
              перетаскивание мышью — сдвинуть в кадре. Отдалять можно меньше
              размера кадра: фото уменьшится, а пустые поля останутся
              прозрачными (результат — PNG, прозрачность не теряется).
            </p>
          </>
        )}

        <div className="cbxa-modal__actions">
          <button type="button" className="cbxa-btn" onClick={onCancel}>
            Отмена
          </button>
          <button
            type="button"
            className="cbxa-btn cbxa-btn--primary"
            onClick={handleConfirm}
            disabled={busy || loadError}
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : null}
            Кадрировать и загрузить
          </button>
        </div>
      </div>
    </div>
  );
}
