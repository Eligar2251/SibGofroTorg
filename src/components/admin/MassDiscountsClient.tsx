// src/components/admin/MassDiscountsClient.tsx
"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  Eraser,
  Percent,
  Search,
} from "lucide-react";
import {
  roundDiscountedPrice,
  saleDateKey,
  salePeriodLabel,
} from "@/lib/types";

export interface MassDiscountProduct {
  id: string;
  name: string;
  price: number | null;
  categoryId: string | null;
  isSale: boolean;
  discountType?: "percent" | "fixed" | null;
  discountValue?: number | null;
  saleStart?: string | null;
  saleEnd?: string | null;
}

interface MassDiscountsClientProps {
  categories: { id: string; name: string }[];
  products: MassDiscountProduct[];
}

type ScopeType = "category" | "products";
type Mode = "apply" | "clear";

const PICKER_PAGE_SIZE = 150;

function dateKeyPlusDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return saleDateKey(d);
}

/** Предпросмотр новой цены: как посчитает сайт (процент + округление). */
function previewPrice(price: number, percent: number, rounding: string): number {
  const raw = price * (1 - percent / 100);
  const step = Number(rounding);
  return step ? roundDiscountedPrice(raw, step) : Math.round(raw);
}

function plural(n: number, forms: [string, string, string]): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

export function MassDiscountsClient({ categories, products }: MassDiscountsClientProps) {
  const router = useRouter();
  const [scope, setScope] = useState<ScopeType>("category");
  const [categoryId, setCategoryId] = useState(categories[0]?.id || "");
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [percent, setPercent] = useState("15");
  const [rounding, setRounding] = useState("1");
  const [startDate, setStartDate] = useState(() => saleDateKey(new Date()));
  const [endDate, setEndDate] = useState(() => dateKeyPlusDays(14));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const categoryName = (id: string | null) =>
    categories.find((c) => c.id === id)?.name || "Без категории";

  const inCategory = useMemo(
    () => (categoryId ? products.filter((p) => p.categoryId === categoryId) : []),
    [products, categoryId]
  );

  const targetProducts = useMemo(
    () =>
      scope === "category"
        ? inCategory
        : products.filter((p) => selectedSet.has(p.id)),
    [scope, inCategory, products, selectedSet]
  );

  const pickerFiltered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return products;
    return products.filter((p) => p.name.toLowerCase().includes(q));
  }, [products, query]);

  const percentNum = Number(percent);
  const periodPreview = salePeriodLabel([
    { saleStart: startDate || null, saleEnd: endDate || null },
  ]);
  const examples = targetProducts.filter((p) => p.price != null).slice(0, 3);

  function toggleProduct(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  function validate(mode: Mode): string | null {
    if (scope === "category" && !categoryId) return "Выберите категорию.";
    if (scope === "products" && selectedIds.length === 0) {
      return "Выберите хотя бы один товар.";
    }
    if (mode === "apply") {
      if (!Number.isFinite(percentNum) || percentNum <= 0 || percentNum >= 100) {
        return "Процент скидки должен быть больше 0 и меньше 100 (например, 15).";
      }
      if (startDate && endDate && endDate < startDate) {
        return "Дата окончания акции раньше даты начала.";
      }
    }
    return null;
  }

  async function submit(mode: Mode) {
    const err = validate(mode);
    if (err) {
      setResult({ ok: false, text: err });
      return;
    }
    const count = targetProducts.length;
    const confirmed =
      mode === "apply"
        ? window.confirm(
            `Применить скидку −${percent}% к ${count} ${plural(count, ["товару", "товарам", "товарам"])}` +
              (periodPreview ? ` (период: ${periodPreview})` : "") +
              "?\n\nТовары появятся в распродаже на главной в пределах периода акции."
          )
        : window.confirm(
            `Снять распродажу у ${count} ${plural(count, ["товара", "товаров", "товаров"])}? Скидки, округление и даты акции будут очищены.`
          );
    if (!confirmed) return;

    setBusy(true);
    setResult(null);
    try {
      const res = await fetch("/api/admin/mass-discount", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          scope:
            scope === "category"
              ? { type: "category", categoryId }
              : { type: "products", ids: selectedIds },
          percent: percentNum,
          rounding: Number(rounding),
          start: startDate || null,
          end: endDate || null,
        }),
      });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok) throw new Error(data.error || "Ошибка сервера");
      const skippedText =
        data.skipped > 0
          ? ` Пропущено (услуги и товары без цены): ${data.skipped}.`
          : "";
      setResult({
        ok: true,
        text:
          (mode === "apply"
            ? `Готово: скидка −${percent}% применена к ${data.updated} ${plural(data.updated, ["товару", "товарам", "товарам"])}.`
            : `Готово: распродажа снята у ${data.updated} ${plural(data.updated, ["товара", "товаров", "товаров"])}.`) +
          skippedText,
      });
      router.refresh();
    } catch (e) {
      setResult({
        ok: false,
        text: e instanceof Error ? e.message : "Ошибка сети при массовом обновлении.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-stack">
      {/* ── Что скидываем ── */}
      <div className="admin-card">
        <div className="admin-card__pad admin-stack">
          <h2 className="admin-h2">Что скидываем</h2>

          <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
            <label className="admin-check">
              <input
                type="radio"
                name="mass-scope"
                checked={scope === "category"}
                onChange={() => setScope("category")}
              />
              <span>Всю категорию</span>
            </label>
            <label className="admin-check">
              <input
                type="radio"
                name="mass-scope"
                checked={scope === "products"}
                onChange={() => setScope("products")}
              />
              <span>Выбранные товары (коробки)</span>
            </label>
          </div>

          {scope === "category" && (
            <div className="admin-field" style={{ maxWidth: 460 }}>
              <label className="admin-label">Категория</label>
              <select
                className="admin-select"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <span className="admin-hint">
                В категории сейчас {inCategory.length}{" "}
                {plural(inCategory.length, ["товар", "товара", "товаров"])}.
                Скидку получат товары с ценой (услуги пропускаются).
              </span>
            </div>
          )}

          {scope === "products" && (
            <div className="admin-stack">
              <div className="admin-field" style={{ maxWidth: 460 }}>
                <label className="admin-label">
                  <Search size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                  Поиск товара
                </label>
                <input
                  type="text"
                  className="admin-input"
                  placeholder="Название коробки или товара…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>

              <div
                style={{
                  border: "1px solid var(--adm-border)",
                  borderRadius: 10,
                  maxHeight: 320,
                  overflowY: "auto",
                }}
              >
                {pickerFiltered.length === 0 ? (
                  <p className="admin-hint" style={{ padding: "12px 14px", margin: 0 }}>
                    Ничего не найдено. Уточните поиск.
                  </p>
                ) : (
                  pickerFiltered.slice(0, PICKER_PAGE_SIZE).map((p) => (
                    <label
                      key={p.id}
                      className="admin-check"
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 10,
                        padding: "8px 12px",
                        borderBottom: "1px solid var(--adm-border)",
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selectedSet.has(p.id)}
                        onChange={() => toggleProduct(p.id)}
                        style={{ marginTop: 3 }}
                      />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: "block", fontWeight: 600 }}>{p.name}</span>
                        <span
                          style={{
                            display: "block",
                            fontSize: 12,
                            color: "var(--adm-muted)",
                          }}
                        >
                          {categoryName(p.categoryId)}
                          {p.price != null
                            ? ` · ${p.price.toLocaleString("ru-RU")} ₽`
                            : " · нет цены"}
                        </span>
                      </span>
                      {p.isSale && (
                        <span
                          style={{
                            flex: "0 0 auto",
                            fontSize: 11,
                            fontWeight: 700,
                            color: "#b42318",
                            background: "#fee2e2",
                            borderRadius: 999,
                            padding: "2px 8px",
                          }}
                        >
                          распродажа
                          {p.discountType === "percent" && p.discountValue != null
                            ? ` −${p.discountValue}%`
                            : ""}
                        </span>
                      )}
                    </label>
                  ))
                )}
              </div>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  flexWrap: "wrap",
                }}
              >
                <span className="admin-hint" style={{ margin: 0 }}>
                  Показано {Math.min(pickerFiltered.length, PICKER_PAGE_SIZE)} из{" "}
                  {pickerFiltered.length}
                  {pickerFiltered.length > PICKER_PAGE_SIZE
                    ? " — уточните поиск, чтобы увидеть остальные"
                    : ""}
                  . Выбрано: {selectedIds.length}
                </span>
                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    className="admin-btn admin-btn--ghost"
                    onClick={() => setSelectedIds([])}
                  >
                    Сбросить выбор
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── Условия ── */}
      <div className="admin-card">
        <div className="admin-card__pad admin-stack">
          <h2 className="admin-h2">Условия скидки</h2>

          <div className="admin-grid-2">
            <div className="admin-field">
              <label className="admin-label">Процент скидки, %</label>
              <input
                type="number"
                className="admin-input"
                min={1}
                max={99}
                step={0.5}
                value={percent}
                onChange={(e) => setPercent(e.target.value)}
                placeholder="15"
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Округление цены со скидкой</label>
              <select
                className="admin-select"
                value={rounding}
                onChange={(e) => setRounding(e.target.value)}
              >
                <option value="1">До 1 ₽ (целые рубли)</option>
                <option value="0.5">До 0,5 ₽ (полтинники)</option>
                <option value="0">Без округления</option>
              </select>
            </div>
          </div>

          <div className="admin-grid-2" style={{ marginTop: 4 }}>
            <div className="admin-field">
              <label className="admin-label">
                <CalendarDays size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                Начало акции
              </label>
              <input
                type="date"
                className="admin-input"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Конец акции</label>
              <input
                type="date"
                className="admin-input"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
              <span className="admin-hint">
                Очистите даты, чтобы акция была бессрочной. Вне периода товары
                не показываются в распродаже, а цена считается без скидки.
              </span>
            </div>
          </div>

          {Number.isFinite(percentNum) && percentNum > 0 && percentNum < 100 && (
            <div className="admin-hint" style={{ margin: 0 }}>
              Будет применено к{" "}
              <strong>
                {targetProducts.length}{" "}
                {plural(targetProducts.length, ["товару", "товарам", "товарам"])}
              </strong>
              {periodPreview ? (
                <>
                  {" "}
                  · период акции: <strong>{periodPreview}</strong>
                </>
              ) : (
                " · бессрочно"
              )}
              {examples.length > 0 && (
                <>
                  {" "}
                  · примеры:{" "}
                  {examples.map((p, i) => (
                    <span key={p.id}>
                      {i > 0 ? "; " : ""}
                      {p.name}: {p.price!.toLocaleString("ru-RU")} ₽ →{" "}
                      {previewPrice(p.price!, percentNum, rounding).toLocaleString(
                        "ru-RU",
                        { maximumFractionDigits: 2 }
                      )}{" "}
                      ₽
                    </span>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ── Результат и действия ── */}
      {result && (
        <div
          style={{
            padding: "12px 14px",
            borderRadius: 10,
            border: `1px solid ${result.ok ? "#16a34a" : "#dc2626"}`,
            background: result.ok ? "rgba(22,163,74,0.08)" : "rgba(220,38,38,0.08)",
            display: "flex",
            gap: 10,
            alignItems: "center",
            fontSize: 14,
          }}
        >
          {result.ok ? (
            <CheckCircle2 size={18} color="#16a34a" style={{ flex: "0 0 auto" }} />
          ) : (
            <AlertTriangle size={18} color="#dc2626" style={{ flex: "0 0 auto" }} />
          )}
          <span>{result.text}</span>
        </div>
      )}

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button
          type="button"
          className="admin-btn admin-btn--primary"
          disabled={busy}
          onClick={() => submit("apply")}
        >
          <Percent size={15} /> Применить скидку
        </button>
        <button
          type="button"
          className="admin-btn admin-btn--secondary"
          disabled={busy}
          onClick={() => submit("clear")}
        >
          <Eraser size={15} /> Снять распродажу по выбору
        </button>
      </div>
    </div>
  );
}
