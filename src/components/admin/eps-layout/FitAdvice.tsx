// =========================================================
// FILE: src/components/admin/eps-layout/FitAdvice.tsx
// Подсказка: какие формы и по сколько ещё войдут на свободное место листа.
// Проверяются образцы с листа и все сохранённые заготовки.
// =========================================================

"use client";

import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { formatMoney } from "@/lib/carton-calc/pricing";
import type { EpsDieInfo } from "@/lib/eps-die/store";
import { buildBlank, type Blank, type Piece, type Sheet } from "@/lib/eps-layout/layout";
import { fitsIntoRest } from "@/lib/eps-layout/nest";
import type { DieProduct } from "../eps-dies/api";
import { sizeText } from "../eps-dies/draft";
import { Thumb } from "../eps-dies/EpsDiesClient";
import type { Sample } from "./sample";

export interface Advice {
  /** Образец на листе или id сохранённой заготовки. */
  id: string;
  /** Нет — образец уже на листе. */
  die: EpsDieInfo | null;
  name: string;
  blank: Blank;
  work: number;
  /** Сколько ещё войдёт. */
  count: number;
}

/** Сколько строк показывать сразу. */
const FIRST = 6;
/** Для скольких лучших форм количество уточнять. */
const REFINED = 12;

const known = new WeakMap<EpsDieInfo, Blank | null>();

/** Форма сохранённой заготовки — по контуру из списка, без открытия чертежа. */
function blankOf(die: EpsDieInfo): Blank | null {
  let blank = known.get(die);
  if (blank === undefined) {
    try {
      blank = buildBlank({
        version: 1,
        styles: [{ role: "cut", color: "#000000", spot: "", width: 0.2, dash: [], fill: false }],
        // Слишком длинный контур в списке не хранится: берём его габарит.
        lines: die.summary.blanks.map(({ outline, x, y, w, h }) => ({
          s: 0,
          d: outline || `M${x} ${y}L${x + w} ${y}L${x + w} ${y + h}L${x} ${y + h}Z`,
        })),
      });
    } catch {
      blank = null;
    }
    known.set(die, blank);
  }
  return blank;
}

export function FitAdvice({
  samples,
  pieces,
  sheet,
  dies,
  products,
  perArea,
  waiting,
  busy,
  onAdd,
}: {
  samples: readonly Sample[];
  pieces: readonly Piece[];
  sheet: Sheet;
  dies: readonly EpsDieInfo[];
  products: readonly DieProduct[];
  /** Цена квадратного миллиметра листа, ₽. */
  perArea: number | null;
  /** Раскладка ещё подбирается. */
  waiting: boolean;
  busy: boolean;
  onAdd: (advice: Advice) => void;
}) {
  const [list, setList] = useState<Advice[] | null>(null);
  const [all, setAll] = useState(false);

  useEffect(() => {
    if (waiting) return;
    let stopped = false;
    const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
    const run = async () => {
      // Пока заготовку тащат, раскладка меняется каждый кадр.
      await pause(300);
      if (stopped) return;
      const blanks = new Map<string, Blank>();
      const candidates = new Map<string, Omit<Advice, "count">>();
      const propose = (one: Omit<Advice, "count">) => {
        blanks.set(one.id, one.blank);
        candidates.set(one.id, one);
      };
      for (const { id, blank, draft } of samples) {
        if (blank) propose({ id, die: null, name: draft.name, blank, work: draft.work });
      }
      const open = new Set(samples.map((s) => s.draft.key));
      let since = performance.now();
      const breathe = async () => {
        if (performance.now() - since < 16) return;
        await pause(0);
        since = performance.now();
      };
      for (const die of dies) {
        if (open.has(die.id)) continue;
        const blank = blankOf(die);
        if (blank) propose({ id: die.id, die, name: die.name, blank, work: die.summary.work });
        await breathe();
        if (stopped) return;
      }
      const lying = pieces.filter((p) => blanks.has(p.blankId));
      const check = async (ids: string[], quick: boolean) => {
        const found: Advice[] = [];
        for (const { blankId, count } of fitsIntoRest(lying, blanks, ids, sheet, quick)) {
          if (count) found.push({ ...candidates.get(blankId)!, count });
          await breathe();
          if (stopped) break;
        }
        // Первыми — те, что займут больше картона и оставят меньше обрезков.
        return found.sort((a, b) => b.count * b.blank.area - a.count * a.blank.area);
      };
      // Всю базу смотрим быстро, лучшие формы — тщательно.
      const rough = await check([...candidates.keys()], true);
      const best = await check(rough.slice(0, REFINED).map((a) => a.id), false);
      if (!stopped) setList([...best, ...rough.slice(REFINED)]);
    };
    void run();
    return () => {
      stopped = true;
    };
  }, [samples, pieces, sheet, dies, waiting]);

  const names = new Map(products.map((p) => [p.id, p.name]));
  const shown = all ? list : list?.slice(0, FIRST);
  return (
    <section className="admin-card">
      <div className="admin-card__head">
        <h2 className="admin-card__title">Что ещё поместится</h2>
      </div>
      <div className="admin-card__pad epl-stack">
        {waiting || !list || !shown ? (
          <p className="epl-note">Проверяю свободное место…</p>
        ) : !shown.length ? (
          <p className="epl-note">
            {dies.length
              ? "На свободное место не входит ни одна из сохранённых форм."
              : "Больше ничего не входит. Сохраните другие заготовки — программа будет проверять и их."}
          </p>
        ) : (
          <ul className="epl-advice">
            {shown.map((advice) => {
              const { id, die, name, blank, work, count } = advice;
              const product = die?.summary.productIds.map((p) => names.get(p)).find(Boolean);
              const share = Math.round(((count * blank.area) / (sheet.w * sheet.h)) * 100);
              return (
                <li key={id}>
                  <Thumb
                    blank={die ? die.summary.blanks[0] : samples.find((s) => s.id === id)?.draft.geometry.blanks[0]}
                  />
                  <span>
                    {name}
                    <small>
                      {sizeText(blank.w, blank.h)}
                      {product && ` · ${product}`}
                      {perArea !== null && ` · ${formatMoney(perArea * blank.area + work)} за шт.`}
                    </small>
                  </span>
                  <span className="epl-advice__count">
                    ещё {count} шт.
                    <small>{share < 1 ? "меньше 1" : share}% листа</small>
                  </span>
                  <button
                    type="button"
                    className="admin-btn admin-btn--outline admin-btn--sm"
                    disabled={busy}
                    aria-label={`Добавить на лист: ${name}, ${count} шт.`}
                    onClick={() => onAdd(advice)}
                  >
                    <Plus size={13} /> Добавить
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {list && !waiting && list.length > FIRST && (
          <button type="button" className="admin-btn admin-btn--ghost admin-btn--sm" onClick={() => setAll(!all)}>
            {all ? "Свернуть" : `Показать все: ${list.length}`}
          </button>
        )}
        {list && !waiting && list.length > 1 && (
          <p className="epl-note">
            Количество указано для каждой формы отдельно. Добавите одну — остальные пересчитаются.
          </p>
        )}
      </div>
    </section>
  );
}
