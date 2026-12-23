// =========================================================
// FILE: src/components/admin/eps-layout/DieSearch.tsx
// Поиск сохранённой заготовки: по товару, названию или размеру.
// =========================================================

"use client";

import { useState } from "react";
import { Plus, Search } from "lucide-react";
import type { EpsDieInfo } from "@/lib/eps-die/store";
import type { DieProduct } from "../eps-dies/api";
import { sizeText } from "../eps-dies/draft";
import { Thumb } from "../eps-dies/EpsDiesClient";

export function DieSearch({
  dies,
  products,
  loaded,
  busy,
  onOpen,
}: {
  dies: readonly EpsDieInfo[];
  products: readonly DieProduct[];
  loaded: boolean;
  busy: boolean;
  onOpen: (die: EpsDieInfo) => void;
}) {
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (text: string) => words.every((word) => text.toLowerCase().includes(word));
  const byId = new Map(products.map((p) => [p.id, p]));

  const rows = dies.flatMap((die) => {
    const linked = die.summary.productIds.flatMap((id) => byId.get(id) ?? []);
    const matched = linked.filter((p) => has(`${p.name} ${p.sku} ${p.size}`));
    const own = has(`${die.name} ${die.fileName} ${die.w}×${die.h} ${die.w}x${die.h}`);
    if (!own && !matched.length) return [];
    // Первым показываем товар, по которому нашли.
    return [{ die, linked: words.length && matched.length ? matched : linked }];
  });
  const unlinked =
    words.length > 0 && !rows.length ? products.find((p) => has(`${p.name} ${p.sku}`)) : undefined;

  return (
    <div className="admin-field">
      <span className="admin-label">Открыть сохранённую заготовку</span>
      <label className="epl-search">
        <Search size={14} aria-hidden />
        <input
          className="admin-input"
          type="search"
          value={query}
          placeholder="Товар, название или размер"
          aria-label="Поиск заготовки по товару, названию или размеру"
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {rows.length > 0 ? (
        <ul className="epl-found">
          {rows.slice(0, 60).map(({ die, linked }) => (
            <li key={die.id}>
              <button type="button" disabled={busy} onClick={() => onOpen(die)}>
                <Thumb blank={die.summary.blanks[0]} />
                <span>
                  {die.name}
                  <small>
                    {sizeText(die.w, die.h)}
                    {linked.length > 0 && ` · ${linked[0].name}`}
                    {linked.length > 1 && ` и ещё ${linked.length - 1}`}
                  </small>
                </span>
                <Plus size={16} aria-label="Положить на лист" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="epl-note">
          {!loaded
            ? "Загружаю…"
            : unlinked
              ? `К товару «${unlinked.name}» заготовка не привязана. Откройте EPS, выберите этот товар и сохраните.`
              : dies.length
                ? "Ничего не найдено"
                : "Сохранённых заготовок пока нет"}
        </p>
      )}
    </div>
  );
}
