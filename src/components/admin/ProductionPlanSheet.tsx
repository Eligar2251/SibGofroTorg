// =========================================================
// FILE: src/components/admin/ProductionPlanSheet.tsx
// План на изготовление — печатная таблица для цехового работника.
//
// Печатается по проведённой комплектации (КМП-…):
//   • дата плана;
//   • позиции — что изготовить;
//   • сколько единиц на изготовление;
//   • сколько листов потрачено (считается автоматически по комплектации);
//   • последняя колонка пустая — работник рукой ставит галочку и пишет
//     реальное количество, если что-то пошло не так.
//
// План — бумага для цеха: он не меняет складские остатки и ничего не
// подтверждает. Поэтому «факт» остаётся рукописным.
// =========================================================

"use client";

import { useEffect, useRef, useState } from "react";
import { SITE_ADDRESS, SITE_PHONE } from "@/lib/site-config";
import { SITE_NAME } from "@/lib/seo";
import {
  formatPlanDate,
  normalizePlanDate,
  type ProductionPlan,
} from "@/lib/production-plan";

/** Число с разделителем разрядов: 1 234,5 */
function fmtQty(v: number): string {
  const n = Number(v) || 0;
  const rounded = Math.round(n * 100) / 100;
  return rounded.toLocaleString("ru-RU", { maximumFractionDigits: 2 });
}

export function ProductionPlanSheet({
  plan,
  onDone,
}: {
  plan: ProductionPlan;
  onDone?: () => void;
}) {
  const [printing, setPrinting] = useState(false);
  const [planDate, setPlanDate] = useState(plan.planDate);
  const triggered = useRef(false);

  useEffect(() => {
    if (triggered.current) return;
    triggered.current = true;
    const prev = document.title;
    document.title = `План на изготовление КМП-${plan.assemblyNumber}`;
    function onAfter() {
      document.title = prev;
      onDone?.();
    }
    window.addEventListener("afterprint", onAfter);
    return () => {
      document.title = prev;
      window.removeEventListener("afterprint", onAfter);
    };
  }, [plan.assemblyNumber, onDone]);

  function doPrint() {
    setPrinting(true);
    requestAnimationFrame(() => window.print());
  }

  const phone = SITE_PHONE;
  const address = SITE_ADDRESS;

  return (
    <div className="pln-print-root">
      <style>{PRODUCTION_PLAN_CSS}</style>

      {!printing && (
        <div className="pln-print-close">
          <label className="pln-print-date">
            Дата плана
            <input
              type="date"
              value={planDate}
              onChange={(e) => setPlanDate(normalizePlanDate(e.target.value))}
            />
          </label>
          <button type="button" className="pln-print-btn" onClick={doPrint}>
            🖨 Печать
          </button>
          <button type="button" onClick={() => onDone?.()}>
            ✕ Закрыть
          </button>
        </div>
      )}

      <div className="pln-sheet">
        <header className="pln-head">
          <div className="pln-head__brand">
            {SITE_NAME}
            <div className="pln-head__sub">{address}</div>
            <div className="pln-head__sub">Тел.: {phone}</div>
          </div>
          <div className="pln-head__meta">
            <div className="pln-head__title">План на изготовление</div>
            <div>Дата плана: {formatPlanDate(planDate)}</div>
            <div>Комплектация: КМП-{plan.assemblyNumber}</div>
            <div>
              Позиций: {plan.rows.length} · листов: {fmtQty(plan.totalSheets)}
            </div>
            {plan.createdBy ? <div>План выдал: {plan.createdBy}</div> : null}
          </div>
        </header>

        {plan.spent.length ? (
          <div className="pln-spent">
            <b>Сырьё (списано комплектацией):</b>{" "}
            {plan.spent
              .map((s) => `${s.name} — ${fmtQty(s.quantity)} шт.`)
              .join("; ")}
          </div>
        ) : null}

        <table className="pln-table">
          <thead>
            <tr>
              <th className="pln-col-n">№</th>
              <th className="pln-col-name">Наименование (позиция)</th>
              <th className="pln-col-num">Кол-во на изготовление</th>
              <th className="pln-col-num">Листов потрачено</th>
              <th className="pln-col-fact">
                Факт / примечание
                <span className="pln-col-fact__hint">
                  галочка и реальное число, если не совпало
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {plan.rows.map((row) => (
              <tr key={row.index}>
                <td className="pln-col-n">{row.index}</td>
                <td className="pln-col-name">
                  {row.name}
                  {row.sku ? (
                    <span className="pln-col-sku"> · {row.sku}</span>
                  ) : null}
                </td>
                <td className="pln-col-num">{fmtQty(row.quantity)}</td>
                <td className="pln-col-num">{fmtQty(row.sheetsSpent)}</td>
                <td className="pln-col-fact" />
              </tr>
            ))}
            {!plan.rows.length ? (
              <tr>
                <td className="pln-col-n">—</td>
                <td className="pln-col-name">Позиций нет</td>
                <td className="pln-col-num" />
                <td className="pln-col-num" />
                <td className="pln-col-fact" />
              </tr>
            ) : null}
          </tbody>
          <tfoot>
            <tr>
              <td className="pln-col-n" />
              <td className="pln-col-name">Итого</td>
              <td className="pln-col-num">{fmtQty(plan.totalQuantity)}</td>
              <td className="pln-col-num">{fmtQty(plan.totalSheets)}</td>
              <td className="pln-col-fact" />
            </tr>
          </tfoot>
        </table>

        <div className="pln-hint">
          Последняя колонка — для руки: поставьте галочку и напишите
          фактическое количество, если оно отличается от плана.
        </div>

        {plan.comment ? (
          <div className="pln-note">Комментарий: {plan.comment}</div>
        ) : null}

        <div className="pln-sign">
          <div className="pln-sign__cell">
            Изготовил: ______________________ / ______________________
            <span className="pln-sign__hint">подпись / расшифровка</span>
          </div>
          <div className="pln-sign__cell">
            Принял: ______________________ / ______________________
            <span className="pln-sign__hint">подпись / расшифровка</span>
          </div>
        </div>

        <footer className="pln-foot">
          {SITE_NAME} · {address} · {phone}
        </footer>
      </div>
    </div>
  );
}

const PRODUCTION_PLAN_CSS = `
@media screen {
  .pln-print-root { position: fixed; inset: 0; z-index: 99999; background: #f5f3ee; overflow: auto; padding: 24px; }
  .pln-sheet { max-width: 210mm; margin: 0 auto; background: #fff; padding: 10mm; box-shadow: 0 2px 20px rgba(0,0,0,0.12); border-radius: 4px; }
  .pln-print-close { position: fixed; top: 12px; right: 12px; z-index: 100000; display: flex; gap: 8px; align-items: center; }
  .pln-print-close button { padding: 8px 16px; background: #1a1a18; color: #fff; border: none; border-radius: 6px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: system-ui, sans-serif; }
  .pln-print-close .pln-print-btn { background: #2d6a4f; }
  .pln-print-close button:hover { opacity: 0.9; }
  .pln-print-date { display: flex; align-items: center; gap: 6px; background: #fff; padding: 6px 10px; border-radius: 6px; font-size: 12.5px; font-weight: 600; color: #23231f; }
  .pln-print-date input { border: 1px solid #cfc9bd; border-radius: 4px; padding: 4px 6px; font-size: 13px; font-family: system-ui, sans-serif; }
}

@media print {
  @page { size: A4 portrait; margin: 10mm 8mm; }
  html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; height: auto !important; overflow: visible !important; }

  /* Изоляция печати: прячем всё, кроме бланка (он живёт в портале
     #admin-modal-root, который сам прятать нельзя). */
  body > *:not(.pln-print-root):not(#admin-modal-root) { display: none !important; }
  #admin-modal-root { display: block !important; }
  #admin-modal-root > *:not(.pln-print-root) { display: none !important; }
  .admin-shell, .admin-sidebar, .admin-mobile-bar, .admin-content,
  .admin-main, .admin-modal-overlay { display: none !important; }

  body {
    position: static !important;
    top: auto !important;
    left: auto !important;
    right: auto !important;
    width: auto !important;
    max-width: none !important;
    padding-right: 0 !important;
  }

  .pln-print-root { display: block !important; }
  .pln-print-root, .pln-print-root * { visibility: visible !important; }
  .pln-print-root {
    position: static !important;
    inset: auto !important;
    width: auto !important;
    background: #fff !important;
    padding: 0 !important;
    margin: 0 !important;
    overflow: visible !important;
    z-index: auto !important;
  }
  .pln-sheet { padding: 0 !important; max-width: none !important; margin: 0 !important; box-shadow: none !important; border-radius: 0 !important; }
  .pln-print-close { display: none !important; }
  .pln-table thead { display: table-header-group; }
  .pln-table tfoot { display: table-footer-group; }
  .pln-table tr { break-inside: avoid; }
  .pln-sign { break-inside: avoid; }
}

.pln-sheet { font-family: Arial, Helvetica, sans-serif; color: #23231f; }

.pln-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10mm; padding-bottom: 3mm; border-bottom: 1.5px solid #23231f; }
.pln-head__brand { font-size: 15px; font-weight: 700; line-height: 1.3; }
.pln-head__sub { font-size: 9.5px; font-weight: 400; color: #6f6a61; }
.pln-head__meta { text-align: right; font-size: 10px; color: #4a463f; line-height: 1.5; }
.pln-head__title { font-size: 15px; font-weight: 700; color: #23231f; margin-bottom: 1mm; }

.pln-spent { margin-top: 3mm; padding: 2mm 3mm; background: #f7f6f2; border: 1px solid #e2ddd2; border-radius: 1.5mm; font-size: 10.5px; }

.pln-table { width: 100%; border-collapse: collapse; margin-top: 4mm; }
.pln-table th, .pln-table td { border: 1px solid #8d877b; padding: 1.6mm 2mm; font-size: 10.5px; vertical-align: top; }
.pln-table th { background: #efede7; font-weight: 700; text-align: left; }
.pln-col-n { width: 9mm; text-align: center; }
.pln-col-name { width: auto; }
.pln-col-num { width: 30mm; text-align: right; white-space: nowrap; }
.pln-col-fact { width: 46mm; }
.pln-col-fact__hint { display: block; font-weight: 400; font-size: 8.5px; color: #6f6a61; margin-top: 0.6mm; }
.pln-col-sku { color: #6f6a61; font-size: 9.5px; }
.pln-table tbody td { height: 11mm; }
.pln-col-fact { background: #fdfcf7; }

.pln-hint { margin-top: 2.5mm; font-size: 9.5px; color: #6f6a61; }
.pln-note { margin-top: 2mm; padding: 2mm 3mm; background: #fdf8ec; border: 1px solid #eeddb4; border-radius: 1.5mm; font-size: 10.5px; }

.pln-sign { display: flex; gap: 8mm; margin-top: 8mm; }
.pln-sign__cell { flex: 1; font-size: 10.5px; padding-top: 1mm; }
.pln-sign__hint { display: block; font-size: 8.5px; color: #6f6a61; margin-top: 0.8mm; }

.pln-foot { margin-top: 6mm; padding-top: 2mm; border-top: 1px solid #d8d3c8; font-size: 9px; color: #6f6a61; text-align: center; }
`;
