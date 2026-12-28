// =========================================================
// FILE: src/components/admin/eps-dies/EpsDiesClient.tsx
// Вкладка «Штанцы из EPS»: загрузка файлов, список, сохранение.
// Файл разбирается прямо в браузере, на сервер уходят только линии.
// =========================================================

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileUp, Save, Search, X } from "lucide-react";
import type { DieBlank } from "@/lib/eps-die/die-geometry";
import type { EpsDieInfo } from "@/lib/eps-die/store";
import {
  byName,
  listDies,
  messageOf,
  openDie,
  readDraft,
  removeDie,
  sameFileDie,
  saveDie,
  type DieProduct,
} from "./api";
import { syncDieAssignment } from "./assign";
import { sizeText, withRolesFrom, type Draft } from "./draft";
import { EpsDieDetails } from "./EpsDieDetails";
import "./eps-dies.css";

type Status = { kind: "ok" | "err"; text: string } | null;

/** Дать браузеру перерисоваться между тяжёлыми файлами. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

export function Thumb({ blank }: { blank?: DieBlank }) {
  if (!blank?.outline) return <span className="epd-thumb" aria-hidden />;
  return (
    <svg
      className="epd-thumb"
      viewBox={`${blank.x} ${blank.y} ${blank.w} ${blank.h}`}
      aria-hidden
    >
      <path d={blank.outline} />
    </svg>
  );
}

export function EpsDiesClient({ products }: { products: DieProduct[] }) {
  const [dies, setDies] = useState<EpsDieInfo[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [failed, setFailed] = useState<Array<{ name: string; error: string }>>([]);
  const [status, setStatus] = useState<Status>(null);
  const [progress, setProgress] = useState("");
  const [query, setQuery] = useState("");
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const nextKey = useRef(1);
  const busy = progress !== "";

  const reload = useCallback(async () => {
    try {
      const body = await listDies();
      setDies(body.dies);
      setNotice(body.notice ?? "");
    } catch (e) {
      setStatus({ kind: "err", text: messageOf(e, "Не удалось загрузить штанцы") });
    } finally {
      setLoaded(true);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const fresh = drafts.filter((d) => !d.saved);
  const current = drafts.find((d) => d.key === selected) ?? null;
  const sameFile = (draft: Draft) => sameFileDie(dies, draft.fileName);
  const change = (draft: Draft) =>
    setDrafts((list) => list.map((d) => (d.key === draft.key ? draft : d)));

  const readFiles = async (files: File[]) => {
    if (!files.length || busy) return;
    setStatus(null);
    const errors: Array<{ name: string; error: string }> = [];
    let first: string | null = null;
    const sorted = [...files].sort(byName);
    for (const [i, file] of sorted.entries()) {
      setProgress(`Читаю файл ${i + 1} из ${sorted.length}: ${file.name}`);
      await pause();
      try {
        const draft = await readDraft(
          file,
          `new-${nextKey.current++}`,
          sameFileDie(dies, file.name)?.summary ?? { productIds: [], work: 0, fefco: "" },
        );
        first ??= draft.key;
        // Тот же файл выбрали ещё раз — показываем свежий вариант.
        setDrafts((list) => [
          ...list.filter((d) => d.saved || d.fileName !== draft.fileName),
          draft,
        ]);
      } catch (e) {
        errors.push({ name: file.name, error: messageOf(e, "Не удалось прочитать файл") });
      }
    }
    setFailed(errors);
    if (first) setSelected(first);
    setProgress("");
  };

  const open = async (id: string) => {
    setSelected(id);
    if (drafts.some((d) => d.key === id)) return;
    try {
      const draft = await openDie(id);
      setDrafts((list) => (list.some((d) => d.key === id) ? list : [...list, draft]));
    } catch (e) {
      setSelected((key) => (key === id ? null : key));
      setStatus({ kind: "err", text: messageOf(e, "Не удалось открыть штанц") });
    }
  };

  /**
   * Записывает штанц и превращает его в сохранённый. Сразу доводит
   * его до реестра FEFCO / калькулятора картона (assign.ts): ошибка
   * этого шага не откатывает сохранение, а возвращается текстом.
   */
  const store = async (draft: Draft, separate: boolean): Promise<{ die: EpsDieInfo; note: string }> => {
    const id = draft.saved ? draft.key : separate ? null : (sameFile(draft)?.id ?? null);
    const die = await saveDie(draft, id);
    setDies((list) => [...list.filter((d) => d.id !== die.id), die].sort(byName));
    setDrafts((list) =>
      list
        .filter((d) => d.key === draft.key || d.key !== die.id)
        .map((d) =>
          d.key === draft.key
            ? { ...d, key: die.id, name: die.name, saved: true, dirty: false }
            : d,
        ),
    );
    setSelected((key) => (key === draft.key ? die.id : key));
    let note = "";
    try {
      note = await syncDieAssignment(die, products);
    } catch (e) {
      note = `Штанц сохранён, но: ${messageOf(e, "не удалось довести его до реестра и калькулятора картона")}`;
    }
    return { die, note };
  };

  const save = async (draft: Draft, separate: boolean) => {
    setProgress("Сохраняю…");
    setStatus(null);
    try {
      const { die, note } = await store(draft, separate);
      setStatus({ kind: "ok", text: `Сохранено: ${die.name}, ${sizeText(die.w, die.h)}${note ? `. ${note}` : ""}` });
    } catch (e) {
      setStatus({ kind: "err", text: messageOf(e, "Не удалось сохранить штанц") });
    }
    setProgress("");
  };

  const saveAll = async () => {
    setStatus(null);
    let done = 0;
    const errors: string[] = [];
    for (const [i, draft] of fresh.entries()) {
      setProgress(`Сохраняю ${i + 1} из ${fresh.length}`);
      try {
        await store(draft, false);
        done += 1;
      } catch (e) {
        errors.push(`${draft.name} — ${messageOf(e, "не сохранено")}`);
      }
    }
    setProgress("");
    setStatus(
      errors.length
        ? { kind: "err", text: `Сохранено: ${done}. Не сохранено: ${errors.slice(0, 5).join("; ")}` }
        : { kind: "ok", text: `Сохранено штанцев: ${done}` },
    );
  };

  const remove = async (draft: Draft) => {
    if (draft.saved) {
      if (!window.confirm(`Удалить штанц «${draft.name}»?`)) return;
      setProgress("Удаляю…");
      try {
        await removeDie(draft.key);
        setDies((list) => list.filter((d) => d.id !== draft.key));
        setStatus({ kind: "ok", text: `Удалено: ${draft.name}` });
      } catch (e) {
        setStatus({ kind: "err", text: messageOf(e, "Не удалось удалить штанц") });
        setProgress("");
        return;
      }
      setProgress("");
    }
    setDrafts((list) => list.filter((d) => d.key !== draft.key));
    setSelected(null);
  };

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const productNames = new Map(products.map((p) => [p.id, p.name]));
  const found = dies.filter((die) => {
    const linked = die.summary.productIds.map((id) => productNames.get(id) ?? "").join(" ");
    const text = `${linked} ${die.summary.fefco ?? ""} ${die.name} ${die.fileName} ${die.w}×${die.h} ${die.w}x${die.h}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const replaced = fresh.filter((d) => sameFile(d)).length;

  return (
    <div className="epd-wrap">
      <section className="admin-card epd-panel">
        <h1 className="admin-h1">Штанцы из EPS</h1>
        <p className="epd-note">
          База заготовок: загрузка сразу многих файлов, назначение линий, масштаб и привязка к
          товарам. Разложить заготовки на листе и собрать коробку — во вкладке CAD этого раздела: кнопка «Открыть в CAD» в карточке штанца.
        </p>
        <div
          className={`epd-drop${over ? " epd-drop--over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void readFiles([...e.dataTransfer.files]);
          }}
        >
          <button
            type="button"
            className="admin-btn admin-btn--primary"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            <FileUp size={16} /> Выбрать файлы EPS
          </button>
          <span>или перетащите их сюда. Можно сразу много.</span>
          <input
            ref={input}
            type="file"
            accept=".eps,.epsf,.ps"
            multiple
            hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              void readFiles(files);
            }}
          />
        </div>
        <div aria-live="polite">
          {progress && <p className="epd-status epd-status--info">{progress}</p>}
          {status && <p className={`epd-status epd-status--${status.kind}`}>{status.text}</p>}
          {notice && <p className="epd-status epd-status--hint">{notice}</p>}
          {failed.length > 0 && (
            <div className="epd-status epd-status--err">
              Не прочитано файлов: {failed.length}
              <ul>
                {failed.map((f) => (
                  <li key={f.name}>
                    <strong>{f.name}</strong>: {f.error}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </section>

      <div className="epd-columns">
        <aside className="admin-card epd-panel epd-side">
          {fresh.length > 0 && (
            <>
              <h2 className="admin-card__title">Новые файлы: {fresh.length}</h2>
              <button
                type="button"
                className="admin-btn admin-btn--primary"
                disabled={busy || Boolean(notice) || fresh.some((d) => !d.name.trim())}
                onClick={() => void saveAll()}
              >
                <Save size={16} /> Сохранить все
                {replaced > 0 && ` (заменятся: ${replaced})`}
              </button>
              <ul className="epd-list">
                {fresh.map((draft) => {
                  const [blank] = draft.geometry.blanks;
                  return (
                    <li key={draft.key} className={draft.key === selected ? "epd-item epd-item--active" : "epd-item"}>
                      <button type="button" className="epd-item__open" onClick={() => setSelected(draft.key)}>
                        <Thumb blank={blank} />
                        <span>
                          {draft.name || "Без названия"}
                          <small>{blank ? sizeText(blank.w, blank.h) : "Не выбран рез"}</small>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="epd-item__x"
                        aria-label={`Убрать ${draft.name}`}
                        disabled={busy}
                        onClick={() => void remove(draft)}
                      >
                        <X size={14} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}

          <h2 className="admin-card__title">Сохранённые: {dies.length}</h2>
          {dies.length > 0 && (
            <label className="epd-search">
              <Search size={15} aria-hidden />
              <input
                className="admin-input"
                value={query}
                placeholder="Название, товар или размер"
                aria-label="Поиск штанца"
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          )}
          <ul className="epd-list">
            {found.map((die) => {
              const edited = drafts.some((d) => d.key === die.id && d.dirty);
              return (
                <li key={die.id} className={die.id === selected ? "epd-item epd-item--active" : "epd-item"}>
                  <button type="button" className="epd-item__open" onClick={() => void open(die.id)}>
                    <Thumb blank={die.summary.blanks[0]} />
                    <span>
                      {die.name}
                      <small>
                        {sizeText(die.w, die.h)}
                        {die.summary.fefco ? ` · FEFCO ${die.summary.fefco}` : ""}
                        {die.summary.productIds.length > 0 &&
                          ` · товаров: ${die.summary.productIds.length}`}
                        {edited && " · есть правки"}
                      </small>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {!found.length && (
            <p className="epd-note">
              {!loaded ? "Загружаю…" : dies.length ? "Ничего не найдено" : "Пока пусто"}
            </p>
          )}
        </aside>

        {current ? (
          <EpsDieDetails
            key={current.key}
            draft={current}
            products={products}
            busy={busy}
            canSave={!notice}
            sameFile={current.saved ? null : (sameFile(current)?.name ?? null)}
            otherNew={fresh.filter((d) => d.key !== current.key).length}
            onChange={change}
            onSave={(separate) => void save(current, separate)}
            onRemove={() => void remove(current)}
            onApplyToOthers={() =>
              setDrafts((list) =>
                list.map((d) => (d.saved || d.key === current.key ? d : withRolesFrom(d, current))),
              )
            }
          />
        ) : (
          <section className="admin-card epd-panel epd-empty">
            {selected ? "Открываю…" : "Выберите файл EPS или сохранённый штанц — здесь появится чертёж с размерами."}
          </section>
        )}
      </div>
    </div>
  );
}
