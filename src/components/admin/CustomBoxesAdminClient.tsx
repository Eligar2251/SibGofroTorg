"use client";

// =========================================================
// FILE: src/components/admin/CustomBoxesAdminClient.tsx
// Гибкий редактор закрытой страницы «Самосборные коробы на заказ»:
// общие условия/сроки/согласование образца, конструкции FEFCO с
// картинками примеров, типы картона и пресеты размеров.
// =========================================================

import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Layers,
  Loader2,
  PackageOpen,
  Plus,
  RotateCcw,
  Ruler,
  Save,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
  AlertCircle,
  Calculator,
} from "lucide-react";
import {
  cloneDefaultCustomBoxesConfig,
  createCustomBoxItemId,
  CUSTOM_BOXES_PUBLIC_PATH,
  type CustomBoxCardboardOption,
  type CustomBoxDieVariant,
  type CustomBoxFefcoOption,
  type CustomBoxSizeOption,
  type CustomBoxesConfig,
} from "@/lib/custom-boxes";
import { toSameOriginMediaUrl } from "@/lib/media";
import {
  isLightCardboardColor,
} from "@/lib/custom-boxes";
import {
  autoCustomBoxCardboardMarkupPct,
  calculateCustomBoxCost,
  effectiveCustomBoxPricePerM2Rub,
} from "@/lib/custom-box-price";
import { BoxModelViewer, type BoxDieModel } from "@/components/custom-boxes/BoxModelViewer";
import { drawingToCadEnts } from "@/lib/carton-cad/cad-adapter";
import { openDie } from "./eps-dies/api";
import { FefcoFallbackDiagram } from "@/components/custom-boxes/FefcoFallbackDiagram";
import { listDies } from "./eps-dies/api";
import type { EpsDieInfo } from "@/lib/eps-die/store";
import { ImageCropModal } from "@/components/admin/ImageCropModal";
import "./custom-boxes-admin.css";

type EditorTab = "general" | "fefco" | "cardboards" | "sizes" | "cost";

function moveItem<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const next = [...list];
  const target = index + delta;
  if (target < 0 || target >= next.length) return next;
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function CustomBoxesAdminClient({
  initialConfig,
}: {
  initialConfig: CustomBoxesConfig;
}) {
  const [config, setConfig] = useState<CustomBoxesConfig>(initialConfig);
  const [tab, setTab] = useState<EditorTab>("general");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [cropTarget, setCropTarget] = useState<{
    item: CustomBoxFefcoOption;
    file: File;
  } | null>(null);

  async function handleUploadFefcoImage(item: CustomBoxFefcoOption, file: File | null) {
    if (!file) return;
    setUploadingId(item.id);
    setStatus(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/admin/upload", {
        method: "POST",
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !(data as { url?: string }).url) {
        throw new Error((data as { error?: string }).error || "Не удалось загрузить изображение");
      }
      const nextUrl = toSameOriginMediaUrl((data as { url: string }).url);
      const nextPublicId = String((data as { publicId?: string }).publicId || "");
      updateFefco(item.id, { imageUrl: nextUrl, imagePublicId: nextPublicId });
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : "Ошибка загрузки картинки",
      });
    } finally {
      setUploadingId(null);
    }
  }

  async function handleClearFefcoImage(item: CustomBoxFefcoOption) {
    if (item.imagePublicId) {
      try {
        await fetch("/api/admin/upload", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ publicId: item.imagePublicId }),
        });
      } catch {
        /* ignore cleanup error */
      }
    }
    updateFefco(item.id, { imageUrl: "", imagePublicId: "" });
  }

  function updateConfig(updater: (prev: CustomBoxesConfig) => CustomBoxesConfig) {
    setConfig((prev) => updater(prev));
    setDirty(true);
    setStatus(null);
  }

  /** Штанцы базы CAD/EPS — для привязки к конструкциям FEFCO (3D-модель на сайте). */
  const [boundDies, setBoundDies] = useState<EpsDieInfo[]>([]);
  useEffect(() => {
    let cancelled = false;
    listDies()
      .then((body) => {
        if (!cancelled) setBoundDies(body.dies ?? []);
      })
      .catch(() => {
        /* список недоступен (нет таблицы) — привязку оставим как есть */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function updateGeneral<K extends keyof CustomBoxesConfig["general"]>(
    key: K,
    value: CustomBoxesConfig["general"][K]
  ) {
    updateConfig((prev) => ({
      ...prev,
      general: {
        ...prev.general,
        [key]: value,
      },
    }));
  }

  function updateFefco(id: string, patch: Partial<CustomBoxFefcoOption>) {
    updateConfig((prev) => ({
      ...prev,
      fefcoTypes: prev.fefcoTypes.map((item) =>
        item.id === id ? { ...item, ...patch } : item
      ),
    }));
  }

  /** Варианты штанцев FEFCO: правки списком, dieId всегда = первый вариант. */
  function updateFefcoVariants(
    fefcoId: string,
    updater: (variants: CustomBoxDieVariant[]) => CustomBoxDieVariant[]
  ) {
    updateConfig((prev) => ({
      ...prev,
      fefcoTypes: prev.fefcoTypes.map((f) => {
        if (f.id !== fefcoId) return f;
        const dieVariants = updater(f.dieVariants ?? []);
        return { ...f, dieVariants, dieId: dieVariants[0]?.dieId ?? "" };
      }),
    }));
  }

  function addDieVariant(fefcoId: string) {
    updateFefcoVariants(fefcoId, (vs) => [
      ...vs,
      { id: createCustomBoxItemId("dievar"), dieId: "", label: "" },
    ]);
  }

  function addFefco() {
    const newItem: CustomBoxFefcoOption = {
      id: createCustomBoxItemId("fefco"),
      code: "0436",
      name: "Новая конструкция FEFCO",
      description: "",
      bestFor: "",
      assemblyNote: "",
      imageUrl: "",
      imagePublicId: "",
      dieId: "",
      dieVariants: [],
      enabled: true,
    };
    updateConfig((prev) => ({
      ...prev,
      fefcoTypes: [...prev.fefcoTypes, newItem],
    }));
  }

  function updateCardboard(id: string, patch: Partial<CustomBoxCardboardOption>) {
    updateConfig((prev) => ({
      ...prev,
      cardboards: prev.cardboards.map((item) =>
        item.id === id ? { ...item, ...patch } : item
      ),
    }));
  }

  function addCardboard() {
    const newItem: CustomBoxCardboardOption = {
      id: createCustomBoxItemId("cb"),
      code: "Т-23 В",
      name: "Новый тип картона",
      flute: "B",
      layers: "3 слоя",
      color: "Бурый",
      badge: "",
      description: "",
      markupPct: 0,
      thicknessMm: 1.5,
      sheetWidthMm: 1440,
      sheetLengthMm: 1150,
      pricePerM2Rub: 0,
      sheetPriceRub: 0,
      enabled: true,
    };
    updateConfig((prev) => ({
      ...prev,
      cardboards: [...prev.cardboards, newItem],
    }));
  }

  function updateSize(id: string, patch: Partial<CustomBoxSizeOption>) {
    updateConfig((prev) => ({
      ...prev,
      sizes: prev.sizes.map((item) => {
        if (item.id !== id) return item;
        const merged = { ...item, ...patch };
        if (
          (patch.lengthMm !== undefined ||
            patch.widthMm !== undefined ||
            patch.heightMm !== undefined) &&
          patch.label === undefined
        ) {
          const oldAuto = `${item.lengthMm} × ${item.widthMm} × ${item.heightMm} мм`;
          if (!item.label || item.label === oldAuto) {
            merged.label = `${merged.lengthMm} × ${merged.widthMm} × ${merged.heightMm} мм`;
          }
        }
        return merged;
      }),
    }));
  }

  function addSize() {
    const newItem: CustomBoxSizeOption = {
      id: createCustomBoxItemId("size"),
      label: "300 × 200 × 100 мм",
      lengthMm: 300,
      widthMm: 200,
      heightMm: 100,
      description: "",
      markupRub: 0,
      enabled: true,
    };
    updateConfig((prev) => ({
      ...prev,
      sizes: [...prev.sizes, newItem],
    }));
  }

  async function handleSave() {
    setSaving(true);
    setStatus(null);
    try {
      const res = await fetch("/api/admin/custom-boxes", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          (body as Record<string, string>).error || "Ошибка сохранения"
        );
      }
      if ((body as { config?: CustomBoxesConfig }).config) {
        setConfig((body as { config: CustomBoxesConfig }).config);
      }
      setDirty(false);
      setStatus({
        kind: "ok",
        text: "Изменения сохранены и сразу применены на странице.",
      });
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : "Не удалось сохранить настройки",
      });
    } finally {
      setSaving(false);
    }
  }

  function handleResetDefaults() {
    if (
      !window.confirm(
        "Сбросить все тексты, размеры, типы картона и FEFCO к значениям по умолчанию? Сохранить изменения нужно кнопкой «Сохранить»."
      )
    ) {
      return;
    }
    updateConfig(() => cloneDefaultCustomBoxesConfig());
  }

  async function handleCopyLink() {
    const fullUrl =
      typeof window !== "undefined"
        ? `${window.location.origin}${CUSTOM_BOXES_PUBLIC_PATH}`
        : CUSTOM_BOXES_PUBLIC_PATH;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Скопируйте прямую ссылку на страницу:", fullUrl);
    }
  }

  return (
    <div className="cbxa-page">
      {/* ── ШАПКА ──────────────────────────────────────────── */}
      <div className="cbxa-header">
        <div>
          <h1 className="cbxa-title">Самосборные коробы на заказ</h1>
          <p className="cbxa-subtitle">
            Закрытая страница (не выведена в меню, каталог и sitemap). Заявки
            приходят в общий раздел «Заявки» с параметрами FEFCO, размером,
            типом картона, тиражом и подтверждением образца.
          </p>
          <div className="cbxa-link-bar">
            <span className="cbxa-link-pill">{CUSTOM_BOXES_PUBLIC_PATH}</span>
            <button type="button" className="cbxa-btn" onClick={handleCopyLink}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? "Скопировано" : "Скопировать ссылку"}
            </button>
            <a
              href={CUSTOM_BOXES_PUBLIC_PATH}
              target="_blank"
              rel="noopener noreferrer"
              className="cbxa-btn"
            >
              <ExternalLink size={14} /> Открыть страницу
            </a>
          </div>
        </div>

        <div className="cbxa-actions">
          {dirty && <span className="cbxa-dirty">Есть несохранённые правки</span>}
          <button
            type="button"
            className="cbxa-btn"
            onClick={handleResetDefaults}
            disabled={saving}
          >
            <RotateCcw size={14} /> По умолчанию
          </button>
          <button
            type="button"
            className="cbxa-btn cbxa-btn--primary"
            onClick={handleSave}
            disabled={saving}
          >
            {saving ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <Save size={15} />
            )}
            {saving ? "Сохраняем..." : "Сохранить"}
          </button>
        </div>
      </div>

      {status && (
        <div
          className={`cbxa-status ${
            status.kind === "ok" ? "cbxa-status--ok" : "cbxa-status--err"
          }`}
          role="status"
        >
          {status.kind === "ok" ? (
            <CheckCircle2 size={16} />
          ) : (
            <AlertCircle size={16} />
          )}
          {status.text}
        </div>
      )}

      {/* ── ВКЛАДКИ ────────────────────────────────────────── */}
      <div className="cbxa-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "general"}
          className={`cbxa-tab${tab === "general" ? " is-active" : ""}`}
          onClick={() => setTab("general")}
        >
          <SlidersHorizontal size={15} /> Основные условия
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "fefco"}
          className={`cbxa-tab${tab === "fefco" ? " is-active" : ""}`}
          onClick={() => setTab("fefco")}
        >
          <PackageOpen size={15} /> Конструкции FEFCO
          <span className="cbxa-tab__count">{config.fefcoTypes.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "cardboards"}
          className={`cbxa-tab${tab === "cardboards" ? " is-active" : ""}`}
          onClick={() => setTab("cardboards")}
        >
          <Layers size={15} /> Типы картона
          <span className="cbxa-tab__count">{config.cardboards.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "sizes"}
          className={`cbxa-tab${tab === "sizes" ? " is-active" : ""}`}
          onClick={() => setTab("sizes")}
        >
          <Ruler size={15} /> Размеры коробов
          <span className="cbxa-tab__count">{config.sizes.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "cost"}
          className={`cbxa-tab${tab === "cost" ? " is-active" : ""}`}
          onClick={() => setTab("cost")}
        >
          <Calculator size={15} /> Расчёт себестоимости
          <span className="cbxa-tab__count">β</span>
        </button>
      </div>

      {/* ── TAB: ОСНОВНЫЕ УСЛОВИЯ ──────────────────────────── */}
      {tab === "general" && (
        <div className="cbxa-panel">
          <div className="cbxa-panel__head">
            <h2 className="cbxa-panel__title">Заголовки, тираж, сроки и образец</h2>
          </div>

          <div className="cbxa-grid-2">
            <div className="cbxa-field">
              <label>Заголовок страницы</label>
              <input
                className="cbxa-input"
                value={config.general.pageTitle}
                onChange={(e) => updateGeneral("pageTitle", e.target.value)}
              />
            </div>
            <div className="cbxa-field">
              <label>Подпись о цене</label>
              <input
                className="cbxa-input"
                value={config.general.priceNote}
                onChange={(e) => updateGeneral("priceNote", e.target.value)}
              />
            </div>
          </div>

          <div className="cbxa-field">
            <label>Подзаголовок в первом экране</label>
            <textarea
              className="cbxa-textarea"
              value={config.general.heroSubtitle}
              onChange={(e) => updateGeneral("heroSubtitle", e.target.value)}
            />
          </div>

          <div className="cbxa-grid-3">
            <div className="cbxa-field">
              <label>Минимальный тираж (шт.)</label>
              <input
                className="cbxa-input"
                type="number"
                min={1}
                max={100000}
                value={config.general.minQty}
                onChange={(e) =>
                  updateGeneral("minQty", Math.max(1, Number(e.target.value) || 1))
                }
              />
            </div>
            <div className="cbxa-field">
              <label>Базовый объём для срока (шт.)</label>
              <input
                className="cbxa-input"
                type="number"
                min={1}
                max={100000}
                value={config.general.leadTimeQtyBase}
                onChange={(e) =>
                  updateGeneral(
                    "leadTimeQtyBase",
                    Math.max(1, Number(e.target.value) || 1)
                  )
                }
              />
            </div>
            <div className="cbxa-grid-2" style={{ gap: 10 }}>
              <div className="cbxa-field">
                <label>Обычно (дн.)</label>
                <input
                  className="cbxa-input"
                  type="number"
                  min={1}
                  max={90}
                  value={config.general.leadTimeNormalDays}
                  onChange={(e) =>
                    updateGeneral(
                      "leadTimeNormalDays",
                      Math.max(1, Number(e.target.value) || 1)
                    )
                  }
                />
              </div>
              <div className="cbxa-field">
                <label>При загрузке (дн.)</label>
                <input
                  className="cbxa-input"
                  type="number"
                  min={1}
                  max={180}
                  value={config.general.leadTimeBusyDays}
                  onChange={(e) =>
                    updateGeneral(
                      "leadTimeBusyDays",
                      Math.max(1, Number(e.target.value) || 1)
                    )
                  }
                />
              </div>
            </div>
          </div>

          <div className="cbxa-grid-3">
            <div className="cbxa-field">
              <label>Работа за обычную коробку, ₽/шт</label>
              <input
                className="cbxa-input"
                type="number"
                step="0.5"
                min={0}
                max={100000}
                value={config.general.workFeeRub ?? 2}
                onChange={(e) =>
                  updateGeneral("workFeeRub", Math.max(0, Number(e.target.value) || 0))
                }
              />
            </div>
            <div className="cbxa-field">
              <label>Работа за большую коробку, ₽/шт</label>
              <input
                className="cbxa-input"
                type="number"
                step="0.5"
                min={0}
                max={100000}
                value={config.general.bigWorkFeeRub ?? 10}
                onChange={(e) =>
                  updateGeneral("bigWorkFeeRub", Math.max(0, Number(e.target.value) || 0))
                }
              />
            </div>
            <div className="cbxa-field">
              <label>Большой считается размер от, мм (по любой стороне)</label>
              <input
                className="cbxa-input"
                type="number"
                step="1"
                min={0}
                max={100000}
                value={config.general.bigBoxThresholdMm ?? 400}
                onChange={(e) =>
                  updateGeneral(
                    "bigBoxThresholdMm",
                    Math.max(0, Number(e.target.value) || 0)
                  )
                }
              />
            </div>
          </div>

          <div className="cbxa-field">
            <label>Наценка к себестоимости коробки, % сверху (цена = себестоимость × (1 + %))</label>
            <input
              className="cbxa-input"
              type="number"
              step="1"
              min={-90}
              max={1000}
              value={config.general.priceMarginPct ?? 60}
              onChange={(e) =>
                updateGeneral("priceMarginPct", Number(e.target.value) || 0)
              }
            />
          </div>

          <div className="cbxa-field">
            <label>Текст блока сроков</label>
            <textarea
              className="cbxa-textarea"
              value={config.general.leadTimeNote}
              onChange={(e) => updateGeneral("leadTimeNote", e.target.value)}
            />
          </div>

          <div className="cbxa-field">
            <label>Заголовок предупреждения об образце</label>
            <input
              className="cbxa-input"
              value={config.general.samplePolicyTitle}
              onChange={(e) => updateGeneral("samplePolicyTitle", e.target.value)}
            />
          </div>

          <div className="cbxa-field">
            <label>Полный текст условия об образце</label>
            <textarea
              className="cbxa-textarea"
              value={config.general.samplePolicyText}
              onChange={(e) => updateGeneral("samplePolicyText", e.target.value)}
            />
          </div>

          <div className="cbxa-field">
            <label>Текст обязательного чекбокса перед отправкой заявки</label>
            <input
              className="cbxa-input"
              value={config.general.sampleCheckboxLabel}
              onChange={(e) =>
                updateGeneral("sampleCheckboxLabel", e.target.value)
              }
            />
          </div>

          <div className="cbxa-field">
            <label>Примечание под кнопкой отправки</label>
            <input
              className="cbxa-input"
              value={config.general.contactNote}
              onChange={(e) => updateGeneral("contactNote", e.target.value)}
            />
          </div>

          <div className="cbxa-disclaimer-preview">
            <strong>{config.general.samplePolicyTitle}</strong>
            {config.general.samplePolicyText}
          </div>
        </div>
      )}

      {/* ── TAB: FEFCO ─────────────────────────────────────── */}
      {tab === "fefco" && (
        <div className="cbxa-panel">
          <div className="cbxa-panel__head">
            <h2 className="cbxa-panel__title">Конструкции по каталогу FEFCO</h2>
            <button type="button" className="cbxa-btn cbxa-btn--primary" onClick={addFefco}>
              <Plus size={15} /> Добавить конструкцию
            </button>
          </div>

          <div className="cbxa-item-list">
            {config.fefcoTypes.map((item, idx) => {
              const previewUrl = toSameOriginMediaUrl(item.imageUrl);
              return (
                <div
                  key={item.id}
                  className={`cbxa-item${item.enabled ? "" : " is-disabled"}`}
                >
                  <div className="cbxa-item__bar">
                    <span className="cbxa-item__label">
                      FEFCO {item.code || "—"} · {item.name || "Без названия"}
                    </span>
                    <div className="cbxa-item__controls">
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 700, cursor: "pointer", marginRight: 6 }}>
                        <input
                          type="checkbox"
                          checked={item.enabled}
                          onChange={(e) =>
                            updateFefco(item.id, { enabled: e.target.checked })
                          }
                        />
                        Показывать
                      </label>
                      <button
                        type="button"
                        className="cbxa-btn cbxa-btn--icon"
                        disabled={idx === 0}
                        aria-label="Выше"
                        onClick={() =>
                          updateConfig((prev) => ({
                            ...prev,
                            fefcoTypes: moveItem(prev.fefcoTypes, idx, -1),
                          }))
                        }
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="cbxa-btn cbxa-btn--icon"
                        disabled={idx === config.fefcoTypes.length - 1}
                        aria-label="Ниже"
                        onClick={() =>
                          updateConfig((prev) => ({
                            ...prev,
                            fefcoTypes: moveItem(prev.fefcoTypes, idx, 1),
                          }))
                        }
                      >
                        <ArrowDown size={14} />
                      </button>
                      <button
                        type="button"
                        className="cbxa-btn cbxa-btn--icon cbxa-btn--danger"
                        aria-label="Удалить"
                        onClick={() =>
                          updateConfig((prev) => ({
                            ...prev,
                            fefcoTypes: prev.fefcoTypes.filter((f) => f.id !== item.id),
                          }))
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  <div className="cbxa-fefco-layout">
                    <div>
                      <div className="cbxa-preview-box">
                        {previewUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={previewUrl} alt={`FEFCO ${item.code}`} />
                        ) : (
                          <FefcoFallbackDiagram code={item.code || "FEFCO"} />
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <label
                          className="cbxa-btn"
                          style={{
                            flex: 1,
                            justifyContent: "center",
                            opacity: uploadingId === item.id ? 0.65 : 1,
                            pointerEvents: uploadingId === item.id ? "none" : "auto",
                          }}
                        >
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp,image/gif"
                            style={{ display: "none" }}
                            onChange={(e) => {
                              const file = e.target.files?.[0] ?? null;
                              if (file) setCropTarget({ item, file });
                              e.target.value = "";
                            }}
                          />
                          {uploadingId === item.id ? (
                            <Loader2 size={14} className="animate-spin" />
                          ) : (
                            <Upload size={14} />
                          )}
                          {uploadingId === item.id ? "Загрузка..." : "Загрузить фото"}
                        </label>
                        {item.imageUrl && (
                          <button
                            type="button"
                            className="cbxa-btn cbxa-btn--icon cbxa-btn--danger"
                            aria-label="Убрать фото"
                            title="Убрать фото"
                            onClick={() => void handleClearFefcoImage(item)}
                          >
                            <X size={14} />
                          </button>
                        )}
                      </div>
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      <div className="cbxa-grid-2">
                        <div className="cbxa-field">
                          <label>Код FEFCO</label>
                          <input
                            className="cbxa-input"
                            placeholder="0427"
                            value={item.code}
                            onChange={(e) =>
                              updateFefco(item.id, { code: e.target.value })
                            }
                          />
                        </div>
                        <div className="cbxa-field">
                          <label>Название конструкции</label>
                          <input
                            className="cbxa-input"
                            value={item.name}
                            onChange={(e) =>
                              updateFefco(item.id, { name: e.target.value })
                            }
                          />
                        </div>
                      </div>
                      <div className="cbxa-field">
                        <label>Штанцы из CAD для 3D-модели (можно несколько вариантов)</label>
                        {(item.dieVariants ?? []).map((variant, vi, arr) => (
                          <div
                            key={variant.id}
                            style={{ display: "flex", gap: 8, alignItems: "flex-end", marginBottom: 8 }}
                          >
                            <div className="cbxa-field" style={{ flex: 1, margin: 0 }}>
                              <label>Название варианта</label>
                              <input
                                className="cbxa-input"
                                placeholder="Напр., закрывание замком"
                                value={variant.label}
                                onChange={(e) =>
                                  updateFefcoVariants(item.id, (vs) =>
                                    vs.map((v) =>
                                      v.id === variant.id ? { ...v, label: e.target.value } : v
                                    )
                                  )
                                }
                              />
                            </div>
                            <div className="cbxa-field" style={{ flex: 2, margin: 0 }}>
                              <label>Штанц</label>
                              <select
                                className="cbxa-input"
                                value={variant.dieId || ""}
                                onChange={(e) =>
                                  updateFefcoVariants(item.id, (vs) =>
                                    vs.map((v) =>
                                      v.id === variant.id ? { ...v, dieId: e.target.value } : v
                                    )
                                  )
                                }
                              >
                                <option value="">Выберите штанц</option>
                                {variant.dieId && !boundDies.some((d) => d.id === variant.dieId) && (
                                  <option value={variant.dieId}>
                                    Привязанный штанц не найден в базе
                                  </option>
                                )}
                                {boundDies.map((d) => (
                                  <option key={d.id} value={d.id}>
                                    {d.name} · {Math.round(d.w)}×{Math.round(d.h)} мм
                                    {d.summary?.fefco ? ` · FEFCO ${d.summary.fefco}` : ""}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div style={{ display: "flex", gap: 4, paddingBottom: 2 }}>
                              <button
                                type="button"
                                className="cbxa-btn cbxa-btn--icon"
                                disabled={vi === 0}
                                aria-label="Вариант выше"
                                onClick={() =>
                                  updateFefcoVariants(item.id, (vs) => {
                                    const next = [...vs];
                                    [next[vi], next[vi - 1]] = [next[vi - 1], next[vi]];
                                    return next;
                                  })
                                }
                              >
                                <ArrowUp size={14} />
                              </button>
                              <button
                                type="button"
                                className="cbxa-btn cbxa-btn--icon"
                                disabled={vi === arr.length - 1}
                                aria-label="Вариант ниже"
                                onClick={() =>
                                  updateFefcoVariants(item.id, (vs) => {
                                    const next = [...vs];
                                    [next[vi], next[vi + 1]] = [next[vi + 1], next[vi]];
                                    return next;
                                  })
                                }
                              >
                                <ArrowDown size={14} />
                              </button>
                              <button
                                type="button"
                                className="cbxa-btn cbxa-btn--icon cbxa-btn--danger"
                                aria-label="Убрать вариант"
                                onClick={() =>
                                  updateFefcoVariants(item.id, (vs) =>
                                    vs.filter((v) => v.id !== variant.id)
                                  )
                                }
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </div>
                        ))}
                        <button
                          type="button"
                          className="cbxa-btn"
                          onClick={() => addDieVariant(item.id)}
                        >
                          <Plus size={15} /> Добавить вариант штанца
                        </button>
                        <span style={{ fontSize: 12, color: "var(--adm-ink-muted, #6b7280)" }}>
                          Развёртка выбранного варианта строится в 3D-модель этой
                          конструкции на странице заказа — клиент может выбрать
                          вариант, модель меняется сразу (размеры клиента
                          переносятся на развёртку автоматически). Без вариантов —
                          шаблон CAD или 2D-схема.
                        </span>
                      </div>

                      <div className="cbxa-field">
                        <label>Описание</label>
                        <textarea
                          className="cbxa-textarea"
                          value={item.description}
                          onChange={(e) =>
                            updateFefco(item.id, { description: e.target.value })
                          }
                        />
                      </div>

                      <div className="cbxa-grid-2">
                        <div className="cbxa-field">
                          <label>Подходит для</label>
                          <input
                            className="cbxa-input"
                            placeholder="Косметика, подарки, доставка"
                            value={item.bestFor}
                            onChange={(e) =>
                              updateFefco(item.id, { bestFor: e.target.value })
                            }
                          />
                        </div>
                        <div className="cbxa-field">
                          <label>Короткая особенность</label>
                          <input
                            className="cbxa-input"
                            placeholder="Сборка без клея и скотча"
                            value={item.assemblyNote}
                            onChange={(e) =>
                              updateFefco(item.id, {
                                assemblyNote: e.target.value,
                              })
                            }
                          />
                        </div>
                      </div>

                      <div className="cbxa-field">
                        <label>Прямой URL картинки примера (опционально, если без загрузки)</label>
                        <input
                          className="cbxa-input"
                          placeholder="/images/fefco/fefco-0427.jpg или https://..."
                          value={item.imageUrl}
                          onChange={(e) =>
                            updateFefco(item.id, {
                              imageUrl: e.target.value,
                              imagePublicId: "",
                            })
                          }
                        />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── TAB: ТИПЫ КАРТОНА ──────────────────────────────── */}
      {tab === "cardboards" && (
        <div className="cbxa-panel">
          <div className="cbxa-panel__head">
            <h2 className="cbxa-panel__title">Типы и марки гофрокартона</h2>
            <button
              type="button"
              className="cbxa-btn cbxa-btn--primary"
              onClick={addCardboard}
            >
              <Plus size={15} /> Добавить картон
            </button>
          </div>

          <div className="cbxa-item-list">
            {config.cardboards.map((item, idx) => (
              <div
                key={item.id}
                className={`cbxa-item${item.enabled ? "" : " is-disabled"}`}
              >
                <div className="cbxa-item__bar">
                  <span className="cbxa-item__label">
                    {item.code || "Марка"} — {item.name || "Без названия"}
                  </span>
                  <div className="cbxa-item__controls">
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 700, cursor: "pointer", marginRight: 6 }}>
                      <input
                        type="checkbox"
                        checked={item.enabled}
                        onChange={(e) =>
                          updateCardboard(item.id, { enabled: e.target.checked })
                        }
                      />
                      Показывать
                    </label>
                    <button
                      type="button"
                      className="cbxa-btn cbxa-btn--icon"
                      disabled={idx === 0}
                      aria-label="Выше"
                      onClick={() =>
                        updateConfig((prev) => ({
                          ...prev,
                          cardboards: moveItem(prev.cardboards, idx, -1),
                        }))
                      }
                    >
                      <ArrowUp size={14} />
                    </button>
                    <button
                      type="button"
                      className="cbxa-btn cbxa-btn--icon"
                      disabled={idx === config.cardboards.length - 1}
                      aria-label="Ниже"
                      onClick={() =>
                        updateConfig((prev) => ({
                          ...prev,
                          cardboards: moveItem(prev.cardboards, idx, 1),
                        }))
                      }
                    >
                      <ArrowDown size={14} />
                    </button>
                    <button
                      type="button"
                      className="cbxa-btn cbxa-btn--icon cbxa-btn--danger"
                      aria-label="Удалить"
                      onClick={() =>
                        updateConfig((prev) => ({
                          ...prev,
                          cardboards: prev.cardboards.filter((c) => c.id !== item.id),
                        }))
                      }
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                <div className="cbxa-grid-3">
                  <div className="cbxa-field">
                    <label>Код / марка</label>
                    <input
                      className="cbxa-input"
                      placeholder="Т-23 Е"
                      value={item.code}
                      onChange={(e) =>
                        updateCardboard(item.id, { code: e.target.value })
                      }
                    />
                  </div>
                  <div className="cbxa-field">
                    <label>Название</label>
                    <input
                      className="cbxa-input"
                      value={item.name}
                      onChange={(e) =>
                        updateCardboard(item.id, { name: e.target.value })
                      }
                    />
                  </div>
                  <div className="cbxa-field">
                    <label>Бейдж (опционально)</label>
                    <input
                      className="cbxa-input"
                      placeholder="Популярный"
                      value={item.badge}
                      onChange={(e) =>
                        updateCardboard(item.id, { badge: e.target.value })
                      }
                    />
                  </div>
                </div>

                <div className="cbxa-grid-3">
                  <div className="cbxa-field">
                    <label>Профиль (E, B, C, BC...)</label>
                    <input
                      className="cbxa-input"
                      value={item.flute}
                      onChange={(e) =>
                        updateCardboard(item.id, { flute: e.target.value })
                      }
                    />
                  </div>
                  <div className="cbxa-field">
                    <label>Слои / толщина</label>
                    <input
                      className="cbxa-input"
                      placeholder="3 слоя (~1,5 мм)"
                      value={item.layers}
                      onChange={(e) =>
                        updateCardboard(item.id, { layers: e.target.value })
                      }
                    />
                  </div>
                  <div className="cbxa-field">
                    <label>Цвет (Бурый / Белый)</label>
                    <input
                      className="cbxa-input"
                      value={item.color}
                      onChange={(e) =>
                        updateCardboard(item.id, { color: e.target.value })
                      }
                    />
                  </div>
                </div>

                <div className="cbxa-grid-3">
                  <div className="cbxa-field">
                    <label>Толщина картона, мм (для 3D-модели)</label>
                    <input
                      className="cbxa-input"
                      type="number"
                      step="0.1"
                      min={0}
                      max={50}
                      value={item.thicknessMm ?? 0}
                      onChange={(e) =>
                        updateCardboard(item.id, {
                          thicknessMm: Number(e.target.value) || 0,
                        })
                      }
                    />
                  </div>
                  <div className="cbxa-field">
                    <label>Ширина листа, мм (стандарт)</label>
                    <input
                      className="cbxa-input"
                      type="number"
                      step="1"
                      min={0}
                      max={100000}
                      value={item.sheetWidthMm ?? 0}
                      onChange={(e) =>
                        updateCardboard(item.id, {
                          sheetWidthMm: Number(e.target.value) || 0,
                        })
                      }
                    />
                  </div>
                  <div className="cbxa-field">
                    <label>Длина листа, мм (стандарт)</label>
                    <input
                      className="cbxa-input"
                      type="number"
                      step="1"
                      min={0}
                      max={100000}
                      value={item.sheetLengthMm ?? 0}
                      onChange={(e) =>
                        updateCardboard(item.id, {
                          sheetLengthMm: Number(e.target.value) || 0,
                        })
                      }
                    />
                  </div>
                </div>

                <div className="cbxa-grid-2">
                  <div className="cbxa-field">
                    <label>Цена стандартного листа, ₽ (для расчёта по листу)</label>
                    <input
                      className="cbxa-input"
                      type="number"
                      step="1"
                      min={0}
                      max={10000000}
                      value={item.sheetPriceRub ?? 0}
                      onChange={(e) =>
                        updateCardboard(item.id, {
                          sheetPriceRub: Number(e.target.value) || 0,
                        })
                      }
                    />
                  </div>
                  <div className="cbxa-field">
                    <label>Цена за м² (считается сама: цена листа ÷ площадь)</label>
                    <input
                      className="cbxa-input"
                      value={
                        effectiveCustomBoxPricePerM2Rub(item) > 0
                          ? `${effectiveCustomBoxPricePerM2Rub(item).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ₽/м²`
                          : "—"
                      }
                      readOnly
                    />
                  </div>
                </div>
                <p style={{ fontSize: 12.5, margin: "2px 0 0", color: "var(--cbxa-muted, #5b6b62)" }}>
                  Наценка за картон считается автоматически по цене за м²: эта марка дороже самой
                  дешёвой на{" "}
                  <strong>
                    +{autoCustomBoxCardboardMarkupPct(item, config.cardboards).toLocaleString("ru-RU", { maximumFractionDigits: 1 })}%
                  </strong>
                  {effectiveCustomBoxPricePerM2Rub(item) > 0
                    ? ""
                    : " (задайте цену листа, чтобы наценка считалась)"}
                  .
                </p>

                <div className="cbxa-field">
                  <label>Наценка за марку картона, % к цене</label>
                  <input
                    className="cbxa-input"
                    type="number"
                    step="0.5"
                    min={-90}
                    max={1000}
                    value={item.markupPct ?? 0}
                    onChange={(e) =>
                      updateCardboard(item.id, {
                        markupPct: Number(e.target.value) || 0,
                      })
                    }
                  />
                </div>

                <div className="cbxa-field">
                  <label>Описание</label>
                  <textarea
                    className="cbxa-textarea"
                    value={item.description}
                    onChange={(e) =>
                      updateCardboard(item.id, { description: e.target.value })
                    }
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── TAB: РАЗМЕРЫ ───────────────────────────────────── */}
      {tab === "sizes" && (
        <div className="cbxa-panel">
          <div className="cbxa-panel__head">
            <h2 className="cbxa-panel__title">Доступные размеры коробов</h2>
            <button type="button" className="cbxa-btn cbxa-btn--primary" onClick={addSize}>
              <Plus size={15} /> Добавить размер
            </button>
          </div>

          <label className="cbxa-toggle-row">
            <input
              type="checkbox"
              checked={config.general.allowCustomSize}
              onChange={(e) => updateGeneral("allowCustomSize", e.target.checked)}
            />
            Разрешить клиенту вводить свой размер коробки (Д × Ш × В в мм)
          </label>

          {config.general.allowCustomSize && (
            <>
              <div className="cbxa-field">
                <label>Подсказка под полями своего размера</label>
                <input
                  className="cbxa-input"
                  value={config.general.customSizeHint}
                  onChange={(e) => updateGeneral("customSizeHint", e.target.value)}
                />
              </div>
              <div className="cbxa-field">
                <label>Наценка за свой размер (не пресет), ₽/шт</label>
                <input
                  className="cbxa-input"
                  type="number"
                  step="1"
                  min={-100000}
                  max={100000}
                  value={config.general.customSizeMarkupRub ?? 0}
                  onChange={(e) =>
                    updateGeneral("customSizeMarkupRub", Number(e.target.value) || 0)
                  }
                />
              </div>
            </>
          )}

          <div className="cbxa-item-list">
            {config.sizes.map((item, idx) => (
              <div
                key={item.id}
                className={`cbxa-item${item.enabled ? "" : " is-disabled"}`}
              >
                <div className="cbxa-item__bar">
                  <span className="cbxa-item__label">
                    {item.label || `${item.lengthMm} × ${item.widthMm} × ${item.heightMm} мм`}
                  </span>
                  <div className="cbxa-item__controls">
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 700, cursor: "pointer", marginRight: 6 }}>
                      <input
                        type="checkbox"
                        checked={item.enabled}
                        onChange={(e) =>
                          updateSize(item.id, { enabled: e.target.checked })
                        }
                      />
                      Показывать
                    </label>
                    <button
                      type="button"
                      className="cbxa-btn cbxa-btn--icon"
                      disabled={idx === 0}
                      aria-label="Выше"
                      onClick={() =>
                        updateConfig((prev) => ({
                          ...prev,
                          sizes: moveItem(prev.sizes, idx, -1),
                        }))
                      }
                    >
                      <ArrowUp size={14} />
                    </button>
                    <button
                      type="button"
                      className="cbxa-btn cbxa-btn--icon"
                      disabled={idx === config.sizes.length - 1}
                      aria-label="Ниже"
                      onClick={() =>
                        updateConfig((prev) => ({
                          ...prev,
                          sizes: moveItem(prev.sizes, idx, 1),
                        }))
                      }
                    >
                      <ArrowDown size={14} />
                    </button>
                    <button
                      type="button"
                      className="cbxa-btn cbxa-btn--icon cbxa-btn--danger"
                      aria-label="Удалить"
                      onClick={() =>
                        updateConfig((prev) => ({
                          ...prev,
                          sizes: prev.sizes.filter((s) => s.id !== item.id),
                        }))
                      }
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                <div className="cbxa-grid-3">
                  <div className="cbxa-field">
                    <label>Длина (мм)</label>
                    <input
                      className="cbxa-input"
                      type="number"
                      min={10}
                      max={3000}
                      value={item.lengthMm}
                      onChange={(e) =>
                        updateSize(item.id, {
                          lengthMm: Math.max(10, Number(e.target.value) || 10),
                        })
                      }
                    />
                  </div>
                  <div className="cbxa-field">
                    <label>Ширина (мм)</label>
                    <input
                      className="cbxa-input"
                      type="number"
                      min={10}
                      max={3000}
                      value={item.widthMm}
                      onChange={(e) =>
                        updateSize(item.id, {
                          widthMm: Math.max(10, Number(e.target.value) || 10),
                        })
                      }
                    />
                  </div>
                  <div className="cbxa-field">
                    <label>Высота (мм)</label>
                    <input
                      className="cbxa-input"
                      type="number"
                      min={10}
                      max={2000}
                      value={item.heightMm}
                      onChange={(e) =>
                        updateSize(item.id, {
                          heightMm: Math.max(10, Number(e.target.value) || 10),
                        })
                      }
                    />
                  </div>
                </div>

                <div className="cbxa-grid-2">
                  <div className="cbxa-field">
                    <label>Отображаемая подпись</label>
                    <input
                      className="cbxa-input"
                      value={item.label}
                      onChange={(e) =>
                        updateSize(item.id, { label: e.target.value })
                      }
                    />
                  </div>
                  <div className="cbxa-field">
                    <label>Для чего подходит (подсказка)</label>
                    <input
                      className="cbxa-input"
                      placeholder="Косметика, наборы, маркетплейсы"
                      value={item.description}
                      onChange={(e) =>
                        updateSize(item.id, { description: e.target.value })
                      }
                    />
                  </div>
                </div>

                <div className="cbxa-field">
                  <label>Наценка за этот размер, ₽/шт</label>
                  <input
                    className="cbxa-input"
                    type="number"
                    step="1"
                    min={-100000}
                    max={100000}
                    value={item.markupRub ?? 0}
                    onChange={(e) =>
                      updateSize(item.id, {
                        markupRub: Number(e.target.value) || 0,
                      })
                    }
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── TAB: РАСЧЁТ СЕБЕСТОИМОСТИ (β) ─────────────────── */}
      {tab === "cost" && (
        <div className="cbxa-panel">
          <div className="cbxa-panel__head">
            <h2 className="cbxa-panel__title">Расчёт себестоимости коробки (β)</h2>
          </div>
          <p style={{ fontSize: 13, lineHeight: 1.55, color: "var(--cbxa-muted, #5b6b62)", marginTop: 0 }}>
            Бета-проверка цены по листу: выберите марку картона и конструкцию, введите размер —
            модель соберётся, развёртка автоматически разложится на стандартный лист марки, и
            покажется себестоимость (материал по цене листа + работа за штуку, для больших
            коробок — повышенная), авто-наценка за картон по цене за м² и наценка к
            себестоимости сверху. Когда у марки заданы стандартный лист и его цена, такая же
            цена автоматически подставляется клиенту на сайте (диапазоном +5 ₽ вверх).
          </p>
          <CostCalculator config={config} />
        </div>
      )}

      {cropTarget && (
        <ImageCropModal
          file={cropTarget.file}
          title={`Кадрирование фото FEFCO ${cropTarget.item.code || ""}`.trim()}
          onCancel={() => setCropTarget(null)}
          onConfirm={(cropped) => {
            const { item } = cropTarget;
            setCropTarget(null);
            void handleUploadFefcoImage(item, cropped);
          }}
        />
      )}
    </div>
  );
}


/** Бета-калькулятор себестоимости: размер → 3D-модель → раскладка на лист → цена. */
function CostCalculator({ config }: { config: CustomBoxesConfig }) {
  const cardboards = config.cardboards.filter((c) => c.enabled);
  const fefcos = config.fefcoTypes.filter((f) => f.enabled);
  const [cardboardId, setCardboardId] = useState("");
  const [fefcoId, setFefcoId] = useState("");
  const [dims, setDims] = useState({ l: "320", w: "240", h: "120" });
  const [blank, setBlank] = useState<{ key: string; w: number; h: number } | null>(null);
  const [dieModel, setDieModel] = useState<BoxDieModel | null>(null);

  const cardboard = cardboards.find((c) => c.id === cardboardId) ?? cardboards[0] ?? null;
  const fefco = fefcos.find((f) => f.id === fefcoId) ?? fefcos[0] ?? null;
  const L = Math.max(0, Number(dims.l) || 0);
  const W = Math.max(0, Number(dims.w) || 0);
  const H = Math.max(0, Number(dims.h) || 0);
  const thickness =
    cardboard && cardboard.thicknessMm > 0
      ? cardboard.thicknessMm
      : String(cardboard?.flute || "").toUpperCase().includes("E")
        ? 1.5
        : String(cardboard?.flute || "").toUpperCase().includes("C")
          ? 4
          : 3;
  const lightCardboard = cardboard
    ? isLightCardboardColor(cardboard.color || "") ||
      /бел/i.test(`${cardboard.name || ""} ${cardboard.code || ""} ${cardboard.color || ""}`)
    : false;

  const [variantId, setVariantId] = useState("");
  const fefcoVariants = fefco?.dieVariants ?? [];
  const calcVariant =
    fefcoVariants.find((v) => v.id === variantId) ?? fefcoVariants[0] ?? null;
  const calcDieId = calcVariant?.dieId || fefco?.dieId || "";
  const blankKey = `${fefco?.id ?? ""}|${calcDieId}|${cardboard?.id ?? ""}|${L}x${W}x${H}|${thickness}`;

  // Привязанные штанцы конструкции — как на сайте, модель строится по ним.
  useEffect(() => {
    let cancelled = false;
    setDieModel(null);
    if (!calcDieId) return;
    openDie(calcDieId)
      .then((draft) => {
        if (cancelled) return;
        const ents = drawingToCadEnts(draft.source);
        if (ents.length) {
          setDieModel({ name: draft.name || calcDieId, ents });
        }
      })
      .catch(() => {
        /* штанцы не открылись — модель соберётся по шаблону FEFCO */
      });
    return () => {
      cancelled = true;
    };
  }, [calcDieId]);

  useEffect(() => {
    setBlank(null);
  }, [blankKey]);

  const isPresetSize = config.sizes.some(
    (s) => s.enabled && s.lengthMm === L && s.widthMm === W && s.heightMm === H,
  );
  const sizeMarkupRub = isPresetSize ? 0 : (config.general.customSizeMarkupRub ?? 0);

  const pricePerM2 = cardboard ? effectiveCustomBoxPricePerM2Rub(cardboard) : 0;
  const cost =
    cardboard &&
    blank &&
    blank.key === blankKey &&
    pricePerM2 > 0 &&
    cardboard.sheetWidthMm > 0 &&
    cardboard.sheetLengthMm > 0
      ? calculateCustomBoxCost({
          blankW: blank.w,
          blankH: blank.h,
          sheetWidthMm: cardboard.sheetWidthMm,
          sheetLengthMm: cardboard.sheetLengthMm,
          pricePerM2Rub: pricePerM2,
          lengthMm: L,
          widthMm: W,
          heightMm: H,
          workFeeRub: config.general.workFeeRub,
          bigWorkFeeRub: config.general.bigWorkFeeRub,
          bigBoxThresholdMm: config.general.bigBoxThresholdMm,
          markupPct: autoCustomBoxCardboardMarkupPct(cardboard, config.cardboards),
          marginPct: config.general.priceMarginPct ?? 60,
          sizeMarkupRub,
        })
      : null;

  const fmt = (n: number) =>
    n.toLocaleString("ru-RU", { maximumFractionDigits: 2 });

  if (!cardboard || !fefco) {
    return <p>Нет включённых марок картона или конструкций FEFCO.</p>;
  }

  return (
    <div>
      <div className="cbxa-grid-3">
        <div className="cbxa-field">
          <label>Марка картона</label>
          <select
            className="cbxa-input"
            value={cardboard.id}
            onChange={(e) => setCardboardId(e.target.value)}
          >
            {cardboards.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code || "Марка"} — {c.name || "Без названия"}
              </option>
            ))}
          </select>
        </div>
        <div className="cbxa-field">
          <label>Конструкция FEFCO</label>
          <select
            className="cbxa-input"
            value={fefco.id}
            onChange={(e) => setFefcoId(e.target.value)}
          >
            {fefcos.map((f) => (
              <option key={f.id} value={f.id}>
                FEFCO {f.code || "—"} — {f.name || "Без названия"}
                {f.dieVariants?.length || f.dieId ? " (свои штанцы)" : ""}
              </option>
            ))}
          </select>
        </div>
        {fefcoVariants.length > 1 && (
          <div className="cbxa-field">
            <label>Вариант конструкции</label>
            <select
              className="cbxa-input"
              value={calcVariant?.id ?? ""}
              onChange={(e) => setVariantId(e.target.value)}
            >
              {fefcoVariants.map((v, vi) => (
                <option key={v.id} value={v.id}>
                  {v.label?.trim() || `Вариант ${vi + 1}`}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="cbxa-field">
          <label>Толщина картона, мм</label>
          <input className="cbxa-input" value={thickness} readOnly />
        </div>
      </div>

      <div className="cbxa-grid-3">
        <div className="cbxa-field">
          <label>Длина L, мм</label>
          <input
            className="cbxa-input"
            type="number"
            min={0}
            value={dims.l}
            onChange={(e) => setDims((d) => ({ ...d, l: e.target.value }))}
          />
        </div>
        <div className="cbxa-field">
          <label>Ширина W, мм</label>
          <input
            className="cbxa-input"
            type="number"
            min={0}
            value={dims.w}
            onChange={(e) => setDims((d) => ({ ...d, w: e.target.value }))}
          />
        </div>
        <div className="cbxa-field">
          <label>Высота H, мм</label>
          <input
            className="cbxa-input"
            type="number"
            min={0}
            value={dims.h}
            onChange={(e) => setDims((d) => ({ ...d, h: e.target.value }))}
          />
        </div>
      </div>

      <div style={{ height: 360, borderRadius: 12, overflow: "hidden", marginTop: 8 }}>
        <BoxModelViewer
          code={fefco.code}
          dieModel={dieModel}
          L={L}
          W={W}
          H={H}
          thicknessMm={thickness}
          lightCardboard={lightCardboard}
          onBlank={(w, h) => setBlank({ key: blankKey, w, h })}
        />
      </div>

      <div style={{ marginTop: 14, fontSize: 14, lineHeight: 1.7 }}>
        {!(pricePerM2 > 0) || !(cardboard.sheetWidthMm > 0) || !(cardboard.sheetLengthMm > 0) ? (
          <p style={{ margin: 0 }}>
            У марки «{cardboard.code}» не заданы стандартный лист или цена листа — заполните их во
            вкладке «Типы картона», чтобы включился расчёт по листу (цена за м² посчитается сама).
          </p>
        ) : blank && blank.key === blankKey ? (
          cost ? (
            <>
              <div>
                Развёртка: <strong>{fmt(blank.w)} × {fmt(blank.h)} мм</strong> · лист{" "}
                <strong>{cardboard.sheetWidthMm} × {cardboard.sheetLengthMm} мм</strong>
                {cardboard.sheetPriceRub > 0 ? <> за <strong>{fmt(cardboard.sheetPriceRub)} ₽</strong> ({fmt(pricePerM2)} ₽/м²)</> : null}
                {" "}— помещается <strong>{cost.perSheet} шт.</strong> (заполнение листа{" "}
                {cost.utilization.toFixed(1).replace(".", ",")}%).
              </div>
              <div>
                Материал: {fmt(cost.sheetPriceRub)} ₽/лист ÷ {cost.perSheet} ={" "}
                <strong>{fmt(cost.materialRub)} ₽/шт</strong>
              </div>
              <div>
                Работа: <strong>{fmt(cost.workRub)} ₽/шт</strong>
                {cost.isBigBox ? " (большая коробка)" : ""}
              </div>
              <div>
                Себестоимость: <strong>{fmt(cost.costRub)} ₽/шт</strong>
                {cost.cardboardMarkupPct ? (
                  <> · картон дороже базы +{fmt(cost.cardboardMarkupPct)}% (+{fmt(cost.cardboardMarkupRub)} ₽)</>
                ) : null}
                {sizeMarkupRub ? (
                  <> · наценка за размер +{fmt(sizeMarkupRub)} ₽</>
                ) : null}
              </div>
              <div style={{ fontSize: 17 }}>
                Наценка к себестоимости +{cost.marginPct}% (+{fmt(cost.marginRub)} ₽) → цена:{" "}
                <strong>{fmt(cost.totalRub)} ₽/шт</strong> — клиенту покажем{" "}
                <strong>
                  {cost.clientMinRub.toLocaleString("ru-RU")}–{cost.clientMaxRub.toLocaleString("ru-RU")} ₽
                </strong>
                .
              </div>
            </>
          ) : (
            <p style={{ margin: 0 }}>
              Развёртка {fmt(blank.w)} × {fmt(blank.h)} мм не помещается на лист{" "}
              {cardboard.sheetWidthMm} × {cardboard.sheetLengthMm} мм — уменьшите размер коробки.
            </p>
          )
        ) : (
          <p style={{ margin: 0 }}>Модель строит развёртку под размер…</p>
        )}
      </div>
    </div>
  );
}
