// =========================================================
// FILE: src/components/admin/eps-layout/EpsLayoutClient.tsx
// Вкладка «Раскладка из EPS»: заготовки из файлов и из базы, лист из общей
// базы листов, авторазмещение и ручная правка.
//
// Пока раскладку не трогали руками, программа перекладывает лист сама при
// каждом изменении. После ручной правки — только по кнопке.
// =========================================================

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, FileUp, RotateCcw, RotateCw, Save, Sparkles, Trash2 } from "lucide-react";
import type { CartonCalcDatabase } from "@/lib/carton-calc/database";
import { formatMoney } from "@/lib/carton-calc/pricing";
import type { SheetFormat } from "@/lib/carton-calc/types";
import type { EpsDieInfo } from "@/lib/eps-die/store";
import {
  ROTATIONS,
  dragPiece,
  findCollisions,
  isOnSheet,
  keepOnSheet,
  layoutToSvg,
  settlePiece,
  shapeOf,
  type Blank,
  type Piece,
  type Sheet,
} from "@/lib/eps-layout/layout";
import { MAX_PIECES, addToSheet, nest, type NestItem, type NestOutcome } from "@/lib/eps-layout/nest";
import {
  byName,
  listDies,
  messageOf,
  openDie,
  readDraft,
  request,
  sameFileDie,
  saveDie,
  sendJson,
  type DieProduct,
} from "../eps-dies/api";
import { syncDieAssignment } from "../eps-dies/assign";
import { mm, type Draft } from "../eps-dies/draft";
import { DieSearch } from "./DieSearch";
import { FitAdvice, type Advice } from "./FitAdvice";
import { SampleCard } from "./SampleCard";
import { SheetBoard } from "./SheetBoard";
import { SheetPanel, type SheetOffer } from "./SheetPanel";
import { toSample, withDraft, type Sample } from "./sample";
import "../eps-dies/eps-dies.css";
import "./eps-layout.css";

const SHEETS_API = "/api/admin/carton-calc";
const SHEET_KEY = "sgt-eps-layout-sheet";
/** Сколько искать раскладку, мс: сама по себе, по кнопке, на один лист базы. */
const QUICK = 2500;
const THOROUGH = 8000;
const PER_SHEET = 500;

type Status = { kind: "ok" | "err" | "warn"; text: string } | null;

const blanksOf = (samples: readonly Sample[]) =>
  new Map<string, Blank>(samples.flatMap((s) => (s.blank ? [[s.id, s.blank] as const] : [])));
const itemsOf = (samples: readonly Sample[], fill?: string): NestItem[] =>
  samples.map((s) => ({ blankId: s.id, count: s.count, fill: s.id === fill }));
const sum = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0);

export function EpsLayoutClient({
  products,
  initialFormats,
  productId,
}: {
  products: DieProduct[];
  initialFormats: SheetFormat[];
  /** Открыть сразу заготовки этого товара. */
  productId: string;
}) {
  const [samples, setSamples] = useState<Sample[]>([]);
  const [pieces, setPieces] = useState<Piece[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [formats, setFormats] = useState(initialFormats);
  const [formatId, setFormatId] = useState(initialFormats[0]?.id ?? "");
  /** Лист своего размера: цена квадратного миллиметра, ₽. */
  const [ownRate, setOwnRate] = useState(0);
  const [sheet, setSheet] = useState<Sheet>({
    w: initialFormats[0]?.w ?? 1000,
    h: initialFormats[0]?.l ?? 700,
    gap: 5,
    edge: 5,
  });
  const [offers, setOffers] = useState<SheetOffer[] | null>(null);
  const [dies, setDies] = useState<EpsDieInfo[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState("");
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState("");
  const [searching, setSearching] = useState(false);
  const [showCreases, setShowCreases] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const input = useRef<HTMLInputElement>(null);
  const nextId = useRef(1);
  /** Раскладку правили руками: сами её больше не перекладываем. */
  const manual = useRef(false);
  /** Лист на сейчас: файл читается долго, а человек тем временем работает. */
  const latest = useRef({ samples, pieces, sheet });
  useEffect(() => {
    latest.current = { samples, pieces, sheet };
  });
  /** Номер последнего подбора: прежний, не законченный, бросаем. */
  const search = useRef(0);

  const product = products.find((p) => p.id === productId) ?? null;
  const blanks = useMemo(() => blanksOf(samples), [samples]);
  const known = pieces.filter((p) => blanks.has(p.blankId));
  const bad = useMemo(() => {
    const list = pieces.filter((p) => blanks.has(p.blankId));
    const out = findCollisions(list, blanks, sheet.gap);
    for (const piece of list) if (!isOnSheet(piece, blanks, sheet)) out.add(piece.id);
    return out;
  }, [pieces, blanks, sheet]);
  const selected = known.find((p) => p.id === selectedId) ?? null;
  const placedOf = (id: string) => known.filter((p) => p.blankId === id).length;
  const usedArea = sum(known.map((p) => blanks.get(p.blankId)!.area));
  const format = formats.find((f) => f.id === formatId) ?? null;
  const price = format ? format.price : Math.round(ownRate * sheet.w * sheet.h * 100) / 100;
  /** Картон считаем по площади: сколько стоит квадратный миллиметр листа. */
  const perArea = price > 0 ? price / (sheet.w * sheet.h) : null;
  const workSum = sum(known.map((p) => samples.find((s) => s.id === p.blankId)!.draft.work));
  const missing = samples.filter((s) => s.blank && placedOf(s.id) < s.count);
  const unsaved = samples.filter((s) => s.draft.dirty);

  const withIds = (outcome: NestOutcome): Piece[] =>
    outcome.spots.map((spot) => ({ ...spot, id: `piece-${nextId.current++}` }));

  // ── Авторазмещение ───────────────────────────────────────

  const stopSearch = () => {
    search.current += 1;
    setSearching(false);
  };

  const arrange = async (list: Sample[], on: Sheet, budgetMs: number, fill?: string) => {
    const mine = (search.current += 1);
    manual.current = false;
    setSearching(true);
    const outcome = await nest(itemsOf(list, fill), blanksOf(list), on, {
      budgetMs,
      start: latest.current.pieces,
      isCancelled: () => search.current !== mine,
      // Раскладка уплотняется на глазах, ждать конца подбора не нужно.
      onBetter: (better) => {
        if (search.current !== mine) return;
        setSelectedId(null);
        setPieces(withIds(better));
        if (!fill) return;
        const count = Math.max(1, better.spots.filter((s) => s.blankId === fill).length);
        setSamples((now) => now.map((s) => (s.id === fill ? { ...s, count } : s)));
      },
    });
    if (outcome && search.current === mine) setSearching(false);
  };

  /** Новый состав листа. Ручную раскладку сохраняем, готовую — подбираем заново. */
  const change = (list: Sample[], on: Sheet = latest.current.sheet) => {
    setSamples(list);
    setSheet(on);
    setOffers(null);
    if (!manual.current) {
      void arrange(list, on, QUICK);
      return;
    }
    const shapes = blanksOf(list);
    const next: Piece[] = [];
    for (const s of list) {
      if (!s.blank) continue;
      const own = latest.current.pieces.filter((p) => p.blankId === s.id).slice(0, s.count);
      next.push(...own.map((p) => keepOnSheet(p, shapes, on)));
    }
    for (const s of list) {
      const own = next.filter((p) => p.blankId === s.id).length;
      if (!s.blank || own >= s.count) continue;
      const spots = addToSheet(next, s.id, s.count - own, shapes, on);
      next.push(...withIds({ spots, missing: new Map() }));
    }
    setPieces(next);
  };

  const findSheet = async () => {
    const mine = (search.current += 1);
    setSearching(true);
    const list: SheetOffer[] = [];
    for (const f of formats) {
      if (!(f.w > 0 && f.l > 0)) continue;
      const on = { ...sheet, w: f.w, h: f.l };
      const outcome = await nest(itemsOf(samples), blanks, on, {
        budgetMs: PER_SHEET,
        isCancelled: () => search.current !== mine,
      });
      if (!outcome) return;
      list.push({
        format: f,
        placed: outcome.spots.length,
        missing: sum(outcome.missing.values()),
        share: sum(outcome.spots.map((s) => blanks.get(s.blankId)!.area)) / (f.w * f.l),
      });
    }
    if (search.current !== mine) return;
    setSearching(false);
    // Сначала те, куда входит всё; среди них — где меньше отход.
    list.sort((a, b) => a.missing - b.missing || b.share - a.share);
    setOffers(list.slice(0, 6));
  };

  // ── Файлы и база заготовок ───────────────────────────────

  const add = (drafts: Draft[]) => {
    const list = [...latest.current.samples];
    for (const draft of drafts) {
      const i = list.findIndex((s) => s.draft.key === draft.key);
      if (i >= 0) list[i] = { ...list[i], count: Math.min(MAX_PIECES, list[i].count + 1) };
      else list.push(toSample(`sample-${nextId.current++}`, draft, list));
    }
    change(list);
  };

  const readFiles = async (files: File[]) => {
    setStatus(null);
    const drafts: Draft[] = [];
    const errors: string[] = [];
    for (const [i, file] of [...files].sort(byName).entries()) {
      setBusy(`Читаю файл ${i + 1} из ${files.length}: ${file.name}`);
      await new Promise((done) => setTimeout(done, 0));
      const old = sameFileDie(dies, file.name)?.summary;
      try {
        drafts.push(
          await readDraft(
            file,
            `new-${nextId.current++}`,
            old ?? { productIds: product ? [product.id] : [], work: 0, fefco: "" },
          ),
        );
      } catch (e) {
        errors.push(`${file.name}: ${messageOf(e, "не удалось прочитать файл")}`);
      }
    }
    setBusy("");
    if (errors.length) setStatus({ kind: "err", text: errors.join(". ") });
    if (drafts.length) add(drafts);
  };

  const openSaved = async (list: readonly EpsDieInfo[]) => {
    setStatus(null);
    setBusy("Открываю заготовку…");
    try {
      add(
        await Promise.all(
          list.map((die) => samples.find((s) => s.draft.key === die.id)?.draft ?? openDie(die.id)),
        ),
      );
    } catch (e) {
      setStatus({ kind: "err", text: messageOf(e, "Не удалось открыть заготовку") });
    }
    setBusy("");
  };

  /** Кладёт предложенную форму на свободное место, остальное не двигает. */
  const addAdvice = async ({ id, count, die }: Advice) => {
    setStatus(null);
    let list = latest.current.samples;
    let sampleId = id;
    if (die) {
      setBusy("Открываю заготовку…");
      try {
        const draft = await openDie(die.id);
        list = latest.current.samples;
        const sample = { ...toSample(`sample-${nextId.current++}`, draft, list), count: 0 };
        list = [...list, sample];
        sampleId = sample.id;
      } catch (e) {
        setStatus({ kind: "err", text: messageOf(e, "Не удалось открыть заготовку") });
        return;
      } finally {
        setBusy("");
      }
    }
    stopSearch();
    const shapes = blanksOf(list);
    if (!shapes.has(sampleId)) {
      setSamples(list);
      return;
    }
    const lying = latest.current.pieces.filter((p) => shapes.has(p.blankId));
    const spots = addToSheet(lying, sampleId, count, shapes, latest.current.sheet);
    setSamples(list.map((s) => (s.id === sampleId ? { ...s, count: s.count + spots.length } : s)));
    setPieces([...lying, ...withIds({ spots, missing: new Map() })]);
    setOffers(null);
  };

  const save = async (list: readonly Sample[], separate: boolean) => {
    setStatus(null);
    const errors: string[] = [];
    for (const { draft } of list) {
      setBusy(`Сохраняю: ${draft.name}`);
      const old = draft.saved ? draft.key : separate ? null : (sameFileDie(dies, draft.fileName)?.id ?? null);
      try {
        const die = await saveDie(draft, old);
        try {
          await syncDieAssignment(die, products);
        } catch {
          // Штанц уже сохранён: реестр/калькулятор догонят при сохранении во вкладке штанцев.
        }
        setDies((all) => [...all.filter((d) => d.id !== die.id), die].sort(byName));
        // Новая запись получает id базы. Старую копию той же заготовки убираем.
        setSamples((all) =>
          all
            .filter((s) => s.draft.key === draft.key || s.draft.key !== die.id)
            .map((s) =>
              s.draft.key === draft.key
                ? { ...s, draft: { ...s.draft, key: die.id, saved: true, dirty: s.draft !== draft } }
                : s,
            ),
        );
      } catch (e) {
        errors.push(`${draft.name}: ${messageOf(e, "не сохранено")}`);
      }
    }
    setBusy("");
    setStatus(
      errors.length
        ? { kind: "err", text: errors.join(". ") }
        : { kind: "ok", text: `Сохранено: ${list.map((s) => s.draft.name).join(", ")}` },
    );
  };

  // ── База листов ──────────────────────────────────────────

  /** Правит свежую базу, а не ту, что открыли час назад: её ведут и другие. */
  const updateSheets = async (edit: (list: SheetFormat[]) => SheetFormat[]): Promise<SheetFormat[] | null> => {
    setBusy("Сохраняю базу листов…");
    setStatus(null);
    try {
      const { database } = await request<{ database: CartonCalcDatabase }>(
        SHEETS_API,
        "Не удалось прочитать базу листов",
      );
      const saved = await request<{ database: CartonCalcDatabase; notice?: string }>(
        SHEETS_API,
        "Не удалось сохранить базу листов",
        sendJson("PUT", { database: { ...database, formats: edit(database.formats) } }),
      );
      setFormats(saved.database.formats);
      setStatus(saved.notice ? { kind: "warn", text: saved.notice } : { kind: "ok", text: "База листов сохранена" });
      return saved.database.formats;
    } catch (e) {
      setStatus({ kind: "err", text: messageOf(e, "Не удалось сохранить базу листов") });
      return null;
    } finally {
      setBusy("");
    }
  };

  const pickSheet = (next: SheetFormat | null) => {
    // Свой размер из того же картона: цена за площадь остаётся.
    if (!next && format) setOwnRate(format.price / (format.w * format.l));
    setFormatId(next?.id ?? "");
    if (!next) return;
    const keep = offers;
    change(samples, { ...sheet, w: next.w, h: next.l });
    setOffers(keep);
  };

  const saveFormat = async (raw: SheetFormat) => {
    const next = { ...raw, name: raw.name.trim() || `${mm(raw.w)}×${mm(raw.l)}` };
    const list = await updateSheets((all) =>
      all.some((f) => f.id === next.id) ? all.map((f) => (f.id === next.id ? next : f)) : [...all, next],
    );
    const saved = list?.find((f) => f.id === next.id);
    if (saved) pickSheet(saved);
    return Boolean(list);
  };

  const removeFormat = async (target: SheetFormat) => {
    if (!window.confirm(`Удалить лист «${target.name}» из общей базы? Он пропадёт и в калькуляторе картона.`)) return;
    if (await updateSheets((all) => all.filter((f) => f.id !== target.id))) pickSheet(null);
  };

  // ── Ручная правка ────────────────────────────────────────

  const touch = () => {
    manual.current = true;
    stopSearch();
  };
  const update = (id: string, edit: (piece: Piece, all: Piece[]) => Piece) => {
    touch();
    setPieces((all) => all.map((p) => (p.id === id ? edit(p, all) : p)));
  };

  const rotate = (step: 1 | -1) => {
    if (!selected) return;
    update(selected.id, (piece) => {
      const before = shapeOf(piece, blanks);
      const rotation = ROTATIONS[(ROTATIONS.indexOf(piece.rotation) + step + 4) % 4];
      const after = shapeOf({ ...piece, rotation }, blanks);
      // Поворот вокруг середины заготовки.
      const [x, y] = [piece.x + (before.w - after.w) / 2, piece.y + (before.h - after.h) / 2];
      return keepOnSheet({ ...piece, rotation, x, y }, blanks, sheet);
    });
  };

  const removePiece = () => {
    if (!selected) return;
    touch();
    setPieces((all) => all.filter((p) => p.id !== selected.id));
    setSamples((all) =>
      all.map((s) => (s.id === selected.blankId ? { ...s, count: Math.max(0, s.count - 1) } : s)),
    );
    setSelectedId(null);
  };

  const putByHand = (id: string) => {
    const { w, h } = blanks.get(id)!;
    const piece: Piece = {
      id: `piece-${nextId.current++}`,
      blankId: id,
      rotation: 0,
      x: (sheet.w - w) / 2,
      y: (sheet.h - h) / 2,
    };
    touch();
    setPieces((all) => [...all, keepOnSheet(piece, blanks, sheet)]);
    setSelectedId(piece.id);
  };

  const exportSvg = () => {
    const svg = layoutToSvg(known, blanks, sheet, showCreases);
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `Раскладка ${mm(sheet.w)}x${mm(sheet.h)}.svg`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ── Начало работы ────────────────────────────────────────

  const begin = useCallback(async () => {
    try {
      const saved = JSON.parse(localStorage.getItem(SHEET_KEY) ?? "null") as { gap: number; edge: number } | null;
      if (saved && saved.gap >= 0 && saved.edge >= 0) {
        setSheet((s) => ({ ...s, gap: Number(saved.gap), edge: Number(saved.edge) }));
      }
    } catch {
      // Память браузера закрыта — остаются обычные отступы.
    }
    try {
      const body = await listDies();
      setDies(body.dies);
      setNotice(body.notice ?? "");
    } catch (e) {
      setStatus({ kind: "err", text: messageOf(e, "Не удалось загрузить заготовки") });
    }
    setLoaded(true);
  }, []);
  useEffect(() => {
    void begin();
    // Ушли со страницы — подбор больше не нужен.
    return () => void (search.current += 1);
  }, [begin]);

  // Пришли из карточки товара: кладём на лист все его заготовки.
  const opened = useRef(false);
  const own = product && loaded ? dies.filter((d) => d.summary.productIds.includes(product.id)) : [];
  useEffect(() => {
    if (!own.length || opened.current) return;
    opened.current = true;
    void openSaved(own);
  });

  const changeSheet = (next: Sheet) => {
    if (next.w !== sheet.w || next.h !== sheet.h) {
      pickSheet(null);
    }
    try {
      localStorage.setItem(SHEET_KEY, JSON.stringify({ gap: next.gap, edge: next.edge }));
    } catch {
      // Не запомнили — не страшно.
    }
    change(samples, next);
  };

  const working = Boolean(busy);
  return (
    <div className="epl">
      <div className="admin-page-head">
        <div>
          <h1 className="admin-h1">Раскладка из EPS</h1>
          <p className="admin-sub">
            Заготовки из файлов EPS на листе картона: программа размещает их сама, поправить можно мышью.
          </p>
        </div>
        <div className="admin-page-head__actions">
          <button
            type="button"
            className="admin-btn admin-btn--primary"
            disabled={working}
            onClick={() => input.current?.click()}
          >
            <FileUp size={16} /> Открыть EPS
          </button>
          <input
            ref={input}
            type="file"
            accept=".eps,.epsf,.ps,.ai"
            multiple
            hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              if (files.length) void readFiles(files);
            }}
          />
        </div>
      </div>

      <div aria-live="polite">
        {busy && <p className="epl-status">{busy}</p>}
        {status && <p className={`epl-status epl-status--${status.kind}`}>{status.text}</p>}
        {notice && <p className="epl-status epl-status--warn">{notice}</p>}
        {product && loaded && !own.length && !notice && (
          <p className="epl-status epl-status--warn">
            К товару «{product.name}» заготовка ещё не привязана. Откройте EPS — товар подставится сам,
            останется сохранить.
          </p>
        )}
      </div>

      <div className="epl-layout">
        <div className="epl-side">
          <section className="admin-card">
            <div className="admin-card__head">
              <h2 className="admin-card__title">Заготовки</h2>
              {unsaved.length > 1 && (
                <button
                  type="button"
                  className="admin-btn admin-btn--outline admin-btn--sm"
                  disabled={working || Boolean(notice) || unsaved.some((s) => !s.draft.name.trim())}
                  onClick={() => void save(unsaved, false)}
                >
                  <Save size={13} /> Сохранить все
                </button>
              )}
            </div>
            <div className="admin-card__pad epl-stack">
              {samples.map((sample, i) => {
                const { id } = sample;
                const { saved, fileName } = sample.draft;
                const edit = (draft: Draft) => {
                  const next = withDraft(sample, draft);
                  const list = samples.map((s) => (s === sample ? next : s));
                  // Название и товары раскладку не меняют.
                  if (next.blank === sample.blank) setSamples(list);
                  else change(list);
                };
                return (
                  <SampleCard
                    key={id}
                    sample={sample}
                    number={i + 1}
                    placed={placedOf(id)}
                    material={perArea !== null && sample.blank ? perArea * sample.blank.area : null}
                    products={products}
                    busy={working}
                    canSave={!notice}
                    sameFile={saved ? null : (sameFileDie(dies, fileName)?.name ?? null)}
                    onDraft={edit}
                    onCount={(count) => change(samples.map((s) => (s === sample ? { ...s, count } : s)))}
                    onFill={() => {
                      setOffers(null);
                      void arrange(samples, sheet, THOROUGH, id);
                    }}
                    onPutByHand={() => putByHand(id)}
                    onSave={(separate) => void save([sample], separate)}
                    onClose={() => change(samples.filter((s) => s !== sample))}
                  />
                );
              })}
              <DieSearch
                dies={dies}
                products={products}
                loaded={loaded}
                busy={working}
                onOpen={(die) => void openSaved([die])}
              />
            </div>
          </section>

          <SheetPanel
            formats={formats}
            formatId={formatId}
            sheet={sheet}
            price={price}
            offers={offers}
            busy={working || searching}
            canOffer={samples.some((s) => s.blank && s.count > 0)}
            onPick={pickSheet}
            onSheet={changeSheet}
            onPrice={(value) => setOwnRate(value / (sheet.w * sheet.h))}
            onFindSheet={() => void findSheet()}
            onSaveFormat={saveFormat}
            onRemoveFormat={(f) => void removeFormat(f)}
          />
        </div>

        <div className="epl-side">
          <section className="admin-card epl-main">
            <div className="admin-card__head">
              <h2 className="admin-card__title">
                Лист {mm(sheet.w)} × {mm(sheet.h)} мм
              </h2>
              <button
                type="button"
                className="admin-btn admin-btn--outline admin-btn--sm"
                disabled={!known.length}
                onClick={exportSvg}
              >
                <Download size={13} /> Скачать SVG
              </button>
            </div>
            <div className="admin-card__pad epl-stack">
              <div className="epl-actions">
                <button
                  type="button"
                  className="admin-btn admin-btn--primary"
                  disabled={searching || !blanks.size}
                  onClick={() => void arrange(samples, sheet, THOROUGH)}
                >
                  <Sparkles size={15} /> {searching ? "Подбираю раскладку…" : "Разместить автоматически"}
                </button>
                <button
                  type="button"
                  className="admin-btn admin-btn--outline"
                  disabled={!selected}
                  onClick={() => rotate(-1)}
                >
                  <RotateCcw size={15} /> Влево 90°
                </button>
                <button
                  type="button"
                  className="admin-btn admin-btn--outline"
                  disabled={!selected}
                  onClick={() => rotate(1)}
                >
                  <RotateCw size={15} /> Вправо 90°
                </button>
                <button
                  type="button"
                  className="admin-btn admin-btn--danger"
                  disabled={!selected}
                  onClick={removePiece}
                >
                  <Trash2 size={15} /> Убрать
                </button>
              </div>

              {!searching && missing.length > 0 && (
                <p className="epl-status epl-status--warn">
                  Не поместилось:{" "}
                  {missing.map((s) => `${s.draft.name} — ${s.count - placedOf(s.id)} шт.`).join(", ")}.
                  Попробуйте разместить автоматически, уменьшить зазоры или подобрать лист из базы.
                </p>
              )}

              <SheetBoard
                sheet={sheet}
                samples={samples}
                pieces={known}
                bad={bad}
                selectedId={selectedId}
                showCreases={showCreases}
                showGrid={showGrid}
                onSelect={(id) => {
                  // Человек взялся за заготовку — программа лист больше не меняет.
                  if (id) stopSearch();
                  setSelectedId(id);
                }}
                onMove={(id, x, y) => update(id, (p) => dragPiece({ ...p, x, y }, blanks, sheet))}
                onDrop={(id) => update(id, (p, all) => settlePiece(p, all, blanks, sheet))}
                onNudge={(dx, dy) =>
                  selected &&
                  update(selected.id, (p) => keepOnSheet({ ...p, x: p.x + dx, y: p.y + dy }, blanks, sheet))
                }
                onRotate={() => rotate(1)}
                onRemove={removePiece}
              />

              <div className="epl-legend">
                <span className="epl-legend--cut">Рез</span>
                <span className="epl-legend--crease">Биговка</span>
                <span className="epl-legend--edge">Отступ от края</span>
                <span className="epl-legend--bad">Наложение или не помещается</span>
                <label>
                  <input type="checkbox" checked={showCreases} onChange={(e) => setShowCreases(e.target.checked)} />
                  Биговка
                </label>
                <label>
                  <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} />
                  Сетка 10 и 50 мм
                </label>
              </div>

              <dl className="epl-stats">
                <div>
                  <dt>На листе</dt>
                  <dd>
                    {known.length} из {sum(samples.map((s) => s.count))}
                  </dd>
                </div>
                <div>
                  <dt>Занято листа</dt>
                  <dd>{Math.round((usedArea / (sheet.w * sheet.h)) * 100)}%</dd>
                </div>
                {perArea !== null && (
                  <>
                    <div>
                      <dt>Цена листа</dt>
                      <dd>{formatMoney(price)}</dd>
                    </div>
                    <div>
                      <dt>Из них обрезки</dt>
                      <dd>{formatMoney(price - perArea * usedArea)}</dd>
                    </div>
                    <div>
                      <dt>Все коробки с работой</dt>
                      <dd>{formatMoney(perArea * usedArea + workSum)}</dd>
                    </div>
                  </>
                )}
                <div>
                  <dt>Выбранная заготовка</dt>
                  <dd>
                    {selected
                      ? `слева ${mm(Math.round(selected.x * 10) / 10)}, сверху ${mm(Math.round(selected.y * 10) / 10)} мм, ${selected.rotation}°`
                      : "нажмите на неё"}
                  </dd>
                </div>
              </dl>
              <p className="epl-note">
                Тяните заготовку мышью: за отступ от края она не выйдет, у края и у соседей встанет точно на
                зазор. С клавиатуры: стрелки двигают на 1 мм, с Shift — на 10, R поворачивает, Delete убирает.
              </p>
            </div>
          </section>
          {known.length > 0 && (
            <FitAdvice
              samples={samples}
              pieces={pieces}
              sheet={sheet}
              dies={dies}
              products={products}
              perArea={perArea}
              waiting={searching}
              busy={working}
              onAdd={(advice) => void addAdvice(advice)}
            />
          )}
        </div>
      </div>
    </div>
  );
}
