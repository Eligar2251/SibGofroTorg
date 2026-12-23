// =========================================================
// FILE: src/components/admin/eps-layout/SampleCard.tsx
// Заготовка, которую раскладывают: количество, товары, линии, сохранение.
// =========================================================

"use client";

import { Hand, Minus, Plus, Save, X } from "lucide-react";
import { LINE_ROLES, type LineRole } from "@/lib/eps-die/die-types";
import { MAX_PIECES } from "@/lib/eps-layout/nest";
import type { DieProduct } from "../eps-dies/api";
import { DieProducts } from "../eps-dies/DieProducts";
import { sizeText, withStyleRole, type Draft } from "../eps-dies/draft";
import { NumberField } from "./NumberField";
import type { Sample } from "./sample";

export function SampleCard({
  sample,
  number,
  placed,
  price,
  products,
  busy,
  canSave,
  sameFile,
  onDraft,
  onCount,
  onFill,
  onPutByHand,
  onSave,
  onClose,
}: {
  sample: Sample;
  number: number;
  placed: number;
  /** Материал на одну заготовку, готовый текст. */
  price: string;
  products: readonly DieProduct[];
  busy: boolean;
  canSave: boolean;
  /** Название уже сохранённой заготовки из файла с тем же именем. */
  sameFile: string | null;
  onDraft: (draft: Draft) => void;
  onCount: (count: number) => void;
  onFill: () => void;
  onPutByHand: () => void;
  onSave: (separate: boolean) => void;
  onClose: () => void;
}) {
  const { draft, blank, count } = sample;
  const saveOff = busy || !canSave || !draft.name.trim();
  return (
    <article className="epl-sample" style={{ borderLeftColor: sample.color }}>
      <header>
        <span className="epl-badge" style={{ background: sample.color }}>
          {number}
        </span>
        <input
          className="admin-input"
          value={draft.name}
          maxLength={200}
          aria-label="Название заготовки"
          onChange={(e) => onDraft({ ...draft, name: e.target.value, dirty: true })}
        />
        <button
          type="button"
          className="admin-btn admin-btn--icon"
          aria-label={`Убрать с листа: ${draft.name}`}
          title="Убрать с листа"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </header>

      {blank ? (
        <>
          <p className="epl-note">
            <strong>{sizeText(blank.w, blank.h)}</strong>
            {price && ` · материал ${price} на штуку`}
          </p>
          <div className="epl-count">
            <button
              type="button"
              className="admin-btn admin-btn--icon"
              aria-label="Меньше"
              disabled={count < 1}
              onClick={() => onCount(count - 1)}
            >
              <Minus size={15} />
            </button>
            <NumberField label="Штук" value={count} min={0} max={MAX_PIECES} whole onChange={onCount} />
            <button
              type="button"
              className="admin-btn admin-btn--icon"
              aria-label="Больше"
              disabled={count >= MAX_PIECES}
              onClick={() => onCount(count + 1)}
            >
              <Plus size={15} />
            </button>
            <button type="button" className="admin-btn admin-btn--outline" disabled={busy} onClick={onFill}>
              Сколько войдёт
            </button>
          </div>
          {placed < count && (
            <p className="epl-status epl-status--warn">
              На листе {placed} из {count}.
              <button type="button" className="admin-btn admin-btn--outline admin-btn--sm" onClick={onPutByHand}>
                <Hand size={13} /> Положить вручную
              </button>
            </p>
          )}
        </>
      ) : (
        <p className="epl-status epl-status--err">{sample.problem}</p>
      )}
      {draft.notes.map((note) => (
        <p key={note} className="epl-status epl-status--warn">
          {note}
        </p>
      ))}

      <DieProducts
        products={products}
        selected={draft.productIds}
        onChange={(productIds) => onDraft({ ...draft, productIds, dirty: true })}
      />

      <details open={!blank || undefined}>
        <summary>Линии файла: рез и биговка</summary>
        {draft.source.styles.map((style, i) => (
          <label key={i} className="epl-line">
            <span className="epl-line__color" style={{ background: style.color }} aria-hidden />
            <span>{style.spot || style.color}</span>
            <select
              className="admin-select"
              value={style.role}
              onChange={(e) => onDraft(withStyleRole(draft, i, e.target.value as LineRole))}
            >
              {LINE_ROLES.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.label}
                </option>
              ))}
            </select>
          </label>
        ))}
      </details>

      <div className="epl-actions">
        <button
          type="button"
          className="admin-btn admin-btn--primary"
          disabled={saveOff || !draft.dirty}
          onClick={() => onSave(false)}
        >
          <Save size={15} />
          {!draft.dirty ? "Сохранено" : sameFile ? "Заменить сохранённую" : "Сохранить"}
        </button>
        {sameFile && (
          <button
            type="button"
            className="admin-btn admin-btn--outline"
            disabled={saveOff}
            onClick={() => onSave(true)}
          >
            Сохранить отдельно
          </button>
        )}
      </div>
      {sameFile && (
        <p className="epl-note">
          Файл «{draft.fileName}» уже сохранён как «{sameFile}».
        </p>
      )}
    </article>
  );
}
