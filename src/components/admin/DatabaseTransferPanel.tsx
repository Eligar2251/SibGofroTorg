// =========================================================
// FILE: src/components/admin/DatabaseTransferPanel.tsx
// Панель переноса данных между двумя удалёнными базами.
//
// Сценарий переезда (например, на вторую базу Beget):
//   1. На новой базе один раз выполняется общая миграция
//      supabase/FULL_DATABASE_MIGRATION.sql — тот же файл, что и на
//      основной базе. Кнопки «Скачать» и «Скопировать» — рядом.
//   2. Здесь проверяется, что обе базы настроены, доступны и получили
//      миграцию (видно по наличию функций копирования).
//   3. «Сверить» показывает расхождения по таблицам до переноса.
//   4. «Перенести» выполняет перенос на сервере: снимок источника
//      отправляется в целевую базу одной транзакцией.
//   5. После переноса включается автоматическое зеркало: рабочая база
//      остаётся единственной, куда пишут, а вторая получает копии.
//
// Зеркало одностороннее: две базы одновременно не пишутся, поэтому
// конфликты невозможны и данные обеих баз сходятся.
// =========================================================

"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Database,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";

type Backend = "primary" | "secondary";

interface BackendStatus {
  backend: Backend;
  label: string;
  configured: boolean;
  reachable: boolean;
  hasSchema: boolean;
  hasCopyFunctions: boolean | null;
  productsCount: number | null;
  error: string | null;
}

interface TableDiff {
  table: string;
  source: number;
  target: number | null;
  status: "equal" | "different" | "missing" | "extra";
}

interface Comparison {
  diffs: TableDiff[];
  totalSource: number;
  totalTarget: number;
  identical: boolean;
  missingInTarget: string[];
  extraInTarget: string[];
}

interface Plan {
  ready: boolean;
  problems: string[];
  /** Перенос возможен, но часть таблиц не совпадёт. */
  warnings?: string[];
}

interface StatusResponse {
  primary: BackendStatus;
  secondary: BackendStatus;
  comparison?: Comparison;
  plan?: Plan;
}

interface MirrorSettings {
  enabled: boolean;
  intervalSec: number;
  targets: Record<Backend, boolean>;
}

const labels: Record<Backend, string> = { primary: "Supabase #1", secondary: "Supabase #2" };

function StatusBadge({ status }: { status: BackendStatus }) {
  if (!status.configured) {
    return <span className="admin-muted">не настроена</span>;
  }
  if (!status.reachable) {
    return <span style={{ color: "var(--adm-rust-dark, #7c2214)" }}>недоступна</span>;
  }
  if (!status.hasSchema) {
    return <span style={{ color: "var(--adm-rust-dark, #7c2214)" }}>нет таблиц</span>;
  }
  if (status.hasCopyFunctions === false) {
    return <span style={{ color: "var(--adm-rust-dark, #7c2214)" }}>нет функций копирования</span>;
  }
  return (
    <span style={{ color: "var(--adm-pine-dark, #1f4b3e)", display: "inline-flex", alignItems: "center", gap: 4 }}>
      <Check size={14} /> готова
    </span>
  );
}

export function DatabaseTransferPanel() {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [source, setSource] = useState<Backend>("primary");
  const [target, setTarget] = useState<Backend>("secondary");
  const [mirror, setMirror] = useState<MirrorSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/database/transfer", { cache: "no-store" });
      if (!res.ok) return;
      const data: StatusResponse = await res.json();
      setStatus(data);
      setPlan(data.plan ?? null);
      const backup = await fetch("/api/admin/database/full-backup", { cache: "no-store" });
      if (backup.ok) {
        const info = await backup.json();
        if (info?.settings) setMirror(info.settings as MirrorSettings);
      }
    } catch {
      /* keep last state */
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const swap = () => {
    setSource(target);
    setTarget(source);
    setComparison(null);
  };

  async function compare() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/admin/database/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "compare", source, target }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Не удалось сверить базы");
      setComparison(data.comparison as Comparison);
      setPlan((data.plan as Plan) ?? null);
      setMessage(
        data.comparison?.identical
          ? "Базы содержат одинаковые данные."
          : "Расхождения показаны в таблице ниже."
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function transfer() {
    if (
      !window.confirm(
        `ВСЕ таблицы в базе «${labels[target]}» будут полностью заменены данными из «${labels[source]}».\n` +
          `Строки, созданные в «${labels[target]}» после этого момента, будут удалены. ` +
          `Изменения в «${labels[source]}», сделанные во время переноса, в копию не попадут.\n\n` +
          `Убедитесь, что с «${labels[source]}» никто не работает. Продолжить?`
      )
    ) {
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/admin/database/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "transfer", source, target, confirmReplace: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Не удалось перенести данные");
      setMessage(data.summary || "Перенос выполнен.");
      setComparison(data.comparison as Comparison);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleMirror(enabled: boolean) {
    if (!mirror) return;
    if (
      enabled &&
      !window.confirm(
        "Включить автоматическое зеркало между базами?\n\n" +
          "Рабочая база остаётся единственной, куда пишут. Вторая база будет раз в несколько минут " +
          "полностью заменяться её копией. Записи в резервную базу будут потеряны — не пишите туда вручную."
      )
    ) {
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/admin/database/full-backup", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...mirror,
          enabled,
          // Зеркало всегда идёт в базу, которая сейчас не рабочая:
          // обе отметки означают «копировать в ту, что не пишется».
          targets: { primary: true, secondary: true, local: false },
          confirmReplace: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Не удалось изменить настройки копирования");
      setMirror(data.settings as MirrorSettings);
      setMessage(
        enabled
          ? "Автоматическое зеркало включено: рабочая база копируется во вторую."
          : "Автоматическое зеркало выключено."
      );
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!status) return null;

  const diffRows = (comparison?.diffs ?? []).filter((d) => d.status !== "equal");

  return (
    <section
      style={{
        padding: 16,
        border: "1px solid var(--adm-border, #ddd)",
        borderRadius: 12,
        marginBottom: 16,
        display: "grid",
        gap: 12,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Database size={18} />
        <strong>Перенос данных между базами — только владелец</strong>
        <button
          className="admin-btn admin-btn--outline admin-btn--sm"
          disabled={busy}
          onClick={refresh}
          title="Обновить состояние баз"
        >
          <RefreshCw size={14} />
          Обновить
        </button>
      </div>

      <div style={{ fontSize: 13 }}>
        <b>Шаг 1.</b> На новой базе один раз выполните общую миграцию{" "}
        <code>supabase/FULL_DATABASE_MIGRATION.sql</code> — тот же файл, что и на основной базе.
        Кнопки «Скопировать весь SQL миграции» и «Скачать FULL_DATABASE_MIGRATION.sql» — в панели
        подключения баз ниже. После этого база покажет статус «готова».
        <br />
        Если миграция уже выполнена, а база всё ещё не «готова», выполните на ней{" "}
        <code>supabase/check_transfer_setup.sql</code> — он покажет, есть ли служебные функции
        переноса, и обновит описание схемы PostgREST (<code>NOTIFY pgrst, 'reload schema';</code>).
        Без этого PostgREST может не видеть только что созданные функции и требовать
        «применить миграцию» снова и снова.
      </div>

      <div style={{ display: "grid", gap: 8 }}>
        {(["primary", "secondary"] as const).map((backend) => {
          const item = status[backend];
          return (
            <div
              key={backend}
              style={{
                display: "flex",
                gap: 10,
                alignItems: "center",
                flexWrap: "wrap",
                fontSize: 13,
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid var(--adm-border, rgba(0,0,0,0.1))",
              }}
            >
              <b>{item.label || labels[backend]}</b>
              <StatusBadge status={item} />
              {item.productsCount !== null && (
                <span className="admin-muted">товаров: {item.productsCount}</span>
              )}
              {item.error && <span className="admin-error">{item.error}</span>}
            </div>
          );
        })}
      </div>

      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontSize: 13 }}>Направление:</span>
        <select
          value={source}
          disabled={busy}
          onChange={(e) => {
            setSource(e.target.value as Backend);
            setComparison(null);
          }}
          style={{ padding: "4px 8px", borderRadius: 8 }}
        >
          <option value="primary">Supabase #1</option>
          <option value="secondary">Supabase #2</option>
        </select>
        <ArrowRight size={16} />
        <select
          value={target}
          disabled={busy}
          onChange={(e) => {
            setTarget(e.target.value as Backend);
            setComparison(null);
          }}
          style={{ padding: "4px 8px", borderRadius: 8 }}
        >
          <option value="secondary">Supabase #2</option>
          <option value="primary">Supabase #1</option>
        </select>
        <button
          className="admin-btn admin-btn--outline admin-btn--sm"
          disabled={busy}
          onClick={swap}
          title="Поменять базы местами"
        >
          Поменять
        </button>
        <button
          className="admin-btn admin-btn--outline admin-btn--sm"
          disabled={busy}
          onClick={compare}
        >
          {busy ? <Loader2 size={14} className="spin" /> : <ShieldCheck size={14} />}
          Сверить содержимое
        </button>
        <button
          className="admin-btn admin-btn--sm"
          disabled={busy || plan?.ready === false}
          onClick={transfer}
          title="Полностью заменить данные в целевой базе данными из источника"
        >
          Перенести данные
        </button>
      </div>

      {plan && plan.problems.length > 0 && (
        <div role="alert" className="admin-error" style={{ fontSize: 13 }}>
          <strong>Перенос пока невозможен:</strong>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
            {plan.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}

      {plan && plan.warnings && plan.warnings.length > 0 && (
        <div
          style={{
            fontSize: 13,
            padding: "8px 10px",
            borderRadius: 8,
            background: "rgba(180,130,20,0.08)",
            border: "1px solid rgba(180,130,20,0.25)",
          }}
        >
          <strong>Перенос пройдёт частично:</strong>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
            {plan.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {comparison && (
        <div style={{ fontSize: 13 }}>
          <strong>
            {comparison.identical
              ? "Содержимое совпадает"
              : `Расхождения: ${diffRows.length} таблиц`}
          </strong>{" "}
          — в источнике {comparison.totalSource} строк, в целевой {comparison.totalTarget}.
          {diffRows.length > 0 && (
            <div style={{ marginTop: 8, maxHeight: 260, overflow: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: "left", padding: "4px 6px" }}>Таблица</th>
                    <th style={{ textAlign: "right", padding: "4px 6px" }}>Источник</th>
                    <th style={{ textAlign: "right", padding: "4px 6px" }}>Цель</th>
                    <th style={{ textAlign: "left", padding: "4px 6px" }}>Состояние</th>
                  </tr>
                </thead>
                <tbody>
                  {diffRows.map((row) => (
                    <tr key={row.table}>
                      <td style={{ padding: "3px 6px" }}>{row.table}</td>
                      <td style={{ padding: "3px 6px", textAlign: "right" }}>{row.source}</td>
                      <td style={{ padding: "3px 6px", textAlign: "right" }}>
                        {row.target ?? "—"}
                      </td>
                      <td style={{ padding: "3px 6px" }}>
                        {row.status === "missing"
                          ? "нет в целевой базе"
                          : row.status === "extra"
                            ? "только в целевой базе"
                            : "разное число строк"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div
        style={{
          display: "flex",
          gap: 10,
          alignItems: "center",
          flexWrap: "wrap",
          fontSize: 13,
          paddingTop: 8,
          borderTop: "1px solid var(--adm-border, rgba(0,0,0,0.1))",
        }}
      >
        <strong>Шаг 2. Автоматическое зеркало</strong>
        {mirror?.enabled ? (
          <>
            <span style={{ color: "var(--adm-pine-dark, #1f4b3e)" }}>
              включено, интервал {Math.round(mirror.intervalSec / 60)} мин
            </span>
            <button
              className="admin-btn admin-btn--outline admin-btn--sm"
              disabled={busy}
              onClick={() => toggleMirror(false)}
            >
              Выключить
            </button>
          </>
        ) : (
          <>
            <span className="admin-muted">выключено</span>
            <button
              className="admin-btn admin-btn--outline admin-btn--sm"
              disabled={busy}
              onClick={() => toggleMirror(true)}
            >
              Включить зеркало
            </button>
          </>
        )}
        <span className="admin-muted">
          Рабочая база — единственная, куда пишут. Вторая база целиком заменяется её копией, поэтому обе
          содержат одинаковые данные. Записи в резервную базу будут потеряны.
        </span>
      </div>

      {message && (
        <div role="status" style={{ fontSize: 13 }}>
          {message}
        </div>
      )}
      {error && (
        <div role="alert" className="admin-error">
          <AlertTriangle size={14} style={{ verticalAlign: "-2px" }} /> {error}
        </div>
      )}
    </section>
  );
}
