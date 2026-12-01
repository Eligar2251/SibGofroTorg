// =========================================================
// FILE: src/components/admin/CartonCalc/CartonCalcClient.tsx
// Калькулятор гофрокартона и себестоимости коробок (админка →
// «Инструменты» → «Калькулятор картона»).
//
// Четыре вкладки, как в исходном калькуляторе, но в едином стиле админки:
//   1. «Расчёт»   — цена материала, раскладка листа, себестоимость;
//   2. «Подбор»   — какой размер листа выгоднее под заданную цену;
//   3. «База»     — марки картона, штанцформы, форматы листа;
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
  Ruler,
  Save,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import {
  batchBreakdown,
  boxPrice,
  boardSheetPrice,
  createBoardId,
  createDieId,
  createFormatId,
  emptyDatabase,
  findSheetFits,
  formatInt,
  formatMoney,
  formatPurchasePrice,
  formatSheetPrice,
  sheetMarginPercent,
  formatNum,
  gridLayout,
  maxOnSheet,
  mixBatchBreakdown,
  mixBoxPrice,
  mixDieMaterial,
  nestDies,
  optimizeMix,
  parseDatabase,
  parseNumber,
  pricePerM2,
  serializeDatabase,
  sheetAreaM2,
  type CartonBoard,
  type CartonCalcDatabase,
  type CartonDie,
  type LayoutMode,
  type NestResult,
  type Placement,
  type SheetFormat,
} from "@/lib/carton-calc";
import { adminErrorText, adminFetch } from "@/lib/admin-fetch";
import "./CartonCalc.css";

// ── Локальное хранилище ───────────────────────────────────

const LS_KEY = "carton-calc:database:v1";
const LS_CALC_KEY = "carton-calc:state:v1";

type CalcState = {
  boardId: string;
  formatId: string;
  customW: number;
  customL: number;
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
  }>;
};

const DEFAULT_CALC: CalcState = {
  boardId: "",
  formatId: "",
  customW: 1200,
  customL: 1200,
  gap: 0,
  edge: 0,
  mode: "smart",
  allowRotation: true,
  qty: 1000,
  work: 0,
  rows: [],
};

function readLocalDatabase(): CartonCalcDatabase | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LS_KEY);
    if (!raw) return null;
    return parseDatabase(raw);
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
  const [db, setDb] = useState<CartonCalcDatabase>(() => emptyDatabase());
  const [calc, setCalc] = useState<CalcState>(DEFAULT_CALC);
  const [hydrated, setHydrated] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [storage, setStorage] = useState<"tables" | "settings" | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null,
  );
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
        const server = parseDatabase(body?.database);
        setDb(server);
        writeLocalDatabase(server);
        if (body?.storage === "tables" || body?.storage === "settings") {
          setStorage(body.storage);
        }
        if (body?.notice && !cancelled) {
          setNotice({ kind: "err", text: String(body.notice) });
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
      const saved = parseDatabase(body?.database);
      setDb(saved);
      writeLocalDatabase(saved);
      setNotice({ kind: "ok", text: "База сохранена на сервере" });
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
  const board = useMemo<CartonBoard | null>(
    () => db.boards.find((b) => b.id === calc.boardId) ?? db.boards[0] ?? null,
    [db.boards, calc.boardId],
  );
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

  const perM2 = board ? pricePerM2(board) : 0;
  // Цена листа: своя у формата, иначе из марки картона.
  const sheetCost = board
    ? format
      ? formatSheetPrice(board, format)
      : boardSheetPrice(board, sheetW, sheetL)
    : 0;
  // Закупочная цена листа — по ней считается себестоимость и наценка.
  const sheetPurchaseCost = board
    ? format
      ? formatPurchasePrice(board, format)
      : boardSheetPrice(
          { pricePerM2: board.purchasePerM2 || board.pricePerM2 },
          sheetW,
          sheetL,
        )
    : 0;

  /** Одиночная раскладка (одна штанцформа сеткой). */
  const singleLayout = useMemo(() => {
    const first = rows[0];
    if (!first) return null;
    return gridLayout({
      sheetW,
      sheetL,
      a: first.die.a,
      b: first.die.b,
      gap: calc.gap,
      edge: calc.edge,
      mode: calc.mode,
    });
  }, [rows, sheetW, sheetL, calc.gap, calc.edge, calc.mode]);

  /** Микс: несколько штанцформ на одном листе. */
  const mix = useMemo(() => {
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
      forms,
      caps,
      allowRotation: calc.allowRotation,
    });
  }, [rows, sheetW, sheetL, calc.gap, calc.edge, calc.allowRotation]);

  /** Итоговая раскладка для схемы: одна форма сеткой или микс. */
  const layout: NestResult | null = useMemo(() => {
    if (mix) return mix;
    if (rows.length === 1 && singleLayout) {
      const first = rows[0];
      const placements: Placement[] = singleLayout.rects.map((rect) => ({
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        rot: rect.rot,
        dieId: first.die.id,
        dieName: first.die.name,
      }));
      return {
        placements,
        counts: { [first.die.id]: placements.length },
        total: placements.length,
        usedAreaM2: singleLayout.usedAreaM2,
        sheetAreaM2: singleLayout.sheetAreaM2,
        wasteAreaM2: Math.max(
          0,
          singleLayout.sheetAreaM2 - singleLayout.usedAreaM2,
        ),
        utilization: singleLayout.utilization,
        cuts: placements.length,
      };
    }
    return null;
  }, [mix, rows, singleLayout]);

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
    if (!board || !rows.length) return;
    setFitting(true);
    // Дайём браузеру отрисовать «идёт расчёт» перед тяжёлым перебором.
    window.setTimeout(() => {
      try {
        const options = findSheetFits({
          board,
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
  }, [board, rows, calc.gap, calc.edge, calc.allowRotation, fitMin, fitMax]);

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
        const parsed = parseDatabase(text);
        setDb(parsed);
        writeLocalDatabase(parsed);
        setNotice({
          kind: "ok",
          text: `Загружено: ${parsed.boards.length} марок, ${parsed.dies.length} штанцформ`,
        });
      } catch {
        setNotice({ kind: "err", text: "Не удалось прочитать файл" });
      }
    },
    [],
  );

  // ── Мутации базы ─────────────────────────────────────────
  const addBoard = useCallback(() => {
    setDb((prev) => ({
      ...prev,
      boards: [
        ...prev.boards,
        {
          id: createBoardId(),
          name: "Новая марка",
          pricePerM2: 0,
          purchasePerM2: 0,
          wave: "",
          layers: 3,
        },
      ],
    }));
  }, []);

  const updateBoard = useCallback(
    (id: string, patch: Partial<CartonBoard>) => {
      setDb((prev) => ({
        ...prev,
        boards: prev.boards.map((b) => (b.id === id ? { ...b, ...patch } : b)),
      }));
    },
    [],
  );

  const removeBoard = useCallback((id: string) => {
    setDb((prev) => ({
      ...prev,
      boards: prev.boards.filter((b) => b.id !== id),
    }));
  }, []);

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
          name: "Новый формат",
          w: 1200,
          l: 1200,
          areaM2: (1200 * 1200) / 1e6,
          purchasePrice: 0,
          price: 0,
          boardName: "",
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
          className={`cc-notice ${notice.kind === "ok" ? "cc-notice--ok" : "cc-notice--err"}`}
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
                  <span className="admin-label">Марка картона</span>
                  <select
                    className="admin-select"
                    value={board?.id ?? ""}
                    onChange={(e) => updateCalc({ boardId: e.target.value })}
                  >
                    {db.boards.length === 0 ? (
                      <option value="">— база пуста —</option>
                    ) : null}
                    {db.boards.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} · {formatNum(b.pricePerM2, 0)} ₽/м²
                      </option>
                    ))}
                  </select>
                </label>

                <label className="admin-field">
                  <span className="admin-label">Формат листа</span>
                  <select
                    className="admin-select"
                    value={calc.formatId}
                    onChange={(e) => updateCalc({ formatId: e.target.value })}
                  >
                    <option value="">Свой размер</option>
                    {db.formats.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </label>

                {!format ? (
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
                ) : null}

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
                  <span>Разрешить поворот заготовок</span>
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
                          <label className="cc-check cc-check--sm">
                            <input
                              type="checkbox"
                              checked={row.allowRotate}
                              onChange={(e) =>
                                updateRow(row.die.id, {
                                  allowRotate: e.target.checked,
                                  forceRotate:
                                    e.target.checked && row.forceRotate
                                      ? false
                                      : row.forceRotate,
                                })
                              }
                            />
                            <span>Можно поворачивать</span>
                          </label>
                          <label className="cc-check cc-check--sm">
                            <input
                              type="checkbox"
                              checked={row.forceRotate}
                              disabled={!row.allowRotate}
                              onChange={(e) =>
                                updateRow(row.die.id, {
                                  forceRotate: e.target.checked,
                                })
                              }
                            />
                            <span>Только повёрнутая</span>
                          </label>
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
                    Выберите штанцформу — покажем раскладку и деньги.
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
                        label="Закупка листа"
                        value={formatMoney(sheetPurchaseCost)}
                      />
                      <Stat
                        label="Наценка"
                        value={`${formatNum(
                          sheetMarginPercent(sheetPurchaseCost, sheetCost),
                          1,
                        )} %`}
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
                            ? "Состава хватает на весь заказ. Программа подобрала повороты и раскладку так, чтобы коробок вышло больше, а отхода осталось меньше."
                            : "Этого состава не хватает на заказ — увеличьте размер листа или уменьшите зазор."}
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
                  disabled={fitting || !rows.length || !board}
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
          <section className="admin-card">
            <div className="admin-card__head">
              <h2 className="admin-card__title">Марки картона</h2>
              <button
                type="button"
                className="admin-btn admin-btn--sm"
                onClick={addBoard}
              >
                <Plus size={13} aria-hidden="true" />
                Добавить
              </button>
            </div>
            <div className="admin-card__pad cc-base">
              {db.boards.length === 0 ? (
                <p className="admin-muted">База пуста.</p>
              ) : (
                <table className="admin-table cc-table">
                  <thead>
                    <tr>
                      <th>Марка</th>
                      <th>Гофра</th>
                      <th>Слоёв</th>
                      <th>Цена, ₽/м²</th>
                      <th>Закупка, ₽/м²</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {db.boards.map((b) => (
                      <tr key={b.id}>
                        <td>
                          <input
                            className="admin-input"
                            value={b.name}
                            onChange={(e) =>
                              updateBoard(b.id, { name: e.target.value })
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="admin-input cc-input--sm"
                            value={b.wave}
                            onChange={(e) =>
                              updateBoard(b.id, { wave: e.target.value })
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="admin-input cc-input--sm"
                            type="number"
                            min={0}
                            value={b.layers}
                            onChange={(e) =>
                              updateBoard(b.id, {
                                layers: parseNumber(e.target.value),
                              })
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="admin-input cc-input--sm"
                            type="number"
                            min={0}
                            step="0.01"
                            value={b.pricePerM2}
                            onChange={(e) =>
                              updateBoard(b.id, {
                                pricePerM2: parseNumber(e.target.value),
                              })
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="admin-input cc-input--sm"
                            type="number"
                            min={0}
                            step="0.01"
                            value={b.purchasePerM2}
                            onChange={(e) =>
                              updateBoard(b.id, {
                                purchasePerM2: parseNumber(e.target.value),
                              })
                            }
                          />
                        </td>
                        <td>
                          <button
                            type="button"
                            className="admin-btn admin-btn--icon"
                            onClick={() => removeBoard(b.id)}
                            title="Удалить марку"
                            aria-label={`Удалить ${b.name}`}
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
                <p className="admin-muted">База пуста.</p>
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
              <h2 className="admin-card__title">Форматы листа</h2>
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
                <p className="admin-muted">Список пуст.</p>
              ) : (
                <table className="admin-table cc-table">
                  <thead>
                    <tr>
                      <th>Название</th>
                      <th>Ширина, мм</th>
                      <th>Длина, мм</th>
                      <th>Площадь, м²</th>
                      <th>Закупка, ₽</th>
                      <th>Цена, ₽</th>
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
                            step="0.001"
                            value={Number(f.areaM2.toFixed(3))}
                            onChange={(e) =>
                              updateFormat(f.id, {
                                areaM2: parseNumber(e.target.value),
                              })
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="admin-input cc-input--sm"
                            type="number"
                            min={0}
                            step="0.01"
                            value={f.purchasePrice}
                            onChange={(e) =>
                              updateFormat(f.id, {
                                purchasePrice: parseNumber(e.target.value),
                              })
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
                    ? "На сервере база лежит в отдельных таблицах: марки картона, штанцформы и форматы листа."
                    : "На сервере база пока лежит одной записью в настройках. Выполните миграцию supabase/migration_carton_calc.sql — база переедет в отдельные таблицы."}
                </p>
              ) : null}
              <div className="cc-stats cc-stats--compact">
                <Stat
                  label="Марок картона"
                  value={formatInt(db.boards.length)}
                />
                <Stat label="Штанцформ" value={formatInt(db.dies.length)} />
                <Stat label="Форматов листа" value={formatInt(db.formats.length)} />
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
                        const server = parseDatabase(body?.database);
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
                JSON-файл со всей базой: марки картона, штанцформы и форматы
                листа. Импорт заменяет текущую базу целиком.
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

/** Схема листа: прямоугольники заготовок в масштабе листа. */
function SheetPreview({
  layout,
  sheetW,
  sheetL,
  dies,
}: {
  layout: NestResult | null;
  sheetW: number;
  sheetL: number;
  dies: Array<{ id: string; name: string }>;
}) {
  const maxDim = Math.max(sheetW, sheetL, 1);
  const size = 520;
  const scale = size / maxDim;
  const w = sheetW * scale;
  const h = sheetL * scale;

  if (!(sheetW > 0) || !(sheetL > 0)) {
    return <p className="admin-muted">Укажите размер листа.</p>;
  }

  return (
    <div className="cc-preview">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="cc-preview__svg"
        role="img"
        aria-label="Схема раскладки заготовок на листе"
      >
        <rect x={0} y={0} width={w} height={h} className="cc-preview__sheet" />
        {layout?.placements.map((p, index) => {
          const color = dieColor(
            Math.max(0, dies.findIndex((die) => die.id === p.dieId)),
          );
          const px = p.x * scale;
          const py = p.y * scale;
          const pw = p.w * scale;
          const ph = p.h * scale;
          return (
            <g key={`${p.dieId}-${index}`}>
              <rect
                x={px}
                y={py}
                width={pw}
                height={ph}
                fill={color}
                fillOpacity={0.18}
                stroke={color}
                strokeWidth={1}
              />
              {pw > 26 && ph > 14 ? (
                <text
                  x={px + pw / 2}
                  y={py + ph / 2}
                  className="cc-preview__label"
                  textAnchor="middle"
                  dominantBaseline="middle"
                >
                  {p.rot ? "⟳" : ""}
                  {Math.round(p.w)}×{Math.round(p.h)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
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
