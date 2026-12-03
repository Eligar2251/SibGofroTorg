// =========================================================
// FILE: src/components/admin/ProductionPlanEditor.tsx
// План на изготовление БЕЗ комплектации.
//
// Бывает так: работнику надо изготовить то, что не проходило через
// склад. Комплектации нет — значит, план составляется руками:
// человек вводит позиции (что изготовить и сколько) и сырьё (сколько
// листов расходуется), а листы по позициям считаются автоматически —
// по тому же правилу, что и в плане по комплектации.
//
// Черновик сохраняется в браузере: закрыл окно — работа не потеряна.
//
// Печатный бланк рисуется отдельно (ProductionPlanSheet) и живёт
// рядом, а не внутри окна: так печать изолирована от админки.
// =========================================================

"use client";

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Plus, Printer, Trash2, X } from "lucide-react";
import {
  buildManualProductionPlan,
  normalizePlanDate,
  type ManualPlanItem,
  type ManualPlanSpentItem,
  type ProductionPlan,
} from "@/lib/production-plan";
import { ProductionPlanSheet } from "@/components/admin/ProductionPlanSheet";
import { ProductNameInput } from "@/components/admin/ProductNameInput";
import type { PickerProduct } from "@/components/admin/ProductPicker";

/** Ключ черновика в браузере. */
const DRAFT_KEY = "sgt:production-plan-manual-draft:v1";

interface ManualDraft {
  items: ManualPlanItem[];
  spent: ManualPlanSpentItem[];
  planDate: string;
  comment: string;
}

function emptyDraft(): ManualDraft {
  return {
    items: [{ name: "", sku: "", quantity: 0, sheets: null }],
    spent: [],
    planDate: normalizePlanDate(null),
    comment: "",
  };
}

function loadDraft(): ManualDraft {
  if (typeof window === "undefined") return emptyDraft();
  try {
    const raw = window.localStorage.getItem(DRAFT_KEY);
    if (!raw) return emptyDraft();
    const parsed = JSON.parse(raw) as Partial<ManualDraft>;
    const items = Array.isArray(parsed.items)
      ? parsed.items.map((item) => ({
          name: String(item?.name ?? ""),
          sku: item?.sku ? String(item.sku) : "",
          quantity: Number(item?.quantity) || 0,
          sheets:
            item?.sheets == null ? null : Number(item.sheets) || 0,
        }))
      : [];
    const spent = Array.isArray(parsed.spent)
      ? parsed.spent.map((item) => ({
          name: String(item?.name ?? ""),
          sku: item?.sku ? String(item.sku) : "",
          quantity: Number(item?.quantity) || 0,
        }))
      : [];
    return {
      items: items.length ? items : emptyDraft().items,
      spent,
      planDate: normalizePlanDate(parsed.planDate ?? null),
      comment: typeof parsed.comment === "string" ? parsed.comment : "",
    };
  } catch {
    return emptyDraft();
  }
}

function saveDraft(draft: ManualDraft): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    /* приватный режим — работаем без сохранения черновика */
  }
}

export function ProductionPlanEditor({
  onDone,
  products = [],
}: {
  onDone?: () => void;
  /** Товары из базы — подсказки в поле «наименование». */
  products?: PickerProduct[];
}) {
  const [draft, setDraft] = useState<ManualDraft>(() => loadDraft());
  const [printPlan, setPrintPlan] = useState<ProductionPlan | null>(null);

  // Черновик сохраняется на лету: закрыл вкладку — работа на месте.
  useEffect(() => {
    saveDraft(draft);
  }, [draft]);

  const plan = useMemo(
    () =>
      buildManualProductionPlan(draft.items, {
        planDate: draft.planDate,
        spent: draft.spent,
        comment: draft.comment,
      }),
    [draft],
  );

  function updateItem(index: number, patch: Partial<ManualPlanItem>) {
    setDraft((prev) => ({
      ...prev,
      items: prev.items.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));
  }

  function addItem() {
    setDraft((prev) => ({
      ...prev,
      items: [
        ...prev.items,
        { name: "", sku: "", quantity: 0, sheets: null },
      ],
    }));
  }

  function removeItem(index: number) {
    setDraft((prev) => ({
      ...prev,
      items: prev.items.filter((_, i) => i !== index),
    }));
  }

  function updateSpent(index: number, patch: Partial<ManualPlanSpentItem>) {
    setDraft((prev) => ({
      ...prev,
      spent: prev.spent.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));
  }

  function addSpent() {
    setDraft((prev) => ({
      ...prev,
      spent: [...prev.spent, { name: "", sku: "", quantity: 0 }],
    }));
  }

  function removeSpent(index: number) {
    setDraft((prev) => ({
      ...prev,
      spent: prev.spent.filter((_, i) => i !== index),
    }));
  }

  const cellStyle: CSSProperties = {
    padding: "4px 6px",
    border: "1px solid var(--adm-border-mid, #d8d2c6)",
    borderRadius: 6,
    width: "100%",
    background: "var(--adm-paper, #fff)",
    color: "var(--adm-ink, #23231f)",
    fontSize: 13,
  };

  return (
    <>
      <div
        className="admin-modal-overlay"
        data-admin="true"
        onClick={() => onDone?.()}
      >
        <div
          className="admin-modal"
          style={{ maxWidth: 920, width: "100%" }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="admin-modal__head">
            <h3 className="admin-modal__title">
              План на изготовление — без комплектации
            </h3>
            <button
              type="button"
              onClick={() => onDone?.()}
              className="admin-modal__close"
              aria-label="Закрыть"
            >
              <X size={14} />
            </button>
          </div>

          <p className="admin-modal__desc">
            Заполните, что нужно изготовить и сколько листов расходуется.
            Листы по позициям посчитаются сами — пропорционально
            количеству. Позиции и сырьё можно выбрать из базы или вписать
            руками; пустые строки тоже попадут в бланк — на них допишут
            в цеху. Черновик сохраняется в этом браузере.
          </p>

          <div
            style={{
              display: "flex",
              gap: 12,
              flexWrap: "wrap",
              marginBottom: 14,
            }}
          >
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>Дата плана</span>
              <input
                type="date"
                value={draft.planDate}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    planDate: normalizePlanDate(e.target.value),
                  }))
                }
                style={cellStyle}
              />
            </label>
            <label
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 4,
                flex: "1 1 320px",
              }}
            >
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                Комментарий (печатается под таблицей)
              </span>
              <input
                type="text"
                value={draft.comment}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, comment: e.target.value }))
                }
                style={cellStyle}
              />
            </label>
          </div>

          {/* ── Позиции ── */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 6,
            }}
          >
            <b style={{ fontSize: 13.5 }}>Что изготовить</b>
            <button
              type="button"
              className="admin-btn admin-btn--sm"
              onClick={addItem}
            >
              <Plus size={13} /> Позиция
            </button>
          </div>

          <div style={{ overflowX: "auto" }}>
            <table className="admin-table" style={{ width: "100%" }}>
              <thead>
                <tr>
                  <th style={{ width: "32%" }}>Наименование</th>
                  <th style={{ width: "18%" }}>Артикул</th>
                  <th style={{ width: "16%" }}>Кол-во</th>
                  <th style={{ width: "16%" }}>Листов</th>
                  <th style={{ width: 40 }} />
                </tr>
              </thead>
              <tbody>
                {draft.items.map((item, index) => (
                  <tr key={index}>
                    <td>
                      <ProductNameInput
                        products={products}
                        value={item.name}
                        placeholder="Выберите из базы или впишите своё"
                        onChange={(value) => updateItem(index, { name: value })}
                        onPick={(picked) =>
                          updateItem(index, {
                            name: picked.name,
                            sku: picked.sku ?? "",
                          })
                        }
                      />
                    </td>
                    <td>
                      <input
                        value={item.sku ?? ""}
                        onChange={(e) =>
                          updateItem(index, { sku: e.target.value })
                        }
                        style={cellStyle}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        min={0}
                        value={item.quantity || ""}
                        onChange={(e) =>
                          updateItem(index, {
                            quantity: Number(e.target.value) || 0,
                          })
                        }
                        style={cellStyle}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        min={0}
                        placeholder="авто"
                        value={
                          item.sheets == null
                            ? ""
                            : item.sheets || ""
                        }
                        onChange={(e) => {
                          const raw = e.target.value;
                          updateItem(index, {
                            sheets: raw === "" ? null : Number(raw) || 0,
                          });
                        }}
                        style={cellStyle}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="admin-btn admin-btn--ghost admin-btn--sm"
                        onClick={() => removeItem(index)}
                        title="Убрать позицию"
                      >
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p
            style={{
              margin: "6px 0 0",
              fontSize: 12,
              color: "var(--adm-ink-muted, #6b6b60)",
            }}
          >
            Пустая колонка «Листов» — считается автоматически по сырью.
            Вписал число — считается как написано.
            {plan.rows.some((row) => row.name) ? (
              <>
                {" Сейчас: "}
                {plan.rows
                  .filter((row) => row.name)
                  .map((row) => `${row.name} — ${row.sheetsSpent} шт.`)
                  .join("; ")}
                .
              </>
            ) : null}
          </p>

          {/* ── Сырьё ── */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              margin: "16px 0 6px",
            }}
          >
            <b style={{ fontSize: 13.5 }}>Сырьё (расходуется)</b>
            <button
              type="button"
              className="admin-btn admin-btn--sm"
              onClick={addSpent}
            >
              <Plus size={13} /> Сырьё
            </button>
          </div>

          <div style={{ overflowX: "auto" }}>
            <table className="admin-table" style={{ width: "100%" }}>
              <thead>
                <tr>
                  <th style={{ width: "52%" }}>Наименование</th>
                  <th style={{ width: "18%" }}>Артикул</th>
                  <th style={{ width: "22%" }}>Количество, шт.</th>
                  <th style={{ width: 40 }} />
                </tr>
              </thead>
              <tbody>
                {draft.spent.map((item, index) => (
                  <tr key={index}>
                    <td>
                      <ProductNameInput
                        products={products}
                        value={item.name}
                        placeholder="Выберите из базы или впишите своё"
                        onChange={(value) => updateSpent(index, { name: value })}
                        onPick={(picked) =>
                          updateSpent(index, {
                            name: picked.name,
                            sku: picked.sku ?? "",
                          })
                        }
                      />
                    </td>
                    <td>
                      <input
                        value={item.sku ?? ""}
                        onChange={(e) =>
                          updateSpent(index, { sku: e.target.value })
                        }
                        style={cellStyle}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        min={0}
                        value={item.quantity || ""}
                        onChange={(e) =>
                          updateSpent(index, {
                            quantity: Number(e.target.value) || 0,
                          })
                        }
                        style={cellStyle}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="admin-btn admin-btn--ghost admin-btn--sm"
                        onClick={() => removeSpent(index)}
                        title="Убрать сырьё"
                      >
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
                {!draft.spent.length ? (
                  <tr>
                    <td colSpan={4}>
                      <span
                        style={{
                          fontSize: 12.5,
                          color: "var(--adm-ink-muted, #6b6b60)",
                        }}
                      >
                        Сырьё не указано — листы по позициям будут нулевыми.
                      </span>
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 10,
              alignItems: "center",
              justifyContent: "space-between",
              marginTop: 16,
            }}
          >
            <span style={{ fontSize: 13, fontWeight: 600 }}>
              Итого: позиций {plan.rows.length} · изготовить{" "}
              {plan.totalQuantity} шт. · листов {plan.totalSheets}
            </span>
            <div className="admin-modal__actions">
              <button
                type="button"
                className="admin-btn admin-btn--ghost"
                onClick={() => {
                  setDraft(emptyDraft());
                  setPrintPlan(null);
                }}
              >
                Очистить
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--primary"
                onClick={() => setPrintPlan(plan)}
                disabled={!plan.rows.length}
                title={
                  plan.rows.length
                    ? "Открыть печатный бланк"
                    : "Сначала добавьте хотя бы одну строку"
                }
              >
                <Printer size={15} /> Печать
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Бланк — отдельным элементом портала: так печать изолирована
          от админки и от этого окна. */}
      {printPlan ? (
        <ProductionPlanSheet plan={printPlan} onDone={() => setPrintPlan(null)} />
      ) : null}
    </>
  );
}
