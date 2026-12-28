// =========================================================
// FILE: src/components/admin/eps-dies/DieProducts.tsx
// Товары, для которых эта заготовка: поиск по каталогу и список выбранных.
// =========================================================

"use client";

import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { SearchCombobox } from "@/components/admin/SearchPicker";
import type { DieProduct } from "./api";

export function DieProducts({
  products,
  selected,
  sizeHint,
  onChange,
}: {
  products: readonly DieProduct[];
  selected: readonly string[];
  /** Габарит заготовки: товары с таким же размером идут первыми в подсказках. */
  sizeHint?: { w: number; h: number };
  onChange: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const options = useMemo(() => {
    const fitsHint = (p: DieProduct) => {
      if (!sizeHint || !p.size) return false;
      const dims = p.size.split("×").map((v) => Number(v.trim()));
      const [a, b] = dims;
      if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
      const near = (x: number, y: number) =>
        Math.abs(x - sizeHint.w) <= 2 && Math.abs(y - sizeHint.h) <= 2;
      return near(a, b) || near(b, a);
    };
    return products
      .filter((p) => !selected.includes(p.id))
      .map((p) => ({
        id: p.id,
        title: p.name,
        meta: [p.size && `${p.size} мм`, p.sku && `арт. ${p.sku}`].filter(Boolean).join(" · "),
        hint: fitsHint(p),
      }))
      .sort((x, y) => Number(y.hint) - Number(x.hint))
      .map(({ hint: _hint, ...option }) => option);
  }, [products, selected, sizeHint]);
  return (
    <div className="admin-field">
      <span className="admin-label">Товары с этой заготовкой</span>
      {selected.length > 0 && (
        <div className="spicker__chips">
          {selected.map((id) => {
            const prod = byId.get(id);
            const name = prod?.name ?? "Товар удалён";
            const meta = prod ? [prod.size && `${prod.size} мм`, prod.sku && `арт. ${prod.sku}`].filter(Boolean).join(" · ") : "";
            return (
              <button
                key={id}
                type="button"
                className="spicker__chip"
                title="Отвязать"
                aria-label={`Отвязать: ${name}`}
                onClick={() => onChange(selected.filter((other) => other !== id))}
              >
                <span>{meta ? `${name} · ${meta}` : name}</span>
                <X size={11} />
              </button>
            );
          })}
        </div>
      )}
      <SearchCombobox
        options={options}
        value={query}
        placeholder="Найти товар и привязать (похожие по размеру — сверху)"
        onChange={(text, option) => {
          setQuery(option ? "" : text);
          if (option) onChange([...selected, option.id]);
        }}
      />
    </div>
  );
}
