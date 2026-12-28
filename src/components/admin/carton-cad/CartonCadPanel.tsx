// =========================================================
// FILE: src/components/admin/carton-cad/CartonCadPanel.tsx
// Вкладка «CAD-редактор» объединённого раздела: мини-CAD из архива
// cad.zip целиком (public/carton-cad/, тёмная тема — только цвета)
// в iframe, а рядом панель сохранения в базы сайта:
//   чертёж CAD → штанц в базе EPS (с товарами, FEFCO и ценой работы)
//             → реестр FEFCO / калькулятор картона (assign.ts).
// CAD при этом не меняется: связь — только postMessage-мост
// в конце app.js (carton-cad:get-design / load-design).
// =========================================================

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, FileUp, FolderOpen, PencilRuler, Save, Upload } from "lucide-react";
import { adminFetch } from "@/lib/admin-fetch";
import {
  cadDesignFefco,
  cadEntsToDrawing,
  cadSolidBox,
  drawingToCadEnts,
  type CadDesignSnapshot,
} from "@/lib/carton-cad/cad-adapter";
import { gridLayout } from "@/lib/carton-calc/layout";
import { boxPrice, formatMoney } from "@/lib/carton-calc/pricing";
import type { SheetFormat } from "@/lib/carton-calc/types";
import type { EpsDieInfo } from "@/lib/eps-die/store";
import { listDies, messageOf, openDie, saveDie, type DieProduct } from "../eps-dies/api";
import { syncDieAssignment } from "../eps-dies/assign";
import { buildDraft } from "../eps-dies/draft";
import { DieProducts } from "../eps-dies/DieProducts";
import "./cad-hub.css";

type LogLine = { kind: "ok" | "err" | "info"; text: string };

interface DesignMeta {
  id: string;
  name: string;
  w: number;
  h: number;
}

interface DesignReply {
  design: CadDesignSnapshot & { id: string; name: string } | null;
  designs: DesignMeta[];
}

const CAD_SRC = "/carton-cad/index.html";

export function CartonCadPanel({
  products,
  initialFormats,
  onSaved,
}: {
  products: DieProduct[];
  initialFormats: SheetFormat[];
  /** После сохранения: хаб обновляет списки соседних вкладок. */
  onSaved?: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const requestSeq = useRef(1);
  /** CAD-чертёж → id уже сохранённого штанца (повторное сохранение правит его). */
  const savedByDesign = useRef<Record<string, string>>({});
  const pendingOpenEpsId = useRef<string | null>(null);

  const [formats, setFormats] = useState<SheetFormat[]>(initialFormats);
  const [formatId, setFormatId] = useState(initialFormats[0]?.id ?? "");
  const [snapshot, setSnapshot] = useState<DesignReply["design"]>(null);
  const [designs, setDesigns] = useState<DesignMeta[]>([]);
  const [designId, setDesignId] = useState("");
  const [name, setName] = useState("");
  const [fefco, setFefco] = useState("");
  const [work, setWork] = useState("");
  const [productIds, setProductIds] = useState<string[]>([]);
  const [savedDies, setSavedDies] = useState<EpsDieInfo[]>([]);
  const [openDieId, setOpenDieId] = useState("");
  const [busy, setBusy] = useState("");
  const [log, setLog] = useState<LogLine[]>([]);

  const pushLog = useCallback((kind: LogLine["kind"], text: string) => {
    setLog((list) => [...list.slice(-5), { kind, text }]);
  }, []);

  // Листы для предварительного расчёта цены: свежие из базы картона.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await adminFetch("/api/admin/carton-calc");
        const body = await res.json().catch(() => ({}));
        if (cancelled || !res.ok) return;
        const list = (body?.database?.formats ?? []) as SheetFormat[];
        if (Array.isArray(list) && list.length) {
          setFormats(list);
          setFormatId((id) => (list.some((f) => f.id === id) ? id : list[0]?.id ?? ""));
        }
      } catch {
        // Предрасчёт — не критично: останутся листы из initialFormats.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void listDies()
      .then((b) => {
        if (!cancelled) setSavedDies(b.dies ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  /** Запрашивает чертёж у CAD в iframe (мост в конце app.js). */
  const requestDesign = useCallback((id?: string): Promise<DesignReply> => {
    const frame = frameRef.current?.contentWindow;
    if (!frame) return Promise.reject(new Error("CAD ещё не загружен — подождите секунду и повторите"));
    const requestId = `panel-${requestSeq.current++}`;
    return new Promise<DesignReply>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        window.removeEventListener("message", onMessage);
        reject(new Error("CAD не ответил. Возможно, редактор ещё грузится или был перезагружен."));
      }, 5000);
      const onMessage = (e: MessageEvent) => {
        if (e.origin !== window.location.origin) return;
        const data = e.data as { type?: string; requestId?: string } & DesignReply;
        if (!data || data.type !== "carton-cad:design" || data.requestId !== requestId) return;
        window.clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve({ design: data.design ?? null, designs: data.designs ?? [] });
      };
      window.addEventListener("message", onMessage);
      frame.postMessage({ type: "carton-cad:get-design", requestId, designId: id || undefined }, window.location.origin);
    });
  }, []);

  const takeSnapshot = useCallback(
    async (id?: string) => {
      const reply = await requestDesign(id);
      setDesigns(reply.designs);
      const design = reply.design;
      setSnapshot(design);
      if (design) {
        setDesignId(design.id);
        setName((prev) => (prev && id ? prev : design.name || ""));
        setFefco((prev) => prev || cadDesignFefco(design));
        // Если этот чертёж только что открыли из базы — запомним, какой
        // штанц он продолжает, чтобы сохранение не плодило копии.
        if (pendingOpenEpsId.current) {
          savedByDesign.current[design.id] = pendingOpenEpsId.current;
          pendingOpenEpsId.current = null;
        }
      }
      return design;
    },
    [requestDesign],
  );

  const box = useMemo(
    () => (snapshot ? cadSolidBox(snapshot.ents) : { x: 0, y: 0, w: 0, h: 0, empty: true }),
    [snapshot],
  );
  const msr = useMemo(
    () => ({ L: snapshot?.P?.L ?? snapshot?.R?.L, W: snapshot?.P?.W ?? snapshot?.R?.W, H: snapshot?.P?.H ?? snapshot?.R?.H }),
    [snapshot],
  );
  const format = formats.find((f) => f.id === formatId) ?? null;
  const workNum = Math.round((Number(work.replace(",", ".")) || 0) * 100) / 100;
  const pricePreview = useMemo(() => {
    if (!format || box.empty || !(box.w > 0) || !(box.h > 0)) return null;
    const layout = gridLayout({
      sheetW: format.w,
      sheetL: format.l,
      a: box.w,
      b: box.h,
      gap: 5,
      edge: 5,
      mode: "smart",
    });
    if (!layout.n) return { perSheet: 0, price: Number.NaN };
    return { perSheet: layout.n, price: boxPrice(format.price, layout.n, workNum) };
  }, [format, box, workNum]);

  const refreshSnapshot = async () => {
    setBusy("Беру чертёж из CAD…");
    try {
      const design = await takeSnapshot(designId || undefined);
      if (!design) pushLog("err", "В CAD нет чертежа: создайте заготовку слева в редакторе.");
      else {
        const b = cadSolidBox(design.ents);
        pushLog("ok", `Чертёж «${design.name}»: ${Math.round(b.w)}×${Math.round(b.h)} мм по CAD.`);
      }
    } catch (e) {
      pushLog("err", messageOf(e, "Не удалось взять чертёж из CAD"));
    } finally {
      setBusy("");
    }
  };

  const saveToSite = async () => {
    setBusy("Сохраняю штанц…");
    setLog([]);
    try {
      const design = await takeSnapshot(designId || undefined);
      if (!design) throw new Error("В CAD нет чертежа для сохранения");
      const finalName = (name || design.name || "").trim();
      if (!finalName) throw new Error("Укажите название штанца");
      const drawing = cadEntsToDrawing(design.ents);
      if (!drawing.lines.some((l) => drawing.styles[l.s]?.role === "cut")) {
        throw new Error("В чертеже нет линий реза — сайт не сможет понять контур заготовки");
      }
      const draft = buildDraft({
        key: design.id,
        saved: false,
        dirty: true,
        name: finalName.slice(0, 200),
        fileName: `${finalName.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 120)}.cad`,
        source: drawing,
        scale: 1,
        productIds,
        work: workNum,
        fefco: fefco.trim().slice(0, 24),
        notes: [],
      });
      const blank = draft.geometry.blanks[0];
      if (!blank || !(blank.w > 0) || !(blank.h > 0)) {
        throw new Error("Не замкнулся контур реза. Проверьте чертёж в CAD: контур заготовки должен быть замкнут.");
      }
      pushLog("info", `Контур: ${Math.round(blank.w)}×${Math.round(blank.h)} мм, линий ${drawing.lines.length}.`);
      const existingId = savedByDesign.current[design.id] ?? null;
      const die = await saveDie(draft, existingId);
      savedByDesign.current[design.id] = die.id;
      setSavedDies((list) => [...list.filter((d) => d.id !== die.id), die]);
      pushLog("ok", `Штанц «${die.name}» сохранён в базу (${Math.round(die.w)}×${Math.round(die.h)} мм).`);
      try {
        const note = await syncDieAssignment(die, products);
        pushLog("ok", note);
      } catch (e) {
        pushLog(
          "err",
          `Штанц сохранён, но до реестра/калькулятора не доведён: ${messageOf(e, "ошибка записи")}`,
        );
      }
      onSaved?.();
    } catch (e) {
      pushLog("err", messageOf(e, "Не удалось сохранить штанц"));
    } finally {
      setBusy("");
    }
  };

  const openInCad = async () => {
    const frame = frameRef.current?.contentWindow;
    if (!frame || !openDieId) return;
    setBusy("Открываю штанц в CAD…");
    try {
      const draft = await openDie(openDieId);
      const ents = drawingToCadEnts(draft.drawing);
      if (!ents.length) throw new Error("У этого штанца нет линий, которые CAD сможет открыть");
      pendingOpenEpsId.current = draft.key;
      frame.postMessage(
        { type: "carton-cad:load-design", design: { name: draft.name, d: 3, ents } },
        window.location.origin,
      );
      setName(draft.name);
      setFefco(draft.fefco);
      setProductIds(draft.productIds);
      setWork(draft.work ? String(draft.work) : "");
      setDesignId("");
      pushLog("ok", `Штанц «${draft.name}» открыт в CAD как новый чертёж — правьте и сохраняйте обратно.`);
    } catch (e) {
      pushLog("err", messageOf(e, "Не удалось открыть штанц в CAD"));
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="cad-layout">
      <div className="cad-frame-wrap">
        <iframe
          ref={frameRef}
          className="cad-frame"
          src={CAD_SRC}
          title="CartonLab CAD — редактор развёрток штанцформ"
        />
      </div>

      <section className="admin-card cad-save" aria-label="Сохранение чертежа в базу сайта">
        <h2 className="admin-card__title">Чертёж из CAD — в базу сайта</h2>
        <p className="epd-note">
          Редактор слева — CartonLab из архива CAD как есть (чертёж, 3D, лист, импорт EPS, SVG/DXF).
          Здесь чертёж сохраняется штанцем в базу сайта: с привязкой к товарам, номером FEFCO и
          ценой работы, а габарит попадает в калькулятор картона.
        </p>

        <div className="cad-save__row">
          <button type="button" className="admin-btn admin-btn--primary" disabled={Boolean(busy)} onClick={() => void refreshSnapshot()}>
            <Download size={16} /> Взять текущий чертёж
          </button>
        </div>

        {designs.length > 1 && (
          <label className="admin-field">
            <span className="admin-label">Заготовка в CAD</span>
            <select
              className="admin-select"
              value={designId}
              onChange={(e) => {
                setDesignId(e.target.value);
                void takeSnapshot(e.target.value).catch(() => undefined);
              }}
            >
              {designs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} — {Math.round(d.w)}×{Math.round(d.h)} мм
                </option>
              ))}
            </select>
          </label>
        )}

        {snapshot && (
          <dl className="cad-save__facts">
            <div>
              <dt>Габарит развёртки</dt>
              <dd>{box.empty ? "—" : `${Math.round(box.w)}×${Math.round(box.h)} мм`}</dd>
            </div>
            <div>
              <dt>Толщина картона в CAD</dt>
              <dd>{snapshot.d ? `${snapshot.d} мм` : "—"}</dd>
            </div>
            {(msr.L || msr.W || msr.H) && (
              <>
                <div>
                  <dt>Коробка L×W×H</dt>
                  <dd>{[msr.L, msr.W, msr.H].map((v) => (v ? Math.round(Number(v)) : "—")).join("×")} мм</dd>
                </div>
                <div>
                  <dt>Источник размеров</dt>
                  <dd>{snapshot.P ? "шаблон FEFCO" : snapshot.R ? "по биговкам EPS" : "вручную"}</dd>
                </div>
              </>
            )}
          </dl>
        )}

        <label className="admin-field">
          <span className="admin-label">Название штанца</span>
          <input className="admin-input" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="0427 400×350×140" />
        </label>
        <label className="admin-field">
          <span className="admin-label">Номер FEFCO</span>
          <input className="admin-input" value={fefco} maxLength={24} onChange={(e) => setFefco(e.target.value)} placeholder="0427" />
        </label>
        <label className="admin-field">
          <span className="admin-label">Работа за одну коробку, ₽</span>
          <input className="admin-input" inputMode="decimal" value={work} onChange={(e) => setWork(e.target.value)} placeholder="0" />
        </label>

        <DieProducts products={products} selected={productIds} onChange={setProductIds} />

        <label className="admin-field">
          <span className="admin-label">Лист для предварительного расчёта</span>
          <select className="admin-select" value={formatId} onChange={(e) => setFormatId(e.target.value)}>
            {formats.length === 0 && <option value="">Листов в базе нет</option>}
            {formats.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
                {f.boardName ? ` · ${f.boardName}` : ""} — {formatMoney(f.price)}
              </option>
            ))}
          </select>
        </label>

        {snapshot && format && (
          <div className="cad-save__price">
            {pricePreview && pricePreview.perSheet > 0 ? (
              <>
                На листе <strong>{format.name}</strong> помещается <strong>{pricePreview.perSheet} шт.</strong>
                {format.price > 0 ? (
                  <>
                    {" "}· материал <strong>{formatMoney(format.price / pricePreview.perSheet)}</strong> + работа{" "}
                    <strong>{formatMoney(workNum)}</strong> ={" "}
                    <strong>{formatMoney(pricePreview.price)}</strong> за коробку.
                  </>
                ) : (
                  ". Укажите цену листа во вкладке «Калькулятор картона» — появится цена коробки."
                )}
              </>
            ) : (
              <>Заготовка не помещается на лист {format.name} — подберите лист во вкладке «Раскладка EPS».</>
            )}
          </div>
        )}

        <div className="cad-save__row">
          <button type="button" className="admin-btn admin-btn--primary" disabled={Boolean(busy)} onClick={() => void saveToSite()}>
            <Save size={16} /> {busy ? "Работаю…" : "Сохранить штанц в базу"}
          </button>
        </div>

        {log.length > 0 && (
          <ul className="cad-save__log">
            {log.map((line, i) => (
              <li key={`${i}-${line.text}`} data-kind={line.kind}>
                {line.text}
              </li>
            ))}
          </ul>
        )}

        <h3 className="admin-card__title">
          <FolderOpen size={16} /> Открыть сохранённый штанц в CAD
        </h3>
        <label className="admin-field">
          <span className="admin-label">Штанц из базы EPS</span>
          <select className="admin-select" value={openDieId} onChange={(e) => setOpenDieId(e.target.value)}>
            <option value="">Выберите штанц…</option>
            {savedDies.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} — {Math.round(d.w)}×{Math.round(d.h)} мм
                {d.summary.fefco ? ` · FEFCO ${d.summary.fefco}` : ""}
              </option>
            ))}
          </select>
        </label>
        <div className="cad-save__row">
          <button type="button" className="admin-btn admin-btn--outline" disabled={Boolean(busy) || !openDieId} onClick={() => void openInCad()}>
            <Upload size={16} /> Открыть в редакторе
          </button>
        </div>
        <p className="epd-note">
          <PencilRuler size={13} /> В CAD: импорт EPS, шаблоны FEFCO 0201/0300/0427/0470, изменение
          L/W/H импортированной коробки и раскладка на листе работают как в исходном мини-сайте.
        </p>
      </section>
    </div>
  );
}
