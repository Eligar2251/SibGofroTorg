// =========================================================
// FILE: src/components/admin/CartonCalc/CartonCalcClient.tsx
// Калькулятор гофрокартона и себестоимости коробок (админка →
// «Инструменты» → «Калькулятор картона»).
//
// Четыре вкладки, как в исходном калькуляторе, но в едином стиле админки:
//   1. «Расчёт»   — цена материала, раскладка листа, себестоимость;
//   2. «Подбор»   — какой размер листа выгоднее под заданную цену;
//   3. «База»     — листы (название, марка, габарит, цена) и штанцформы;
//   4. «Данные»   — импорт/экспорт JSON, синхронизация с сервером.
//
// Ключевое отличие от исходного калькулятора: на листе может лежать
// СРАЗУ несколько разных штанцформ. Программа сама выбирает поворот
// каждой заготовки и раскладывает их так, чтобы коробок получилось
// больше, а отхода осталось меньше.
//
// Расчёты живут в src/lib/carton-calc (чистый TypeScript, без React
// и без базы) — их можно вызывать и с сервера, и покрыть тестами.
// =========================================================

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Boxes,
  Database,
  Download,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  RotateCw,
  Ruler,
  Save,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import {
  batchBreakdown,
  blankDatabase,
  boxPrice,
  createDieId,
  createFormatId,
  findSheetFits,
  formatAreaM2,
  formatInt,
  formatMoney,
  formatNum,
  formatPricePerM2,
  formatSheetPrice,
  gridLayout,
  isCompleteDie,
  isCompleteFormat,
  maxOnSheet,
  mixBatchBreakdown,
  mixBoxPrice,
  mixCoverage,
  mixDieMaterial,
  nestExactCounts,
  optimizeMix,
  parseDatabaseForSave,
  parseDatabaseWithReport,
  parseNumber,
  serializeDatabase,
  sheetAreaM2,
  sheetPricePerM2,
  summarizePlacements,
  type CartonCalcDatabase,
  type CartonCalcImportReport,
  type CartonDie,
  type LayoutMode,
  type LegacyCalcState,
  type NestResult,
  type Placement,
  type SheetFormat,
} from "@/lib/carton-calc";
import { calcSaveMessage } from "@/lib/carton-calc/save-message";
import { adminErrorText, adminFetch } from "@/lib/admin-fetch";
import {
  layoutForCount,
  resizeBlanks,
  touchesSheet,
  usableBlanks,
  withUnplaced,
  type BlankOrientation,
} from "@/lib/sheet-manual-layout";
import { SheetCountInput } from "@/components/admin/SheetCountInput";
import { SheetLayoutCanvas } from "@/components/admin/SheetLayoutCanvas";
import "./CartonCalc.css";

// ── Локальное хранилище ───────────────────────────────────

const LS_KEY = "carton-calc:database:v1";
const LS_CALC_KEY = "carton-calc:state:v1";

type CalcState = {
  formatId: string;
  customW: number;
  customL: number;
  /** Цена своего листа за штуку, ₽. */
  customPrice: number;
  gap: number;
  edge: number;
  mode: LayoutMode;
  allowRotation: boolean;
  qty: number;
  work: number;
  /** Выбранные штанцформы и их настройки поворота. */
  rows: Array<{
    dieId: string;
    demand: number;
    allowRotate: boolean;
    forceRotate: boolean;
    /** Сколько коробок на листе поставил человек; пусто — считает программа. */
    onSheet?: number | null;
  }>;
};

const DEFAULT_CALC: CalcState = {
  formatId: "",
  customW: 1200,
  customL: 1200,
  customPrice: 0,
  gap: 0,
  edge: 0,
  mode: "smart",
  allowRotation: true,
  qty: 1000,
  work: 0,
  rows: [],
};

/**
 * Черновики строк, которых на сервере ещё нет.
 *
 * Строку, которую человек начал заводить, но не заполнил (габарит
 * листа или размеры заготовки), в таблицы писать нельзя — там
 * NOT NULL CHECK. Она остаётся у него в интерфейсе, но после
 * перезагрузки страницы её брать больше неоткуда: на сервере её нет.
 * Поэтому берём такие строки из локальной копии — это черновик, а не
 * данные. Заполненные строки из локальной копии не возвращаем: они
 * хранятся на сервере, и так удалённые строки не «оживают».
 */
function mergeLocalDrafts(
  server: CartonCalcDatabase,
  local: CartonCalcDatabase | null,
): CartonCalcDatabase {
  if (!local) return server;
  const known = new Set<string>([
    ...server.dies.map((d) => d.id),
    ...server.formats.map((f) => f.id),
  ]);
  const draftDies = local.dies.filter((d) => !known.has(d.id) && !isCompleteDie(d));
  const draftFormats = local.formats.filter(
    (f) => !known.has(f.id) && !isCompleteFormat(f),
  );
  if (!draftDies.length && !draftFormats.length) return server;
  return {
    version: server.version,
    dies: [...server.dies, ...draftDies],
    formats: [...server.formats, ...draftFormats],
  };
}

function readLocalDatabase(): CartonCalcDatabase | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LS_KEY);
    if (!raw) return null;
    // allowEmpty: пустая база — это решение человека, а не отсутствие
    // данных. Иначе удалённые листы снова «оживали» бы из локальной
    // копии при следующем открытии.
    // keepIncomplete: строка, которую человек не дозаполнил, не должна
    // исчезать — пусть лучше останется с пустыми размерами.
    return parseDatabaseForSave(raw);
  } catch {
    return null;
  }
}

function writeLocalDatabase(db: CartonCalcDatabase): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LS_KEY, serializeDatabase(db));
  } catch {
    /* приватный режим — работаем без локальной копии */
  }
}

/**
 * Что именно загрузилось из файла — человеческим языком.
 *
 * Раньше импорт показывал только «Загружено: N листов» и молчал про
 * формат файла. Из-за этого старый файл выглядел как успешный импорт
 * пустой базы: человек видел «готово» и не понимал, что данные не
 * перенеслись.
 */
function importReportText(report: CartonCalcImportReport): string {
  const parts: string[] = [];
  parts.push(
    report.format === "legacy-v2"
      ? "Файл старой программы калькулятора"
      : "Файл базы калькулятора",
  );
  parts.push(`листов: ${report.formats}, штанцформ: ${report.dies}`);
  const lines = [parts.join(" — ")];
  for (const note of report.notes) lines.push(note);
  for (const ignored of report.ignored) lines.push(`Не перенесено: ${ignored}`);
  if (report.calcState) {
    lines.push("Расчёт из старого файла восстановлен.");
  }
  return lines.join(". ");
}

/** Положение заготовки по настройкам строки. */
function rowOrientation(row: {
  allowRotate: boolean;
  forceRotate: boolean;
}): BlankOrientation {
  if (row.forceRotate) return "rotated";
  return row.allowRotate ? "auto" : "straight";
}

/** Одна заготовка формы в заданном положении. */
function dieBlank(row: { die: CartonDie; forceRotate: boolean }): Placement {
  const { die, forceRotate: rot } = row;
  return {
    x: 0,
    y: 0,
    w: rot ? die.b : die.a,
    h: rot ? die.a : die.b,
    rot,
    dieId: die.id,
    dieName: die.name,
  };
}

/** Положение заготовки → настройки строки (так они хранятся). */
function orientationPatch(orientation: BlankOrientation) {
  return {
    allowRotate: orientation !== "straight",
    forceRotate: orientation === "rotated",
  };
}

/** Состояние расчёта из старого файла → состояние текущего калькулятора. */
function legacyCalcToState(state: LegacyCalcState): Partial<CalcState> {
  return {
    formatId: state.formatId,
    customW: state.customW > 0 ? state.customW : DEFAULT_CALC.customW,
    customL: state.customL > 0 ? state.customL : DEFAULT_CALC.customL,
    customPrice: state.customPrice,
    gap: state.gap,
    edge: state.edge,
    mode: state.mode,
    allowRotation: state.allowRotation,
    qty: state.qty > 0 ? state.qty : DEFAULT_CALC.qty,
    work: state.work,
    rows: state.rows,
  };
}

function readLocalCalc(): CalcState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LS_CALC_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CalcState>;
    return { ...DEFAULT_CALC, ...parsed };
  } catch {
    return null;
  }
}

function writeLocalCalc(state: CalcState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LS_CALC_KEY, JSON.stringify(state));
  } catch {
    /* нет места — не критично */
  }
}

// ── Палитра штанцформ на схеме ────────────────────────────

const DIE_COLORS = [
  "#c8860a",
  "#1e4a2d",
  "#b83a1e",
  "#1b2b4b",
  "#7c3aed",
  "#0e7490",
  "#a16207",
  "#9d174d",
];

function dieColor(index: number): string {
  return DIE_COLORS[index % DIE_COLORS.length];
}

// ── Компонент ─────────────────────────────────────────────

type Tab = "calc" | "fit" | "base" | "data";

export function CartonCalcClient() {
  const [tab, setTab] = useState<Tab>("calc");
  // С нуля: человек сам заводит листы и штанцформы. Стартовый набор
  // не подставляем — иначе после сохранения он появлялся бы снова.
  const [db, setDb] = useState<CartonCalcDatabase>(() => blankDatabase());
  const [calc, setCalc] = useState<CalcState>(DEFAULT_CALC);
  const [hydrated, setHydrated] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [storage, setStorage] = useState<"tables" | "settings" | null>(null);
  const [notice, setNotice] = useState<{
    kind: "ok" | "err" | "warn";
    text: string;
  } | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);

  // ── Загрузка: сначала локальная копия (мгновенно), потом сервер ──
  useEffect(() => {
    const localDb = readLocalDatabase();
    if (localDb) setDb(localDb);
    const localCalc = readLocalCalc();
    if (localCalc) setCalc(localCalc);
    setHydrated(true);

    let cancelled = false;
    (async () => {
      try {
        const res = await adminFetch("/api/admin/carton-calc");
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(adminErrorText(body, "Не удалось загрузить базу"));
        if (cancelled) return;
        const server = parseDatabaseForSave(body?.database);
        const merged = mergeLocalDrafts(server, localDb);
        setDb(merged);
        writeLocalDatabase(merged);
        if (body?.storage === "tables" || body?.storage === "settings") {
          setStorage(body.storage);
        }
        if (body?.notice && !cancelled) {
          setNotice({ kind: "warn", text: String(body.notice) });
        }
      } catch (error) {
        if (cancelled) return;
        // Сервер недоступен — работаем на локальной копии.
        setNotice({
          kind: "err",
          text:
            error instanceof Error
              ? `${error.message}. Работаем на локальной копии базы.`
              : "Не удалось загрузить базу с сервера",
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Сохраняем локальные копии при каждом изменении.
  useEffect(() => {
    if (!hydrated) return;
    writeLocalDatabase(db);
  }, [db, hydrated]);
  useEffect(() => {
    if (!hydrated) return;
    writeLocalCalc(calc);
  }, [calc, hydrated]);

  // Лист, которого больше нет в базе, из расчёта убираем: иначе в
  // выпадающем списке остаётся несуществующий пункт, а расчёт
  // считается по старому листу.
  useEffect(() => {
    if (!calc.formatId) return;
    if (db.formats.some((f) => f.id === calc.formatId)) return;
    setCalc((prev) => ({ ...prev, formatId: "" }));
  }, [db.formats, calc.formatId]);

  const saveToServer = useCallback(async () => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await adminFetch("/api/admin/carton-calc", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ database: db }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(adminErrorText(body, "Не удалось сохранить базу"));
      // Разбор «для сохранения»: строка, которую человек ещё не
      // заполнил, не должна исчезнуть из интерфейса после сохранения.
      const saved = parseDatabaseForSave(body?.database);
      setDb(saved);
      writeLocalDatabase(saved);

      // Где в итоге легла база: в таблицах (миграция применена) или в
      // настройках (миграция не применена). Человек должен видеть это
      // сразу, а не гадать, куда всё записалось.
      const savedTo: "tables" | "settings" | null =
        body?.storage === "tables"
          ? "tables"
          : body?.storage === "settings"
            ? "settings"
            : null;
      if (savedTo) setStorage(savedTo);

      // Что сказать человеку. Причина отказа от базы приходит
      // отдельным полем: раньше на любой отказ показывалось одно
      // «таблицы недоступны» — и человек искал миграцию, хотя дело
      // было в его же данных.
      const skipped = Array.isArray(body?.skipped)
        ? (body.skipped as Array<{
            kind?: string;
            name?: string;
            reason?: string;
          }>)
        : [];
      const message = calcSaveMessage({
        storage: savedTo,
        reason: body?.storageReason ?? null,
        error: body?.storageError ?? null,
        notice: body?.notice ?? null,
        skipped,
        duplicatesReleased: Number(body?.duplicatesReleased ?? 0),
      });
      setNotice({ kind: message.kind, text: message.text });
    } catch (error) {
      setNotice({
        kind: "err",
        text:
          error instanceof Error
            ? error.message
            : "Не удалось сохранить базу на сервере",
      });
    } finally {
      setSaving(false);
    }
  }, [db]);

  const updateCalc = useCallback((patch: Partial<CalcState>) => {
    setCalc((prev) => ({ ...prev, ...patch }));
  }, []);

  // ── Выборки ──────────────────────────────────────────────
  const format = useMemo<SheetFormat | null>(
    () => db.formats.find((f) => f.id === calc.formatId) ?? null,
    [db.formats, calc.formatId],
  );

  const sheetW = format ? format.w : calc.customW;
  const sheetL = format ? format.l : calc.customL;

  const dieById = useMemo(() => {
    const map = new Map<string, CartonDie>();
    for (const die of db.dies) map.set(die.id, die);
    return map;
  }, [db.dies]);

  /** Строки расчёта: какие штанцформы участвуют и с какими настройками. */
  const rows = useMemo(
    () =>
      calc.rows
        .map((row) => {
          const die = dieById.get(row.dieId);
          if (!die) return null;
          return { ...row, die };
        })
        .filter((row): row is NonNullable<typeof row> => Boolean(row)),
    [calc.rows, dieById],
  );

  // Цена листа: у листа из базы своя, у своего размера — вводится.
  const sheetCost = useMemo(
    () => (format ? formatSheetPrice(format) : calc.customPrice),
    [format, calc.customPrice],
  );
  // Площадь листа — из габарита.
  const sheetArea = useMemo(
    () => (format ? formatAreaM2(format) : sheetAreaM2(sheetW, sheetL)),
    [format, sheetW, sheetL],
  );
  // Цена за м² — считается из цены листа и его площади.
  const perM2 = useMemo(
    () => sheetPricePerM2(sheetCost, sheetArea),
    [sheetCost, sheetArea],
  );

  /** Раскладка одной штанцформы сеткой при данных зазоре и отступе. */
  const packSingle = useCallback(
    (space: { gap: number; edge: number }): Placement[] => {
      if (rows.length !== 1) return [];
      const { die, ...row } = rows[0];
      const orientation = rowOrientation(row);
      const rotated = orientation === "rotated";
      const { rects } = gridLayout({
        sheetW,
        sheetL,
        a: rotated ? die.b : die.a,
        b: rotated ? die.a : die.b,
        ...space,
        // Положение задано — перебирать повороты нечего, нужна ровная сетка.
        mode:
          orientation === "auto" && calc.allowRotation ? calc.mode : "none",
      });
      return rects.map((rect) => ({
        ...rect,
        rot: rotated || rect.rot,
        dieId: die.id,
        dieName: die.name,
      }));
    },
    [rows, sheetW, sheetL, calc.mode, calc.allowRotation],
  );

  /** Микс: несколько штанцформ на одном листе. */
  const autoMix = useMemo(() => {
    if (rows.length < 2) return null;
    const forms = rows.map((row) => ({
      id: row.die.id,
      name: row.die.name,
      a: row.die.a,
      b: row.die.b,
      demand: Math.max(1, row.demand),
      allowRotate: row.allowRotate,
      forceRotate: row.forceRotate,
    }));
    const caps: Record<string, number> = {};
    for (const form of forms) {
      caps[form.id] = maxOnSheet({
        sheetW,
        sheetL,
        gap: calc.gap,
        edge: calc.edge,
        die: { id: form.id, name: form.name, a: form.a, b: form.b },
        allowRotation: calc.allowRotation,
      });
    }
    return optimizeMix({
      sheetW,
      sheetL,
      gap: calc.gap,
      edge: calc.edge,
      // Форма больше листа не должна обнулять расчёт остальных.
      forms: forms.filter((form) => caps[form.id] > 0),
      caps,
      allowRotation: calc.allowRotation,
    });
  }, [rows, sheetW, sheetL, calc.gap, calc.edge, calc.allowRotation]);

  /** Поставил ли человек число коробок хотя бы у одной формы. */
  const hasOwnCounts = rows.some((row) => row.onSheet);

  /**
   * Раскладка до правки руками: предложение программы или ровно столько
   * коробок, сколько задал человек. Формы, которые на лист не легли,
   * тоже показываем — рядом с листом.
   */
  const base = useMemo<{ blanks: Placement[]; relaxed: boolean }>(() => {
    const sheet = { w: sheetW, h: sheetL, gap: calc.gap, edge: calc.edge };
    const auto = autoMix ? autoMix.placements : packSingle(sheet);

    let placed = { blanks: auto, relaxed: false };
    if (rows.length === 1 && rows[0].onSheet) {
      placed = layoutForCount({
        count: rows[0].onSheet,
        sheet,
        blank: dieBlank(rows[0]),
        canTurn: calc.allowRotation && rowOrientation(rows[0]) === "auto",
        pack: packSingle,
      });
    } else if (hasOwnCounts) {
      placed = nestExactCounts({
        sheetW,
        sheetL,
        gap: calc.gap,
        edge: calc.edge,
        allowRotation: calc.allowRotation,
        dies: rows.map((row) => ({
          id: row.die.id,
          name: row.die.name,
          a: row.die.a,
          b: row.die.b,
          qty:
            row.onSheet ?? auto.filter((p) => p.dieId === row.die.id).length,
          allowRotate: row.allowRotate,
          forceRotate: row.forceRotate,
        })),
      });
    }

    const missing = rows
      .filter(({ die }) => !placed.blanks.some((p) => p.dieId === die.id))
      .map(dieBlank);
    return missing.length
      ? { ...placed, blanks: withUnplaced(placed.blanks, missing, sheet) }
      : placed;
  }, [
    autoMix,
    packSingle,
    rows,
    hasOwnCounts,
    sheetW,
    sheetL,
    calc.gap,
    calc.edge,
    calc.allowRotation,
  ]);

  /**
   * Правка руками живёт, пока те же лист, зазоры, формы и их положение.
   * Число коробок и тираж её не сбрасывают.
   */
  const layoutKey = JSON.stringify([
    sheetW,
    sheetL,
    calc.gap,
    calc.edge,
    calc.mode,
    calc.allowRotation,
    rows.map((row) => [
      row.die.id,
      row.die.a,
      row.die.b,
      rowOrientation(row),
    ]),
  ]);
  const [manualLayout, setManualLayout] = useState<{
    key: string;
    placements: Placement[];
  } | null>(null);
  const isManualLayout = manualLayout?.key === layoutKey;
  const placements =
    manualLayout && isManualLayout ? manualLayout.placements : base.blanks;

  /**
   * Итог по схеме. Число, которое задал человек, не меняется, как бы
   * заготовки ни лежали; без него считаем то, что лежит на листе.
   */
  const layout = useMemo<NestResult | null>(() => {
    if (!rows.length) return null;
    const usable = usableBlanks(placements, sheetW, sheetL);
    const own = new Set(
      rows.filter((row) => row.onSheet).map((row) => row.die.id),
    );
    return summarizePlacements(
      placements.filter(
        (p, index) =>
          own.has(p.dieId) ||
          (isManualLayout ? touchesSheet(p, sheetW, sheetL) : usable[index]),
      ),
      sheetW,
      sheetL,
    );
  }, [placements, rows, isManualLayout, sheetW, sheetL]);

  /** Микс: состав листа берём со схемы. */
  const mix = useMemo(() => {
    if (rows.length < 2 || !layout) return null;
    const demand: Record<string, number> = {};
    for (const row of rows) {
      demand[row.die.id] = Math.max(1, Math.floor(row.demand));
    }
    return {
      perSheet: layout.counts,
      demand,
      ...mixCoverage(demand, layout.counts),
    };
  }, [rows, layout]);

  /** Коробок с листа по итоговой раскладке. */
  const perSheet = layout?.total ?? 0;

  /** Деньги по одиночной форме. */
  const singleMoney = useMemo(() => {
    if (!rows.length || rows.length > 1 || !perSheet) return null;
    const price = boxPrice(sheetCost, perSheet, calc.work);
    const batch = batchBreakdown({
      qty: calc.qty,
      perSheet,
      sheetCost,
      work: calc.work,
    });
    return { price, batch };
  }, [rows.length, perSheet, sheetCost, calc.work, calc.qty]);

  /** Деньги по миксу. */
  const mixMoney = useMemo(() => {
    if (!mix) return null;
    const workPerDie: Record<string, number> = {};
    for (const row of rows) workPerDie[row.die.id] = calc.work;
    const batch = mixBatchBreakdown({
      sheets: mix.sheets,
      perSheet: mix.perSheet,
      demand: mix.demand,
      sheetCost,
      workPerDie,
    });
    return batch;
  }, [mix, rows, sheetCost, calc.work]);

  // ── Подбор листа ─────────────────────────────────────────
  const [fitMin, setFitMin] = useState(400);
  const [fitMax, setFitMax] = useState(1400);
  const [fitResult, setFitResult] = useState<
    ReturnType<typeof findSheetFits> | null
  >(null);
  const [fitting, setFitting] = useState(false);

  const runFit = useCallback(() => {
    if (!rows.length || !(perM2 > 0)) return;
    setFitting(true);
    // Дайём браузеру отрисовать «идёт расчёт» перед тяжёлым перебором.
    window.setTimeout(() => {
      try {
        const options = findSheetFits({
          pricePerM2: perM2,
          dies: rows.map((row) => row.die),
          gap: calc.gap,
          edge: calc.edge,
          allowRotation: calc.allowRotation,
          minSide: Math.max(50, fitMin),
          maxSide: Math.max(fitMin + 50, fitMax),
          step: 100,
          limit: 12,
        });
        setFitResult(options);
      } finally {
        setFitting(false);
      }
    }, 30);
  }, [perM2, rows, calc.gap, calc.edge, calc.allowRotation, fitMin, fitMax]);

  // ── Импорт/экспорт JSON ─────────────────────────────────
  const exportJson = useCallback(() => {
    const blob = new Blob([serializeDatabase(db)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `kartonnye-formy-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [db]);

  const importJson = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        // Текущая база идёт «запасом»: в файле старой программы
        // штанцформ нет, и подставлять дефолтные — значит затереть те,
        // что человек завёл сам.
        const { database, report } = parseDatabaseWithReport(text, {
          fallback: db,
        });

        // Файл не наш: базу не трогаем. Раньше на этом месте человек
        // получал «успешный» импорт дефолтов — и тихо терял свою базу.
        if (report.format === "unknown") {
          setNotice({
            kind: "err",
            text: "Файл не похож на базу калькулятора: в нём нет ни листов, ни штанцформ. Текущая база не тронута.",
          });
          return;
        }
        if (!report.formats && !report.dies) {
          setNotice({
            kind: "err",
            text: "В файле не нашлось ни листов, ни штанцформ. Текущая база не тронута.",
          });
          return;
        }

        setDb(database);
        writeLocalDatabase(database);

        // Расчёт из старого файла восстанавливаем, если он там был.
        if (report.calcState) {
          setCalc((prev) => ({ ...prev, ...legacyCalcToState(report.calcState!) }));
        }

        setNotice({ kind: "ok", text: importReportText(report) });
      } catch {
        setNotice({ kind: "err", text: "Не удалось прочитать файл" });
      }
    },
    [db],
  );

  // ── Мутации базы ─────────────────────────────────────────
  const addDie = useCallback(() => {
    setDb((prev) => ({
      ...prev,
      dies: [
        ...prev.dies,
        { id: createDieId(), name: "Новая штанцформа", a: 0, b: 0, note: "" },
      ],
    }));
  }, []);

  const updateDie = useCallback((id: string, patch: Partial<CartonDie>) => {
    setDb((prev) => ({
      ...prev,
      dies: prev.dies.map((d) => (d.id === id ? { ...d, ...patch } : d)),
    }));
  }, []);

  const removeDie = useCallback((id: string) => {
    setDb((prev) => ({
      ...prev,
      dies: prev.dies.filter((d) => d.id !== id),
    }));
  }, []);

  const addFormat = useCallback(() => {
    setDb((prev) => ({
      ...prev,
      formats: [
        ...prev.formats,
        {
          id: createFormatId(),
          name: "Новый лист",
          boardName: "",
          w: 1200,
          l: 1200,
          price: 0,
        },
      ],
    }));
  }, []);

  const updateFormat = useCallback(
    (id: string, patch: Partial<SheetFormat>) => {
      setDb((prev) => ({
        ...prev,
        formats: prev.formats.map((f) => (f.id === id ? { ...f, ...patch } : f)),
      }));
    },
    [],
  );

  const removeFormat = useCallback((id: string) => {
    setDb((prev) => ({
      ...prev,
      formats: prev.formats.filter((f) => f.id !== id),
    }));
  }, []);

  // Очистить базу целиком: человек завёл листы и штанцформы сам,
  // а стартовые значения (или те, что остались от прежней версии)
  // мешают — от них можно избавиться одним действием.
  const clearBase = useCallback(() => {
    const count = db.dies.length + db.formats.length;
    if (!count) return;
    const ok = window.confirm(
      `Удалить все листы и штанцформы (${count} шт.)? База станет пустой — заведёте своё с нуля.`,
    );
    if (!ok) return;
    setDb((prev) => ({ ...prev, dies: [], formats: [] }));
    setNotice({
      kind: "warn",
      text: "База очищена. Нажмите «Сохранить на сервере», чтобы изменения записались в базу.",
    });
  }, [db.dies.length, db.formats.length]);

  // ── Строки расчёта ───────────────────────────────────────
  const addRow = useCallback(
    (dieId: string) => {
      setCalc((prev) => {
        if (prev.rows.some((row) => row.dieId === dieId)) return prev;
        return {
          ...prev,
          rows: [
            ...prev.rows,
            { dieId, demand: 1000, allowRotate: true, forceRotate: false },
          ],
        };
      });
    },
    [],
  );

  const updateRow = useCallback(
    (dieId: string, patch: Partial<CalcState["rows"][number]>) => {
      setCalc((prev) => ({
        ...prev,
        rows: prev.rows.map((row) =>
          row.dieId === dieId ? { ...row, ...patch } : row,
        ),
      }));
    },
    [],
  );

  /**
   * Сколько коробок этой формы на листе. Остальные формы остаются при
   * своём: меняем одну — другие сами не пересчитываются.
   */
  const changeOnSheet = (dieId: string, count: number | null) => {
    if (count === null) {
      setManualLayout(null);
      updateRow(dieId, { onSheet: null });
      return;
    }
    const row = rows.find((r) => r.die.id === dieId);
    if (row && isManualLayout) {
      setManualLayout({
        key: layoutKey,
        placements: resizeBlanks({
          blanks: placements,
          isOwn: (p) => p.dieId === dieId,
          count,
          blank: dieBlank(row),
          canTurn: calc.allowRotation && rowOrientation(row) === "auto",
          sheet: { w: sheetW, h: sheetL, gap: calc.gap, edge: calc.edge },
        }),
      });
    }
    setCalc((prev) => ({
      ...prev,
      rows: prev.rows.map((r) =>
        r.dieId === dieId
          ? { ...r, onSheet: count }
          : { ...r, onSheet: r.onSheet || layout?.counts[r.dieId] || null },
      ),
    }));
  };

  /** Снова раскладка программы: без правки руками и заданных чисел. */
  const resetLayout = () => {
    setManualLayout(null);
    setCalc((prev) => ({
      ...prev,
      rows: prev.rows.map((r) => ({ ...r, onSheet: null })),
    }));
  };

  /** Повернуть все заготовки формы: от того, как они лежат сейчас. */
  const rotateDie = (dieId: string) => {
    const own = placements.filter((p) => p.dieId === dieId);
    const rotated = own.filter((p) => p.rot).length * 2 > own.length;
    updateRow(dieId, orientationPatch(rotated ? "straight" : "rotated"));
  };

  const removeRow = useCallback((dieId: string) => {
    setCalc((prev) => ({
      ...prev,
      rows: prev.rows.filter((row) => row.dieId !== dieId),
    }));
  }, []);

  // ── Рендер ───────────────────────────────────────────────
  return (
    <div className="cc">
      <div className="admin-page-head">
        <div>
          <h1 className="admin-h1">Калькулятор гофрокартона</h1>
          <p className="cc-sub">
            Цена материала, раскладка заготовок по листу и себестоимость коробок.
            На одном листе может лежать несколько разных штанцформ — программа
            сама подберёт поворот и место под каждую.
          </p>
        </div>
        <div className="admin-page-head__actions">
          <button
            type="button"
            className="admin-btn admin-btn--primary"
            onClick={saveToServer}
            disabled={saving}
          >
            {saving ? (
              <Loader2 size={15} className="cc-spin" aria-hidden="true" />
            ) : (
              <Save size={15} aria-hidden="true" />
            )}
            Сохранить базу
          </button>
        </div>
      </div>

      {notice ? (
        <div
          className={`cc-notice cc-notice--${notice.kind}`}
          role="status"
        >
          {notice.text}
          <button
            type="button"
            className="cc-notice__close"
            onClick={() => setNotice(null)}
            aria-label="Закрыть"
          >
            ×
          </button>
        </div>
      ) : null}

      <nav className="cc-tabs" aria-label="Разделы калькулятора">
        {(
          [
            { id: "calc", label: "Расчёт", icon: Boxes },
            { id: "fit", label: "Подбор листа", icon: Ruler },
            { id: "base", label: "База", icon: Package },
            { id: "data", label: "Данные", icon: Database },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            className={`cc-tab ${tab === item.id ? "is-active" : ""}`}
            onClick={() => setTab(item.id)}
            aria-current={tab === item.id ? "page" : undefined}
          >
            <item.icon size={15} aria-hidden="true" />
            {item.label}
          </button>
        ))}
      </nav>

      {tab === "calc" ? (
        <div className="cc-grid">
          {/* ── Ввод ── */}
          <div className="cc-col">
            <section className="admin-card">
              <div className="admin-card__head">
                <h2 className="admin-card__title">Материал и лист</h2>
              </div>
              <div className="admin-card__pad cc-fields">
                <label className="admin-field">
                  <span className="admin-label">Лист</span>
                  <select
                    className="admin-select"
                    value={calc.formatId}
                    onChange={(e) => updateCalc({ formatId: e.target.value })}
                  >
                    <option value="">Свой размер</option>
                    {db.formats.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                        {f.boardName ? ` · ${f.boardName}` : ""}
                        {f.price > 0 ? ` · ${formatNum(f.price, 0)} ₽` : ""}
                      </option>
                    ))}
                  </select>
                </label>

                {!format ? (
                  <>
                    <div className="cc-pair">
                      <label className="admin-field">
                        <span className="admin-label">Ширина, мм</span>
                        <input
                          className="admin-input"
                          type="number"
                          min={1}
                          value={calc.customW}
                          onChange={(e) =>
                            updateCalc({ customW: parseNumber(e.target.value) })
                          }
                        />
                      </label>
                      <label className="admin-field">
                        <span className="admin-label">Длина, мм</span>
                        <input
                          className="admin-input"
                          type="number"
                          min={1}
                          value={calc.customL}
                          onChange={(e) =>
                            updateCalc({ customL: parseNumber(e.target.value) })
                          }
                        />
                      </label>
                    </div>
                    <label className="admin-field">
                      <span className="admin-label">Цена листа, ₽</span>
                      <input
                        className="admin-input"
                        type="number"
                        min={0}
                        step={0.5}
                        value={calc.customPrice}
                        onChange={(e) =>
                          updateCalc({ customPrice: parseNumber(e.target.value) })
                        }
                      />
                    </label>
                  </>
                ) : null}

                {/* Всё, что человек не вводит, — считается само. */}
                <div className="cc-auto">
                  <span className="admin-label">Считается автоматически</span>
                  <div className="cc-stats cc-stats--compact">
                    <Stat
                      label="Площадь листа"
                      value={`${formatNum(sheetArea, 3)} м²`}
                    />
                    <Stat
                      label="Цена за м²"
                      value={perM2 > 0 ? `${formatNum(perM2, 2)} ₽` : "—"}
                    />
                    <Stat
                      label="Коробок с листа"
                      value={perSheet > 0 ? formatInt(perSheet) : "—"}
                    />
                  </div>
                </div>

                <div className="cc-pair">
                  <label className="admin-field">
                    <span className="admin-label">Зазор, мм</span>
                    <input
                      className="admin-input"
                      type="number"
                      min={0}
                      value={calc.gap}
                      onChange={(e) =>
                        updateCalc({ gap: parseNumber(e.target.value) })
                      }
                    />
                  </label>
                  <label className="admin-field">
                    <span className="admin-label">Отступ от края, мм</span>
                    <input
                      className="admin-input"
                      type="number"
                      min={0}
                      value={calc.edge}
                      onChange={(e) =>
                        updateCalc({ edge: parseNumber(e.target.value) })
                      }
                    />
                  </label>
                </div>

                <label className="admin-field">
                  <span className="admin-label">Режим раскладки</span>
                  <select
                    className="admin-select"
                    value={calc.mode}
                    onChange={(e) =>
                      updateCalc({ mode: e.target.value as LayoutMode })
                    }
                  >
                    <option value="none">Ровная сетка, без поворота</option>
                    <option value="rot">Сетка, с поворотом</option>
                    <option value="smart">Плотная раскладка (с поворотом)</option>
                  </select>
                  <span className="admin-hint">
                    Плотная раскладка ищет, как впихнуть больше заготовок:
                    пробует повороты и разные варианты разреза.
                  </span>
                </label>

                <label className="cc-check">
                  <input
                    type="checkbox"
                    checked={calc.allowRotation}
                    onChange={(e) =>
                      updateCalc({ allowRotation: e.target.checked })
                    }
                  />
                  <span>Программа может сама поворачивать заготовки</span>
                </label>
              </div>
            </section>

            <section className="admin-card">
              <div className="admin-card__head">
                <h2 className="admin-card__title">Штанцформы на листе</h2>
                <span className="cc-head-note">
                  {rows.length
                    ? `${rows.length} шт.`
                    : "не выбрано"}
                </span>
              </div>
              <div className="admin-card__pad">
                {rows.length === 0 ? (
                  <p className="admin-muted">
                    Выберите одну или несколько штанцформ из базы — они будут
                    лежать на одном листе.
                  </p>
                ) : (
                  <div className="cc-rows">
                    {rows.map((row) => (
                      <div key={row.die.id} className="cc-row">
                        <div className="cc-row__head">
                          <span
                            className="cc-swatch"
                            style={{
                              background: dieColor(
                                rows.findIndex((r) => r.die.id === row.die.id),
                              ),
                            }}
                            aria-hidden="true"
                          />
                          <span className="cc-row__title">{row.die.name}</span>
                          <span className="cc-row__size">
                            {formatInt(row.die.a)}×{formatInt(row.die.b)} мм
                          </span>
                          <button
                            type="button"
                            className="admin-btn admin-btn--icon cc-row__del"
                            onClick={() => removeRow(row.die.id)}
                            title="Убрать с листа"
                            aria-label={`Убрать ${row.die.name}`}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                        <div className="cc-row__body">
                          <div className="admin-field">
                            <span className="admin-label">На листе, шт.</span>
                            <SheetCountInput
                              label={`${row.die.name}: коробок на листе`}
                              value={layout?.counts[row.die.id] ?? 0}
                              onChange={(count) =>
                                changeOnSheet(row.die.id, count)
                              }
                              inputClass="admin-input"
                              buttonClass="admin-btn"
                            />
                          </div>
                          {/* Одна форма — её тираж задан ниже, в «Тираже». */}
                          {rows.length > 1 ? (
                            <label className="admin-field">
                              <span className="admin-label">Нужно коробок</span>
                              <input
                                className="admin-input"
                                type="number"
                                min={1}
                                value={row.demand}
                                onChange={(e) =>
                                  updateRow(row.die.id, {
                                    demand: Math.max(
                                      1,
                                      parseNumber(e.target.value),
                                    ),
                                  })
                                }
                              />
                            </label>
                          ) : null}
                          <label className="admin-field">
                            <span className="admin-label">Положение</span>
                            <select
                              className="admin-select"
                              value={rowOrientation(row)}
                              onChange={(e) =>
                                updateRow(
                                  row.die.id,
                                  orientationPatch(
                                    e.target.value as BlankOrientation,
                                  ),
                                )
                              }
                            >
                              <option value="auto">Подобрать само</option>
                              <option value="straight">Как есть</option>
                              <option value="rotated">Повёрнута на 90°</option>
                            </select>
                          </label>
                          <button
                            type="button"
                            className="admin-btn"
                            onClick={() => rotateDie(row.die.id)}
                            title="Повернуть все заготовки этой штанцформы на 90°"
                          >
                            <RotateCw size={14} aria-hidden="true" />
                            Повернуть
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="cc-add">
                  <span className="admin-label">Добавить штанцформу</span>
                  <div className="cc-add__list">
                    {db.dies.length === 0 ? (
                      <span className="admin-muted">
                        База штанцформ пуста — добавьте их на вкладке «База».
                      </span>
                    ) : null}
                    {db.dies.map((die) => {
                      const used = rows.some((row) => row.die.id === die.id);
                      return (
                        <button
                          key={die.id}
                          type="button"
                          className={`admin-btn admin-btn--sm ${used ? "is-used" : ""}`}
                          disabled={used}
                          onClick={() => addRow(die.id)}
                        >
                          <Plus size={13} aria-hidden="true" />
                          {die.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>

            <section className="admin-card">
              <div className="admin-card__head">
                <h2 className="admin-card__title">Тираж</h2>
              </div>
              <div className="admin-card__pad cc-fields">
                <div className="cc-pair">
                  {/* Несколько форм — тираж у каждой свой, он в её строке. */}
                  {rows.length > 1 ? null : (
                    <label className="admin-field">
                      <span className="admin-label">Коробок в заказе</span>
                      <input
                        className="admin-input"
                        type="number"
                        min={1}
                        value={calc.qty}
                        onChange={(e) =>
                          updateCalc({ qty: parseNumber(e.target.value) })
                        }
                      />
                    </label>
                  )}
                  <label className="admin-field">
                    <span className="admin-label">Работа за коробку, ₽</span>
                    <input
                      className="admin-input"
                      type="number"
                      min={0}
                      step="0.01"
                      value={calc.work}
                      onChange={(e) =>
                        updateCalc({ work: parseNumber(e.target.value) })
                      }
                    />
                  </label>
                </div>
              </div>
            </section>
          </div>

          {/* ── Результат ── */}
          <div className="cc-col">
            <section className="admin-card">
              <div className="admin-card__head">
                <h2 className="admin-card__title">Лист</h2>
                <span className="cc-head-note">
                  {formatInt(sheetW)}×{formatInt(sheetL)} мм ·{" "}
                  {formatNum(sheetAreaM2(sheetW, sheetL), 3)} м²
                </span>
              </div>
              <div className="admin-card__pad">
                <SheetPreview
                  layout={layout}
                  placements={placements}
                  gap={calc.gap}
                  edge={calc.edge}
                  onChange={(next) =>
                    setManualLayout({ key: layoutKey, placements: next })
                  }
                  onReset={
                    isManualLayout || hasOwnCounts ? resetLayout : undefined
                  }
                  relaxed={base.relaxed && !isManualLayout}
                  sheetW={sheetW}
                  sheetL={sheetL}
                  dies={rows.map((row) => ({
                    id: row.die.id,
                    name: row.die.name,
                  }))}
                />
              </div>
            </section>

            <section className="admin-card">
              <div className="admin-card__head">
                <h2 className="admin-card__title">Итоги</h2>
              </div>
              <div className="admin-card__pad">
                {!layout || !layout.total ? (
                  <p className="admin-muted">
                    {rows.length
                      ? "Программа не уместила ни одной заготовки. Поставьте число коробок сами, поверните заготовку на схеме или возьмите лист больше."
                      : "Выберите штанцформу — покажем раскладку и деньги."}
                  </p>
                ) : (
                  <>
                    <div className="cc-stats">
                      <Stat
                        label="Коробок с листа"
                        value={formatInt(layout.total)}
                      />
                      <Stat
                        label="Использование листа"
                        value={`${formatNum(layout.utilization, 1)} %`}
                      />
                      <Stat
                        label="Отход"
                        value={`${formatNum(layout.wasteAreaM2, 3)} м²`}
                      />
                      <Stat
                        label="Цена листа"
                        value={formatMoney(sheetCost)}
                      />
                      <Stat
                        label="Площадь листа"
                        value={`${formatNum(sheetArea, 3)} м²`}
                      />
                      <Stat
                        label="Цена за м²"
                        value={perM2 > 0 ? `${formatNum(perM2, 2)} ₽` : "—"}
                      />
                    </div>

                    {mix ? (
                      <div className="cc-mix">
                        <h3 className="cc-subhead">Состав листа</h3>
                        <table className="admin-table cc-table">
                          <thead>
                            <tr>
                              <th>Штанцформа</th>
                              <th>На листе</th>
                              <th>Нужно</th>
                              <th>Листов</th>
                              <th>Цена коробки</th>
                            </tr>
                          </thead>
                          <tbody>
                            {rows.map((row, index) => {
                              const per = mix.perSheet[row.die.id] ?? 0;
                              const need = mix.demand[row.die.id] ?? 0;
                              const price =
                                mixMoney?.pricePerBox[row.die.id] ?? 0;
                              return (
                                <tr key={row.die.id}>
                                  <td>
                                    <span
                                      className="cc-swatch"
                                      style={{
                                        background: dieColor(index),
                                      }}
                                      aria-hidden="true"
                                    />
                                    {row.die.name}
                                  </td>
                                  <td>{formatInt(per)}</td>
                                  <td>{formatInt(need)}</td>
                                  <td>
                                    {formatInt(
                                      per > 0 ? Math.ceil(need / per) : 0,
                                    )}
                                  </td>
                                  <td>{formatMoney(price)}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>

                        <div className="cc-stats cc-stats--compact">
                          <Stat
                            label="Листов на заказ"
                            value={formatInt(mixMoney?.sheets ?? 0)}
                          />
                          <Stat
                            label="Коробок всего"
                            value={formatInt(mixMoney?.boxes ?? 0)}
                          />
                          <Stat
                            label="Материал"
                            value={formatMoney(mixMoney?.materialTotal ?? 0)}
                          />
                          <Stat
                            label="Заказ целиком"
                            value={formatMoney(mixMoney?.grandTotal ?? 0)}
                          />
                        </div>

                        <p className="admin-hint cc-note">
                          {mix.coversDemand
                            ? "Состава хватает на весь заказ."
                            : "Какой-то формы нет на листе — поставьте ей число коробок."}
                        </p>
                      </div>
                    ) : singleMoney ? (
                      <div className="cc-mix">
                        <div className="cc-stats cc-stats--compact">
                          <Stat
                            label="Цена коробки"
                            value={formatMoney(singleMoney.price)}
                          />
                          <Stat
                            label="Листов на тираж"
                            value={formatInt(singleMoney.batch.sheets)}
                          />
                          <Stat
                            label="Материал"
                            value={formatMoney(singleMoney.batch.materialTotal)}
                          />
                          <Stat
                            label="Тираж целиком"
                            value={formatMoney(singleMoney.batch.grandTotal)}
                          />
                        </div>
                        <p className="admin-hint cc-note">
                          Материал на коробку: {formatMoney(mixBoxPrice({
                            sheetCost,
                            totalOnSheet: perSheet,
                            work: 0,
                          }))} · работа {formatMoney(calc.work)}.
                        </p>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            </section>
          </div>
        </div>
      ) : null}

      {tab === "fit" ? (
        <div className="cc-grid">
          <div className="cc-col">
            <section className="admin-card">
              <div className="admin-card__head">
                <h2 className="admin-card__title">Условия подбора</h2>
              </div>
              <div className="admin-card__pad cc-fields">
                <p className="admin-muted">
                  Перебираем размеры листа и считаем, какой даст самую дешёвую
                  коробку. Раскладка считается настоящим упаковщиком: с
                  поворотами и несколькими штанцформами сразу.
                </p>
                <div className="cc-pair">
                  <label className="admin-field">
                    <span className="admin-label">Мин. сторона, мм</span>
                    <input
                      className="admin-input"
                      type="number"
                      min={50}
                      value={fitMin}
                      onChange={(e) => setFitMin(parseNumber(e.target.value))}
                    />
                  </label>
                  <label className="admin-field">
                    <span className="admin-label">Макс. сторона, мм</span>
                    <input
                      className="admin-input"
                      type="number"
                      min={100}
                      value={fitMax}
                      onChange={(e) => setFitMax(parseNumber(e.target.value))}
                    />
                  </label>
                </div>
                <button
                  type="button"
                  className="admin-btn admin-btn--primary"
                  onClick={runFit}
                  disabled={fitting || !rows.length || !(perM2 > 0)}
                >
                  {fitting ? (
                    <Loader2 size={15} className="cc-spin" aria-hidden="true" />
                  ) : (
                    <Search size={15} aria-hidden="true" />
                  )}
                  Подобрать лист
                </button>
                {!rows.length ? (
                  <span className="admin-hint">
                    Сначала выберите штанцформу на вкладке «Расчёт».
                  </span>
                ) : null}
              </div>
            </section>
          </div>

          <div className="cc-col">
            <section className="admin-card">
              <div className="admin-card__head">
                <h2 className="admin-card__title">Варианты листа</h2>
                {fitResult ? (
                  <span className="cc-head-note">
                    {fitResult.length} шт. по цене коробки
                  </span>
                ) : null}
              </div>
              <div className="admin-card__pad">
                {!fitResult ? (
                  <p className="admin-muted">
                    Нажмите «Подобрать лист» — покажем размеры, которые дают
                    самую дешёвую коробку.
                  </p>
                ) : fitResult.length === 0 ? (
                  <p className="admin-muted">
                    Подходящих размеров не нашлось. Попробуйте расширить
                    диапазон.
                  </p>
                ) : (
                  <table className="admin-table cc-table">
                    <thead>
                      <tr>
                        <th>Размер, мм</th>
                        <th>Площадь</th>
                        <th>Цена листа</th>
                        <th>Коробок</th>
                        <th>Цена коробки</th>
                        <th>Использование</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fitResult.map((option) => (
                        <tr key={`${option.w}x${option.l}`}>
                          <td>
                            {formatInt(option.w)}×{formatInt(option.l)}
                          </td>
                          <td>{formatNum(option.areaM2, 3)} м²</td>
                          <td>{formatMoney(option.price)}</td>
                          <td>{formatInt(option.perSheet)}</td>
                          <td>
                            <b>{formatMoney(option.pricePerBox)}</b>
                          </td>
                          <td>{formatNum(option.utilization, 1)} %</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </section>
          </div>
        </div>
      ) : null}

      {tab === "base" ? (
        <div className="cc-grid">
          <div
            style={{
              gridColumn: "1 / -1",
              display: "flex",
              justifyContent: "flex-end",
            }}
          >
            <button
              type="button"
              className="admin-btn admin-btn--ghost admin-btn--sm"
              onClick={clearBase}
              disabled={!db.dies.length && !db.formats.length}
              title="Удалить все листы и штанцформы — база станет пустой"
            >
              <Trash2 size={13} aria-hidden="true" />
              Очистить базу
            </button>
          </div>
          <section className="admin-card">
            <div className="admin-card__head">
              <h2 className="admin-card__title">Штанцформы</h2>
              <button
                type="button"
                className="admin-btn admin-btn--sm"
                onClick={addDie}
              >
                <Plus size={13} aria-hidden="true" />
                Добавить
              </button>
            </div>
            <div className="admin-card__pad cc-base">
              {db.dies.length === 0 ? (
                <p className="admin-muted">
                  Штанцформ пока нет. База заводится с нуля — стартовые
                  значения не подставляются. Нажмите «Добавить» и впишите
                  свои размеры заготовок.
                </p>
              ) : (
                <table className="admin-table cc-table">
                  <thead>
                    <tr>
                      <th>Название</th>
                      <th>A, мм</th>
                      <th>B, мм</th>
                      <th>Примечание</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {db.dies.map((d) => (
                      <tr key={d.id}>
                        <td>
                          <input
                            className="admin-input"
                            value={d.name}
                            onChange={(e) =>
                              updateDie(d.id, { name: e.target.value })
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="admin-input cc-input--sm"
                            type="number"
                            min={0}
                            value={d.a}
                            onChange={(e) =>
                              updateDie(d.id, { a: parseNumber(e.target.value) })
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="admin-input cc-input--sm"
                            type="number"
                            min={0}
                            value={d.b}
                            onChange={(e) =>
                              updateDie(d.id, { b: parseNumber(e.target.value) })
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="admin-input"
                            value={d.note ?? ""}
                            onChange={(e) =>
                              updateDie(d.id, { note: e.target.value })
                            }
                          />
                        </td>
                        <td>
                          <button
                            type="button"
                            className="admin-btn admin-btn--icon"
                            onClick={() => removeDie(d.id)}
                            title="Удалить штанцформу"
                            aria-label={`Удалить ${d.name}`}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>

          <section className="admin-card">
            <div className="admin-card__head">
              <h2 className="admin-card__title">Листы</h2>
              <button
                type="button"
                className="admin-btn admin-btn--sm"
                onClick={addFormat}
              >
                <Plus size={13} aria-hidden="true" />
                Добавить
              </button>
            </div>
            <div className="admin-card__pad cc-base">
              {db.formats.length === 0 ? (
                <p className="admin-muted">
                  Листов пока нет. База заводится с нуля — стартовые
                  значения не подставляются. Нажмите «Добавить» и впишите
                  свои листы: название, марка картона, габарит и цена.
                </p>
              ) : (
                <table className="admin-table cc-table">
                  <thead>
                    <tr>
                      <th>Название</th>
                      <th>Марка</th>
                      <th>Ширина, мм</th>
                      <th>Длина, мм</th>
                      <th>Цена листа, ₽</th>
                      <th>Площадь, м²</th>
                      <th>Цена, ₽/м²</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {db.formats.map((f) => (
                      <tr key={f.id}>
                        <td>
                          <input
                            className="admin-input"
                            value={f.name}
                            onChange={(e) =>
                              updateFormat(f.id, { name: e.target.value })
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="admin-input cc-input--sm"
                            value={f.boardName}
                            placeholder="Т22 B"
                            onChange={(e) =>
                              updateFormat(f.id, { boardName: e.target.value })
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="admin-input cc-input--sm"
                            type="number"
                            min={1}
                            value={f.w}
                            onChange={(e) =>
                              updateFormat(f.id, { w: parseNumber(e.target.value) })
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="admin-input cc-input--sm"
                            type="number"
                            min={1}
                            value={f.l}
                            onChange={(e) =>
                              updateFormat(f.id, { l: parseNumber(e.target.value) })
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="admin-input cc-input--sm"
                            type="number"
                            min={0}
                            step="0.01"
                            value={f.price}
                            onChange={(e) =>
                              updateFormat(f.id, { price: parseNumber(e.target.value) })
                            }
                          />
                        </td>
                        {/* Дальше — только считается, руками не вводим. */}
                        <td className="cc-cell--auto">
                          {formatNum(formatAreaM2(f), 3)}
                        </td>
                        <td className="cc-cell--auto">
                          {formatPricePerM2(f) > 0
                            ? formatNum(formatPricePerM2(f), 2)
                            : "—"}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="admin-btn admin-btn--icon"
                            onClick={() => removeFormat(f.id)}
                            title="Удалить формат"
                            aria-label={`Удалить ${f.name}`}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        </div>
      ) : null}

      {tab === "data" ? (
        <div className="cc-grid">
          <section className="admin-card">
            <div className="admin-card__head">
              <h2 className="admin-card__title">Хранилище</h2>
            </div>
            <div className="admin-card__pad cc-fields">
              <p className="admin-muted">
                База лежит в браузере (localStorage) и дублируется на сервере —
                так её видят все, у кого есть доступ к админке. Кнопка
                «Сохранить базу» наверху записывает изменения на сервер.
              </p>
              {storage ? (
                <p className="admin-muted cc-note">
                  {storage === "tables"
                    ? "На сервере база лежит в отдельных таблицах: листы и штанцформы."
                    : "На сервере база пока лежит одной записью в настройках. Выполните миграцию supabase/migration_carton_calc.sql — база переедет в отдельные таблицы."}
                </p>
              ) : null}
              <div className="cc-stats cc-stats--compact">
                <Stat label="Листов" value={formatInt(db.formats.length)} />
                <Stat label="Штанцформ" value={formatInt(db.dies.length)} />
              </div>
              <div className="cc-actions">
                <button
                  type="button"
                  className="admin-btn admin-btn--primary"
                  onClick={saveToServer}
                  disabled={saving}
                >
                  {saving ? (
                    <Loader2 size={15} className="cc-spin" aria-hidden="true" />
                  ) : (
                    <Save size={15} aria-hidden="true" />
                  )}
                  Сохранить на сервере
                </button>
                <button
                  type="button"
                  className="admin-btn"
                  onClick={() => {
                    void adminFetch("/api/admin/carton-calc")
                      .then((res) => res.json())
                      .then((body) => {
                        const server = parseDatabaseForSave(body?.database);
                        setDb(server);
                        writeLocalDatabase(server);
                        setNotice({ kind: "ok", text: "База перезагружена с сервера" });
                      })
                      .catch(() =>
                        setNotice({ kind: "err", text: "Не удалось перезагрузить базу" }),
                      );
                  }}
                  disabled={loading}
                >
                  <RefreshCw size={15} aria-hidden="true" />
                  Перезагрузить
                </button>
              </div>
            </div>
          </section>

          <section className="admin-card">
            <div className="admin-card__head">
              <h2 className="admin-card__title">Импорт и экспорт</h2>
            </div>
            <div className="admin-card__pad cc-fields">
              <p className="admin-muted">
                JSON-файл со всей базой: штанцформы и листы листа. Импорт
                заменяет текущую базу целиком. Понимается и файл старой
                программы калькулятора — после загрузки покажем, что и
                сколько из него перенесено.
              </p>
              <div className="cc-actions">
                <button
                  type="button"
                  className="admin-btn"
                  onClick={exportJson}
                >
                  <Download size={15} aria-hidden="true" />
                  Выгрузить JSON
                </button>
                <button
                  type="button"
                  className="admin-btn"
                  onClick={() => fileInput.current?.click()}
                >
                  <Upload size={15} aria-hidden="true" />
                  Загрузить JSON
                </button>
                <input
                  ref={fileInput}
                  type="file"
                  accept="application/json,.json"
                  className="cc-hidden-input"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void importJson(file);
                    e.target.value = "";
                  }}
                />
              </div>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}

// ── Мелочи ────────────────────────────────────────────────

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="cc-stat">
      <span className="cc-stat__value">{value}</span>
      <span className="cc-stat__label">{label}</span>
    </div>
  );
}

/** Схема листа: заготовки можно повернуть нажатием и подвинуть. */
function SheetPreview({
  layout,
  placements,
  sheetW,
  sheetL,
  gap,
  edge,
  dies,
  relaxed,
  onChange,
  onReset,
}: {
  layout: NestResult | null;
  placements: Placement[];
  sheetW: number;
  sheetL: number;
  gap: number;
  edge: number;
  dies: Array<{ id: string; name: string }>;
  /** Ради заданного числа убрали отступ от края или зазор. */
  relaxed: boolean;
  onChange: (next: Placement[]) => void;
  /** Есть, только когда раскладку или число коробок правили руками. */
  onReset?: () => void;
}) {
  if (!(sheetW > 0) || !(sheetL > 0)) {
    return <p className="admin-muted">Укажите размер листа.</p>;
  }

  const messy = usableBlanks(placements, sheetW, sheetL).filter(
    (ok) => !ok,
  ).length;

  return (
    <div className="cc-preview">
      <div className="cc-preview__frame">
        <SheetLayoutCanvas
          sheetW={sheetW}
          sheetH={sheetL}
          gap={gap}
          edge={edge}
          blanks={placements}
          onChange={onChange}
          colorOf={(p) =>
            dieColor(Math.max(0, dies.findIndex((die) => die.id === p.dieId)))
          }
          maxHeight={460}
        />
      </div>
      {placements.length ? (
        <p className="admin-hint cc-note">
          Нажмите на заготовку — она повернётся на 90°. Потяните — подвинется.
          Число коробок на листе ставьте любое.
          {relaxed && !messy
            ? " Чтобы столько поместилось, заготовки сдвинуты плотнее, чем заданы отступ и зазор."
            : null}
        </p>
      ) : null}
      {messy > 0 ? (
        <p className="cc-preview__warn">
          Красным — {formatInt(messy)} шт.: выходят за край листа или лежат
          поверх других.
          {layout?.total
            ? ` В расчёте ${formatInt(layout.total)} шт. на листе — проверьте, что столько получится.`
            : null}
        </p>
      ) : null}
      {onReset ? (
        <button
          type="button"
          className="admin-btn admin-btn--sm"
          style={{ alignSelf: "flex-start" }}
          onClick={onReset}
        >
          <RefreshCw size={13} aria-hidden="true" />
          Вернуть раскладку программы
        </button>
      ) : null}
      <div className="cc-legend">
        {dies.map((die, index) => (
          <span key={die.id} className="cc-legend__item">
            <span
              className="cc-swatch"
              style={{ background: dieColor(index) }}
              aria-hidden="true"
            />
            {die.name}
          </span>
        ))}
        {layout?.total ? (
          <span className="cc-legend__item cc-legend__item--muted">
            Всего {formatInt(layout.total)} шт. · отход{" "}
            {formatNum(layout.wasteAreaM2, 3)} м²
          </span>
        ) : null}
      </div>
    </div>
  );
}
