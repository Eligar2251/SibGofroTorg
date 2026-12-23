// =========================================================
// FILE: src/components/admin/ProductionPlanEditor.tsx
// Окно одного плана на изготовление (ПЛ-…).
//
// В строке правится всё: коробка, лист, коробок с листа, коробок,
// листов, оплата. Вписал коробки — посчитались листы, и наоборот;
// вписанное руками программа не меняет, а рядом показывает расчёт.
//
// Новый план до первого сохранения лежит в браузере: закрыли окно —
// введённое не потеряно.
// =========================================================

"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Loader2,
  PackageCheck,
  Plus,
  Printer,
  RotateCcw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { useEscapeClose } from "@/hooks/use-escape-close";
import {
  calcQuantity,
  calcSheets,
  emptyPlanLine,
  findSheetHint,
  normalizePlanDate,
  normalizePlanLines,
  planPostProblems,
  planSheetNeeds,
  planTotals,
  printFromPlan,
  setPlanNumber,
  type PlanLine,
  type PlanPrint,
  type ProductionPlanDoc,
  type SheetHint,
} from "@/lib/production-plan";
import { ProductionPlanSheet } from "@/components/admin/ProductionPlanSheet";
import { ProductNameInput } from "@/components/admin/ProductNameInput";
import type { PickerProduct } from "@/components/admin/ProductPicker";

/* ──────────────── запросы (общие со списком планов) ──────────────── */

export async function requestPlan(
  path: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<{ plan: ProductionPlanDoc }> {
  const res = await fetch(`/api/admin/warehouse/production-plans${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Не удалось выполнить действие");
  return data;
}

/** Листы, которых на складе меньше, чем нужно плану. */
function sheetShortages(lines: PlanLine[], products: PickerProduct[]) {
  return planSheetNeeds(lines).flatMap((need) => {
    const stock = products.find((p) => p.id === need.productId)?.stockQty ?? 0;
    return need.sheets > stock ? [{ ...need, stock }] : [];
  });
}

/** Спрашивает подтверждение и проводит план. null — человек передумал. */
export async function postPlan(
  plan: ProductionPlanDoc,
  products: PickerProduct[],
): Promise<ProductionPlanDoc | null> {
  const problems = planPostProblems(plan.lines);
  if (problems.length) throw new Error(problems.join(". "));
  const shortages = sheetShortages(plan.lines, products);
  const totals = planTotals(plan.lines.filter((line) => line.productId));
  const question = [
    `Провести план ПЛ-${plan.number}? Спишется листов: ${totals.sheets}, поступит коробок: ${totals.quantity}.`,
    ...shortages.map(
      (s) =>
        `Не хватает листа «${s.name}»: нужно ${s.sheets}, на складе ${s.stock}. Остаток уйдёт в минус.`,
    ),
  ].join("\n\n");
  if (!confirm(question)) return null;
  const { plan: posted } = await requestPlan(`/${plan.id}`, "PATCH", {
    action: "post",
    rev: plan.rev,
    allowNegativeStock: shortages.length > 0,
  });
  return posted;
}

export async function unpostPlan(
  plan: ProductionPlanDoc,
): Promise<ProductionPlanDoc | null> {
  if (
    !confirm(
      `Отменить проведение плана ПЛ-${plan.number}? КМП-${plan.assemblyNumber} будет отменена: листы вернутся на склад, коробки спишутся. План снова можно будет править.`,
    )
  ) {
    return null;
  }
  const { plan: draft } = await requestPlan(`/${plan.id}`, "PATCH", {
    action: "unpost",
  });
  return draft;
}

/* ──────────────── несохранённый план в браузере ──────────────── */

const DRAFT_KEY = "sgt:production-plan-draft:v2";
/** Прежний черновик «плана без комплектации»: переносим, чтобы не пропал. */
const OLD_DRAFT_KEY = "sgt:production-plan-manual-draft:v1";

interface PlanForm {
  date: string;
  lines: PlanLine[];
  comment: string;
}

function newLine(): PlanLine {
  return emptyPlanLine(
    `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
  );
}

function readJson(key: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? "null");
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function loadDraft(): PlanForm {
  const draft = readJson(DRAFT_KEY);
  const old = draft ? null : readJson(OLD_DRAFT_KEY);
  const oldItems = Array.isArray(old?.items) ? old.items : [];
  const lines = draft
    ? normalizePlanLines(draft.lines)
    : normalizePlanLines(
        oldItems.map((item, index) => ({
          ...item,
          id: `old${index}`,
          quantityManual: Number(item?.quantity) > 0,
          sheetsManual: Number(item?.sheets) > 0,
        })),
      );
  return {
    date: normalizePlanDate(String(draft?.date ?? "")),
    lines: lines.length ? lines : [newLine()],
    comment: String(draft?.comment ?? old?.comment ?? ""),
  };
}

function saveDraft(form: PlanForm): void {
  try {
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify(form));
  } catch {
    /* приватный режим — работаем без черновика */
  }
}

function clearDraft(): void {
  try {
    window.localStorage.removeItem(DRAFT_KEY);
    window.localStorage.removeItem(OLD_DRAFT_KEY);
  } catch {
    /* приватный режим */
  }
}

function formOf(plan: ProductionPlanDoc): PlanForm {
  return { date: plan.date, lines: plan.lines, comment: plan.comment ?? "" };
}

/* ──────────────── поле с числом ──────────────── */

const formatNumber = (value: number) =>
  value > 0 ? String(value).replace(".", ",") : "";

function NumberField({
  label,
  value,
  disabled,
  calculated,
  manual,
  onChange,
}: {
  label: string;
  value: number;
  disabled: boolean;
  /** Сколько выходит по расчёту; null — считать не из чего. */
  calculated?: number | null;
  manual?: boolean;
  onChange: (value: number | null) => void;
}) {
  // Пока поле в фокусе, показываем ровно то, что набирают («2,» тоже).
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <div>
      <input
        type="text"
        inputMode="decimal"
        className="admin-input"
        style={{ width: "100%", minWidth: 76, textAlign: "right" }}
        aria-label={label}
        value={typed ?? formatNumber(value)}
        disabled={disabled}
        onFocus={(e) => {
          setTyped(formatNumber(value));
          e.target.select();
        }}
        onBlur={() => setTyped(null)}
        onChange={(e) => {
          const raw = e.target.value.replace(/[^\d.,]/g, "");
          setTyped(raw);
          const parsed = Number(raw.replace(",", "."));
          if (raw === "") onChange(null);
          else if (Number.isFinite(parsed)) onChange(parsed);
        }}
      />
      {!disabled && calculated != null && manual && calculated !== value ? (
        <button
          type="button"
          onClick={() => onChange(null)}
          title="Вернуть расчёт программы"
          style={{
            border: "none",
            background: "none",
            padding: "3px 0 0",
            font: "inherit",
            fontSize: 12,
            textDecoration: "underline",
            cursor: "pointer",
            color: "var(--adm-rust-dark, #7c2214)",
          }}
        >
          по расчёту {formatNumber(calculated)}
        </button>
      ) : !disabled && manual === false && value > 0 ? (
        <div
          style={{
            paddingTop: 3,
            fontSize: 12,
            color: "var(--adm-muted, #666)",
          }}
        >
          посчитано
        </div>
      ) : null}
    </div>
  );
}

/* ──────────────── окно ──────────────── */

export function ProductionPlanEditor({
  initial,
  products,
  hints,
  onChanged,
  onStockChanged,
  onClose,
}: {
  /** null — новый план. */
  initial: ProductionPlanDoc | null;
  products: PickerProduct[];
  hints: SheetHint[];
  onChanged: (plan: ProductionPlanDoc) => void;
  onStockChanged: () => void;
  onClose: () => void;
}) {
  const [plan, setPlan] = useState<ProductionPlanDoc | null>(initial);
  const [form, setForm] = useState<PlanForm>(() =>
    initial ? formOf(initial) : loadDraft(),
  );
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<"save" | "post" | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [printing, setPrinting] = useState<PlanPrint | null>(null);

  const posted = plan?.status === "posted";
  const locked = posted || busy !== null;
  const totals = planTotals(form.lines);
  const needs = planSheetNeeds(form.lines);

  useEffect(() => {
    if (!plan && dirty) saveDraft(form);
  }, [plan, dirty, form]);

  function close() {
    if (busy) return;
    // Новый план не пропадёт: он лежит в браузере.
    if (plan && dirty && !confirm("Закрыть без сохранения изменений?")) return;
    onClose();
  }
  useEscapeClose(close, !printing);

  function change(update: (prev: PlanForm) => PlanForm) {
    setForm(update);
    setDirty(true);
    setNote("");
  }

  function changeLine(id: string, update: (line: PlanLine) => PlanLine) {
    change((prev) => ({
      ...prev,
      lines: prev.lines.map((line) => (line.id === id ? update(line) : line)),
    }));
  }

  /** Подставляет лист и выход с листа из прошлых документов. */
  function withHint(line: PlanLine): PlanLine {
    const hint = findSheetHint(hints, line.productId, line.sheetProductId);
    const sheet = products.find((p) => p.id === hint?.sheetProductId);
    if (!hint || !sheet || (line.sheetName && !line.sheetProductId)) {
      return line;
    }
    return setPlanNumber(
      { ...line, sheetProductId: sheet.id, sheetName: sheet.name },
      "perSheet",
      hint.perSheet,
    );
  }

  function applyServerPlan(next: ProductionPlanDoc) {
    setPlan(next);
    setForm(formOf(next));
    setDirty(false);
    onChanged(next);
  }

  async function save(): Promise<ProductionPlanDoc> {
    if (plan && !dirty) return plan;
    const { plan: saved } = plan
      ? await requestPlan(`/${plan.id}`, "PUT", { ...form, rev: plan.rev })
      : await requestPlan("", "POST", form);
    if (!plan) clearDraft();
    applyServerPlan(saved);
    return saved;
  }

  async function run(kind: "save" | "post", action: () => Promise<string>) {
    setBusy(kind);
    setError("");
    setNote("");
    try {
      setNote(await action());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ошибка сети");
    } finally {
      setBusy(null);
    }
  }

  const handleSave = () =>
    run("save", async () => `План ПЛ-${(await save()).number} сохранён`);

  const handlePost = () =>
    run("post", async () => {
      // Сначала проверка: незаполненный план не сохраняем ради проведения.
      const problems = planPostProblems(form.lines);
      if (problems.length) throw new Error(problems.join(". "));
      const saved = await save();
      const next = await postPlan(saved, products);
      if (!next) return `План ПЛ-${saved.number} сохранён, но не проведён`;
      applyServerPlan(next);
      onStockChanged();
      return `План проведён: КМП-${next.assemblyNumber}`;
    });

  const handleUnpost = () =>
    run("post", async () => {
      if (!plan) return "";
      const saved = await save();
      const next = await unpostPlan(saved);
      if (!next) return "";
      applyServerPlan(next);
      onStockChanged();
      return "Проведение отменено, план снова можно править";
    });

  return (
    <>
      <div className="admin-modal-overlay" data-admin="true">
        <div
          className="admin-modal"
          role="dialog"
          aria-modal="true"
          aria-label="План на изготовление"
          style={{ maxWidth: 1180 }}
        >
          <div className="admin-modal__head">
            <h3 className="admin-modal__title">
              {plan ? `План ПЛ-${plan.number}` : "Новый план"}
              {posted ? ` — проведён (КМП-${plan.assemblyNumber})` : ""}
            </h3>
            <button
              type="button"
              onClick={close}
              className="admin-modal__close"
              aria-label="Закрыть"
            >
              <X size={14} />
            </button>
          </div>

          <p className="admin-modal__desc">
            {posted
              ? "План проведён, поэтому меняются только оплата и комментарий. Чтобы поправить остальное, отмените проведение."
              : "Укажите коробки — посчитаются листы, укажите листы — посчитаются коробки. Любое число можно вписать своё."}
          </p>

          <div
            style={{
              display: "flex",
              gap: 12,
              flexWrap: "wrap",
              marginBottom: 14,
            }}
          >
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              Дата
              <input
                type="date"
                className="admin-input"
                value={form.date}
                disabled={locked}
                onChange={(e) =>
                  change((prev) => ({
                    ...prev,
                    date: normalizePlanDate(e.target.value),
                  }))
                }
              />
            </label>
            <label
              style={{
                display: "grid",
                gap: 4,
                fontSize: 13,
                flex: "1 1 320px",
              }}
            >
              Комментарий (будет на бланке)
              <input
                type="text"
                className="admin-input"
                maxLength={500}
                value={form.comment}
                disabled={busy !== null}
                onChange={(e) =>
                  change((prev) => ({ ...prev, comment: e.target.value }))
                }
              />
            </label>
          </div>

          <div className="admin-table-wrap">
            <table className="admin-table" style={{ minWidth: 960 }}>
              <thead>
                <tr>
                  <th style={{ width: 34 }}>№</th>
                  <th>Коробка</th>
                  <th>Из какого листа</th>
                  <th style={{ width: 104 }}>С листа</th>
                  <th style={{ width: 118 }}>Коробок</th>
                  <th style={{ width: 118 }}>Листов</th>
                  <th style={{ width: 92 }}>Оплачено</th>
                  <th style={{ width: 44 }} />
                </tr>
              </thead>
              <tbody>
                {form.lines.map((line, index) => (
                  <tr key={line.id}>
                    <td style={{ verticalAlign: "top", paddingTop: 20 }}>{index + 1}</td>
                    <td style={{ verticalAlign: "top" }}>
                      {locked ? (
                        line.name || "—"
                      ) : (
                        <ProductNameInput
                          products={products}
                          value={line.name}
                          placeholder="Со склада или своё название"
                          onChange={(name) =>
                            changeLine(line.id, (prev) => ({
                              ...prev,
                              name,
                              productId: "",
                              sku: "",
                            }))
                          }
                          onPick={(picked) =>
                            changeLine(line.id, (prev) =>
                              withHint({
                                ...prev,
                                productId: picked.id,
                                name: picked.name,
                                sku: picked.sku ?? "",
                              }),
                            )
                          }
                        />
                      )}
                    </td>
                    <td style={{ verticalAlign: "top" }}>
                      {locked ? (
                        line.sheetName || "—"
                      ) : (
                        <ProductNameInput
                          products={products}
                          value={line.sheetName}
                          placeholder="Со склада или своё название"
                          onChange={(sheetName) =>
                            changeLine(line.id, (prev) => ({
                              ...prev,
                              sheetName,
                              sheetProductId: "",
                            }))
                          }
                          onPick={(picked) =>
                            changeLine(line.id, (prev) =>
                              withHint({
                                ...prev,
                                sheetProductId: picked.id,
                                sheetName: picked.name,
                              }),
                            )
                          }
                        />
                      )}
                    </td>
                    <td style={{ verticalAlign: "top" }}>
                      <NumberField
                        label={`Строка ${index + 1}: коробок с листа`}
                        value={line.perSheet}
                        disabled={locked}
                        onChange={(value) =>
                          changeLine(line.id, (prev) =>
                            setPlanNumber(prev, "perSheet", value),
                          )
                        }
                      />
                    </td>
                    <td style={{ verticalAlign: "top" }}>
                      <NumberField
                        label={`Строка ${index + 1}: коробок`}
                        value={line.quantity}
                        manual={line.quantityManual}
                        // Пока листы сами посчитаны от коробок, сверять не с чем.
                        calculated={
                          line.sheetsManual ? calcQuantity(line) : null
                        }
                        disabled={locked}
                        onChange={(value) =>
                          changeLine(line.id, (prev) =>
                            setPlanNumber(prev, "quantity", value),
                          )
                        }
                      />
                    </td>
                    <td style={{ verticalAlign: "top" }}>
                      <NumberField
                        label={`Строка ${index + 1}: листов`}
                        value={line.sheets}
                        manual={line.sheetsManual}
                        calculated={
                          line.quantityManual ? calcSheets(line) : null
                        }
                        disabled={locked}
                        onChange={(value) =>
                          changeLine(line.id, (prev) =>
                            setPlanNumber(prev, "sheets", value),
                          )
                        }
                      />
                    </td>
                    <td style={{ verticalAlign: "top" }}>
                      <label
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          paddingTop: 9,
                          cursor: "pointer",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={line.paid}
                          disabled={busy !== null}
                          aria-label={`Строка ${index + 1}: оплачено`}
                          onChange={(e) => {
                            const paid = e.target.checked;
                            changeLine(line.id, (prev) => ({ ...prev, paid }));
                          }}
                        />
                        {line.paid ? "Да" : "Нет"}
                      </label>
                    </td>
                    <td style={{ verticalAlign: "top" }}>
                      {!locked && (
                        <button
                          type="button"
                          className="admin-btn admin-btn--ghost admin-btn--sm"
                          aria-label={`Удалить строку ${index + 1}`}
                          title="Удалить строку"
                          onClick={() =>
                            change((prev) => ({
                              ...prev,
                              lines: prev.lines.filter((l) => l.id !== line.id),
                            }))
                          }
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr style={{ fontWeight: 700 }}>
                  <td />
                  <td colSpan={3}>Итого</td>
                  <td style={{ textAlign: "right" }}>
                    {totals.quantity.toLocaleString("ru-RU")}
                  </td>
                  <td style={{ textAlign: "right" }}>
                    {totals.sheets.toLocaleString("ru-RU")}
                  </td>
                  <td>
                    {totals.paid} из {totals.positions}
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>

          {!posted && (
            <button
              type="button"
              className="admin-btn admin-btn--ghost admin-btn--sm"
              style={{ marginTop: 10 }}
              disabled={locked}
              onClick={() =>
                change((prev) => ({
                  ...prev,
                  lines: [...prev.lines, newLine()],
                }))
              }
            >
              <Plus size={13} /> Добавить строку
            </button>
          )}

          {!posted && needs.length > 0 && (
            <ul
              style={{
                margin: "14px 0 0",
                padding: 0,
                listStyle: "none",
                fontSize: 13,
              }}
            >
              {needs.map((need) => {
                const stock =
                  products.find((p) => p.id === need.productId)?.stockQty ?? 0;
                return (
                  <li
                    key={need.productId}
                    style={{
                      color:
                        need.sheets > stock
                          ? "var(--adm-rust-dark, #7c2214)"
                          : "var(--adm-muted, #666)",
                    }}
                  >
                    {need.name}: нужно {need.sheets.toLocaleString("ru-RU")}, на
                    складе {stock.toLocaleString("ru-RU")}
                    {need.sheets > stock ? " — не хватает" : ""}
                  </li>
                );
              })}
            </ul>
          )}

          {error && (
            <div
              role="alert"
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                marginTop: 14,
                padding: "10px 14px",
                borderRadius: 10,
                background: "rgba(184, 58, 36, 0.1)",
                color: "var(--adm-rust-dark, #7c2214)",
                fontSize: 13.5,
              }}
            >
              <AlertTriangle size={16} style={{ flexShrink: 0 }} />
              <span>{error}</span>
            </div>
          )}
          {note && (
            <p role="status" style={{ margin: "14px 0 0", fontSize: 13.5 }}>
              {note}
            </p>
          )}

          <div className="admin-modal__actions" style={{ marginTop: 16 }}>
            <button
              type="button"
              className="admin-btn admin-btn--ghost"
              disabled={busy !== null}
              onClick={() =>
                setPrinting(
                  printFromPlan({
                    ...form,
                    number: plan?.number,
                    createdBy: plan?.createdBy ?? null,
                  }),
                )
              }
            >
              <Printer size={15} /> Печать
            </button>
            <button
              type="button"
              className="admin-btn admin-btn--ghost"
              disabled={busy !== null}
              onClick={posted ? handleUnpost : handlePost}
            >
              {busy === "post" ? (
                <Loader2 size={15} className="spin" />
              ) : posted ? (
                <RotateCcw size={15} />
              ) : (
                <PackageCheck size={15} />
              )}
              {posted ? "Отменить проведение" : "Провести"}
            </button>
            <button
              type="button"
              className="admin-btn admin-btn--primary"
              disabled={busy !== null || (plan !== null && !dirty)}
              onClick={handleSave}
            >
              {busy === "save" ? (
                <Loader2 size={15} className="spin" />
              ) : (
                <Save size={15} />
              )}
              Сохранить
            </button>
          </div>
        </div>
      </div>

      {printing && (
        <ProductionPlanSheet
          plan={printing}
          onDone={() => setPrinting(null)}
        />
      )}
    </>
  );
}
