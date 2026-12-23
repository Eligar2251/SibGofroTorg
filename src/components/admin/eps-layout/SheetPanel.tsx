// =========================================================
// FILE: src/components/admin/eps-layout/SheetPanel.tsx
// Лист под раскладку. Листы — из общей базы калькулятора гофрокартона,
// здесь же их можно завести, поправить и удалить.
// =========================================================

"use client";

import { useState } from "react";
import { Pencil, Plus, Save, Search, Trash2 } from "lucide-react";
import { createFormatId } from "@/lib/carton-calc/database";
import { formatMoney } from "@/lib/carton-calc/pricing";
import type { SheetFormat } from "@/lib/carton-calc/types";
import type { Sheet } from "@/lib/eps-layout/layout";
import { mm } from "../eps-dies/draft";
import { NumberField } from "./NumberField";

/** Как лист подошёл под то, что нужно разместить. */
export interface SheetOffer {
  format: SheetFormat;
  placed: number;
  missing: number;
  /** Доля листа под заготовками, 0–1. */
  share: number;
}

export const sheetName = (f: SheetFormat) =>
  [
    `${mm(f.w)} × ${mm(f.l)}`,
    f.boardName,
    f.price > 0 && formatMoney(f.price),
    f.name.replace(/[^\d]+/g, "x") !== `${f.w}x${f.l}` && f.name,
  ]
    .filter(Boolean)
    .join(" · ");

export function SheetPanel({
  formats,
  formatId,
  sheet,
  price,
  offers,
  busy,
  canOffer,
  onPick,
  onSheet,
  onPrice,
  onFindSheet,
  onSaveFormat,
  onRemoveFormat,
}: {
  formats: readonly SheetFormat[];
  /** Пусто — свой размер. */
  formatId: string;
  sheet: Sheet;
  /** Цена листа, ₽. У листа из базы — из базы. */
  price: number;
  offers: readonly SheetOffer[] | null;
  busy: boolean;
  canOffer: boolean;
  onPick: (format: SheetFormat | null) => void;
  onSheet: (sheet: Sheet) => void;
  onPrice: (price: number) => void;
  onFindSheet: () => void;
  onSaveFormat: (format: SheetFormat) => Promise<boolean>;
  onRemoveFormat: (format: SheetFormat) => void;
}) {
  const [form, setForm] = useState<SheetFormat | null>(null);
  const current = formats.find((f) => f.id === formatId) ?? null;
  const field = (patch: Partial<SheetFormat>) => setForm((f) => (f ? { ...f, ...patch } : f));

  return (
    <section className="admin-card">
      <div className="admin-card__head">
        <h2 className="admin-card__title">Лист</h2>
      </div>
      <div className="admin-card__pad epl-stack">
        <label className="admin-field">
          <span className="admin-label">Лист из базы</span>
          <select
            className="admin-select"
            value={current ? current.id : ""}
            onChange={(e) => onPick(formats.find((f) => f.id === e.target.value) ?? null)}
          >
            <option value="">Свой размер</option>
            {formats.map((f) => (
              <option key={f.id} value={f.id}>
                {sheetName(f)}
              </option>
            ))}
          </select>
        </label>
        <div className="epl-actions">
          <button
            type="button"
            className="admin-btn admin-btn--outline admin-btn--sm"
            onClick={() =>
              setForm({ id: createFormatId(), name: "", boardName: "", w: sheet.w, l: sheet.h, price })
            }
          >
            <Plus size={13} /> Новый лист в базу
          </button>
          {current && (
            <>
              <button
                type="button"
                className="admin-btn admin-btn--outline admin-btn--sm"
                onClick={() => setForm({ ...current })}
              >
                <Pencil size={13} /> Изменить
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--danger admin-btn--sm"
                disabled={busy}
                onClick={() => onRemoveFormat(current)}
              >
                <Trash2 size={13} /> Удалить
              </button>
            </>
          )}
        </div>

        {form && (
          <form
            key={form.id}
            className="epl-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await onSaveFormat(form)) setForm(null);
            }}
          >
            <div className="epl-pair">
              <NumberField label="Ширина, мм" value={form.w} min={1} onChange={(w) => field({ w })} />
              <NumberField label="Длина, мм" value={form.l} min={1} onChange={(l) => field({ l })} />
              <label className="admin-field">
                <span className="admin-label">Марка картона</span>
                <input
                  className="admin-input"
                  value={form.boardName}
                  placeholder="Т22 B"
                  onChange={(e) => field({ boardName: e.target.value })}
                />
              </label>
              <NumberField
                label="Цена листа, ₽"
                value={form.price}
                min={0}
                max={1_000_000}
                onChange={(price) => field({ price })}
              />
            </div>
            <label className="admin-field">
              <span className="admin-label">Название</span>
              <input
                className="admin-input"
                value={form.name}
                placeholder={`${mm(form.w)}×${mm(form.l)}`}
                onChange={(e) => field({ name: e.target.value })}
              />
            </label>
            <div className="epl-actions">
              <button type="submit" className="admin-btn admin-btn--primary" disabled={busy}>
                <Save size={15} /> Сохранить лист
              </button>
              <button type="button" className="admin-btn admin-btn--ghost" onClick={() => setForm(null)}>
                Отмена
              </button>
            </div>
          </form>
        )}

        <div className="epl-pair">
          <NumberField label="Ширина, мм" value={sheet.w} min={1} onChange={(w) => onSheet({ ...sheet, w })} />
          <NumberField label="Длина, мм" value={sheet.h} min={1} onChange={(h) => onSheet({ ...sheet, h })} />
          <NumberField
            label="Отступ от края, мм"
            value={sheet.edge}
            min={0}
            max={500}
            onChange={(edge) => onSheet({ ...sheet, edge })}
          />
          <NumberField
            label="Зазор, мм"
            value={sheet.gap}
            min={0}
            max={500}
            onChange={(gap) => onSheet({ ...sheet, gap })}
          />
          {!current && (
            <NumberField label="Цена листа, ₽" value={price} min={0} max={1_000_000} onChange={onPrice} />
          )}
        </div>

        <button
          type="button"
          className="admin-btn admin-btn--outline"
          disabled={busy || !canOffer || !formats.length}
          onClick={onFindSheet}
        >
          <Search size={15} /> Подобрать лист из базы
        </button>
        {offers && (
          <ul className="epl-offers">
            {offers.map(({ format, placed, missing, share }) => (
              <li key={format.id}>
                <span>
                  {sheetName(format)}
                  <small className={missing ? "is-short" : ""}>
                    {missing ? `Войдёт ${placed} из ${placed + missing}` : "Войдёт всё"}, занято{" "}
                    {Math.round(share * 100)}%
                  </small>
                </span>
                <button
                  type="button"
                  className="admin-btn admin-btn--outline admin-btn--sm"
                  disabled={format.id === formatId}
                  onClick={() => onPick(format)}
                >
                  {format.id === formatId ? "Выбран" : "Взять"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
