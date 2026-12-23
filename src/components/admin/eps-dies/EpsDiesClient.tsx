// =========================================================
// FILE: src/components/admin/eps-dies/EpsDiesClient.tsx
// Вкладка «Штанцы из EPS»: загрузка файлов, список, сохранение.
// Файл разбирается прямо в браузере, на сервер уходят только линии.
// =========================================================

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileUp, Save, Search, X } from "lucide-react";
import { adminErrorText, adminFetch } from "@/lib/admin-fetch";
import { EpsReadError, readEpsDie } from "@/lib/eps-die/die";
import type { DieBlank } from "@/lib/eps-die/die-geometry";
import type { EpsDieFull, EpsDieInfo } from "@/lib/eps-die/store";
import { buildDraft, sizeText, withRolesFrom, type Draft } from "./draft";
import { EpsDieDetails } from "./EpsDieDetails";
import "./eps-dies.css";

const API = "/api/admin/eps-dies";
const MAX_FILE_BYTES = 60 * 1024 * 1024;

type Status = { kind: "ok" | "err"; text: string } | null;

async function request<T>(url: string, fallback: string, init?: RequestInit): Promise<T> {
  const response = await adminFetch(url, init);
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(adminErrorText(body, fallback));
  return body as T;
}

const messageOf = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
/** Дать браузеру перерисоваться между тяжёлыми файлами. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

function Thumb({ blank }: { blank?: DieBlank }) {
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

export function EpsDiesClient() {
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
      const body = await request<{ dies: EpsDieInfo[]; notice?: string }>(
        API,
        "Не удалось загрузить штанцы",
      );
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
  const sameFile = (draft: Draft) =>
    dies.find((die) => die.fileName.toLowerCase() === draft.fileName.toLowerCase()) ?? null;
  const change = (draft: Draft) =>
    setDrafts((list) => list.map((d) => (d.key === draft.key ? draft : d)));

  const readFiles = async (files: File[]) => {
    if (!files.length || busy) return;
    setStatus(null);
    const errors: Array<{ name: string; error: string }> = [];
    let first: string | null = null;
    const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true }));
    for (const [i, file] of sorted.entries()) {
      setProgress(`Читаю файл ${i + 1} из ${sorted.length}: ${file.name}`);
      await pause();
      try {
        if (file.size > MAX_FILE_BYTES) throw new EpsReadError("Файл больше 60 МБ");
        const { drawing, notes } = readEpsDie(new Uint8Array(await file.arrayBuffer()));
        const draft = buildDraft({
          key: `new-${nextKey.current++}`,
          saved: false,
          dirty: true,
          name: file.name.replace(/\.[^.]+$/, "") || file.name,
          fileName: file.name,
          source: drawing,
          scale: 1,
          notes,
        });
        first ??= draft.key;
        // Тот же файл выбрали ещё раз — показываем свежий вариант.
        setDrafts((list) => [
          ...list.filter((d) => d.saved || d.fileName !== draft.fileName),
          draft,
        ]);
      } catch (e) {
        if (!(e instanceof EpsReadError)) console.error("[eps-dies]", file.name, e);
        errors.push({
          name: file.name,
          error: e instanceof EpsReadError ? e.message : "Не удалось прочитать файл",
        });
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
      const { die } = await request<{ die: EpsDieFull }>(`${API}/${id}`, "Не удалось открыть штанц");
      const draft = buildDraft({
        key: die.id,
        saved: true,
        dirty: false,
        name: die.name,
        fileName: die.fileName,
        source: die.drawing,
        scale: die.scale,
        notes: [],
      });
      setDrafts((list) => (list.some((d) => d.key === id) ? list : [...list, draft]));
    } catch (e) {
      setSelected((key) => (key === id ? null : key));
      setStatus({ kind: "err", text: messageOf(e, "Не удалось открыть штанц") });
    }
  };

  /** Записывает штанц и превращает его в сохранённый. */
  const store = async (draft: Draft, separate: boolean) => {
    const id = draft.saved ? draft.key : separate ? null : (sameFile(draft)?.id ?? null);
    const { die } = await request<{ die: EpsDieInfo }>(
      id ? `${API}/${id}` : API,
      "Не удалось сохранить штанц",
      {
        method: id ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: draft.name,
          fileName: draft.fileName,
          scale: draft.scale,
          drawing: draft.source,
        }),
      },
    );
    setDies((list) =>
      [...list.filter((d) => d.id !== die.id), die].sort((a, b) =>
        a.name.localeCompare(b.name, "ru", { numeric: true }),
      ),
    );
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
    return die;
  };

  const save = async (draft: Draft, separate: boolean) => {
    setProgress("Сохраняю…");
    setStatus(null);
    try {
      const die = await store(draft, separate);
      setStatus({ kind: "ok", text: `Сохранено: ${die.name}, ${sizeText(die.w, die.h)}` });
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
        await request(`${API}/${draft.key}`, "Не удалось удалить штанц", { method: "DELETE" });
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
  const found = dies.filter((die) => {
    const text = `${die.name} ${die.fileName} ${die.w}×${die.h} ${die.w}x${die.h}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const replaced = fresh.filter((d) => sameFile(d)).length;

  return (
    <div className="epd-wrap">
      <section className="epd-panel">
        <h1 className="epd-title">Штанцы из EPS</h1>
        <p className="epd-note">
          Пробная вкладка. Развёртка читается из файла в миллиметрах, как она начерчена. На
          калькуляторы и обычные штанцформы пока не влияет.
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
            className="epd-btn epd-btn--primary"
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
        <aside className="epd-panel epd-side">
          {fresh.length > 0 && (
            <>
              <h2 className="epd-subtitle">Новые файлы: {fresh.length}</h2>
              <button
                type="button"
                className="epd-btn epd-btn--primary"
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

          <h2 className="epd-subtitle">Сохранённые: {dies.length}</h2>
          {dies.length > 0 && (
            <label className="epd-search">
              <Search size={15} aria-hidden />
              <input
                className="epd-input"
                value={query}
                placeholder="Название или размер"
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
          <section className="epd-panel epd-empty">
            {selected ? "Открываю…" : "Выберите файл EPS или сохранённый штанц — здесь появится чертёж с размерами."}
          </section>
        )}
      </div>
    </div>
  );
}
