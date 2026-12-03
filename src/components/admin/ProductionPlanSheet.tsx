// =========================================================
// FILE: src/components/admin/ProductionPlanSheet.tsx
// План на изготовление — печатная таблица для цехового работника.
//
// Печатается по проведённой комплектации (КМП-…) или без неё:
//   • дата плана;
//   • позиции — что изготовить;
//   • сколько единиц на изготовление;
//   • сколько листов потрачено (считается автоматически по комплектации
//     или по сырью, если комплектации не было);
//   • последняя колонка «Выполнено» — пустой квадратик: работник рукой
//     ставит галочку, когда позиция готова.
//
// План — бумага для цеха: он не меняет складские остатки и ничего не
// подтверждает. Поэтому «факт» остаётся рукописным.
//
// ОФОРМЛЕНИЕ
// Бланк печатают в цеху: текст должен быть тёмным, крупным и жирным.
// Раньше он был тонким и блёклым, а в тёмной теме админки наследовал
// светлый цвет интерфейса. Поэтому здесь заданы свои цвета и свой шрифт,
// а тема админки не может перекрасить бланк.
//
// НАСТРОЙКИ
// Размер шрифта и состав бланка (сырьё, подсказка, подписи, реквизиты,
// заголовок) настраиваются прямо в бланке и сохраняются в браузере:
// настроил один раз — дальше печатаешь так же.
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
import {
  DEFAULT_PRODUCTION_PLAN_SETTINGS,
  PLAN_FONT_SCALES,
  loadProductionPlanSettings,
  saveProductionPlanSettings,
  type ProductionPlanSettings,
} from "@/lib/production-plan-settings";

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
  const [showSettings, setShowSettings] = useState(false);
  const [settings, setSettings] = useState<ProductionPlanSettings>(
    () => loadProductionPlanSettings(),
  );
  const triggered = useRef(false);

  // Настройки сохраняются сразу: человек настроил бланк — и он такой
  // же при следующей печати.
  useEffect(() => {
    saveProductionPlanSettings(settings);
  }, [settings]);

  useEffect(() => {
    if (triggered.current) return;
    triggered.current = true;
    const prev = document.title;
    document.title = plan.assemblyNumber
      ? `План на изготовление КМП-${plan.assemblyNumber}`
      : "План на изготовление";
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
  const title = settings.title || DEFAULT_PRODUCTION_PLAN_SETTINGS.title;
  const isManual = plan.source === "manual";

  return (
    <div className="pln-print-root">
      <style>{PRODUCTION_PLAN_CSS}</style>

      {!printing && (
        <>
          <div className="pln-print-close">
            <label className="pln-print-date">
              Дата плана
              <input
                type="date"
                value={planDate}
                onChange={(e) => setPlanDate(normalizePlanDate(e.target.value))}
              />
            </label>
            <div className="pln-scale" role="group" aria-label="Размер шрифта">
              {PLAN_FONT_SCALES.map((scale, index) => (
                <button
                  key={scale}
                  type="button"
                  className={
                    settings.fontScale === scale ? "is-active" : undefined
                  }
                  onClick={() =>
                    setSettings((prev) => ({ ...prev, fontScale: scale }))
                  }
                  title={
                    index === 0
                      ? "Мелкий шрифт"
                      : index === PLAN_FONT_SCALES.length - 1
                        ? "Крупный шрифт"
                        : "Обычный шрифт"
                  }
                >
                  {index === 0 ? "А−" : index === PLAN_FONT_SCALES.length - 1 ? "А+" : "А"}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={showSettings ? "is-active" : undefined}
              onClick={() => setShowSettings((v) => !v)}
            >
              ⚙ Настройка
            </button>
            <button type="button" className="pln-print-btn" onClick={doPrint}>
              🖨 Печать
            </button>
            <button type="button" onClick={() => onDone?.()}>
              ✕ Закрыть
            </button>
          </div>

          {showSettings && (
            <div className="pln-settings">
              <label className="pln-settings__field">
                <span>Заголовок бланка</span>
                <input
                  type="text"
                  value={settings.title}
                  onChange={(e) =>
                    setSettings((prev) => ({
                      ...prev,
                      title: e.target.value,
                    }))
                  }
                />
              </label>
              <label className="pln-settings__check">
                <input
                  type="checkbox"
                  checked={settings.showSpent}
                  onChange={(e) =>
                    setSettings((prev) => ({
                      ...prev,
                      showSpent: e.target.checked,
                    }))
                  }
                />
                <span>Показывать сырьё</span>
              </label>
              <label className="pln-settings__check">
                <input
                  type="checkbox"
                  checked={settings.showHint}
                  onChange={(e) =>
                    setSettings((prev) => ({
                      ...prev,
                      showHint: e.target.checked,
                    }))
                  }
                />
                <span>Показывать подсказку про последнюю колонку</span>
              </label>
              <label className="pln-settings__check">
                <input
                  type="checkbox"
                  checked={settings.showSignatures}
                  onChange={(e) =>
                    setSettings((prev) => ({
                      ...prev,
                      showSignatures: e.target.checked,
                    }))
                  }
                />
                <span>Показывать подписи</span>
              </label>
              <label className="pln-settings__check">
                <input
                  type="checkbox"
                  checked={settings.showCompany}
                  onChange={(e) =>
                    setSettings((prev) => ({
                      ...prev,
                      showCompany: e.target.checked,
                    }))
                  }
                />
                <span>Показывать реквизиты (адрес и телефон)</span>
              </label>
              <p className="pln-settings__note">
                Настройки сохраняются в этом браузере и применяются к
                следующим планам.
              </p>
            </div>
          )}
        </>
      )}

      <div
        className="pln-sheet"
        style={{ ["--pln-scale" as string]: settings.fontScale }}
      >
        <header className="pln-head">
          <div className="pln-head__brand">
            {SITE_NAME}
            {settings.showCompany ? (
              <>
                <div className="pln-head__sub">{address}</div>
                <div className="pln-head__sub">Тел.: {phone}</div>
              </>
            ) : null}
          </div>
          <div className="pln-head__meta">
            <div className="pln-head__title">{title}</div>
            <div>
              <b>Дата плана:</b> {formatPlanDate(planDate)}
            </div>
            <div>
              {isManual ? (
                <>
                  <b>Источник:</b> без комплектации
                </>
              ) : (
                <>
                  <b>Комплектация:</b> КМП-{plan.assemblyNumber}
                  {plan.assemblyDate
                    ? ` от ${formatPlanDate(plan.assemblyDate)}`
                    : ""}
                </>
              )}
            </div>
            <div>
              <b>Позиций:</b> {plan.rows.length} · <b>листов:</b>{" "}
              {fmtQty(plan.totalSheets)}
            </div>
            {plan.createdBy ? <div>План выдал: {plan.createdBy}</div> : null}
          </div>
        </header>

        {settings.showSpent && plan.spent.length ? (
          <div className="pln-spent">
            <b>Сырьё (расходуется по плану):</b>{" "}
            {plan.spent
              .map((s) => `${s.name || "—"} — ${fmtQty(s.quantity)} шт.`)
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
              <th className="pln-col-fact">Выполнено</th>
            </tr>
          </thead>
          <tbody>
            {plan.rows.map((row) => {
              // Пустая строка бланка: на ней работник пишет от руки,
              // поэтому числа в ней не печатаем.
              const isBlank = !row.name && !row.quantity && !row.sheetsSpent;
              return (
                <tr key={row.index}>
                  <td className="pln-col-n">{isBlank ? "" : row.index}</td>
                  <td className="pln-col-name">
                    <span className="pln-col-name__text">{row.name}</span>
                    {row.sku ? (
                      <span className="pln-col-sku"> · {row.sku}</span>
                    ) : null}
                  </td>
                  <td className="pln-col-num">
                    {isBlank ? "" : fmtQty(row.quantity)}
                  </td>
                  <td className="pln-col-num">
                    {isBlank ? "" : fmtQty(row.sheetsSpent)}
                  </td>
                  <td className="pln-col-fact">
                    <span className="pln-col-fact__box" aria-hidden="true" />
                  </td>
                </tr>
              );
            })}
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

        {settings.showHint ? (
          <div className="pln-hint">
            Последняя колонка — «Выполнено»: поставьте галочку в
            квадратике, когда позиция готова.
          </div>
        ) : null}

        {plan.comment ? (
          <div className="pln-note">Комментарий: {plan.comment}</div>
        ) : null}

        {settings.showSignatures ? (
          <div className="pln-sign">
            <div className="pln-sign__cell">
              <span className="pln-sign__label">Изготовил</span>
              <span className="pln-sign__line" />
              <span className="pln-sign__hint">подпись / расшифровка</span>
            </div>
            <div className="pln-sign__cell">
              <span className="pln-sign__label">Принял</span>
              <span className="pln-sign__line" />
              <span className="pln-sign__hint">подпись / расшифровка</span>
            </div>
          </div>
        ) : null}

        {settings.showCompany ? (
          <footer className="pln-foot">
            {SITE_NAME} · {address} · {phone}
          </footer>
        ) : null}
      </div>
    </div>
  );
}

const PRODUCTION_PLAN_CSS = `
@media screen {
  .pln-print-root { position: fixed; inset: 0; z-index: 99999; background: #eceae4; overflow: auto; padding: 24px; }
  .pln-sheet { max-width: 210mm; margin: 0 auto; background: #fff; padding: 10mm; box-shadow: 0 2px 20px rgba(0,0,0,0.14); border-radius: 4px; }
  .pln-print-close { position: fixed; top: 12px; right: 12px; z-index: 100000; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; justify-content: flex-end; max-width: calc(100vw - 24px); }
  .pln-print-close button { padding: 8px 14px; background: #1a1a18; color: #fff; border: none; border-radius: 6px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: system-ui, sans-serif; }
  .pln-print-close button:hover { opacity: 0.9; }
  .pln-print-close .pln-print-btn { background: #2d6a4f; }
  .pln-print-close button.is-active { background: #2d6a4f; }
  .pln-print-date { display: flex; align-items: center; gap: 6px; background: #fff; padding: 6px 10px; border-radius: 6px; font-size: 12.5px; font-weight: 600; color: #23231f; box-shadow: 0 1px 6px rgba(0,0,0,0.1); }
  .pln-print-date input { border: 1px solid #cfc9bd; border-radius: 4px; padding: 4px 6px; font-size: 13px; font-family: system-ui, sans-serif; color: #23231f; }
  .pln-scale { display: flex; background: #fff; border-radius: 6px; overflow: hidden; box-shadow: 0 1px 6px rgba(0,0,0,0.1); }
  .pln-scale button { background: #fff; color: #23231f; border-radius: 0; padding: 8px 12px; font-weight: 700; }
  .pln-scale button.is-active { background: #2d6a4f; color: #fff; }
  .pln-settings { position: fixed; top: 58px; right: 12px; z-index: 100000; width: 320px; max-width: calc(100vw - 24px); background: #fff; border: 1px solid #d8d2c6; border-radius: 10px; box-shadow: 0 10px 30px rgba(0,0,0,0.18); padding: 14px; display: flex; flex-direction: column; gap: 10px; color: #23231f; font-family: system-ui, sans-serif; }
  .pln-settings__field { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; font-weight: 600; }
  .pln-settings__field input { border: 1px solid #cfc9bd; border-radius: 6px; padding: 7px 9px; font-size: 13px; font-family: system-ui, sans-serif; }
  .pln-settings__check { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 500; cursor: pointer; }
  .pln-settings__note { margin: 0; font-size: 11.5px; color: #6f6a61; line-height: 1.4; }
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
  .pln-print-close, .pln-settings { display: none !important; }
  .pln-table thead { display: table-header-group; }
  .pln-table tfoot { display: table-footer-group; }
  .pln-table tr { break-inside: avoid; }
  .pln-sign { break-inside: avoid; }
}

/* ── сам бланк ─────────────────────────────────────────────────
   Свои цвета и свой шрифт: тема админки (в том числе тёмная) не
   должна перекрашивать бумагу — иначе текст получается блёклым. */
.pln-sheet {
  font-family: "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: calc(12px * var(--pln-scale, 1));
  line-height: 1.35;
  color: #16160f;
}
.pln-sheet :where(*) { color: inherit; }

.pln-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8mm; padding-bottom: 3mm; border-bottom: 2px solid #16160f; }
.pln-head__brand { font-size: calc(16px * var(--pln-scale, 1)); font-weight: 800; line-height: 1.25; }
.pln-head__sub { font-size: calc(10.5px * var(--pln-scale, 1)); font-weight: 500; color: #3f3b33; }
.pln-head__meta { text-align: right; font-size: calc(11px * var(--pln-scale, 1)); color: #23211b; line-height: 1.55; }
.pln-head__title { font-size: calc(17px * var(--pln-scale, 1)); font-weight: 800; color: #16160f; margin-bottom: 1.5mm; text-transform: uppercase; letter-spacing: 0.02em; }
.pln-head__meta b { font-weight: 700; }

.pln-spent { margin-top: 3mm; padding: 2.5mm 3mm; background: #f2efe6; border: 1px solid #cdc7b8; border-radius: 1.5mm; font-size: calc(11.5px * var(--pln-scale, 1)); font-weight: 500; }
.pln-spent b { font-weight: 800; }

.pln-table { width: 100%; border-collapse: collapse; margin-top: 4mm; }
.pln-table th, .pln-table td { border: 1px solid #6f6a5c; padding: 2mm 2.2mm; font-size: calc(11.5px * var(--pln-scale, 1)); vertical-align: top; }
.pln-table th { background: #e6e1d4; font-weight: 800; text-align: left; text-transform: uppercase; letter-spacing: 0.02em; }
.pln-col-n { width: 9mm; text-align: center; font-weight: 600; }
.pln-col-name { width: auto; }
.pln-col-name__text { font-weight: 600; }
.pln-col-num { width: 31mm; text-align: right; white-space: nowrap; font-weight: 600; font-variant-numeric: tabular-nums; }
.pln-col-fact { width: 20mm; background: #fbfaf5; text-align: center; }
/* Пустой квадратик под ручную галочку: работник отмечает им выполненную позицию. */
.pln-col-fact__box { display: inline-block; width: 5mm; height: 5mm; border: 1px solid #16160f; border-radius: 0.8mm; background: #fff; vertical-align: middle; }
.pln-col-sku { color: #4b463c; font-weight: 500; font-size: calc(10.5px * var(--pln-scale, 1)); }
.pln-table tbody tr:nth-child(even) td { background: #faf9f4; }
.pln-table tbody tr:nth-child(even) td.pln-col-fact { background: #f7f5ee; }
.pln-table tbody td { height: 12mm; }
.pln-table tfoot td { background: #e6e1d4; font-weight: 800; font-size: calc(12px * var(--pln-scale, 1)); }

.pln-hint { margin-top: 3mm; font-size: calc(10.5px * var(--pln-scale, 1)); color: #3f3b33; font-weight: 500; }
.pln-note { margin-top: 2.5mm; padding: 2.5mm 3mm; background: #fdf6e6; border: 1px solid #e2cf9f; border-radius: 1.5mm; font-size: calc(11.5px * var(--pln-scale, 1)); font-weight: 500; }

.pln-sign { display: flex; gap: 10mm; margin-top: 10mm; }
.pln-sign__cell { flex: 1; display: flex; flex-direction: column; gap: 1mm; font-size: calc(11.5px * var(--pln-scale, 1)); }
.pln-sign__label { font-weight: 800; text-transform: uppercase; letter-spacing: 0.03em; font-size: calc(10.5px * var(--pln-scale, 1)); }
.pln-sign__line { display: block; height: 7mm; border-bottom: 1px solid #16160f; }
.pln-sign__hint { font-size: calc(9.5px * var(--pln-scale, 1)); color: #4b463c; font-weight: 500; }

.pln-foot { margin-top: 7mm; padding-top: 2mm; border-top: 1px solid #c8c2b4; font-size: calc(9.5px * var(--pln-scale, 1)); color: #4b463c; font-weight: 500; text-align: center; }
`;
