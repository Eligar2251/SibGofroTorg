// =========================================================
// FILE: src/components/admin/ProductNameInput.tsx
// Поле «наименование»: выбрать позицию из базы или вписать свою.
//
// Отличие от ProductPicker: пикер — это ТОЛЬКО выбор из базы (текст в
// нём живёт, пока не выбрали позицию). Здесь написанное рукой название
// остаётся как есть: человек вписал — и вписано. Подсказки из базы
// просто помогают не искать руками.
//
// ГДЕ ПРИМЕНЯЕТСЯ
//   • план на изготовление без комплектации: позиции и сырьё;
//   • комплектация: строки списания и прихода (там нужен реальный
//     товар, поэтому рядом остаётся быстрое создание позиции).
//
// ПОЧЕМУ СПИСОК В ПОРТАЛЕ
// Подсказка открывается под полем. Если поле стоит в таблице с
// прокруткой (overflow), список обрезался бы рамкой таблицы и до
// подсказки нельзя было бы дотянуться. Поэтому список рисуется в
// портале поверх всего — на своём месте, поверх таблицы.
// =========================================================

"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import { matchByQuery } from "@/lib/product-name-search";
import type { PickerProduct } from "./ProductPicker";

export interface ProductNameInputProps {
  /** Товары для подсказок. */
  products: PickerProduct[];
  /** Текущее название строки (может быть вписано вручную). */
  value: string;
  onChange: (value: string) => void;
  /** Выбрана позиция из базы: можно подставить артикул и прочее. */
  onPick?: (product: PickerProduct) => void;
  placeholder?: string;
  id?: string;
  className?: string;
  style?: CSSProperties;
}

/** Список подсказок — поверх всего (выше модалки админки). */
const LIST_Z_INDEX = 220;

interface ListPos {
  top: number;
  left: number;
  width: number;
}

export function ProductNameInput({
  products,
  value,
  onChange,
  onPick,
  placeholder,
  id,
  className,
  style,
}: ProductNameInputProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<ListPos | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const results = useMemo(
    () => matchByQuery(products ?? [], value),
    [products, value],
  );

  const updatePos = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos({ top: rect.bottom, left: rect.left, width: rect.width });
  }, []);

  // Клик мимо — закрыть подсказки. Клик по самому списку не закрывает:
  // список в портале, он не внутри обёртки поля.
  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      const target = e.target as Node | null;
      if (listRef.current?.contains(target)) return;
      if (inputRef.current?.contains(target)) return;
      setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // Прокрутка и resize — список переезжает вместе с полем.
  useEffect(() => {
    if (!open) return;
    const onScroll = () => updatePos();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open, updatePos]);

  function openList() {
    updatePos();
    setOpen(true);
  }

  const list = open && pos && typeof document !== "undefined" ? (
    createPortal(
      <div
        ref={listRef}
        className="wh-picker__list"
        style={{
          position: "fixed",
          top: pos.top,
          left: pos.left,
          width: pos.width,
          right: "auto",
          zIndex: LIST_Z_INDEX,
        }}
      >
        {results.length === 0 ? (
          <div className="wh-picker__empty">
            Ничего не найдено — можно вписать своё
          </div>
        ) : (
          results.map((p) => (
            <button
              key={p.id}
              type="button"
              className="wh-picker__opt"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange(p.name);
                onPick?.(p);
                setOpen(false);
              }}
            >
              <span className="wh-picker__opt-name">
                {p.name}
                {p.sku ? <span className="wh-picker__opt-sku">{p.sku}</span> : null}
              </span>
              <span className="wh-picker__opt-meta">
                {p.isService ? "услуга" : `на складе: ${p.stockQty}`}
              </span>
            </button>
          ))
        )}
      </div>,
      document.body,
    )
  ) : null;

  return (
    <div className="wh-picker">
      <div className="wh-picker__input-wrap">
        <Search size={13} className="wh-picker__icon" />
        <input
          id={id}
          ref={inputRef}
          type="text"
          className={`admin-input wh-picker__input${className ? ` ${className}` : ""}`}
          value={value}
          placeholder={placeholder}
          style={style}
          onChange={(e) => {
            onChange(e.target.value);
            openList();
          }}
          onFocus={openList}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              // Enter — оставить написанное и закрыть подсказки.
              e.preventDefault();
              setOpen(false);
            } else if (e.key === "Escape" && open) {
              // Закрываем только подсказки, а не всё окно под ними.
              e.preventDefault();
              setOpen(false);
            }
          }}
        />
        {value ? (
          <button
            type="button"
            className="wh-picker__clear"
            onClick={() => {
              onChange("");
              openList();
              inputRef.current?.focus();
            }}
            aria-label="Очистить"
          >
            <X size={12} />
          </button>
        ) : null}
      </div>
      {list}
    </div>
  );
}
