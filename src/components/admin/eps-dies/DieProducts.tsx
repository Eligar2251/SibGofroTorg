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
  onChange,
}: {
  products: readonly DieProduct[];
  selected: readonly string[];
  onChange: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const options = useMemo(
    () =>
      products
        .filter((p) => !selected.includes(p.id))
        .map((p) => ({
          id: p.id,
          title: p.name,
          meta: [p.size && `${p.size} мм`, p.sku && `арт. ${p.sku}`].filter(Boolean).join(" · "),
        })),
    [products, selected],
  );
  return (
    <div className="admin-field">
      <span className="admin-label">Товары с этой заготовкой</span>
      {selected.length > 0 && (
        <div className="spicker__chips">
          {selected.map((id) => {
            const name = products.find((p) => p.id === id)?.name ?? "Товар удалён";
            return (
              <button
                key={id}
                type="button"
                className="spicker__chip"
                title="Отвязать"
                aria-label={`Отвязать: ${name}`}
                onClick={() => onChange(selected.filter((other) => other !== id))}
              >
                <span>{name}</span>
                <X size={11} />
              </button>
            );
          })}
        </div>
      )}
      <SearchCombobox
        options={options}
        value={query}
        placeholder="Найти товар и привязать"
        onChange={(text, option) => {
          setQuery(option ? "" : text);
          if (option) onChange([...selected, option.id]);
        }}
      />
    </div>
  );
}
