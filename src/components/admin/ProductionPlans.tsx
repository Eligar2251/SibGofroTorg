// =========================================================
// FILE: src/components/admin/ProductionPlans.tsx
// Планы на изготовление (ПЛ-…): список, создание, проведение.
//
// План живёт отдельно от комплектаций: составили, правим, печатаем.
// Склад меняется только по кнопке «Провести» — тогда появляется КМП-….
// =========================================================

"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Loader2,
  PackageCheck,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { ModalPortal } from "@/components/admin/ModalPortal";
import {
  ProductionPlanEditor,
  postPlan,
  requestPlan,
  unpostPlan,
} from "@/components/admin/ProductionPlanEditor";
import type { PickerProduct } from "@/components/admin/ProductPicker";
import {
  formatPlanDate,
  isBlankPlanLine,
  planTotals,
  printFromPlan,
  type PlanPrint,
  type ProductionPlanDoc,
  type SheetHint,
} from "@/lib/production-plan";

function upsert(
  plans: ProductionPlanDoc[],
  plan: ProductionPlanDoc,
): ProductionPlanDoc[] {
  return [plan, ...plans.filter((p) => p.id !== plan.id)].sort(
    (a, b) => b.number - a.number,
  );
}

export function ProductionPlans({
  plans,
  notice,
  products,
  hints,
  onPlansChange,
  onPrint,
  onStockChanged,
}: {
  plans: ProductionPlanDoc[];
  notice: string;
  products: PickerProduct[];
  hints: SheetHint[];
  onPlansChange: (
    update: (prev: ProductionPlanDoc[]) => ProductionPlanDoc[],
  ) => void;
  onPrint: (plan: PlanPrint) => void;
  /** План провели или отменили: журнал КМП-… и остатки устарели. */
  onStockChanged: () => void;
}) {
  /** Открытый план; «new» — новый, null — окно закрыто. */
  const [editing, setEditing] = useState<ProductionPlanDoc | "new" | null>(
    null,
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");

  function applyPlan(plan: ProductionPlanDoc) {
    onPlansChange((prev) => upsert(prev, plan));
  }

  async function run(
    plan: ProductionPlanDoc,
    action: () => Promise<ProductionPlanDoc | null>,
  ) {
    setBusyId(plan.id);
    setError("");
    try {
      const updated = await action();
      if (updated) {
        applyPlan(updated);
        onStockChanged();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ошибка сети");
    } finally {
      setBusyId(null);
    }
  }

  async function remove(plan: ProductionPlanDoc) {
    if (!confirm(`Удалить план ПЛ-${plan.number}?`)) return;
    await run(plan, async () => {
      await requestPlan(`/${plan.id}`, "DELETE");
      onPlansChange((prev) => prev.filter((p) => p.id !== plan.id));
      return null;
    });
  }

  return (
    <div className="admin-card" style={{ padding: 16 }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          marginBottom: 12,
        }}
      >
        <div>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>
            Планы на изготовление
          </h3>
          <p
            style={{
              margin: "3px 0 0",
              fontSize: 13,
              color: "var(--adm-muted, #666)",
            }}
          >
            Склад не меняется, пока план не проведён.
          </p>
        </div>
        <button
          type="button"
          className="admin-btn admin-btn--primary"
          onClick={() => setEditing("new")}
        >
          <Plus size={15} /> Новый план
        </button>
      </div>

      {(notice || error) && (
        <div
          role="alert"
          style={{
            display: "flex",
            gap: 8,
            alignItems: "center",
            padding: "10px 14px",
            marginBottom: 12,
            borderRadius: 10,
            background: "rgba(184, 58, 36, 0.1)",
            color: "var(--adm-rust-dark, #7c2214)",
            fontSize: 13.5,
          }}
        >
          <AlertTriangle size={16} style={{ flexShrink: 0 }} />
          <span>{error || notice}</span>
        </div>
      )}

      {plans.length === 0 ? (
        <div
          style={{
            padding: "18px 16px",
            textAlign: "center",
            color: "var(--adm-muted, #666)",
            fontSize: 13.5,
          }}
        >
          Планов пока нет.
        </div>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>План</th>
                <th>Дата</th>
                <th>Что изготовить</th>
                <th style={{ textAlign: "right" }}>Коробок</th>
                <th style={{ textAlign: "right" }}>Листов</th>
                <th>Оплачено</th>
                <th>Статус</th>
                <th style={{ textAlign: "right" }}>Действия</th>
              </tr>
            </thead>
            <tbody>
              {plans.map((plan) => {
                const totals = planTotals(plan.lines);
                const names = plan.lines
                  .filter((line) => !isBlankPlanLine(line))
                  .map((line) => line.name || line.sheetName || "без названия");
                const posted = plan.status === "posted";
                const busy = busyId === plan.id;
                return (
                  <tr key={plan.id}>
                    <td style={{ fontWeight: 700, whiteSpace: "nowrap" }}>
                      ПЛ-{plan.number}
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {formatPlanDate(plan.date)}
                    </td>
                    <td>
                      {names.slice(0, 3).join(", ") || "—"}
                      {names.length > 3 ? ` и ещё ${names.length - 3}` : ""}
                      {plan.comment ? (
                        <div
                          style={{
                            fontSize: 12,
                            color: "var(--adm-muted, #666)",
                          }}
                        >
                          {plan.comment}
                        </div>
                      ) : null}
                    </td>
                    <td style={{ textAlign: "right" }}>
                      {totals.quantity.toLocaleString("ru-RU")}
                    </td>
                    <td style={{ textAlign: "right" }}>
                      {totals.sheets.toLocaleString("ru-RU")}
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {totals.positions
                        ? `${totals.paid} из ${totals.positions}`
                        : "—"}
                    </td>
                    <td>
                      <span
                        className={`admin-badge ${
                          posted ? "admin-badge--green" : "admin-badge--muted"
                        }`}
                      >
                        {posted
                          ? `Проведён: КМП-${plan.assemblyNumber}`
                          : "Не проведён"}
                      </span>
                    </td>
                    <td style={{ textAlign: "right" }}>
                      <div
                        style={{
                          display: "inline-flex",
                          gap: 4,
                          alignItems: "center",
                        }}
                      >
                        <button
                          type="button"
                          className="admin-btn admin-btn--ghost admin-btn--sm"
                          disabled={busy}
                          onClick={() => setEditing(plan)}
                        >
                          <Pencil size={13} /> Открыть
                        </button>
                        <button
                          type="button"
                          className="admin-btn admin-btn--ghost admin-btn--sm"
                          disabled={busy}
                          onClick={() => onPrint(printFromPlan(plan))}
                        >
                          <Printer size={13} /> Печать
                        </button>
                        <button
                          type="button"
                          className="admin-btn admin-btn--ghost admin-btn--sm"
                          disabled={busy}
                          onClick={() =>
                            run(plan, () =>
                              posted
                                ? unpostPlan(plan)
                                : postPlan(plan, products),
                            )
                          }
                        >
                          {busy ? (
                            <Loader2 size={13} className="spin" />
                          ) : posted ? (
                            <RotateCcw size={13} />
                          ) : (
                            <PackageCheck size={13} />
                          )}
                          {posted ? "Отменить проведение" : "Провести"}
                        </button>
                        {!posted && (
                          <button
                            type="button"
                            className="admin-btn admin-btn--ghost admin-btn--sm"
                            disabled={busy}
                            onClick={() => remove(plan)}
                            aria-label={`Удалить план ПЛ-${plan.number}`}
                            title="Удалить план"
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <ModalPortal>
          <ProductionPlanEditor
            initial={editing === "new" ? null : editing}
            products={products}
            hints={hints}
            onChanged={applyPlan}
            onStockChanged={onStockChanged}
            onClose={() => setEditing(null)}
          />
        </ModalPortal>
      )}
    </div>
  );
}
