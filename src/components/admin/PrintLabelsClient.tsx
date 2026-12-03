// =========================================================
// FILE: src/components/admin/PrintLabelsClient.tsx
// Клиентская часть страницы массовой печати этикеток
// (штрихкоды EAN-13 и/или QR).
//
// Режимы печати:
// • sheet (лист A4): квадратные этикетки 4×4 / 5×5 / 6×6 см,
//   сетка repeat(N, M), печатаются на обычном принтере/листе —
//   НЕСКОЛЬКО этикеток на одном листе.
// • tape (этикетка 40×60 мм = 6×4 см, альбомная): для термопринтера
//   этикеток (Xprinter XP-365B, Brother, MUNBYN, Mercury и т.п.).
//   ОДНА этикетка = ОДНА страница печати = ОДИН код:
//   @page { size: 60mm 40mm; margin: 0 } + разрыв страницы после
//   каждой этикетки. Так драйвер принтера получает ровно одну
//   этикетку на одну физическую отрывную этикетку.
// • brand (фирменная этикетка СибГофроТорг, 60×40 мм — ГОРИЗОНТАЛЬНАЯ,
//   та же физическая этикетка 6×4 см): брендированный бланк с логотипом,
//   адресом и QR-кодом сайта. 1 этикетка = 1 страница 60×40 мм, как
//   у «tape»; раскладка — две колонки (текст слева, QR справа).
//
// Что печатаем — переключатель «Код»:
// • barcode (по умолчанию): обычный штрихкод EAN-13 — постоянный
//   код товара из БД. Сканируется камерой телефона и любым
//   USB-сканером, надёжнее QR.
// • qr: QR-код со ссылкой на товар (старое поведение этикеток).
//
// Правило @page зависит от режима, поэтому оно НЕ в admin.css,
// а инъектируется отсюда тегом <style> (см. ниже в разметке).
//
// Состав этикетки (в обоих режимах) настраивается тумблерами
// «На этикетке»: Название / Цена / Размеры — можно оставить
// один голый код. Размеры берутся из карточки товара (Д×Ш[×В] мм)
// и печатаются только там, где они заданы.
//
// Дополнительно — строка «Партия от N шт» (ценник партии):
// пресеты 1 / 1000 / 2000 и 3 / 4 / 5 плюс своё число. Включается
// блоком «Партия от:» и печатается на каждой этикетке в обоих режимах.
// =========================================================

"use client";

/* eslint-disable @next/next/no-img-element -- SVG codes must be rendered at native vector URLs for print fidelity. */

import { formatProductSize } from "@/lib/product-size";
import {
  DEFAULT_TAPE_TEXT,
  TAPE_FONT_LIMITS,
  clampTapeFont,
  loadTapeTextSettings,
  mergeTapeOverride,
  resetTapeOverrideFonts,
  resolveTapeFonts,
  resolveTapeSizes,
  resolveTapeTitle,
  saveTapeTextSettings,
  type TapeTextOverride,
  type TapeTextSettings,
} from "@/lib/print-label-text";
import { useEffect, useMemo, useState } from "react";
import {
  Printer,
  Search,
  Filter,
  Square,
  CheckSquare,
  ScanLine,
  LayoutGrid,
  Type,
  Tag,
  Ruler,
  Barcode,
  QrCode,
  Boxes,
  Ban,
  Loader2,
  X,
} from "lucide-react";

type Product = {
  id: string;
  name: string;
  slug: string;
  sku: string | null;
  price: number | null;
  inStock: boolean;
  barcode: string;
  qrSlug: string;
  categoryId: string | null;
  dimensionLength: number | null;
  dimensionWidth: number | null;
  dimensionHeight: number | null;
  dimensionUnit: string | null;
  dimensionValues?: import("@/lib/dimension-profiles").DimensionValue[] | null;
};

interface Props {
  products: Product[];
  categories: { id: string; name: string }[];
  selectedCategory: string;
  query: string;
  adminPath: string;
  companyAddress: string;
  brandQrDataUrl: string;
}

/** Режим печати. */
type PrintMode = "sheet" | "tape" | "single" | "brand";
/** Высота «одиночной» этикетки-полоски, мм (5–7 см). */
type SingleHeight = 50 | 60 | 70;
/** Размер этикетки на листе A4 (квадратные). */
type SheetSize = "4x4" | "5x5" | "6x6";
/** Какой код печатать на этикетке. «none» — без кода: только текст. */
type CodeType = "barcode" | "qr" | "none";

const fmt = (n: number) => n.toLocaleString("ru-RU");

function formatBarcode(s: string): string {
  if (s.length !== 13) return s;
  return `${s.slice(0, 3)} ${s.slice(3, 7)} ${s.slice(7, 12)} ${s.slice(12)}`;
}

/**
 * Размеры товара для этикетки: «Д×Ш[×В] мм», как на странице товара
 * в каталоге (catalog/product/[slug]). Нужны минимум Д и Ш.
 */
function formatDims(p: Product): string | null {
  if (p.dimensionValues?.length) return formatProductSize(p, "any");
  const L = p.dimensionLength;
  const W = p.dimensionWidth;
  if (!L || !W) return null;
  const H = p.dimensionHeight;
  return `${L}×${W}${H ? `×${H}` : ""} ${p.dimensionUnit || "мм"}`;
}

// ── Размеры этикеток на листе A4 ──
// Квадратные 4×4, 5×5, 6×6 см. На листе A4 (210×297 мм) с полями
// 8 мм (см. @page margin) — рабочая зона 194×281 мм. Раскладка:
//   4×4 см → 4×6 = 24 шт/лист
//   5×5 см → 3×5 = 15 шт/лист
//   6×6 см → 3×4 = 12 шт/лист
const SHEET_DIM: Record<
  SheetSize,
  {
    sideCm: number;
    cols: number;
    rows: number;
    qrSize: number;
    bcHeight: number;
    /** Высота штрихов, когда штрихкод — основной код этикетки. */
    bcMainMm: number;
  }
> = {
  "4x4": { sideCm: 4, cols: 4, rows: 6, qrSize: 170, bcHeight: 30, bcMainMm: 18 },
  "5x5": { sideCm: 5, cols: 3, rows: 5, qrSize: 210, bcHeight: 36, bcMainMm: 22 },
  "6x6": { sideCm: 6, cols: 3, rows: 4, qrSize: 250, bcHeight: 42, bcMainMm: 26 },
};

// ── Размеры отрывной этикетки на термопринтере (Xprinter XP-365B) ──
// Отрывная этикетка печатается АЛЬБОМНО: ширина × высота.
//
// Каждая этикетка — ОТДЕЛЬНАЯ физическая: страница печати ровно по
// размеру этикетки, поля 0, содержимое по центру, один товар на одну
// этикетку. Размер выбирает человек — под свой рулон:
//
//   6×4 см (40×60 мм) — обычная наклейка Xprinter/Brother/MUNBYN;
//   58×40 мм          — вторая по популярности лента;
//   4×6 дюйма         — крупная этикетка (102×152 мм) на маленьком
//                       термопринтере: там нужен большой код.
//
// Раскладка — колонка по центру: название сверху, код по центру,
// цена под кодом. Код — штрихкод EAN-13 (по умолчанию) или QR, см.
// переключатель «Код». Оба приходят в SVG: на термопечати 203 dpi
// вектор даёт идеально ровные штрихи/модули, поэтому код пробивается
// с первого раза. qrSize — только width/height атрибуты <img> для
// резервирования места в лейауте (этикетки не «прыгают» до загрузки
// картинки). См. .qrprint__tape-qr / .qrprint__tape-bc в admin.css.
export type TapeSize = "60x40" | "58x40" | "102x152";

const TAPE_SIZES: Record<
  TapeSize,
  {
    /** Подпись в переключателе размера. */
    label: string;
    /** Что показываем в подсказке: «40×60 мм». */
    sizeText: string;
    widthMm: number;
    heightMm: number;
    /** Сторона QR-кода, мм. */
    codeMm: number;
    /** Сторона QR-кода, когда на этикетке много текста, мм. */
    codeCompactMm: number;
    /** Ширина штрихкода, мм. */
    bcWidthMm: number;
    /** Максимальная высота штрихкода, мм. */
    bcMaxMm: number;
    /** Во сколько раз больше кегль текста. */
    fontScale: number;
  }
> = {
  "60x40": {
    label: "6×4 см",
    sizeText: "40×60 мм",
    widthMm: 60,
    heightMm: 40,
    codeMm: 26,
    codeCompactMm: 22,
    bcWidthMm: 54,
    bcMaxMm: 24,
    fontScale: 1,
  },
  "58x40": {
    label: "58×40 мм",
    sizeText: "58×40 мм",
    widthMm: 58,
    heightMm: 40,
    codeMm: 24,
    codeCompactMm: 20,
    bcWidthMm: 52,
    bcMaxMm: 22,
    fontScale: 1,
  },
  "102x152": {
    label: "4×6 дюйма",
    sizeText: "102×152 мм (4×6 дюйма)",
    widthMm: 102,
    heightMm: 152,
    codeMm: 52,
    codeCompactMm: 44,
    bcWidthMm: 92,
    bcMaxMm: 48,
    fontScale: 1.8,
  },
};

const TAPE_DIM = {
  widthMm: 60,
  heightMm: 40,
  qrSize: 280,
};

// Пресеты строки «Партия от N шт» на этикетке: типовые ценники
// (от 1 / от 1000 / от 2000) и штучные партии (от 3 / 4 / 5).
const BATCH_PRESETS = [1, 1000, 2000, 3, 4, 5];

// ── Правило @page — зависит от режима печати ──
// Инъектируем CSS тегом <style>, потому что статический @page в
// admin.css не умеет переключаться между режимами (второй @page
// всегда перебивал первый и ломал A4-печать).
//   sheet → лист A4 с полями 8 мм (несколько этикеток на листе)
//   tape  → страница = ровно одна этикетка выбранного размера,
//           поля 0, а разрывы страниц гарантируют 1 код на 1 этикетку.
//   brand → фирменная этикетка: 60×40 мм (альбомная, как и «tape»),
//           1 этикетка = 1 страница.
function pageCss(mode: PrintMode, tapeSize: TapeSize = "60x40"): string {
  const tape = TAPE_SIZES[tapeSize] ?? TAPE_SIZES["60x40"];
  if (mode === "tape") {
    return `@media print { @page { size: ${tape.widthMm}mm ${tape.heightMm}mm; margin: 0; } }`;
  }
  // Фирменная этикетка — тоже альбомная (горизонтальная) 60×40 мм:
  // вертикальная 40×60 выходила боком относительно ленты, поэтому
  // страница и сама этикетка совпадают по ориентации с «tape».
  if (mode === "brand") return "@media print { @page { size: 60mm 40mm; margin: 0; } }";
  return "@media print { @page { size: A4; margin: 8mm; } }";
  // «single» печатается на обычном листе A4 (как sheet) — одна
  // полоска на страницу, разрывы страниц по CSS (.qrprint__single).
}

export function PrintLabelsClient({
  products,
  categories,
  selectedCategory: initialCat,
  query: initialQ,
  companyAddress,
  brandQrDataUrl,
}: Props) {
  const [cat, setCat] = useState<string>(initialCat);
  const [q, setQ] = useState<string>(initialQ);
  const [mode, setMode] = useState<PrintMode>("sheet");
  const [size, setSize] = useState<SheetSize>("4x4");
  /** Размер отрывной этикетки на термопринтере — под свой рулон. */
  const [tapeSize, setTapeSize] = useState<TapeSize>("60x40");
  const tapeDim = TAPE_SIZES[tapeSize] ?? TAPE_SIZES["60x40"];
  // ── Режим «одна на лист» (wide strip 194×N мм) ──
  // Одна этикетка = одна страница A4. Внутри — только то, что
  // включено тумблерами: название обязательно, цена/размеры/штрихкод —
  // по выбору. Высота 5–7 см, чтобы «всё умещалось».
  const [singleHeight, setSingleHeight] = useState<SingleHeight>(60);
  const [showBarcode, setShowBarcode] = useState(true);
  // Какой код печатать. По умолчанию — обычный штрихкод EAN-13:
  // сканируется надёжнее и быстрее QR (в т.ч. USB-сканерами,
  // которые QR не читают), и именно его формат хранится в БД.
  const [codeType, setCodeType] = useState<CodeType>("barcode");
  // ── Что печатать на этикетке ПОМИМО QR-кода ──
  // Название / цена / размеры — включаются отдельными тумблерами.
  // По умолчанию всё включено (как было раньше).
  const [showName, setShowName] = useState(true);
  const [showPrice, setShowPrice] = useState(true);
  const [showSizes, setShowSizes] = useState(true);
  const [printPreparing, setPrintPreparing] = useState(false);
  // ── Партия от N шт ──
  // Ценники-тикеры под термопринтер: на этикетке печатается строка
  // «Партия от N шт» (просто слово и число). Пресеты: 1 / 1000 / 2000
  // и 3 / 4 / 5 — плюс своё число. null = строка не печатается.
  const [batch, setBatch] = useState<number | null>(null);
  const [batchCustom, setBatchCustom] = useState("");
  const [brandCopies, setBrandCopies] = useState(1);
  // ── Текстовая этикетка 40×60: общие кегли и правки текстов ──
  const [tapeText, setTapeText] = useState<TapeTextSettings>(() =>
    loadTapeTextSettings()
  );
  // Правки по товарам: свой текст и свой кегль у каждой этикетки —
  // так же, как в этикетках ящиков на листе A4.
  const [tapeOverrides, setTapeOverrides] = useState<
    Record<string, TapeTextOverride>
  >({});
  const [selected, setSelected] = useState<Set<string>>(() => {
    // По умолчанию отмечены все видимые и в наличии
    return new Set(
      products.filter((p) => p.inStock).map((p) => p.id)
    );
  });

  // Фильтрация
  const filtered = useMemo(() => {
    return products.filter((p) => {
      if (cat && p.categoryId !== cat) return false;
      if (q) {
        const needle = q.toLowerCase();
        const haystack = `${p.name} ${p.sku || ""} ${p.barcode}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
  }, [products, cat, q]);

  function toggleAll(on: boolean) {
    if (on) {
      setSelected(new Set(filtered.map((p) => p.id)));
    } else {
      setSelected(new Set());
    }
  }

  /** Текст этикетки 40×60: правка человека, иначе — карточка товара. */
  function tapeTextOf(p: Product): { title: string; sizes: string } {
    const override = tapeOverrides[p.id];
    return {
      title: resolveTapeTitle(override, p.name),
      sizes: resolveTapeSizes(override, formatDims(p) ?? ""),
    };
  }

  /** Кегли этикетки 40×60: свои у этикетки, иначе общие. */
  function tapeFontsOf(p: Product): { name: number; sizes: number } {
    return resolveTapeFonts(tapeOverrides[p.id], tapeText);
  }

  function setTapeOverride(p: Product, patch: Partial<TapeTextOverride>) {
    setTapeOverrides((prev) => ({
      ...prev,
      [p.id]: mergeTapeOverride(prev[p.id], patch),
    }));
  }

  /** Вернуть общие кегли этой этикетке. */
  function resetTapeFonts(p: Product) {
    setTapeOverrides((prev) => ({
      ...prev,
      [p.id]: resetTapeOverrideFonts(prev[p.id]),
    }));
  }

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const selectedProducts = filtered.filter((p) => selected.has(p.id));
  const dim = mode === "sheet" ? SHEET_DIM[size] : null;

  // При монтировании снимаем фокус с авто-инпутов, чтобы они не
  // получали синюю рамку при печати.
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.body.classList.add("qrprint-mode");
    return () => document.body.classList.remove("qrprint-mode");
  }, []);

  // Кегли текстовой этикетки 40×60 переживают перезагрузку страницы.
  useEffect(() => {
    saveTapeTextSettings(tapeText);
  }, [tapeText]);

  async function handlePrint() {
    if (printPreparing || (mode === "brand" ? brandCopies < 1 : selectedProducts.length === 0)) return;
    setPrintPreparing(true);
    try {
      // Диалог печати иногда открывался раньше, чем браузер успевал получить
      // SVG штрихкодов/QR. В предпросмотре тогда оставался только белый лист.
      // Ждём шрифты и все изображения именно из печатной области.
      if (document.fonts?.ready) await document.fonts.ready;
      const root = document.querySelector<HTMLElement>(
        mode === "tape"
          ? ".qrprint__tape"
          : mode === "brand"
            ? ".qrprint__brand"
            : mode === "single"
              ? ".qrprint__single"
              : ".qrprint__sheet"
      );
      const images = Array.from(root?.querySelectorAll("img") || []);
      await Promise.all(
        images.map(
          (image) =>
            new Promise<void>((resolve) => {
              if (image.complete && image.naturalWidth > 0) {
                image.decode().catch(() => undefined).finally(resolve);
                return;
              }
              const done = () => resolve();
              image.addEventListener("load", done, { once: true });
              image.addEventListener("error", done, { once: true });
              window.setTimeout(done, 8000);
            })
        )
      );
      // Два кадра нужны Chromium, чтобы пересчитать print-media layout
      // после загрузки SVG перед созданием предпросмотра.
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );
      window.print();
    } finally {
      setPrintPreparing(false);
    }
  }

  return (
    <div className="qrprint">
      {/* @page зависит от режима: A4 (лист, много этикеток) или
          60×40 мм (термоэтикетка, ровно 1 код на страницу/этикетку).
          Статический @page в admin.css так переключать нельзя —
          поэтому инъектируем отсюда. */}
      <style>{pageCss(mode, tapeSize)}</style>
      <div className="qrprint__filters no-print">
          <div className="qrprint__filter-row" style={{ display: mode === "brand" ? "none" : undefined }}>
          <div className="qrprint__filter">
            <Filter size={14} />
            <select
              value={cat}
              onChange={(e) => setCat(e.target.value)}
              className="qrprint__select"
            >
              <option value="">Все категории ({products.length})</option>
              {categories.map((c) => {
                const count = products.filter(
                  (p) => p.categoryId === c.id
                ).length;
                return (
                  <option key={c.id} value={c.id}>
                    {c.name} ({count})
                  </option>
                );
              })}
            </select>
          </div>
          <div className="qrprint__search">
            <Search size={14} />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Поиск по названию / SKU / штрихкоду"
            />
          </div>
        </div>
        <div className="qrprint__toolbar">
          {mode !== "brand" && (
            <div className="qrprint__counts">
              <strong>{filtered.length}</strong> найдено · выбрано{" "}
              <strong>{selectedProducts.length}</strong>
            </div>
          )}
          <div className="qrprint__seg">
            {mode !== "brand" && (
              <>
            <button
              type="button"
              onClick={() => toggleAll(true)}
              className="qrprint__seg-btn"
            >
              Все
            </button>
            <button
              type="button"
              onClick={() => toggleAll(false)}
              className="qrprint__seg-btn"
            >
              Снять
            </button>
            <span className="qrprint__seg-divider" />
              </>
            )}
            {/* ── Переключатель режима печати: лист / лента ── */}
            <span className="qrprint__seg-label">Режим:</span>
            <button
              type="button"
              onClick={() => setMode("sheet")}
              className={`qrprint__seg-btn${
                mode === "sheet" ? " qrprint__seg-btn--active" : ""
              }`}
              title="Лист A4 с сеткой этикеток — несколько штук на листе"
            >
              <LayoutGrid size={12} /> Лист A4
            </button>
            <button
              type="button"
              onClick={() => setMode("tape")}
              className={`qrprint__seg-btn${
                mode === "tape" ? " qrprint__seg-btn--active" : ""
              }`}
              title="Термопринтер этикеток (Xprinter XP-365B и др.): отрывная этикетка 40×60 мм альбомная (6×4 см), один код на этикетку"
            >
              <ScanLine size={12} /> Этикетка 40×60
            </button>
            <button
              type="button"
              onClick={() => setMode("brand")}
              className={`qrprint__seg-btn${
                mode === "brand" ? " qrprint__seg-btn--active" : ""
              }`}
              title="Фирменная термоэтикетка 40×60 мм альбомная (6×4 см): СибГофроТорг, адрес и QR-код сайта — печатается горизонтально"
            >
              <QrCode size={12} /> Фирменная 40×60
            </button>
            <button
              type="button"
              onClick={() => setMode("single")}
              className={`qrprint__seg-btn${
                mode === "single" ? " qrprint__seg-btn--active" : ""
              }`}
              title="Одна широкая этикетка на страницу A4 (19 см × 5–7 см): название и по выбору цена, размеры и штрихкод"
            >
              <Ruler size={12} /> Одна на лист
            </button>
            <span className="qrprint__seg-divider" />
            {mode !== "brand" && (
              <>
            {/* ── Какой код печатать: обычный штрихкод (EAN-13,
                 по умолчанию — сканируется надёжнее) или QR ── */}
            <span className="qrprint__seg-label">Код:</span>
            <button
              type="button"
              onClick={() => setCodeType("barcode")}
              className={`qrprint__seg-btn${
                codeType === "barcode" ? " qrprint__seg-btn--active" : ""
              }`}
              title="Обычный штрихкод EAN-13 — тот самый постоянный код товара из БД. Читается камерой и любым USB-сканером"
            >
              <Barcode size={12} /> Штрихкод
            </button>
            <button
              type="button"
              onClick={() => setCodeType("qr")}
              className={`qrprint__seg-btn${
                codeType === "qr" ? " qrprint__seg-btn--active" : ""
              }`}
              title="QR-код со ссылкой на товар (старый формат этикеток)"
            >
              <QrCode size={12} /> QR-код
            </button>
            <button
              type="button"
              onClick={() => setCodeType("none")}
              className={`qrprint__seg-btn${
                codeType === "none" ? " qrprint__seg-btn--active" : ""
              }`}
              title="Без кода: на этикетке остаётся только название и размер — по центру, сверху название, снизу размер"
            >
              <Ban size={12} /> Без кода
            </button>
            {mode === "sheet" && (
              <>
                <span className="qrprint__seg-divider" />
                <span className="qrprint__seg-label">Размер:</span>
                {(["4x4", "5x5", "6x6"] as SheetSize[]).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setSize(s)}
                    className={`qrprint__seg-btn${
                      size === s ? " qrprint__seg-btn--active" : ""
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </>
            )}
            {mode === "single" && (
              <>
                <span className="qrprint__seg-divider" />
                <span className="qrprint__seg-label">Высота:</span>
                {([50, 60, 70] as SingleHeight[]).map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => setSingleHeight(h)}
                    className={`qrprint__seg-btn${
                      singleHeight === h ? " qrprint__seg-btn--active" : ""
                    }`}
                    title={`Этикетка 194×${h} мм`}
                  >
                    {h / 10} см
                  </button>
                ))}
              </>
            )}
            {mode === "tape" && (
              <>
                {/* ── Размер отрывной этикетки: под свой рулон ──
                    Страница печати равна размеру этикетки, поэтому
                    размер выбирает человек, а не приложение. */}
                <span className="qrprint__seg-divider" />
                <span className="qrprint__seg-label">Размер:</span>
                {(Object.keys(TAPE_SIZES) as TapeSize[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTapeSize(key)}
                    className={`qrprint__seg-btn${
                      tapeSize === key ? " qrprint__seg-btn--active" : ""
                    }`}
                    title={`Этикетка ${TAPE_SIZES[key].sizeText} — отдельная страница печати на каждую этикетку`}
                  >
                    {TAPE_SIZES[key].label}
                  </button>
                ))}
              </>
            )}
              </>
            )}
          </div>
          {/* ── Состав этикетки: что печатать ПОМИМО QR ──
              Три независимых тумблера. Работают для обоих режимов
              (лист A4 и термоэтикетка 40×60). */}
          {mode !== "brand" && (
          <div className="qrprint__seg" role="group" aria-label="Что печатать помимо QR-кода">
            <span className="qrprint__seg-label">На этикетке:</span>
            <button
              type="button"
              onClick={() => setShowName((v) => !v)}
              className={`qrprint__seg-btn${
                showName ? " qrprint__seg-btn--active" : ""
              }`}
              title="Название товара на этикетке"
            >
              <Type size={12} /> Название
            </button>
            <button
              type="button"
              onClick={() => setShowPrice((v) => !v)}
              className={`qrprint__seg-btn${
                showPrice ? " qrprint__seg-btn--active" : ""
              }`}
              disabled={mode === "tape" && codeType === "none"}
              title={
                mode === "tape" && codeType === "none"
                  ? "Без кода на этикетке печатается только название и размер — цена не выводится"
                  : "Цена на этикетке"
              }
            >
              <Tag size={12} /> Цена
            </button>
            <button
              type="button"
              onClick={() => setShowSizes((v) => !v)}
              className={`qrprint__seg-btn${
                showSizes ? " qrprint__seg-btn--active" : ""
              }`}
              title="Габариты Д×Ш×В на этикетке (печатаются, только если размеры заданы в карточке товара)"
            >
              <Ruler size={12} /> Размеры
            </button>
            {/* Штрихкод выключается только в режиме «одна на лист»:
                на ленте/в сетке код — сама суть этикетки. */}
            {mode === "single" && (
              <button
                type="button"
                onClick={() => setShowBarcode((v) => !v)}
                className={`qrprint__seg-btn${
                  showBarcode ? " qrprint__seg-btn--active" : ""
                }`}
                title="Штрихкод EAN-13 на этикетке (в режиме «одна на лист»)"
              >
                <Barcode size={12} /> Штрихкод
              </button>
            )}
          </div>
          )}
          {/* ── Партия от N шт: строка «Партия от N шт» на каждой
              этикетке. Пресеты под типовые ценники + своё число.
              Работает в обоих режимах (лист A4 и термоэтикетка). */}
          {mode !== "brand" && (
          <div className="qrprint__seg" role="group" aria-label="Партия от скольких штук">
            <span className="qrprint__seg-label">
              <Boxes size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
              Партия от:
            </span>
            {BATCH_PRESETS.map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => {
                  setBatch(batch === n ? null : n);
                  setBatchCustom("");
                }}
                className={`qrprint__seg-btn${batch === n ? " qrprint__seg-btn--active" : ""}`}
                title={`Печатать «Партия от ${n} шт» на каждой этикетке`}
              >
                {n}
              </button>
            ))}
            <input
              type="number"
              min={1}
              className="qrprint__batch-input"
              placeholder="своё число"
              value={batchCustom}
              onChange={(e) => {
                const v = e.target.value;
                setBatchCustom(v);
                const n = Math.floor(Number(v));
                setBatch(Number.isFinite(n) && n > 0 ? n : null);
              }}
              title="Свой размер партии — напечатается «Партия от N шт»"
            />
            {batch != null && (
              <button
                type="button"
                className="qrprint__seg-btn qrprint__seg-btn--active"
                onClick={() => {
                  setBatch(null);
                  setBatchCustom("");
                }}
                title="Убрать строку партии с этикетки"
              >
                ✕ Партия от {batch} шт
              </button>
            )}
          </div>
          )}
          {mode === "brand" && (
            <label className="qrprint__brand-copies">
              Количество этикеток
              <input
                type="number"
                min={1}
                max={500}
                value={brandCopies}
                onChange={(event) => {
                  const value = Math.floor(Number(event.target.value));
                  setBrandCopies(Number.isFinite(value) ? Math.max(1, Math.min(500, value)) : 1);
                }}
              />
            </label>
          )}
          <button
            type="button"
            onClick={handlePrint}
            className="qrprint__print-btn"
            disabled={(mode === "brand" ? brandCopies < 1 : selectedProducts.length === 0) || printPreparing}
          >
            {printPreparing ? <Loader2 size={15} className="animate-spin" /> : <Printer size={15} />}
            {printPreparing
              ? "Подготавливаем коды…"
              : `Печатать ${mode === "brand" ? brandCopies : selectedProducts.length} шт`}
          </button>
        </div>
        {mode === "brand" && (
          <div className="qrprint__hint">
            <strong>Фирменная термоэтикетка 40×60 мм — горизонтальная (альбомная, 60×40).</strong>{" "}
            На каждой странице печатаются название компании, адрес и QR-код,
            ведущий на <b>sibgofrotorg.ru</b>. В драйвере выберите размер
            бумаги <b>60×40 мм</b> (она же «6×4 см»), ориентацию —
            <b> «Альбомная»</b>, поля «Нет», масштаб 100% и отключите
            колонтитулы — тогда этикетка ляжет по ширине ленты, а не боком.
          </div>
        )}
        {mode === "tape" && (
          <div className="qrprint__hint">
            {codeType === "none" ? (
              <>
                <strong>
                  Этикетка {tapeDim.sizeText} (альбомная) — только текст:
                  название сверху, размер снизу, блок ровно по центру
                  этикетки.
                </strong>{" "}
                Штрихкод и QR не печатаются. Текст и кегль правите в
                блоке «Тексты этикеток 40×60» ниже — так же, как у
                этикеток ящиков на листе A4. Каждая этикетка печатается
                отдельной страницей ровно {tapeDim.widthMm}×{tapeDim.heightMm} мм.
              </>
            ) : (
              <>
                <strong>
                  Этикетка {tapeDim.sizeText} (альбомная) — один{" "}
                  {codeType === "barcode" ? "штрихкод EAN-13" : "QR-код"} по
                  центру этикетки.
                </strong>{" "}
                Каждая этикетка печатается отдельной страницей ровно{" "}
                {tapeDim.widthMm}×{tapeDim.heightMm} мм: название сверху,{" "}
                {codeType === "barcode" ? "штрихкод" : "QR"}{" "}
                по центру, цена под ним. В диалоге печати выберите ваш
                термопринтер (Xprinter XP-365B / Brother / MUNBYN /
                Mercury), бумагу <strong>{tapeDim.sizeText}</strong>, поля —{" "}
                <strong>«Нет»</strong>, масштаб — <strong>100%</strong> (не «по
                размеру страницы»), колонтитулы — выкл. Если в списке размеров
                нет нужного — выберите <strong>«Размер CSS»</strong> (Firefox,
                Safari) или пункт с этим размером (Chrome): размер страницы
                задан самой страницей, и принтер напечатает ровно этикетку на
                этикетку, без пустых листов между ними. Если этикетки
                «съезжают» — значит в диалоге стоит масштаб или поля: поставьте
                как указано выше.
                {tapeSize === "60x40" && (
                  <>
                    {" "}
                    По умолчанию стоит <strong>6×4 см (40×60 мм)</strong> —
                    это ваша этикетка «4×6» на текущем термопринтере. Размер
                    «4×6 дюйма» — другая, крупная этикетка (102×152 мм);
                    выбирайте её, только если у вас именно такая лента.
                  </>
                )}
                {codeType === "barcode" && (
                  <>
                    {" "}
                    Штрихкод — тот же постоянный EAN-13, что хранится в
                    карточке товара: перепечатка этикетки не меняет сам код.
                  </>
                )}
              </>
            )}
          </div>
        )}
        {mode === "single" && (
          <div className="qrprint__hint">
            <strong>
              Одна широкая этикетка на страницу A4: 19×
              {singleHeight / 10} см.
            </strong>{" "}
            Слева название, по выбору — размеры, строка партии, цена и
            штрихкод EAN-13 (включается тумблером «На этикетке»). Каждая
            этикетка печатается отдельной страницей с полями листа —
            режется по краям. В диалоге печати: бумага <strong>A4</strong>,
            масштаб <strong>100%</strong>, колонтитулы выкл.
          </div>
        )}
      </div>

      <div className="qrprint__list no-print" style={{ display: mode === "brand" ? "none" : undefined }}>
        {filtered.length === 0 && (
          <div className="qrprint__empty">Ничего не найдено по фильтру</div>
        )}
        {filtered.map((p) => (
          <label
            key={p.id}
            className={`qrprint__row${
              selected.has(p.id) ? " qrprint__row--on" : ""
            }${!p.inStock ? " qrprint__row--out" : ""}`}
          >
            <span className="qrprint__check">
              {selected.has(p.id) ? (
                <CheckSquare size={16} />
              ) : (
                <Square size={16} />
              )}
            </span>
            <input
              type="checkbox"
              checked={selected.has(p.id)}
              onChange={() => toggle(p.id)}
              className="qrprint__cb"
            />
            <span className="qrprint__row-name">{p.name}</span>
            {p.sku && <span className="qrprint__row-sku">{p.sku}</span>}
            <span className="qrprint__row-price">
              {p.price != null ? `${fmt(p.price)} ₽` : "—"}
            </span>
            <span className="qrprint__row-barcode">
              {formatBarcode(p.barcode)}
            </span>
          </label>
        ))}
      </div>

      {/*
       * ── Тексты этикеток 40×60: правка руками ──
       * Как у этикеток ящиков на листе A4: у каждой этикетки можно
       * поправить название и размер, а также задать свой кегль.
       * Пустое поле = берётся из карточки товара.
       */}
      {mode === "tape" && (
        <section className="qrprint__tape-edit no-print">
          <div className="qrprint__tape-edit__head">
            <Type size={14} />
            <b>Тексты этикеток 40×60</b>
            <span className="qrprint__tape-edit__hint">
              Название и размер можно поправить руками — как у этикеток
              ящиков на листе A4. Пустое поле = берётся из карточки товара.
            </span>
          </div>

          <div className="boxlabel-panel__row">
            <label className="boxlabel-field">
              <span>Название</span>
              <input
                type="number"
                min={TAPE_FONT_LIMITS.nameFontPt[0]}
                max={TAPE_FONT_LIMITS.nameFontPt[1]}
                value={tapeText.nameFontPt}
                onChange={(e) => {
                  // Значение читаем СРАЗУ: React обнуляет currentTarget
                  // после обработчика, а функция-обновление состояния
                  // выполняется позже (в фазе рендера) — внутри неё
                  // currentTarget уже null, и страница падала с
                  // «Раздел не загрузился» (TypeError: currentTarget is null).
                  const raw = e.currentTarget.valueAsNumber;
                  setTapeText((prev) => ({
                    ...prev,
                    nameFontPt: clampTapeFont(raw, "nameFontPt", prev.nameFontPt),
                  }));
                }}
              />
              <small>pt</small>
            </label>
            <label className="boxlabel-field">
              <span>Размер</span>
              <input
                type="number"
                min={TAPE_FONT_LIMITS.sizesFontPt[0]}
                max={TAPE_FONT_LIMITS.sizesFontPt[1]}
                value={tapeText.sizesFontPt}
                onChange={(e) => {
                  // См. выше: currentTarget читаем сразу, до обновления состояния.
                  const raw = e.currentTarget.valueAsNumber;
                  setTapeText((prev) => ({
                    ...prev,
                    sizesFontPt: clampTapeFont(raw, "sizesFontPt", prev.sizesFontPt),
                  }));
                }}
              />
              <small>pt</small>
            </label>
            <button
              type="button"
              className="admin-btn admin-btn--outline"
              onClick={() => setTapeText({ ...DEFAULT_TAPE_TEXT })}
            >
              Сбросить кегли
            </button>
          </div>

          <div className="boxlabel-edit">
            {selectedProducts.map((p) => {
              const override = tapeOverrides[p.id];
              const fonts = tapeFontsOf(p);
              const overridden =
                override?.nameFontPt != null || override?.sizesFontPt != null;
              return (
                <div key={p.id} className="boxlabel-item boxlabel-item--on">
                  <div className="boxlabel-item__head">
                    <span className="boxlabel-item__name">{p.name}</span>
                    {p.sku && (
                      <span className="admin-badge admin-badge--muted">{p.sku}</span>
                    )}
                    {overridden && (
                      <span className="admin-badge">шрифт свой</span>
                    )}
                  </div>
                  <div className="boxlabel-item__form">
                    <div className="boxlabel-item__grid">
                      <div className="admin-field" style={{ marginBottom: 0 }}>
                        <label className="admin-label">
                          Название на этикетке
                        </label>
                        <input
                          className="admin-input"
                          value={override?.title ?? ""}
                          placeholder={p.name}
                          onChange={(e) =>
                            setTapeOverride(p, {
                              title: e.target.value === "" ? null : e.target.value,
                            })
                          }
                        />
                      </div>
                      <div className="admin-field" style={{ marginBottom: 0 }}>
                        <label className="admin-label">
                          Размер на этикетке
                        </label>
                        <input
                          className="admin-input"
                          value={override?.sizes ?? ""}
                          placeholder={formatDims(p) ?? "400×300×200 мм"}
                          onChange={(e) =>
                            setTapeOverride(p, {
                              sizes: e.target.value === "" ? null : e.target.value,
                            })
                          }
                        />
                      </div>
                    </div>

                    <details className="boxlabel-item__fonts">
                      <summary>
                        Шрифты этой этикетки{" "}
                        {overridden ? "(свои)" : "(как у всех)"}
                      </summary>
                      <div className="boxlabel-item__fonts-row">
                        <label className="boxlabel-field boxlabel-field--mini">
                          <span>Название</span>
                          <input
                            type="number"
                            value={fonts.name}
                            onChange={(e) => {
                              // Значение читаем сразу — currentTarget после
                              // обработчика обнуляется (см. общие кегли выше).
                              const raw = e.currentTarget.valueAsNumber;
                              setTapeOverride(p, {
                                nameFontPt: clampTapeFont(
                                  raw,
                                  "nameFontPt",
                                  tapeText.nameFontPt
                                ),
                              });
                            }}
                          />
                        </label>
                        <label className="boxlabel-field boxlabel-field--mini">
                          <span>Размер</span>
                          <input
                            type="number"
                            value={fonts.sizes}
                            onChange={(e) => {
                              // Значение читаем сразу — currentTarget после
                              // обработчика обнуляется (см. общие кегли выше).
                              const raw = e.currentTarget.valueAsNumber;
                              setTapeOverride(p, {
                                sizesFontPt: clampTapeFont(
                                  raw,
                                  "sizesFontPt",
                                  tapeText.sizesFontPt
                                ),
                              });
                            }}
                          />
                        </label>
                        {overridden && (
                          <button
                            type="button"
                            className="admin-btn admin-btn--outline"
                            onClick={() => resetTapeFonts(p)}
                          >
                            <X size={13} /> Как у всех
                          </button>
                        )}
                      </div>
                    </details>
                  </div>
                </div>
              );
            })}
            {!selectedProducts.length && (
              <div className="admin-empty">
                Выберите товары — по каждому можно поправить текст
              </div>
            )}
          </div>
        </section>
      )}

      {/*
       * ── Лист A4 (сетка) ──
       * Табличная сетка: фиксированное число колонок/рядов,
       * все этикетки одинакового квадратного размера, gap между
       * ними — это «линии реза» при печати. Контент этикетки
       * центрирован в своей ячейке.
       */}
      {mode === "sheet" && dim && (
        <div
          className="qrprint__sheet qrprint__sheet--grid"
          style={{
            ["--qr-cols" as string]: String(dim.cols),
            ["--qr-side" as string]: `${dim.sideCm}cm`,
          } as React.CSSProperties}
        >
          {selectedProducts.map((p) => {
            const dims = showSizes ? formatDims(p) : null;
            return (
            <div key={p.id} className="qrprint__label">
              {/* Шапка этикетки: только выбранные тумблерами поля.
                  Если всё выключено — шапку не рисуем вовсе (код
                  займёт всю этикетку). */}
              {(showName || (showPrice && p.price != null) || dims || batch != null) && (
              <div className="qrprint__label-head">
                {showName && (
                  <div className="qrprint__label-name">{p.name}</div>
                )}
                {showPrice && p.price != null && (
                  <div className="qrprint__label-price">
                    {`${fmt(p.price)} ₽`}
                  </div>
                )}
                {batch != null && (
                  <div className="qrprint__label-batch">
                    {`Партия от ${batch} шт`}
                  </div>
                )}
                {dims && (
                  <div className="qrprint__label-dims">{dims}</div>
                )}
              </div>
              )}
              {codeType === "barcode" ? (
                // ── Основной штрихкод: один EAN-13 крупно ──
                // SVG: вектор печатается без растровой интерполяции —
                // штрихи идеально ровные при любом DPI принтера,
                // сканируется с первого раза даже на термобумаге.
                <div className="qrprint__label-code qrprint__label-code--center">
                  <img
                    src={`/api/admin/qr/barcode/${p.id}?format=svg&height=${dim.bcMainMm}`}
                    alt={`Штрихкод ${p.barcode}`}
                    className="qrprint__label-bconly"
                  />
                </div>
              ) : (
                // ── QR-режим (старое поведение): QR + маленький
                //    штрихкод с цифрами под ним ──
                <>
                  <div className="qrprint__label-code">
                    {/* SVG, а не PNG — см. комментарий выше. */}
                    <img
                      src={`/api/admin/qr/${p.id}?format=svg`}
                      alt=""
                      className="qrprint__label-qr"
                      width={dim.qrSize}
                      height={dim.qrSize}
                    />
                  </div>
                  <div className="qrprint__label-code">
                    <img
                      src={`/api/admin/qr/barcode/${p.id}`}
                      alt=""
                      className="qrprint__label-bc"
                      width={dim.qrSize + 20}
                      height={dim.bcHeight}
                    />
                    <div className="qrprint__label-ean">
                      {formatBarcode(p.barcode)}
                    </div>
                  </div>
                </>
              )}
            </div>
            );
          })}
        </div>
      )}

      {/*
       * ── Термоэтикетка 40×60 мм (альбомная, Xprinter XP-365B) ──
       * Вертикальный стек этикеток 60×40 мм. При печати каждая
       * этикетка — ОТДЕЛЬНАЯ страница 60×40 мм (@page инъектируется
       * выше + break-after: page в CSS), поэтому на одну физическую
       * этикетку попадает ровно ОДИН код.
       * Раскладка — классическая для ценников 4×6: всё по ЦЕНТРУ
       * колонкой: название (1 строка) сверху, штрихкод EAN-13 (или
       * QR — переключатель «Код») по центру этикетки, цена под ним.
       */}
      {mode === "tape" && (
        <div
          className="qrprint__tape"
          style={{
            ["--tape-w" as string]: `${tapeDim.widthMm}mm`,
            ["--tape-h" as string]: `${tapeDim.heightMm}mm`,
            // Сторона QR-кода: на крупной этикетке код должен быть
            // крупнее, иначе с камеры телефона не читается.
            ["--tape-code" as string]: `${tapeDim.codeMm}mm`,
            ["--tape-code-compact" as string]: `${tapeDim.codeCompactMm}mm`,
            ["--tape-bc-w" as string]: `${tapeDim.bcWidthMm}mm`,
            ["--tape-bc-max" as string]: `${tapeDim.bcMaxMm}mm`,
            // Во сколько раз больше кегль текста этикетки.
            ["--tape-fs" as string]: String(tapeDim.fontScale),
          } as React.CSSProperties}
        >
          {selectedProducts.map((p) => {
            // Текст этикетки: правка человека, иначе — карточка товара.
            const text = tapeTextOf(p);
            const fonts = tapeFontsOf(p);
            const title = text.title;
            const dims = showSizes ? text.sizes : "";
            // Без кода на этикетке остаётся только текст: название
            // сверху, размер снизу, блок — ровно посередине этикетки.
            const plain = codeType === "none";
            // Много строк (название+цена+размеры или строка партии) —
            // код чуть уменьшаем (compact), чтобы всё гарантированно
            // уместилось на 40 мм высоты и этикетки не «поползли».
            const compact = !plain && showName && showPrice && (!!dims || batch != null);
            return (
            <div
              key={p.id}
              className={`qrprint__tape-label${
                compact ? " qrprint__tape-label--compact" : ""
              }${plain ? " qrprint__tape-label--plain" : ""}`}
            >
              {showName && title.trim() && (
                <div
                  className="qrprint__tape-name"
                  title={title}
                  // На крупной этикетке (4×6″) кегль тоже крупнее —
                  // иначе текст «тонет» в большой пустой рамке.
                  style={{ fontSize: `${fonts.name * tapeDim.fontScale}pt` }}
                >
                  {title}
                </div>
              )}
              {plain ? null : codeType === "barcode" ? (
                // ── Штрихкод на Xprinter 6×4 см ──
                // EAN-13 почти во всю ширину этикетки (54 мм из 60) —
                // читается камерой и USB-сканером. SVG: на 203 dpi
                // термопечати вектор критичен, растянутый PNG терял
                // чёткость штрихов и код не пробивался.
                <img
                  src={`/api/admin/qr/barcode/${p.id}?format=svg&height=${
                    compact ? 14 : 18
                  }`}
                  alt={`Штрихкод ${p.barcode}`}
                  className="qrprint__tape-bc"
                />
              ) : (
                // ── QR на Xprinter (старый формат этикеток) ──
                // SVG — см. комментарий в режиме листа: на термопринтере
                // (203 dpi) векторный QR критичен, растянутый PNG там
                // терял чёткость границ модулей.
                <img
                  src={`/api/admin/qr/${p.id}?format=svg`}
                  alt=""
                  className="qrprint__tape-qr"
                  width={TAPE_DIM.qrSize}
                  height={TAPE_DIM.qrSize}
                />
              )}
              {/* Без кода печатаем только название и размер: цену и
                  строку партии в этом режиме не выводим. */}
              {plain ? null : (
                <>
                  {showPrice && p.price != null && (
                    <div className="qrprint__tape-price">
                      {`${fmt(p.price)} ₽`}
                    </div>
                  )}
                  {batch != null && (
                    <div className="qrprint__tape-batch">
                      {`Партия от ${batch} шт`}
                    </div>
                  )}
                </>
              )}
              {dims && (
                <div
                  className="qrprint__tape-dims"
                  title={dims}
                  style={{ fontSize: `${fonts.sizes * tapeDim.fontScale}pt` }}
                >
                  {dims}
                </div>
              )}
            </div>
            );
          })}
        </div>
      )}

      {/*
       * ── Фирменная этикетка 40×60 мм для термопринтера ──
       * Печатается АЛЬБОМНОЙ (горизонтально): физическая отрывная
       * этикетка 60×40 мм (6×4 см) — так же, как режим «Этикетка
       * 40×60». @page инъектируется выше (pageCss), одна этикетка =
       * одна страница. Раскладка в две колонки: слева логотип-метка,
       * название, слоган и адрес; справа QR сайта, домен и подпись
       * «Наведите камеру». См. .qrprint__brand-* в admin.css.
       */}
      {mode === "brand" && (
        <div className="qrprint__brand">
          {Array.from({ length: brandCopies }, (_, index) => (
            <article className="qrprint__brand-label" key={index}>
              <div className="qrprint__brand-info">
                <div className="qrprint__brand-head">
                  <div className="qrprint__brand-mark" aria-hidden="true">СГТ</div>
                  <div className="qrprint__brand-name">СибГофроТорг</div>
                </div>
                <div className="qrprint__brand-subtitle">ГОФРОТАРА · УПАКОВКА</div>
                <div className="qrprint__brand-rule" />
                <div className="qrprint__brand-address">{companyAddress}</div>
              </div>
              <div className="qrprint__brand-code">
                <img
                  className="qrprint__brand-qr"
                  src={brandQrDataUrl}
                  alt="QR-код сайта sibgofrotorg.ru"
                  width={320}
                  height={320}
                />
                <div className="qrprint__brand-domain">sibgofrotorg.ru</div>
                <div className="qrprint__brand-caption">НАВЕДИТЕ КАМЕРУ</div>
              </div>
            </article>
          ))}
        </div>
      )}

      {/*
       * ── «Одна на лист» (wide strip) ──
       * Одна широкая этикетка на страницу A4: 194 мм шириной
       * (рабочая зона A4 с полями 8 мм) × 50/60/70 мм высотой.
       * Горизонтальная раскладка в одну строку: слева название
       * (и под ним размеры/партия), справа цена и штрихкод —
       * всё, что включено тумблерами «На этикетке».
       * Каждая этикетка — отдельная страница (break-after: page),
       * поэтому резать можно прямо по краям листа/ножницами.
       */}
      {mode === "single" && (
        <div
          className="qrprint__single"
          style={{
            ["--single-h" as string]: `${singleHeight}mm`,
          } as React.CSSProperties}
        >
          {selectedProducts.map((p) => {
            const dims = showSizes ? formatDims(p) : null;
            const barcodeHeight = Math.min(singleHeight - 16, 26);
            return (
              <div key={p.id} className="qrprint__single-label">
                {/* Левая часть: название + (размеры / партия) */}
                <div className="qrprint__single-main">
                  {showName && (
                    <div className="qrprint__single-name" title={p.name}>
                      {p.name}
                    </div>
                  )}
                  {(dims || batch != null) && (
                    <div className="qrprint__single-meta">
                      {dims && <span>{dims}</span>}
                      {dims && batch != null && <span className="qrprint__single-dot">·</span>}
                      {batch != null && (
                        <span className="qrprint__single-batch">
                          {`Партия от ${batch} шт`}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Цена */}
                {showPrice && p.price != null && (
                  <div className="qrprint__single-price">
                    {`${fmt(p.price)} ₽`}
                  </div>
                )}

                {/* Штрихкод EAN-13 (в этом режиме выключается) */}
                {showBarcode && (
                  <div className="qrprint__single-code">
                    <img
                      src={`/api/admin/qr/barcode/${p.id}?format=svg&height=${barcodeHeight}`}
                      alt={`Штрихкод ${p.barcode}`}
                      className="qrprint__single-bc"
                    />
                    <div className="qrprint__single-ean">
                      {formatBarcode(p.barcode)}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
