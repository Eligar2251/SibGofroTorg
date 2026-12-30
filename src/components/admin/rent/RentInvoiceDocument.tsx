// =========================================================
// FILE: src/components/admin/rent/RentInvoiceDocument.tsx
// Печатный бланк «Счёт на оплату» (аренда и электроэнергия)
// в модуле «Учёт аренды».
//
// Макет документа — точная копия прежней мини-программы HTML2PDF:
// те же тексты, таблица банка, стороны, строки, итоги, подписи.
// Переписано под админку на React: данные берутся из карточек
// (организация-получатель + арендатор + начисление), а не из
// localStorage. CSS изолирован префиксом .ridoc, чтобы глобальные
// стили админки не меняли бланк. PDF собирается по образцу
// мини-программы (html2pdf) в отдельном iframe; запасные пути —
// локальные html2canvas+jsPDF и печать того же бланка.
// =========================================================

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  FileDown,
  Loader2,
  Pencil,
  Printer,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { ModalPortal } from "@/components/admin/ModalPortal";
import {
  buildRentInvoiceDocument,
  collectRentInvoiceDocWarnings,
  rentInvoiceDateWords,
  rentInvoiceDocFilename,
  rentInvoiceDocTotals,
  rentInvoiceMoney,
  rentInvoicePartyText,
  rentInvoiceQty,
  rentInvoiceSumToWords,
  RENT_INVOICE_DOC_ROLES,
  type RentInvoiceDocumentData,
  type RentInvoiceDocParty,
} from "@/lib/rent-invoice-document";
import {
  rentFmtDate,
  type RentInvoice,
  type RentInvoiceVat,
  type RentMeterReading,
  type RentOrg,
  type RentTenant,
} from "@/lib/rent-shared";

/* ---------- Стили документа (точная копия макета, префикс .ridoc) ---------- */

export const RENT_INVOICE_DOC_CSS = `
.ridoc {
  width: 800px; margin: 0 auto; background: #fff; color: #000;
  padding: 14px 18px 20px; box-shadow: 0 2px 10px rgba(0,0,0,.25);
  font-family: Arial, Helvetica, sans-serif; font-size: 12px; text-align: left; flex: none;
}
.ridoc .warn { text-align: center; font-weight: bold; font-size: 11px; line-height: 1.4; margin-bottom: 10px; }
.ridoc table { border-collapse: collapse; width: 100%; }
.ridoc .bank td { border: 1px solid #000; padding: 3px 5px; vertical-align: top; }
.ridoc .bank .lbl { font-size: 11px; }
.ridoc .bank .b { font-weight: bold; }
.ridoc .cap { font-size: 10px; }

.ridoc .title {
  font-size: 16px; font-weight: bold; border-bottom: 2px solid #000;
  padding: 14px 0 8px; margin: 14px 0 4px;
}
.ridoc .parties td { padding: 7px 0; vertical-align: top; }
.ridoc .plabel { width: 150px; padding-right: 8px; }
.ridoc .pval { font-weight: bold; line-height: 1.35; }

.ridoc .items th, .ridoc .items td { border: 1px solid #000; padding: 3px 4px; vertical-align: middle; }
.ridoc .items th { font-weight: bold; text-align: center; }
.ridoc .items .r { text-align: right; }
.ridoc .items .c { text-align: center; }
.ridoc .items tr { page-break-inside: avoid; }

.ridoc .tot { width: 340px; margin: 10px 0 0 auto; }
.ridoc .tot td { padding: 2px 4px; font-weight: bold; }
.ridoc .tot td:first-child { text-align: right; }
.ridoc .tot td:last-child { text-align: right; width: 120px; }

.ridoc .summary { margin-top: 12px; }
.ridoc .words { font-weight: bold; margin-top: 3px; }

.ridoc .sign { margin-top: 26px; border-top: 2px solid #000; padding-top: 10px; page-break-inside: avoid; }
.ridoc .srow { display: flex; gap: 12px; align-items: flex-end; margin-top: 20px; }
.ridoc .srole { width: 180px; font-weight: bold; font-size: 13px; }
.ridoc .sf { flex: 1; text-align: center; }
.ridoc .sf.empty { visibility: hidden; }
.ridoc .sval { font-weight: bold; min-height: 16px; }
.ridoc .sline { border-bottom: 1px solid #000; height: 18px; }

@media print {
  @page { size: A4; margin: 10mm; }
  .ridoc { box-shadow: none; width: 100%; padding: 0; }
}
`;

/* ---------- Бланк документа ---------- */

export function RentInvoiceDocumentView({
  doc,
  documentRef,
}: {
  doc: RentInvoiceDocumentData;
  documentRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const { total, vatSum, rate, itemSums } = rentInvoiceDocTotals(doc);
  const b = doc.bank;

  return (
    <div className="ridoc" ref={documentRef}>
      <div className="warn">
        Внимание! Оплата данного счета означает согласие с условиями поставки товара. Уведомление об оплате
        обязательно, в противном случае не гарантируется наличие товара на складе.<br />
        Счет действителен в течение трех дней. Срок бесплатного хранения оплаченного товара на складе - 7 дней.<br />
        Товар отпускается по факту прихода денег на р/с Поставщика, самовывозом, при наличии доверенности и паспорта.
      </div>

      <table className="bank">
        <colgroup>
          <col style={{ width: "24%" }} /><col style={{ width: "24%" }} />
          <col style={{ width: "8%" }} /><col style={{ width: "44%" }} />
        </colgroup>
        <tbody>
          <tr>
            <td colSpan={2}>
              <div className="b">{b.bankName}</div>
              <div className="cap">Банк получателя</div>
            </td>
            <td className="lbl">БИК</td>
            <td>{b.bik}</td>
          </tr>
          <tr>
            <td>ИНН &nbsp;{b.recInn}</td>
            <td>КПП &nbsp;{b.recKpp}</td>
            <td className="lbl">Сч. №</td>
            <td>{b.bankAcc}</td>
          </tr>
          <tr>
            <td colSpan={2}>
              <div>{b.recName}</div>
              <div className="cap">Получатель</div>
            </td>
            <td className="lbl">Сч. №</td>
            <td>{b.recAcc}</td>
          </tr>
        </tbody>
      </table>

      <div className="title">
        Счет на оплату № {doc.code} от {rentInvoiceDateWords(doc.dateIso)}
      </div>

      <table className="parties">
        <tbody>
          {RENT_INVOICE_DOC_ROLES.map((r) => (
            <tr key={r.key}>
              <td className="plabel">{r.title}:</td>
              <td className="pval">{rentInvoicePartyText(doc.parties[r.key])}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <table className="items" style={{ marginTop: 14 }}>
        <thead>
          <tr>
            <th style={{ width: 30 }}>№</th>
            <th style={{ width: 90 }}>Артикул</th>
            <th>Товары (работы, услуги)</th>
            <th style={{ width: 65 }}>Кол-во</th>
            <th style={{ width: 55 }}>Ед.</th>
            <th style={{ width: 95 }}>Цена</th>
            <th style={{ width: 105 }}>Сумма</th>
          </tr>
        </thead>
        <tbody>
          {doc.items.length > 0 ? (
            doc.items.map((it, i) => (
              <tr key={i}>
                <td className="c">{i + 1}</td>
                <td>{it.art}</td>
                <td>{it.name}</td>
                <td className="r">{rentInvoiceQty(it.qty)}</td>
                <td className="c">{it.unit}</td>
                <td className="r">{rentInvoiceMoney(it.price)}</td>
                <td className="r">{rentInvoiceMoney(itemSums[i] ?? 0)}</td>
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={7}>&nbsp;</td>
            </tr>
          )}
        </tbody>
      </table>

      <table className="tot">
        <tbody>
          <tr>
            <td>Итого:</td>
            <td>{rentInvoiceMoney(total)}</td>
          </tr>
          <tr>
            <td>В том числе НДС:</td>
            <td>{rate ? rentInvoiceMoney(vatSum) : ""}</td>
          </tr>
          <tr>
            <td>Всего к оплате:</td>
            <td>{rentInvoiceMoney(total)}</td>
          </tr>
        </tbody>
      </table>

      <div className="summary">
        Всего наименований {doc.items.length}, на сумму {rentInvoiceMoney(total)} руб.
        <div className="words">{rentInvoiceSumToWords(total)}</div>
      </div>

      <div className="sign">
        <div className="srow">
          <div className="srole">Руководитель</div>
          <div className="sf"><div className="sline" /><div className="cap">должность</div></div>
          <div className="sf"><div className="sline" /><div className="cap">подпись</div></div>
          <div className="sf"><div className="sline" /><div className="cap">расшифровка подписи</div></div>
        </div>
        <div className="srow">
          <div className="srole">Главный (старший) бухгалтер</div>
          <div className="sf empty"><div className="sline" /></div>
          <div className="sf"><div className="sline" /><div className="cap">подпись</div></div>
          <div className="sf"><div className="sline" /><div className="cap">расшифровка подписи</div></div>
        </div>
        <div className="srow">
          <div className="srole">Ответственный</div>
          <div className="sf empty"><div className="sline" /></div>
          <div className="sf"><div className="sline" /><div className="cap">подпись</div></div>
          <div className="sf">
            <div className="sval">{doc.resp}</div>
            <div className="sline" />
            <div className="cap">расшифровка подписи</div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- Сборка PDF из HTML бланка (для одиночной и пакетной печати) ---------- */

// Отдельный iframe со страницей, повторяющей мини-программу: только
// стили бланка (.ridoc). Опционально сюда же подключается библиотека
// html2pdf с CDN — ровно тот же способ, которым в мини-программе
// документ превращается в PDF. Стили админки (Tailwind с oklch-цветами)
// в iframe не попадают, поэтому html2canvas внутри не падает.
function createStandaloneInvoiceIframe(
  innerHtml: string,
  withHtml2PdfCdn: boolean
): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.cssText =
    "position:fixed;left:0;top:0;width:840px;height:1600px;opacity:0;pointer-events:none;border:0;background:#ffffff;z-index:-1;";
  document.body.appendChild(iframe);
  const idoc = iframe.contentDocument;
  if (!idoc) {
    iframe.remove();
    throw new Error("Не удалось подготовить страницу для PDF");
  }
  idoc.open();
  idoc.write(
    `<!doctype html><html lang="ru"><head><meta charset="utf-8" /><style>${RENT_INVOICE_DOC_CSS}\nhtml,body{margin:0;padding:0;background:#ffffff}body{padding:20px 0;font-family:Arial,Helvetica,sans-serif}</style></head>` +
      `<body><div class="ridoc" id="doc">${innerHtml}</div>` +
      (withHtml2PdfCdn
        ? `<script src="https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js"><\/script>`
        : "") +
      `</body></html>`
  );
  idoc.close();
  return iframe;
}

// Снимок бланка в iframe локальным html2canvas.
async function captureIframeCanvas(
  iframe: HTMLIFrameElement
): Promise<HTMLCanvasElement> {
  const idoc = iframe.contentDocument;
  const target = idoc?.getElementById("doc") as HTMLElement | null;
  if (!target) throw new Error("Бланк не отрисовался для PDF");
  const html2canvas = (await import("html2canvas")).default;
  target.style.boxShadow = "none";
  const canvas = await html2canvas(target, {
    scale: 2,
    backgroundColor: "#ffffff",
    useCORS: true,
    logging: false,
    width: 800,
    windowWidth: 840,
    windowHeight: target.scrollHeight + 48,
  });
  if (!canvas.width || !canvas.height) throw new Error("Пустой снимок бланка");
  return canvas;
}

// Раскладка снимка по страницам А4 (поля 8 мм) в jsPDF.
async function canvasToJsPdf(canvas: HTMLCanvasElement) {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
  const margin = 8;
  const contentW = 210 - margin * 2;
  const contentH = 297 - margin * 2;
  const imgW = contentW;
  const imgH = (canvas.height * imgW) / canvas.width;

  if (imgH <= contentH) {
    pdf.addImage(canvas.toDataURL("image/jpeg", 0.98), "JPEG", margin, margin, imgW, imgH);
  } else {
    // Длинный документ режется на страницы А4.
    const pxPerPage = Math.floor(canvas.width * (contentH / contentW));
    let rendered = 0;
    let first = true;
    while (rendered < canvas.height) {
      const sliceH = Math.min(pxPerPage, canvas.height - rendered);
      const pageCanvas = document.createElement("canvas");
      pageCanvas.width = canvas.width;
      pageCanvas.height = sliceH;
      const ctx = pageCanvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, pageCanvas.width, sliceH);
        ctx.drawImage(canvas, 0, rendered, canvas.width, sliceH, 0, 0, canvas.width, sliceH);
      }
      if (!first) pdf.addPage();
      pdf.addImage(
        pageCanvas.toDataURL("image/jpeg", 0.98),
        "JPEG",
        margin,
        margin,
        imgW,
        (sliceH * imgW) / canvas.width
      );
      rendered += sliceH;
      first = false;
    }
  }
  return pdf;
}

/**
 * PDF-бланк счёта как Blob по HTML содержимого .ridoc (локальная сборка
 * html2canvas+jsPDF в изолированном iframe). Используется пакетной
 * выгрузкой: по одному Blob на контрагента в ZIP-архив.
 */
export async function generateInvoicePdfBlob(
  innerHtml: string
): Promise<Blob> {
  const iframe = createStandaloneInvoiceIframe(innerHtml, false);
  try {
    await new Promise((resolve) => setTimeout(resolve, 350));
    const canvas = await captureIframeCanvas(iframe);
    const pdf = await canvasToJsPdf(canvas);
    return pdf.output("blob") as Blob;
  } finally {
    iframe.remove();
  }
}

/* Скачивание Blob файлом (одиночный PDF / ZIP-архив). */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/* ---------- Окно предпросмотра счёта ---------- */

export function RentInvoiceDocumentModal({
  invoice,
  tenant,
  orgs,
  tenants,
  readings,
  onClose,
}: {
  invoice: RentInvoice;
  tenant?: RentTenant | null;
  orgs: RentOrg[];
  tenants: RentTenant[];
  readings?: RentMeterReading[];
  onClose: () => void;
}) {
  const supplierOrg = orgs.find((o) => o.id === invoice.accountOrgId) || null;

  const buildDoc = () =>
    buildRentInvoiceDocument({ invoice, tenant: tenant ?? null, supplierOrg, readings });

  const [doc, setDoc] = useState<RentInvoiceDocumentData>(buildDoc);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<RentInvoiceDocumentData | null>(null);
  const [busyPdf, setBusyPdf] = useState(false);
  const [docError, setDocError] = useState("");
  const docRef = useRef<HTMLDivElement | null>(null);

  const warnings = useMemo(
    () => collectRentInvoiceDocWarnings({ tenant: tenant ?? null, supplierOrg }),
    // Предупреждения — про исходные карточки, а не про ручные правки бланка.
    [tenant, supplierOrg]
  );

  // Закрытие только крестиком и Escape (как все окна аренды). В режиме
  // редактирования Escape сначала отменяет правки, не закрывая окно.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (editing) {
        setEditing(false);
        setDraft(null);
      } else {
        onClose();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [editing, onClose]);

  const filename = rentInvoiceDocFilename(doc);
  const kindLabel = doc.kind === "electricity" ? "электроэнергия" : "аренда";

  function openEditor() {
    setDocError("");
    setDraft(JSON.parse(JSON.stringify(doc)) as RentInvoiceDocumentData);
    setEditing(true);
  }

  function resetDraft() {
    setDraft(buildDoc());
  }

  // Отдельное окно с тем же бланком и только его стилями: печать отсюда
  // даёт ровно лист мини-программы, а заголовок окна — имя файла, которое
  // браузер подставит при «Сохранить как PDF» (контрагент и месяц).
  function openPrintWindow(): boolean {
    const node = docRef.current;
    if (!node) return false;
    const win = window.open("", "_blank", "width=900,height=800");
    if (!win) return false;
    const title = filename.replace(/\.pdf$/i, "");
    win.document.write(
      `<!doctype html>\n<html lang="ru">\n<head>\n<meta charset="utf-8" />\n<title>${title.replace(/</g, "&lt;")}</title>\n<style>${RENT_INVOICE_DOC_CSS}\nbody { font-family: Arial, Helvetica, sans-serif; background: #d9d9d9; margin: 0; padding: 20px 0; }\n@media print { body { background: #fff; padding: 0; } }</style>\n</head>\n<body>\n<div class="ridoc">${node.innerHTML}</div>\n<script>window.onload = () => { window.print(); };</script>\n</body>\n</html>`
    );
    win.document.close();
    return true;
  }

  function handlePrint() {
    setDocError("");
    if (!openPrintWindow()) {
      setDocError(
        "Браузер заблокировал окно печати. Разрешите всплывающие окна или скачайте PDF."
      );
    }
  }

  // Отдельный iframe со страницей, повторяющей мини-программу: только
  // стили бланка (.ridoc) и библиотека html2pdf с CDN — ровно тот же
  // способ, которым в мини-программе документ превращается в PDF.
  // Стили админки (Tailwind с oklch-цветами) сюда не попадают, поэтому
  // html2canvas внутри не падает, как падал на снимке со страницы окна.
  function createInvoiceIframe(): HTMLIFrameElement {
    const node = docRef.current;
    if (!node) throw new Error("Документ не найден");
    return createStandaloneInvoiceIframe(node.innerHTML, true);
  }

  // Ждём, пока в iframe поднимется html2pdf из CDN (как в мини-программе).
  async function waitForHtml2pdf(
    win: Window | null,
    timeoutMs = 6000
  ): Promise<unknown> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const lib = (win as unknown as { html2pdf?: unknown } | null)?.html2pdf;
      if (lib) return lib;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
  }

  // Запасной путь без CDN: снимок бланка в том же iframe локальными
  // html2canvas + jsPDF (они уже в зависимостях приложения).
  async function savePdfFromIframe(iframe: HTMLIFrameElement) {
    const canvas = await captureIframeCanvas(iframe);
    const pdf = await canvasToJsPdf(canvas);
    pdf.save(filename);
  }

  async function handlePdf() {
    if (!docRef.current || busyPdf) return;
    setBusyPdf(true);
    setDocError("");
    let iframe: HTMLIFrameElement | null = null;
    try {
      iframe = createInvoiceIframe();
      // Даём раскладке построиться и CDN-библиотеке подняться.
      await new Promise((resolve) => setTimeout(resolve, 350));
      const html2pdf = await waitForHtml2pdf(iframe.contentWindow);
      const target = iframe.contentDocument?.getElementById("doc");
      if (html2pdf && target) {
        // Ровно так PDF делается в рабочей мини-программе; имя файла —
        // с контрагентом и месяцем, как принято в учёте аренды.
        type Html2PdfWorker = {
          set: (opt: Record<string, unknown>) => {
            from: (el: Element) => { save: () => Promise<void> };
          };
        };
        await (html2pdf as () => Html2PdfWorker)()
          .set({
            margin: [8, 8, 8, 8],
            filename,
            image: { type: "jpeg", quality: 0.98 },
            html2canvas: { scale: 2, useCORS: true, backgroundColor: "#ffffff", scrollY: 0 },
            jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
            pagebreak: { mode: ["css", "legacy"] },
          })
          .from(target)
          .save();
      } else {
        // CDN недоступен (нет сети / заблокирован) — локальная сборка.
        await savePdfFromIframe(iframe);
      }
    } catch (e: any) {
      // Прямая генерация не удалась — не оставляем человека ни с чем:
      // открываем печать того же бланка, в диалоге выбирается
      // «Сохранить как PDF», имя файла подставится из заголовка окна.
      console.error(e);
      if (openPrintWindow()) {
        setDocError(
          `Не удалось сформировать файл напрямую (${e?.message || "ошибка"}), открыта печать: выберите «Сохранить как PDF» — файл будет назван «${filename}».`
        );
      } else {
        setDocError(
          `Не удалось сформировать PDF: ${e?.message || "ошибка"}. Разрешите всплывающие окна и нажмите «Печать».`
        );
      }
    } finally {
      iframe?.remove();
      setBusyPdf(false);
    }
  }

  return (
    <ModalPortal>
      <style>{RENT_INVOICE_DOC_CSS}</style>
      <div className="admin-modal-overlay" data-admin="true">
        <div
          className="admin-modal"
          style={{ maxWidth: 920 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="admin-modal__head">
            <h3 className="admin-modal__title">Счёт на оплату {doc.code}</h3>
            <button className="admin-modal__close" onClick={onClose} aria-label="Закрыть">
              <X size={16} />
            </button>
          </div>
          <div className="admin-modal__desc" style={{ paddingBottom: 0 }}>
            {tenant?.name || "Контрагент"} · {kindLabel} за период{" "}
            {rentFmtDate(invoice.periodStart)}–{rentFmtDate(invoice.periodEnd)} · сумма{" "}
            {rentInvoiceMoney(invoice.amount)} руб. Документ собран из карточек
            контрагента и организации-получателя.
          </div>

          {!editing && (
            <div
              style={{
                display: "flex",
                gap: 8,
                flexWrap: "wrap",
                padding: "10px 20px 0",
              }}
            >
              <button type="button" className="admin-btn admin-btn--outline" onClick={openEditor}>
                <Pencil size={14} /> Заполнить данные
              </button>
              <button type="button" className="admin-btn admin-btn--outline" onClick={handlePrint}>
                <Printer size={14} /> Печать
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--primary"
                disabled={busyPdf}
                onClick={handlePdf}
                title={filename}
              >
                {busyPdf ? <Loader2 size={14} className="animate-spin" /> : <FileDown size={14} />}
                Скачать PDF
              </button>
              <span className="admin-muted" style={{ fontSize: 12, alignSelf: "center" }}>
                файл: {filename}
              </span>
            </div>
          )}

          {warnings.length > 0 && !editing && (
            <div
              className="admin-error"
              style={{ margin: "10px 20px 0", background: "var(--adm-amber-bg, #fdf3e2)", color: "inherit" }}
            >
              Не заполнены реквизиты: {warnings.join("; ")}. Заполните их в карточке
              арендатора и в «Организации и реквизиты» — или поправьте вручную кнопкой
              «Заполнить данные» (правки в окне в карточки не сохраняются).
            </div>
          )}
          {docError && (
            <div className="admin-error" style={{ margin: "10px 20px 0" }}>
              {docError}
            </div>
          )}

          {editing && draft ? (
            <RentInvoiceDocEditor
              draft={draft}
              orgs={orgs}
              tenants={tenants}
              onChange={setDraft}
              onReset={resetDraft}
              onCancel={() => {
                setEditing(false);
                setDraft(null);
              }}
              onApply={() => {
                setDoc(draft);
                setEditing(false);
                setDraft(null);
              }}
            />
          ) : (
            <div
              style={{
                overflowX: "auto",
                background: "#d9d9d9",
                padding: "20px 12px",
                marginTop: 12,
              }}
            >
              <RentInvoiceDocumentView doc={doc} documentRef={docRef} />
            </div>
          )}

          {!editing && (
            <div className="admin-modal__actions">
              <button type="button" className="admin-btn admin-btn--ghost" onClick={onClose}>
                Закрыть
              </button>
            </div>
          )}
        </div>
      </div>
    </ModalPortal>
  );
}

/* ---------- Редактирование данных перед печатью ---------- */

function partyFromOrgPreset(org: RentOrg): RentInvoiceDocParty {
  return {
    name: org.legalName || org.name || "",
    inn: org.inn || "",
    kpp: org.kpp || "",
    addr: org.address || "",
  };
}

function partyFromTenantPreset(t: RentTenant): RentInvoiceDocParty {
  return {
    name: t.legalName || t.name || "",
    inn: t.inn || "",
    kpp: t.kpp || "",
    addr: t.address || "",
  };
}

function parseNumInput(raw: string): number {
  const n = parseFloat(String(raw).replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
}

function RentInvoiceDocEditor({
  draft,
  orgs,
  tenants,
  onChange,
  onReset,
  onCancel,
  onApply,
}: {
  draft: RentInvoiceDocumentData;
  orgs: RentOrg[];
  tenants: RentTenant[];
  onChange: (d: RentInvoiceDocumentData) => void;
  onReset: () => void;
  onCancel: () => void;
  onApply: () => void;
}) {
  const presets = useMemo(() => {
    const list: { label: string; party: RentInvoiceDocParty }[] = [];
    for (const o of orgs) {
      list.push({ label: `${o.shortName} (организация)`, party: partyFromOrgPreset(o) });
    }
    for (const t of tenants) {
      list.push({ label: t.name, party: partyFromTenantPreset(t) });
    }
    return list;
  }, [orgs, tenants]);

  function setBank(field: keyof RentInvoiceDocumentData["bank"], value: string) {
    onChange({ ...draft, bank: { ...draft.bank, [field]: value } });
  }

  function setParty(
    key: keyof RentInvoiceDocumentData["parties"],
    field: keyof RentInvoiceDocParty,
    value: string
  ) {
    onChange({
      ...draft,
      parties: { ...draft.parties, [key]: { ...draft.parties[key], [field]: value } },
    });
  }

  function applyPreset(key: keyof RentInvoiceDocumentData["parties"], raw: string) {
    const idx = Number(raw);
    if (!Number.isFinite(idx) || !presets[idx]) return;
    onChange({
      ...draft,
      parties: { ...draft.parties, [key]: { ...presets[idx].party } },
    });
  }

  function setItem(idx: number, patch: Partial<RentInvoiceDocumentData["items"][number]>) {
    onChange({
      ...draft,
      items: draft.items.map((it, i) => (i === idx ? { ...it, ...patch } : it)),
    });
  }

  const fieldsetStyle: React.CSSProperties = {
    border: "1px solid var(--adm-border, #bbb)",
    borderRadius: 4,
    margin: "0 0 12px",
    padding: "8px 12px 10px",
  };
  const legendStyle: React.CSSProperties = { fontWeight: 700, padding: "0 4px" };
  const itemGrid: React.CSSProperties = {
    display: "grid",
    gridTemplateColumns: "90px 1fr 70px 80px 110px 34px",
    gap: 6,
    alignItems: "center",
    marginBottom: 6,
    minWidth: 640,
  };

  return (
    <>
      <div className="admin-modal__head" style={{ borderBottom: "none", paddingTop: 8 }}>
        <h3 className="admin-modal__title" style={{ fontSize: 15 }}>
          Заполнение счета
        </h3>
      </div>
      <div className="admin-form admin-form--wide" style={{ padding: "0 20px", overflowX: "auto" }}>
        <div style={{ minWidth: 640 }}>
          <fieldset style={fieldsetStyle}>
            <legend style={legendStyle}>Счет</legend>
            <div className="admin-grid-2">
              <div className="admin-field">
                <label className="admin-label">Номер счета</label>
                <input
                  className="admin-input"
                  value={draft.code}
                  onChange={(e) => onChange({ ...draft, code: e.target.value })}
                />
              </div>
              <div className="admin-field">
                <label className="admin-label">Дата</label>
                <input
                  type="date"
                  className="admin-input"
                  value={draft.dateIso}
                  onChange={(e) => onChange({ ...draft, dateIso: e.target.value })}
                />
              </div>
            </div>
          </fieldset>

          <fieldset style={fieldsetStyle}>
            <legend style={legendStyle}>Банк получателя и реквизиты получателя</legend>
            <div className="admin-grid-2">
              <div className="admin-field" style={{ gridColumn: "1 / -1" }}>
                <label className="admin-label">Наименование банка</label>
                <input className="admin-input" value={draft.bank.bankName} onChange={(e) => setBank("bankName", e.target.value)} />
              </div>
              <div className="admin-field">
                <label className="admin-label">БИК</label>
                <input className="admin-input" value={draft.bank.bik} onChange={(e) => setBank("bik", e.target.value)} />
              </div>
              <div className="admin-field">
                <label className="admin-label">Сч. № (корреспондентский банка)</label>
                <input className="admin-input" value={draft.bank.bankAcc} onChange={(e) => setBank("bankAcc", e.target.value)} />
              </div>
              <div className="admin-field" style={{ gridColumn: "1 / -1" }}>
                <label className="admin-label">Получатель (наименование)</label>
                <input className="admin-input" value={draft.bank.recName} onChange={(e) => setBank("recName", e.target.value)} />
              </div>
              <div className="admin-field">
                <label className="admin-label">ИНН получателя</label>
                <input className="admin-input" value={draft.bank.recInn} onChange={(e) => setBank("recInn", e.target.value)} />
              </div>
              <div className="admin-field">
                <label className="admin-label">КПП получателя</label>
                <input className="admin-input" value={draft.bank.recKpp} onChange={(e) => setBank("recKpp", e.target.value)} />
              </div>
              <div className="admin-field" style={{ gridColumn: "1 / -1" }}>
                <label className="admin-label">Сч. № получателя</label>
                <input className="admin-input" value={draft.bank.recAcc} onChange={(e) => setBank("recAcc", e.target.value)} />
              </div>
            </div>
          </fieldset>

          <fieldset style={fieldsetStyle}>
            <legend style={legendStyle}>Контрагенты (адреса заполняются отдельно для каждого)</legend>
            <div className="admin-stack" style={{ gap: 12 }}>
              {RENT_INVOICE_DOC_ROLES.map((r) => {
                const p = draft.parties[r.key];
                return (
                  <fieldset key={r.key} style={{ ...fieldsetStyle, marginBottom: 0 }}>
                    <legend style={legendStyle}>{r.title}</legend>
                    <div className="admin-field" style={{ marginBottom: 8 }}>
                      <select
                        className="admin-select"
                        value=""
                        onChange={(e) => applyPreset(r.key, e.target.value)}
                      >
                        <option value="">Заполнить из справочника…</option>
                        {presets.map((preset, i) => (
                          <option key={i} value={i}>
                            {preset.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="admin-grid-2">
                      <div className="admin-field" style={{ gridColumn: "1 / -1" }}>
                        <label className="admin-label">Наименование</label>
                        <input className="admin-input" value={p.name} onChange={(e) => setParty(r.key, "name", e.target.value)} />
                      </div>
                      <div className="admin-field">
                        <label className="admin-label">ИНН</label>
                        <input className="admin-input" value={p.inn} onChange={(e) => setParty(r.key, "inn", e.target.value)} />
                      </div>
                      <div className="admin-field">
                        <label className="admin-label">КПП</label>
                        <input className="admin-input" value={p.kpp} onChange={(e) => setParty(r.key, "kpp", e.target.value)} />
                      </div>
                      <div className="admin-field" style={{ gridColumn: "1 / -1" }}>
                        <label className="admin-label">Адрес (с индексом)</label>
                        <textarea
                          className="admin-textarea"
                          rows={2}
                          value={p.addr}
                          onChange={(e) => setParty(r.key, "addr", e.target.value)}
                        />
                      </div>
                    </div>
                  </fieldset>
                );
              })}
            </div>
          </fieldset>

          <fieldset style={fieldsetStyle}>
            <legend style={legendStyle}>Товары (работы, услуги)</legend>
            <div style={{ ...itemGrid, fontSize: 11 }}>
              <span>Артикул</span>
              <span>Наименование</span>
              <span>Ед.</span>
              <span>Кол-во</span>
              <span>Цена</span>
              <span />
            </div>
            {draft.items.map((it, idx) => (
              <div key={idx} style={itemGrid}>
                <input className="admin-input" value={it.art} placeholder="Артикул" onChange={(e) => setItem(idx, { art: e.target.value })} />
                <input className="admin-input" value={it.name} placeholder="Наименование" onChange={(e) => setItem(idx, { name: e.target.value })} />
                <input className="admin-input" value={it.unit} placeholder="Ед." onChange={(e) => setItem(idx, { unit: e.target.value })} />
                <input
                  className="admin-input"
                  value={it.qty}
                  placeholder="Кол-во"
                  onChange={(e) => setItem(idx, { qty: parseNumInput(e.target.value) })}
                />
                <input
                  className="admin-input"
                  value={it.price}
                  placeholder="Цена"
                  onChange={(e) => setItem(idx, { price: parseNumInput(e.target.value) })}
                />
                <button
                  type="button"
                  className="admin-btn admin-btn--icon admin-btn--ghost"
                  title="Удалить строку"
                  onClick={() =>
                    onChange({ ...draft, items: draft.items.filter((_, i) => i !== idx) })
                  }
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
            <button
              type="button"
              className="admin-btn admin-btn--outline admin-btn--sm"
              onClick={() =>
                onChange({
                  ...draft,
                  items: [...draft.items, { art: "", name: "", unit: "шт", qty: 1, price: 0 }],
                })
              }
            >
              <Plus size={13} /> Добавить строку
            </button>
          </fieldset>

          <fieldset style={fieldsetStyle}>
            <legend style={legendStyle}>НДС и подписи</legend>
            <div className="admin-grid-2">
              <div className="admin-field">
                <label className="admin-label">В том числе НДС</label>
                <select
                  className="admin-select"
                  value={draft.vat}
                  onChange={(e) => onChange({ ...draft, vat: e.target.value as RentInvoiceVat })}
                >
                  <option value="none">без НДС</option>
                  <option value="20">НДС 20%</option>
                  <option value="10">НДС 10%</option>
                  <option value="0">НДС 0%</option>
                </select>
              </div>
              <div className="admin-field">
                <label className="admin-label">Ответственный (расшифровка подписи)</label>
                <input className="admin-input" value={draft.resp} onChange={(e) => onChange({ ...draft, resp: e.target.value })} />
              </div>
            </div>
          </fieldset>
        </div>
      </div>

      <div className="admin-modal__actions">
        <button type="button" className="admin-btn admin-btn--ghost" onClick={onReset}>
          Сбросить к данным из карточек
        </button>
        <span style={{ flex: 1 }} />
        <button type="button" className="admin-btn admin-btn--primary" onClick={onApply}>
          Применить
        </button>
        <button type="button" className="admin-btn admin-btn--ghost" onClick={onCancel}>
          Отмена
        </button>
      </div>
    </>
  );
}
