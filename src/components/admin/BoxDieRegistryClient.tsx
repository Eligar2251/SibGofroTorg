"use client";

// =========================================================
// FILE: src/components/admin/BoxDieRegistryClient.tsx
// Страница «Штанцформы коробок»: привязка FEFCO и габарита штанцформы
// (A×B) к товарам-коробкам и пресетам самосборных коробок.
//
// При сохранении реестра штанцформы АВТОМАТИЧЕСКИ выгружаются в базу
// калькулятора листа картона (API /api/admin/box-die-registry), а
// номера FEFCO появляются на сайте у товаров и у пресетов самосборных.
//
// Поиск, фильтры (лотки / самосборные / прочие, «только без
// штанцформы») и сортировка сохраняются в localStorage и не
// сбрасываются после сохранения реестра или перезагрузки страницы.
// =========================================================

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Save, Scissors, Search } from "lucide-react";
import {
  boxDieRegistryToCartonDies,
  classifyBoxDieProductKind,
  compareBoxDieProducts,
  createBoxDieEntryId,
  type BoxDieProductSort,
  type BoxDieRegistry,
  type BoxDieRegistryEntry,
} from "@/lib/box-die-registry";
import "./box-die-registry.css";

export type BoxDieProductRow = {
  id: string;
  name: string;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  price: number;
};

export type BoxDieSizeRow = {
  id: string;
  label: string;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  enabled: boolean;
};

interface RowDraft {
  entryId: string;
  fefco: string;
  dieA: string;
  dieB: string;
  note: string;
}

function emptyDraft(entryId = ""): RowDraft {
  return {
    entryId: entryId || createBoxDieEntryId(),
    fefco: "",
    dieA: "",
    dieB: "",
    note: "",
  };
}

function rowKey(target: "product" | "custom-size", id: string): string {
  return `${target}:${id}`;
}

function formatDims(lengthMm: number, widthMm: number, heightMm: number): string {
  if (!lengthMm || !widthMm || !heightMm) return "габариты не заданы";
  return `${lengthMm} × ${widthMm} × ${heightMm} мм`;
}

function parseMm(value: string): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function BoxDieRegistryClient({
  initialRegistry,
  products,
  customSizes,
}: {
  initialRegistry: BoxDieRegistry;
  products: BoxDieProductRow[];
  customSizes: BoxDieSizeRow[];
}) {
  const [rows, setRows] = useState<Record<string, RowDraft>>(() => {
    const out: Record<string, RowDraft> = {};
    for (const entry of initialRegistry.entries) {
      out[rowKey(entry.target, entry.targetId)] = {
        entryId: entry.id,
        fefco: entry.fefco,
        dieA: entry.dieA > 0 ? String(entry.dieA) : "",
        dieB: entry.dieB > 0 ? String(entry.dieB) : "",
        note: entry.note,
      };
    }
    return out;
  });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null
  );
  const [filter, setFilter] = useState("");
  const [kindFilter, setKindFilter] = useState<
    "all" | "tray" | "self-assembly" | "other"
  >("all");
  const [onlyUnbound, setOnlyUnbound] = useState(false);
  const [sort, setSort] = useState<BoxDieProductSort>("name-asc");

  // Поиск, фильтры и сортировка живут в localStorage: список не
  // сбрасывается после сохранения реестра или перезагрузки страницы.
  const uiStorageKey = "sibgofro:box-die-registry:ui";
  const uiHydratedRef = useRef(false);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(uiStorageKey);
      if (raw) {
        const saved = JSON.parse(raw) as Record<string, unknown>;
        if (typeof saved.filter === "string") setFilter(saved.filter);
        if (
          saved.kindFilter === "all" ||
          saved.kindFilter === "tray" ||
          saved.kindFilter === "self-assembly" ||
          saved.kindFilter === "other"
        ) {
          setKindFilter(saved.kindFilter);
        }
        if (typeof saved.onlyUnbound === "boolean") {
          setOnlyUnbound(saved.onlyUnbound);
        }
        if (
          saved.sort === "name-asc" ||
          saved.sort === "name-desc" ||
          saved.sort === "fefco" ||
          saved.sort === "unbound-first"
        ) {
          setSort(saved.sort);
        }
      }
    } catch {
      // localStorage недоступен — работаем с настройками по умолчанию.
    }
    uiHydratedRef.current = true;
  }, []);
  useEffect(() => {
    if (!uiHydratedRef.current) return;
    try {
      window.localStorage.setItem(
        uiStorageKey,
        JSON.stringify({ filter, kindFilter, onlyUnbound, sort })
      );
    } catch {
      // localStorage недоступен — просто не запоминаем.
    }
  }, [filter, kindFilter, onlyUnbound, sort]);

  const generatedDies = useMemo(
    () => boxDieRegistryToCartonDies(initialRegistry).length,
    [initialRegistry]
  );
  const boundCount = useMemo(
    () =>
      Object.values(rows).filter(
        (r) => r.fefco.trim() || (parseMm(r.dieA) > 0 && parseMm(r.dieB) > 0)
      ).length,
    [rows]
  );

  /** Заполнена ли строка: FEFCO или габарит штанцформы A×B. */
  function draftBound(key: string): boolean {
    const r = rows[key];
    return Boolean(
      r && (r.fefco.trim() || (parseMm(r.dieA) > 0 && parseMm(r.dieB) > 0))
    );
  }

  const visibleCustomSizes = useMemo(() => {
    // Пресеты самосборных: при фильтре «лотки»/«прочие» секция не нужна.
    if (kindFilter === "tray" || kindFilter === "other") return [];
    const q = filter.trim().toLowerCase();
    return customSizes.filter((size) => {
      if (onlyUnbound && draftBound(rowKey("custom-size", size.id))) return false;
      if (!q) return true;
      return size.label.toLowerCase().includes(q);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customSizes, filter, kindFilter, onlyUnbound, rows]);

  const visibleProducts = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = products.filter((p) => {
      const key = rowKey("product", p.id);
      const fefco = rows[key]?.fefco ?? "";
      if (
        kindFilter !== "all" &&
        classifyBoxDieProductKind(p.name, fefco) !== kindFilter
      ) {
        return false;
      }
      if (onlyUnbound && draftBound(key)) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        `${p.lengthMm} ${p.widthMm} ${p.heightMm}`.includes(q) ||
        `${p.lengthMm}x${p.widthMm}x${p.heightMm}`.includes(q) ||
        fefco.toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) =>
      compareBoxDieProducts(sort, {
        name: a.name,
        fefco: rows[rowKey("product", a.id)]?.fefco ?? "",
        bound: draftBound(rowKey("product", a.id)),
      }, {
        name: b.name,
        fefco: rows[rowKey("product", b.id)]?.fefco ?? "",
        bound: draftBound(rowKey("product", b.id)),
      })
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, filter, kindFilter, onlyUnbound, sort, rows]);

  function updateRow(key: string, patch: Partial<RowDraft>) {
    setRows((prev) => {
      const base = prev[key] ?? emptyDraft();
      return { ...prev, [key]: { ...base, ...patch } };
    });
    setDirty(true);
    setStatus(null);
  }

  function buildEntries(): BoxDieRegistryEntry[] {
    const entries: BoxDieRegistryEntry[] = [];
    const push = (
      target: "product" | "custom-size",
      targetId: string,
      title: string,
      dims: { lengthMm: number; widthMm: number; heightMm: number }
    ) => {
      const row = rows[rowKey(target, targetId)];
      if (!row) return;
      const fefco = row.fefco.trim();
      const dieA = parseMm(row.dieA);
      const dieB = parseMm(row.dieB);
      if (!fefco && !(dieA > 0 && dieB > 0)) return;
      entries.push({
        id: row.entryId || createBoxDieEntryId(),
        target,
        targetId,
        title,
        lengthMm: dims.lengthMm,
        widthMm: dims.widthMm,
        heightMm: dims.heightMm,
        fefco,
        dieA,
        dieB,
        note: row.note.trim(),
      });
    };
    for (const size of customSizes) {
      push("custom-size", size.id, size.label, size);
    }
    for (const product of products) {
      push("product", product.id, product.name, product);
    }
    return entries;
  }

  async function handleSave() {
    setSaving(true);
    setStatus(null);
    try {
      const entries = buildEntries();
      const res = await fetch("/api/admin/box-die-registry", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ registry: { entries } }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          (data as { error?: string }).error || "Не удалось сохранить реестр"
        );
      }
      const cartonCalc = (data as { cartonCalc?: { generated?: number } }).cartonCalc;
      const warning = (data as { warning?: string }).warning;
      const generated = cartonCalc?.generated ?? 0;
      setStatus({
        kind: warning ? "err" : "ok",
        text:
          (warning ? `${warning}. ` : "") +
          `Сохранено привязок: ${entries.length}, штанцформ в калькуляторе картона: ${generated}.`,
      });
      setDirty(false);
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : "Ошибка сохранения",
      });
    } finally {
      setSaving(false);
    }
  }

  function renderRow(
    key: string,
    title: string,
    dimsText: string,
    extra?: string
  ) {
    const row = rows[key] ?? emptyDraft();
    return (
      <div className="bdr-row" key={key}>
        <div className="bdr-row__box">
          <div className="bdr-row__title">{title}</div>
          <div className="bdr-row__meta">
            {dimsText}
            {extra ? ` · ${extra}` : ""}
          </div>
        </div>
        <div className="bdr-row__fields">
          <label className="bdr-field bdr-field--fefco">
            <span>FEFCO</span>
            <input
              className="bdr-input"
              placeholder="0427"
              value={row.fefco}
              onChange={(e) => updateRow(key, { fefco: e.target.value })}
            />
          </label>
          <label className="bdr-field bdr-field--mm">
            <span>Штанцформа A, мм</span>
            <input
              className="bdr-input"
              type="number"
              min={0}
              max={3000}
              inputMode="numeric"
              placeholder="640"
              value={row.dieA}
              onChange={(e) => updateRow(key, { dieA: e.target.value })}
            />
          </label>
          <label className="bdr-field bdr-field--mm">
            <span>B, мм</span>
            <input
              className="bdr-input"
              type="number"
              min={0}
              max={3000}
              inputMode="numeric"
              placeholder="430"
              value={row.dieB}
              onChange={(e) => updateRow(key, { dieB: e.target.value })}
            />
          </label>
          <label className="bdr-field bdr-field--note">
            <span>Примечание</span>
            <input
              className="bdr-input"
              placeholder="Необязательно"
              value={row.note}
              onChange={(e) => updateRow(key, { note: e.target.value })}
            />
          </label>
        </div>
      </div>
    );
  }

  return (
    <div className="bdr-wrap">
      <div className="bdr-panel">
        <div className="bdr-panel__head">
          <div>
            <h1 className="bdr-panel__title">
              <Scissors size={18} /> Штанцформы коробок
            </h1>
            <p className="bdr-panel__hint">
              Присвойте каждой коробке номер FEFCO и габарит штанцформы
              (заготовки A×B в мм). Штанцформы автоматически попадают в базу
              калькулятора листа картона, а номера FEFCO показываются на сайте
              у товаров и у пресетов самосборных коробок. Строки без FEFCO и
              без габарита не сохраняются.
            </p>
            <div className="bdr-panel__stats">
              Привязок: <strong>{boundCount}</strong> · Штанцформ в калькуляторе:{" "}
              <strong>{generatedDies}</strong>
            </div>
          </div>
          <button
            type="button"
            className="bdr-btn bdr-btn--primary"
            onClick={() => void handleSave()}
            disabled={saving || !dirty}
          >
            {saving ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <Save size={15} />
            )}
            {saving ? "Сохранение..." : "Сохранить"}
          </button>
        </div>

        {status && (
          <div className={`bdr-status bdr-status--${status.kind}`}>{status.text}</div>
        )}
        {dirty && !status && (
          <div className="bdr-status bdr-status--hint">
            Есть несохранённые изменения — нажмите «Сохранить».
          </div>
        )}
      </div>

      {visibleCustomSizes.length > 0 && (
        <div className="bdr-panel">
          <div className="bdr-panel__head bdr-panel__head--sub">
            <h2 className="bdr-panel__subtitle">
              Размеры самосборных коробок ({visibleCustomSizes.length}
              {visibleCustomSizes.length !== customSizes.length
                ? ` из ${customSizes.length}`
                : ""})
            </h2>
          </div>
          <div className="bdr-list">
            {visibleCustomSizes.map((size) =>
              renderRow(
                rowKey("custom-size", size.id),
                size.label,
                formatDims(size.lengthMm, size.widthMm, size.heightMm),
                size.enabled ? undefined : "отключён на сайте"
              )
            )}
          </div>
        </div>
      )}

      <div className="bdr-panel">
        <div className="bdr-panel__head bdr-panel__head--sub">
          <h2 className="bdr-panel__subtitle">
            Товары-коробки каталога ({visibleProducts.length}
            {visibleProducts.length !== products.length ? ` из ${products.length}` : ""})
          </h2>
          <label className="bdr-search">
            <Search size={14} />
            <input
              className="bdr-input"
              placeholder="Поиск по названию, размеру или FEFCO"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </label>
        </div>
        <div className="bdr-toolbar" role="group" aria-label="Фильтры и сортировка">
          <div className="bdr-chips" role="group" aria-label="Тип товара">
            {(
              [
                { value: "all", label: "Все" },
                { value: "tray", label: "Лотки" },
                { value: "self-assembly", label: "Самосборные" },
                { value: "other", label: "Прочие" },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                className={`bdr-chip${kindFilter === option.value ? " bdr-chip--active" : ""}`}
                aria-pressed={kindFilter === option.value}
                onClick={() => setKindFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <label className="bdr-check">
            <input
              type="checkbox"
              checked={onlyUnbound}
              onChange={(e) => setOnlyUnbound(e.target.checked)}
            />
            <span>Только без штанцформы</span>
          </label>
          <label className="bdr-sort">
            <span>Сортировка</span>
            <select
              className="bdr-input"
              value={sort}
              onChange={(e) => setSort(e.target.value as BoxDieProductSort)}
            >
              <option value="name-asc">По названию (А–Я)</option>
              <option value="name-desc">По названию (Я–А)</option>
              <option value="fefco">По FEFCO</option>
              <option value="unbound-first">Сначала без штанцформы</option>
            </select>
          </label>
        </div>
        <div className="bdr-list">
          {visibleProducts.map((product) =>
            renderRow(
              rowKey("product", product.id),
              product.name,
              formatDims(product.lengthMm, product.widthMm, product.heightMm),
              product.price > 0 ? `${product.price.toLocaleString("ru-RU")} ₽` : undefined
            )
          )}
          {visibleProducts.length === 0 && (
            <div className="bdr-empty">Ничего не найдено</div>
          )}
        </div>
      </div>
    </div>
  );
}
