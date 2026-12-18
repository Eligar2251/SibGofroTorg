"use client";

// =========================================================
// FILE: src/components/admin/BoxDieRegistryClient.tsx
// Страница «Штанцформы коробок»: привязка FEFCO и габарита штанцформы
// (A×B) к товарам-коробкам и пресетам самосборных коробок.
//
// При сохранении реестра штанцформы АВТОМАТИЧЕСКИ выгружаются в базу
// калькулятора листа картона (API /api/admin/box-die-registry), а
// номера FEFCO появляются на сайте у товаров и у пресетов самосборных.
// =========================================================

import { useMemo, useState } from "react";
import { Loader2, Save, Scissors, Search } from "lucide-react";
import {
  boxDieRegistryToCartonDies,
  createBoxDieEntryId,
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

  const filteredProducts = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        `${p.lengthMm} ${p.widthMm} ${p.heightMm}`.includes(q) ||
        `${p.lengthMm}x${p.widthMm}x${p.heightMm}`.includes(q)
    );
  }, [products, filter]);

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

      {customSizes.length > 0 && (
        <div className="bdr-panel">
          <div className="bdr-panel__head bdr-panel__head--sub">
            <h2 className="bdr-panel__subtitle">
              Размеры самосборных коробок ({customSizes.length})
            </h2>
          </div>
          <div className="bdr-list">
            {customSizes.map((size) =>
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
            Товары-коробки каталога ({products.length})
          </h2>
          <label className="bdr-search">
            <Search size={14} />
            <input
              className="bdr-input"
              placeholder="Поиск по названию или размеру"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </label>
        </div>
        <div className="bdr-list">
          {filteredProducts.map((product) =>
            renderRow(
              rowKey("product", product.id),
              product.name,
              formatDims(product.lengthMm, product.widthMm, product.heightMm),
              product.price > 0 ? `${product.price.toLocaleString("ru-RU")} ₽` : undefined
            )
          )}
          {filteredProducts.length === 0 && (
            <div className="bdr-empty">Ничего не найдено</div>
          )}
        </div>
      </div>
    </div>
  );
}
