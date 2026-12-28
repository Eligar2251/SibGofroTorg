// =========================================================
// FILE: src/components/admin/eps-dies/EpsDieDetails.tsx
// Карточка штанцформы: чертёж, размеры, назначение линий, сохранение.
// =========================================================

"use client";

import { useState } from "react";
import { PencilRuler, Save, Trash2 } from "lucide-react";
import { LINE_ROLES, roleOf, type LineRole } from "@/lib/eps-die/die";
import { flattenLine, polylineLength } from "@/lib/eps-die/die-geometry";
import {
  mm,
  panels,
  sizeText,
  styleCounts,
  withLineRole,
  withScale,
  withStyleRole,
  type Draft,
} from "./draft";
import type { DieProduct } from "./api";
import { DieProducts } from "./DieProducts";
import { EpsDieView } from "./EpsDieView";

export function EpsDieDetails({
  draft,
  products,
  busy,
  canSave,
  sameFile,
  otherNew,
  onChange,
  onSave,
  onRemove,
  onApplyToOthers,
}: {
  draft: Draft;
  products: readonly DieProduct[];
  busy: boolean;
  canSave: boolean;
  /** Уже сохранён штанц из файла с таким же именем. */
  sameFile: string | null;
  /** Сколько ещё новых файлов ждут сохранения. */
  otherNew: number;
  onChange: (draft: Draft) => void;
  onSave: (separate: boolean) => void;
  onRemove: () => void;
  onApplyToOthers: () => void;
}) {
  const [line, setLine] = useState<number | null>(null);
  const [realWidth, setRealWidth] = useState("");
  const { geometry, drawing } = draft;
  const [main] = geometry.blanks;
  const counts = styleCounts(drawing);
  const picked = line === null ? undefined : drawing.lines[line];
  const width = Number(realWidth.replace(",", ".").replace(/\s/g, ""));
  const canRescale = main && main.w > 0 && Number.isFinite(width) && width > 0;

  return (
    <section className="admin-card epd-panel epd-details">
      <div className="epd-details__head">
        <label className="admin-field epd-field--grow">
          <span className="admin-label">Название</span>
          <input
            className="admin-input"
            value={draft.name}
            maxLength={200}
            onChange={(e) => onChange({ ...draft, name: e.target.value, dirty: true })}
          />
        </label>
        {draft.saved ? (
          <button
            type="button"
            className="admin-btn admin-btn--primary"
            disabled={busy || !draft.dirty || !draft.name.trim()}
            onClick={() => onSave(false)}
          >
            <Save size={16} /> {draft.dirty ? "Сохранить правки" : "Сохранено"}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="admin-btn admin-btn--primary"
              disabled={busy || !canSave || !draft.name.trim()}
              onClick={() => onSave(false)}
            >
              <Save size={16} /> {sameFile ? "Заменить сохранённый" : "Сохранить"}
            </button>
            {sameFile && (
              <button
                type="button"
                className="admin-btn admin-btn--outline"
                disabled={busy || !canSave || !draft.name.trim()}
                onClick={() => onSave(true)}
              >
                Сохранить отдельно
              </button>
            )}
          </>
        )}
        {draft.saved && (
          <>
            <button
              type="button"
              className="admin-btn admin-btn--outline"
              disabled={busy}
              onClick={() => {
                window.location.assign(`${window.location.pathname}?die=${draft.key}`);
              }}
            >
              <PencilRuler size={16} /> Открыть в CAD
            </button>
            <button
              type="button"
              className="admin-btn admin-btn--outline"
              disabled={busy}
              onClick={() => {
                window.location.assign(`${window.location.pathname}?die=${draft.key}&mode=sheet`);
              }}
            >
              На лист в CAD
            </button>
          </>
        )}
        <button type="button" className="admin-btn admin-btn--outline" disabled={busy} onClick={onRemove}>
          <Trash2 size={16} /> {draft.saved ? "Удалить" : "Убрать"}
        </button>
      </div>
      {!draft.saved && sameFile && (
        <p className="epd-note">
          Файл «{draft.fileName}» уже загружали: сохранён штанц «{sameFile}».
        </p>
      )}

      <DieProducts
        products={products}
        selected={draft.productIds}
        sizeHint={main ? { w: main.w, h: main.h } : undefined}
        onChange={(productIds) => onChange({ ...draft, productIds, dirty: true })}
      />

      <label className="admin-field">
        <span className="admin-label">Номер FEFCO</span>
        <input
          className="admin-input"
          value={draft.fefco}
          maxLength={24}
          placeholder="0427"
          onChange={(e) => onChange({ ...draft, fefco: e.target.value, dirty: true })}
        />
      </label>
      <p className="epd-note">
        Номер с развёрткой попадёт в реестр штанцформ коробок и покажется на сайте у привязанных
        товаров, а габарит штанцформы — в калькулятор картона.
      </p>

      {main && (
        <dl className="epd-facts">
          <div>
            <dt>Развёртка</dt>
            <dd className="epd-facts__main">{sizeText(main.w, main.h)}</dd>
          </div>
          {main.across.length > 0 && (
            <div>
              <dt>Панели по ширине</dt>
              <dd>{panels(main.across, main.w)}</dd>
            </div>
          )}
          {main.down.length > 0 && (
            <div>
              <dt>Панели по высоте</dt>
              <dd>{panels(main.down, main.h)}</dd>
            </div>
          )}
          {main.area > 0 && (
            <div>
              <dt>Площадь заготовки</dt>
              <dd>{(main.area / 1e6).toLocaleString("ru-RU", { maximumFractionDigits: 4 })} м²</dd>
            </div>
          )}
          {main.holes > 0 && (
            <div>
              <dt>Вырубленных окон</dt>
              <dd>{main.holes}</dd>
            </div>
          )}
          {geometry.blanks.length > 1 && (
            <div>
              <dt>Заготовок в файле</dt>
              <dd>
                {geometry.blanks.length}: {geometry.blanks.slice(0, 6).map((b) => sizeText(b.w, b.h)).join(", ")}
              </dd>
            </div>
          )}
        </dl>
      )}

      {[...draft.notes, ...geometry.notes].map((note) => (
        <p key={note} className="epd-status epd-status--hint">
          {note}
        </p>
      ))}

      <EpsDieView draft={draft} selected={line} onSelect={setLine} />

      {picked ? (
        <div className="epd-picked">
          <span>
            Выбрана линия {mm(Math.round(polylineLength(flattenLine(picked.d)) * 100) / 100)} мм. Это:
          </span>
          {LINE_ROLES.map((role) => (
            <button
              key={role.id}
              type="button"
              className={`epd-chip${roleOf(drawing, picked) === role.id ? " epd-chip--active" : ""}`}
              aria-pressed={roleOf(drawing, picked) === role.id}
              onClick={() => onChange(withLineRole(draft, line as number, role.id))}
            >
              {role.label}
            </button>
          ))}
        </div>
      ) : (
        <p className="epd-note">Нажмите на линию чертежа, чтобы поменять назначение только ей.</p>
      )}

      <h3 className="admin-card__title">Линии файла</h3>
      <div className="epd-styles">
        {drawing.styles.map((style, i) => (
          <div key={i} className="epd-style">
            <span className="epd-swatch" style={{ background: style.color }} aria-hidden />
            <span className="epd-style__text">
              {style.spot || style.color}
              <small>
                {style.fill
                  ? "заливка"
                  : `${mm(style.width)} мм${style.dash.length ? ", пунктир" : ""}`}
                {` · линий: ${counts[i].total}`}
                {counts[i].own > 0 && ` · назначены отдельно: ${counts[i].own}`}
              </small>
            </span>
            {counts[i].own > 0 && (
              <button
                type="button"
                className="admin-btn admin-btn--outline admin-btn--sm"
                onClick={() => onChange(withStyleRole(draft, i, style.role))}
              >
                Все одинаково
              </button>
            )}
            <select
              className="admin-select epd-style__role"
              value={style.role}
              aria-label={`Назначение линий ${style.spot || style.color}`}
              onChange={(e) => onChange(withStyleRole(draft, i, e.target.value as LineRole))}
            >
              {LINE_ROLES.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.label}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
      {!draft.saved && otherNew > 0 && (
        <button type="button" className="admin-btn admin-btn--outline" disabled={busy} onClick={onApplyToOthers}>
          Назначить так же в остальных новых файлах ({otherNew})
        </button>
      )}

      {main && (
        <form
          className="epd-scale"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canRescale) return;
            onChange(withScale(draft, (draft.scale * width) / main.w));
            setRealWidth("");
          }}
        >
          <label className="admin-field">
            <span className="admin-label">Размер не сходится? Настоящая ширина развёртки, мм</span>
            <input
              className="admin-input"
              inputMode="decimal"
              value={realWidth}
              placeholder={mm(main.w)}
              onChange={(e) => setRealWidth(e.target.value)}
            />
          </label>
          <button type="submit" className="admin-btn admin-btn--outline" disabled={!canRescale}>
            Пересчитать
          </button>
          {draft.scale !== 1 && (
            <button type="button" className="admin-btn admin-btn--outline" onClick={() => onChange(withScale(draft, 1))}>
              Вернуть размер из файла
            </button>
          )}
        </form>
      )}
      {draft.scale !== 1 && (
        <p className="epd-note">
          Размеры файла умножены на {draft.scale.toLocaleString("ru-RU", { maximumFractionDigits: 5 })}.
        </p>
      )}
    </section>
  );
}
