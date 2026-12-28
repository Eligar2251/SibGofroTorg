"use client";

// =========================================================
// FILE: src/components/custom-boxes/CustomBoxesLanding.tsx
// Интерактивная клиентская часть закрытой страницы
// «Изготовление самосборных коробов на заказ».
// =========================================================

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Loader2,
  Maximize2,
  MessageSquareText,
  PackageOpen,
  Phone,
  Send,
  X,
} from "lucide-react";
import {
  buildCustomBoxOrderPayload,
  isLightCardboardColor,
  type CustomBoxFefcoOption,
  type CustomBoxesConfig,
} from "@/lib/custom-boxes";
import {
  autoCustomBoxCardboardMarkupPct,
  calculateCustomBoxCost,
  effectiveCustomBoxPricePerM2Rub,
  estimateCustomBoxPrice,
  formatCustomBoxPriceRange,
  type CatalogBoxPriceInput,
  type CustomBoxCostResult,
  type CustomBoxPriceEstimate,
} from "@/lib/custom-box-price";
import { toSameOriginMediaUrl } from "@/lib/media";
import { digitsPhone, formatPhoneMask } from "@/lib/phone-mask";
import { ConsentCheckbox, ConsentNote } from "@/components/forms/ConsentCheckbox";
import { FefcoFallbackDiagram } from "@/components/custom-boxes/FefcoFallbackDiagram";
import { BoxModelViewer, type BoxDieModel } from "@/components/custom-boxes/BoxModelViewer";
import { useSiteSettings } from "@/hooks/use-site-settings";

function safeUrl(raw: string | undefined): string | null {
  const value = String(raw || "").trim();
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    return new URL(value).toString();
  } catch {
    return null;
  }
}

function FefcoVisual({
  item,
  onBroken,
  broken,
}: {
  item: CustomBoxFefcoOption;
  onBroken: () => void;
  broken: boolean;
}) {
  const src = toSameOriginMediaUrl(item.imageUrl);
  if (!src || broken) {
    return <FefcoFallbackDiagram code={item.code} />;
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={`FEFCO ${item.code} — ${item.name}`}
      loading="lazy"
      decoding="async"
      onError={onBroken}
    />
  );
}

const COMM_OPTIONS = [
  { id: "call", label: "Звонок" },
  { id: "max", label: "MAX" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "email", label: "Email" },
] as const;

type CommOption = (typeof COMM_OPTIONS)[number]["id"];

export function CustomBoxesLanding({
  config,
  boxPriceCatalog = [],
  sizeFefcoMap = {},
  dieModels = {},
}: {
  config: CustomBoxesConfig;
  /** Коробки нашего прайса (каталога) с габаритами и ценами — для примерной цены. */
  boxPriceCatalog?: CatalogBoxPriceInput[];
  /** Номера FEFCO по id пресета размера (из реестра штанцформ). */
  sizeFefcoMap?: Record<string, string>;
  /** Развёртки штанцев из CAD по id штанца (все варианты конструкций FEFCO). */
  dieModels?: Record<string, BoxDieModel | null | undefined>;
}) {
  const { general } = config;
  const { phone, phoneHref, messengerBanner } = useSiteSettings();
  const maxUrl = safeUrl(messengerBanner.max?.url);

  const activeFefco = useMemo(
    () => config.fefcoTypes.filter((item) => item.enabled),
    [config.fefcoTypes]
  );
  const activeCardboards = useMemo(
    () => config.cardboards.filter((item) => item.enabled),
    [config.cardboards]
  );
  const activeSizes = useMemo(
    () => config.sizes.filter((item) => item.enabled),
    [config.sizes]
  );

  const [selectedFefcoId, setSelectedFefcoId] = useState<string>(
    activeFefco[0]?.id ?? ""
  );
  const [selectedCardboardId, setSelectedCardboardId] = useState<string>(
    activeCardboards[0]?.id ?? ""
  );
  const [sizeMode, setSizeMode] = useState<"preset" | "custom">(
    activeSizes.length > 0 ? "preset" : "custom"
  );
  const [selectedSizeId, setSelectedSizeId] = useState<string>(
    activeSizes[0]?.id ?? ""
  );
  const [customL, setCustomL] = useState("");
  const [customW, setCustomW] = useState("");
  const [customH, setCustomH] = useState("");

  const [quantity, setQuantity] = useState<string>(String(general.minQty));
  const [customerName, setCustomerName] = useState("");
  const [phoneValue, setPhoneValue] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [commChannel, setCommChannel] = useState<CommOption>("call");
  const [userComment, setUserComment] = useState("");

  const [sampleAck, setSampleAck] = useState(false);
  const [sampleError, setSampleError] = useState(false);
  const [consent, setConsent] = useState(false);
  const [consentError, setConsentError] = useState(false);

  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [zoomItem, setZoomItem] = useState<CustomBoxFefcoOption | null>(null);

  const [formState, setFormState] = useState<
    "idle" | "loading" | "success" | "error"
  >("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const [submittedInfo, setSubmittedInfo] = useState<{
    orderId: string | null;
    fefco: string;
    size: string;
    cardboard: string;
    qty: number;
  } | null>(null);

  // Мастер выбора: 1 Конструкция → 2 Размер → 3 Картон и тираж →
  // 4 Модель, характеристики, цена и заявка.
  const [step, setStep] = useState(1);
  const [maxStep, setMaxStep] = useState(1);
  const wizardRef = useRef<HTMLDivElement | null>(null);

  // Мастер — гибкая секция страницы (без фиксированного окна и внутренней
  // прокрутки): высота подстраивается под шаг, ничего не обрезается.
  // При смене шага камера плавно уходит к началу секции, поэтому каждый
  // шаг открывается с заголовка и целиком в кадре, а положение секции
  // не прыгает между шагами.
  function scrollWizardToTop() {
    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    wizardRef.current?.scrollIntoView({
      behavior: reduceMotion ? "auto" : "smooth",
      block: "start",
    });
  }

  function goStep(n: number) {
    setStep(n);
    setMaxStep((m) => Math.max(m, n));
    scrollWizardToTop();
  }

  const currentFefco =
    activeFefco.find((item) => item.id === selectedFefcoId) ?? activeFefco[0];

  // Вариант конструкции (несколько штанцев на один FEFCO, напр. разные
  // закрывания 0470): клиент выбирает, 3D-модель меняется сразу.
  const [selectedVariantId, setSelectedVariantId] = useState("");
  const fefcoVariants = useMemo(() => {
    if (!currentFefco) return [];
    if (currentFefco.dieVariants?.length) return currentFefco.dieVariants;
    return currentFefco.dieId
      ? [{ id: "", dieId: currentFefco.dieId, label: "" }]
      : [];
  }, [currentFefco]);
  const currentVariant =
    fefcoVariants.find((v) => v.id === selectedVariantId) ?? fefcoVariants[0] ?? null;
  useEffect(() => {
    setSelectedVariantId("");
  }, [currentFefco?.id]);
  const currentCardboard =
    activeCardboards.find((item) => item.id === selectedCardboardId) ??
    activeCardboards[0];
  const currentSizePreset =
    activeSizes.find((item) => item.id === selectedSizeId) ?? activeSizes[0];

  const isCustomActive =
    general.allowCustomSize && (sizeMode === "custom" || activeSizes.length === 0);

  const resolvedSizeText = useMemo(() => {
    if (isCustomActive) {
      const l = customL.trim();
      const w = customW.trim();
      const h = customH.trim();
      if (l && w && h) return `${l} × ${w} × ${h} мм`;
      return "Не указан";
    }
    return currentSizePreset?.label ?? "Не указан";
  }, [isCustomActive, customL, customW, customH, currentSizePreset]);

  /** Текущие габариты (Д × Ш × В в мм) для подбора примерной цены. */
  const selectedDims = useMemo(() => {
    if (isCustomActive) {
      const l = Math.round(Number(customL));
      const w = Math.round(Number(customW));
      const h = Math.round(Number(customH));
      if (
        Number.isFinite(l) &&
        Number.isFinite(w) &&
        Number.isFinite(h) &&
        l >= 10 &&
        w >= 10 &&
        h >= 10
      ) {
        return { l, w, h };
      }
      return null;
    }
    if (!currentSizePreset) return null;
    return {
      l: currentSizePreset.lengthMm,
      w: currentSizePreset.widthMm,
      h: currentSizePreset.heightMm,
    };
  }, [isCustomActive, customL, customW, customH, currentSizePreset]);

  /**
   * Примерная цена по прайсу (коробки нашего каталога с размерами):
   * диапазон по похожим коробкам, «цена после расчёта» — если не похожа.
   */
  /** Наценка за марку картона, % (настраивается в админке самосборных). */
  const cardboardMarkupPct = currentCardboard?.markupPct ?? 0;
  /** Наценка за размер, ₽/шт: пресет размера или свой размер из общих настроек. */
  const sizeMarkupRub = isCustomActive
    ? general.customSizeMarkupRub ?? 0
    : currentSizePreset?.markupRub ?? 0;

  const currentDieModel = currentVariant ? (dieModels[currentVariant.dieId] ?? null) : null;
  const currentVariantLabel =
    currentVariant?.label?.trim() ||
    currentDieModel?.name ||
    (currentVariant ? "Вариант 1" : "");
  const modelDims = selectedDims ?? {
    l: currentSizePreset?.lengthMm ?? 320,
    w: currentSizePreset?.widthMm ?? 240,
    h: currentSizePreset?.heightMm ?? 120,
  };

  /** Толщина картона для модели: из настроек марки в админке, иначе по профилю гофра. */
  const modelThicknessMm = useMemo(() => {
    const configured = currentCardboard?.thicknessMm;
    if (configured && configured > 0) return configured;
    const f = String(currentCardboard?.flute || "").toUpperCase();
    if (f.includes("E")) return 1.5;
    if (f.includes("C")) return 4;
    if (f.includes("B")) return 3;
    return 3;
  }, [currentCardboard]);

  /** Белый картон — модель снаружи светлая. */
  const lightCardboard = useMemo(() => {
    if (!currentCardboard) return false;
    return (
      isLightCardboardColor(currentCardboard.color || "") ||
      /бел/i.test(`${currentCardboard.name || ""} ${currentCardboard.code || ""} ${currentCardboard.color || ""}`)
    );
  }, [currentCardboard]);

  /** Габарит развёртки, который модель построила под текущие размеры (для цены по листу). */
  const [modelBlank, setModelBlank] = useState<{ key: string; w: number; h: number } | null>(null);
  const modelDimsKey = `${currentFefco?.id ?? ""}|${currentVariant?.dieId ?? ""}|${currentCardboard?.id ?? ""}|${modelThicknessMm}|${modelDims.l}x${modelDims.w}x${modelDims.h}`;
  useEffect(() => {
    setModelBlank(null);
  }, [modelDimsKey]);

  /**
   * Чистая стоимость по листу (цена за м² марки + работа + наценки),
   * когда в админке заданы лист и цена м². Развёртка для расчёта —
   * та, что построила модель под выбранные размеры.
   */
  const sheetCost: CustomBoxCostResult | null = useMemo(() => {
    const cb = currentCardboard;
    if (!selectedDims || !cb) return null;
    // Цена за м² считается сама от цены листа; наценка за картон —
    // автоматически по цене м² этой марки против самой дешёвой.
    const pricePerM2 = effectiveCustomBoxPricePerM2Rub(cb);
    if (!(pricePerM2 > 0) || !(cb.sheetWidthMm > 0) || !(cb.sheetLengthMm > 0)) return null;
    if (!modelBlank || modelBlank.key !== modelDimsKey) return null;
    return calculateCustomBoxCost({
      blankW: modelBlank.w,
      blankH: modelBlank.h,
      sheetWidthMm: cb.sheetWidthMm,
      sheetLengthMm: cb.sheetLengthMm,
      pricePerM2Rub: pricePerM2,
      lengthMm: selectedDims.l,
      widthMm: selectedDims.w,
      heightMm: selectedDims.h,
      workFeeRub: general.workFeeRub,
      bigWorkFeeRub: general.bigWorkFeeRub,
      bigBoxThresholdMm: general.bigBoxThresholdMm,
      markupPct: autoCustomBoxCardboardMarkupPct(cb, config.cardboards),
      marginPct: general.priceMarginPct ?? 60,
      sizeMarkupRub,
    });
  }, [selectedDims, currentCardboard, config.cardboards, modelBlank, modelDimsKey, general.workFeeRub, general.bigWorkFeeRub, general.bigBoxThresholdMm, general.priceMarginPct, sizeMarkupRub]);

  const priceEstimate: CustomBoxPriceEstimate | null = useMemo(() => {
    if (!selectedDims) return null;
    if (sheetCost) {
      return {
        kind: "range",
        min: sheetCost.clientMinRub,
        max: sheetCost.clientMaxRub,
        matchCount: sheetCost.perSheet,
        ...(sheetCost.cardboardMarkupPct ? { markupPct: sheetCost.cardboardMarkupPct } : {}),
        ...(sizeMarkupRub ? { deltaRub: sizeMarkupRub } : {}),
      };
    }
    return estimateCustomBoxPrice(
      selectedDims.l,
      selectedDims.w,
      selectedDims.h,
      boxPriceCatalog,
      { markupPct: cardboardMarkupPct, deltaRub: sizeMarkupRub },
    );
  }, [selectedDims, sheetCost, boxPriceCatalog, cardboardMarkupPct, sizeMarkupRub]);




  const priceEstimateLabel = useMemo(() => {
    if (!priceEstimate) return "";
    if (priceEstimate.kind === "range") {
      return `${formatCustomBoxPriceRange(priceEstimate)} за шт.`;
    }
    return "Цена после расчёта";
  }, [priceEstimate]);

  const qtyPresets = useMemo(() => {
    const base = general.minQty;
    const raw = [base, Math.max(base * 2, 1000), Math.max(base * 4, 2000), Math.max(base * 10, 5000)];
    return Array.from(new Set(raw)).filter((n) => n <= 100_000).sort((a, b) => a - b);
  }, [general.minQty]);

  function markImageBroken(id: string) {
    setBrokenImages((prev) => (prev[id] ? prev : { ...prev, [id]: true }));
  }

  function scrollToSection(id: string) {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErrorMsg("");

    if (!currentFefco) {
      setErrorMsg("Выберите конструкцию FEFCO.");
      setFormState("error");
      return;
    }

    if (!currentCardboard) {
      setErrorMsg("Выберите тип картона.");
      setFormState("error");
      return;
    }

    if (isCustomActive) {
      const l = Math.round(Number(customL));
      const w = Math.round(Number(customW));
      const h = Math.round(Number(customH));
      if (!l || !w || !h || l < 10 || w < 10 || h < 10) {
        setErrorMsg("Укажите корректные размеры коробки (Д × Ш × В в мм, не менее 10 мм).");
        setFormState("error");
        return;
      }
    } else if (!currentSizePreset) {
      setErrorMsg("Выберите размер коробки из списка.");
      setFormState("error");
      return;
    }

    const parsedQty = Math.round(Number(quantity));
    if (!Number.isFinite(parsedQty) || parsedQty < general.minQty) {
      setErrorMsg(`Минимальный тираж — ${general.minQty.toLocaleString("ru-RU")} шт.`);
      setFormState("error");
      return;
    }
    if (parsedQty > 100_000) {
      setErrorMsg("Для тиража свыше 100 000 шт. свяжитесь с менеджером по телефону.");
      setFormState("error");
      return;
    }

    if (digitsPhone(phoneValue).length !== 11) {
      setErrorMsg("Укажите корректный российский номер телефона для расчёта заявки.");
      setFormState("error");
      return;
    }

    const emailTrimmed = customerEmail.trim();
    if (emailTrimmed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed)) {
      setErrorMsg("Проверьте корректность email.");
      setFormState("error");
      return;
    }

    if (!sampleAck) {
      setSampleError(true);
      setErrorMsg("Подтвердите условие обязательного согласования образца перед запуском партии.");
      setFormState("error");
      return;
    }
    setSampleError(false);

    if (!consent) {
      setConsentError(true);
      setErrorMsg("Подтвердите согласие на обработку персональных данных.");
      setFormState("error");
      return;
    }
    setConsentError(false);

    setFormState("loading");

    const finalSize = isCustomActive
      ? `${Math.round(Number(customL))} × ${Math.round(Number(customW))} × ${Math.round(Number(customH))} мм`
      : currentSizePreset.label;

    const payload = buildCustomBoxOrderPayload({
      fefcoCode: currentFefco.code,
      fefcoName: currentFefco.name,
      sizeText: finalSize,
      isCustomSize: isCustomActive,
      cardboardCode: currentCardboard.code,
      cardboardName: currentCardboard.name,
      quantity: parsedQty,
      sampleAcknowledged: sampleAck,
      userComment,
      leadTimeQtyBase: general.leadTimeQtyBase,
      leadTimeNormalDays: general.leadTimeNormalDays,
      leadTimeBusyDays: general.leadTimeBusyDays,
      estimatedPriceText: priceEstimate
        ? priceEstimate.kind === "range"
          ? `${formatCustomBoxPriceRange(priceEstimate)} за шт. (примерно, по похожим коробкам прайса)`
          : "после расчёта (коробка не похожа на типовые размеры прайса)"
        : "",
      cardboardMarkupPct: cardboardMarkupPct || undefined,
      sizeMarkupRub: sizeMarkupRub || undefined,
      dieName: currentDieModel?.name || undefined,
      dieVariantLabel:
        fefcoVariants.length > 1 && currentVariant?.label?.trim()
          ? currentVariant.label.trim()
          : undefined,
    });

    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "inquiry",
          customerName: customerName.trim() || "Клиент",
          customerPhone: digitsPhone(phoneValue),
          customerEmail: emailTrimmed || undefined,
          communicationChannel: commChannel,
          productInfo: payload.productInfo,
          quantity: payload.quantity,
          comment: payload.comment,
          channel: "website",
        }),
      });

      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          (body as Record<string, string>).error || "Не удалось отправить заявку"
        );
      }

      setSubmittedInfo({
        orderId: (body as { orderId?: string }).orderId ?? null,
        fefco: `FEFCO ${currentFefco.code}`,
        size: finalSize,
        cardboard: currentCardboard.code,
        qty: parsedQty,
      });
      setFormState("success");
      setUserComment("");
      setSampleAck(false);
      setConsent(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Ошибка отправки заявки");
      setFormState("error");
    }
  }

  return (
    <div className="cbx-page">
      {/* ── HERO (компактный) ─────────────────────────────── */}
      <section className="cbx-hero">
        <div className="cbx-container">
          <span className="cbx-eyebrow">
            <PackageOpen size={14} /> Индивидуальное производство · от{" "}
            {general.minQty.toLocaleString("ru-RU")} шт.
          </span>
          <h1 className="cbx-hero__title">{general.pageTitle}</h1>
          <p className="cbx-hero__subtitle">{general.heroSubtitle}</p>

          <div className="cbx-hero__actions">
            <button
              type="button"
              className="cbx-btn cbx-btn--primary"
              onClick={() => scrollToSection("cbx-order-form")}
            >
              Рассчитать стоимость <ArrowDown size={16} />
            </button>
          </div>

          <div className="cbx-kpi-strip">
            <div className="cbx-kpi">
              <span className="cbx-kpi__label">Стоимость</span>
              <span className="cbx-kpi__value">{general.priceNote}</span>
            </div>
            <div className="cbx-kpi">
              <span className="cbx-kpi__label">Минимальный тираж</span>
              <span className="cbx-kpi__value">
                От {general.minQty.toLocaleString("ru-RU")} шт.
              </span>
            </div>
            <div className="cbx-kpi">
              <span className="cbx-kpi__label">Сроки производства</span>
              <span className="cbx-kpi__value">
                {general.leadTimeQtyBase.toLocaleString("ru-RU")} шт. — до{" "}
                {general.leadTimeNormalDays} дн. (при загрузке до{" "}
                {general.leadTimeBusyDays} дн.)
              </span>
            </div>
            <div className="cbx-kpi">
              <span className="cbx-kpi__label">Контроль качества</span>
              <span className="cbx-kpi__value">
                Образец на согласование до запуска партии
              </span>
            </div>
          </div>
        </div>
      </section>

      <div className="cbx-container">
        {/* ── МАСТЕР ЗАЯВКИ ─────────────────────────────────── */}
        <section id="cbx-order-form" className="cbx-section cbx-wiz-section">
          <div className="cbx-wiz" ref={wizardRef}>
            {formState === "success" && submittedInfo ? (
              <div className="cbx-success" role="status" aria-live="polite">
                <CheckCircle2 size={36} color="#16a34a" />
                <h3 className="cbx-success__title">Заявка отправлена!</h3>
                <p style={{ fontSize: 14.5, lineHeight: 1.55, color: "#1f2937" }}>
                  Мы получили ваш запрос на изготовление самосборных коробов.
                  Менеджер рассчитает стоимость по заявке и свяжется для
                  согласования пилотного образца.
                </p>
                <dl className="cbx-success__details">
                  {submittedInfo.orderId && (
                    <div>
                      <dt>Номер заявки</dt>
                      <dd>{submittedInfo.orderId.slice(0, 8).toUpperCase()}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Конструкция</dt>
                    <dd>{submittedInfo.fefco}</dd>
                  </div>
                  <div>
                    <dt>Размер</dt>
                    <dd>{submittedInfo.size}</dd>
                  </div>
                  <div>
                    <dt>Картон</dt>
                    <dd>{submittedInfo.cardboard}</dd>
                  </div>
                  <div>
                    <dt>Тираж</dt>
                    <dd>{submittedInfo.qty.toLocaleString("ru-RU")} шт.</dd>
                  </div>
                </dl>
                <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                  <button
                    type="button"
                    className="cbx-btn cbx-btn--dark"
                    onClick={() => {
                      setFormState("idle");
                      goStep(1);
                    }}
                  >
                    Отправить ещё заявку
                  </button>
                  <a href={phoneHref} className="cbx-btn" style={{ background: "#fff", border: "1px solid var(--border-2)", color: "var(--ink)" }}>
                    <Phone size={15} /> {phone}
                  </a>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmit} noValidate className="cbx-wiz__form">
                <div className="cbx-wiz__steps" role="tablist" aria-label="Шаги выбора коробки">
                  {["Конструкция", "Размер", "Картон и тираж", "Модель и заявка"].map((label, i) => {
                    const n = i + 1;
                    const isActive = n === step;
                    const isDone = n < step;
                    return (
                      <button
                        key={n}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        aria-current={isActive ? "step" : undefined}
                        disabled={n > maxStep}
                        className={`cbx-wiz__stepbtn${isActive ? " is-active" : ""}${isDone ? " is-done" : ""}`}
                        onClick={() => goStep(n)}
                      >
                        <span className="cbx-wiz__stepnum">
                          {isDone ? <Check size={12} /> : n}
                        </span>
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Ключ шага перемонтирует панель: анимация появления
                    и каждый шаг — с заголовка, целиком в кадре */}
                <div className="cbx-wiz__body" key={step}>
                {step === 1 && (
                  <div className="cbx-wiz__pane">
                    <h2 className="cbx-wiz__title">1. Конструкция коробки</h2>
                    <div className="cbx-wiz-fefco">
                      {activeFefco.map((item) => {
                        const isSelected = currentFefco?.id === item.id;
                        return (
                          <div
                            key={item.id}
                            className={`cbx-wiz-fefco__tile${isSelected ? " is-selected" : ""}`}
                          >
                            <button
                              type="button"
                              className="cbx-wiz-fefco__main"
                              aria-pressed={isSelected}
                              onClick={() => {
                                setSelectedFefcoId(item.id);
                                goStep(2);
                              }}
                            >
                              <span className="cbx-wiz-fefco__img">
                                <FefcoVisual
                                  item={item}
                                  broken={Boolean(brokenImages[item.id])}
                                  onBroken={() => markImageBroken(item.id)}
                                />
                              </span>
                              <span className="cbx-wiz-fefco__code">
                                FEFCO {item.code}
                              </span>
                              <span className="cbx-wiz-fefco__name">{item.name}</span>
                            </button>
                            <button
                              type="button"
                              className="cbx-wiz-fefco__zoom"
                              aria-label={`Увеличить пример FEFCO ${item.code}`}
                              onClick={() => setZoomItem(item)}
                            >
                              <Maximize2 size={13} />
                            </button>
                            {isSelected && (
                              <span className="cbx-wiz-fefco__check" aria-hidden="true">
                                <Check size={12} />
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <div className="cbx-wiz__nav">
                      <span />
                      <button
                        type="button"
                        className="cbx-btn cbx-btn--primary"
                        onClick={() => goStep(2)}
                      >
                        Далее <ArrowRight size={15} />
                      </button>
                    </div>
                  </div>
                )}

                {step === 2 && (
                  <div className="cbx-wiz__pane">
                    <h2 className="cbx-wiz__title">2. Размер коробки, мм</h2>

                    {activeSizes.length > 0 && (
                      <div className="cbx-size-grid">
                        {activeSizes.map((size) => {
                          const isSelected =
                            !isCustomActive && currentSizePreset?.id === size.id;
                          return (
                            <button
                              key={size.id}
                              type="button"
                              aria-pressed={isSelected}
                              onClick={() => {
                                setSizeMode("preset");
                                setSelectedSizeId(size.id);
                                goStep(3);
                              }}
                              className={`cbx-size-chip${isSelected ? " is-selected" : ""}`}
                            >
                              <span className="cbx-size-chip__val">{size.label}</span>
                              {size.description && (
                                <span className="cbx-size-chip__hint">{size.description}</span>
                              )}
                              {sizeFefcoMap[size.id] && (
                                <span className="cbx-size-chip__fefco">
                                  FEFCO {sizeFefcoMap[size.id]}
                                </span>
                              )}
                            </button>
                          );
                        })}

                        {general.allowCustomSize && (
                          <button
                            type="button"
                            aria-pressed={isCustomActive}
                            onClick={() => setSizeMode("custom")}
                            className={`cbx-size-chip${isCustomActive ? " is-selected" : ""}`}
                          >
                            <span className="cbx-size-chip__val">Свой размер</span>
                            <span className="cbx-size-chip__hint">Указать Д × Ш × В вручную</span>
                          </button>
                        )}
                      </div>
                    )}

                    {isCustomActive && (
                      <div className="cbx-custom-size-row">
                        <div className="cbx-field">
                          <label htmlFor="cbx-len">Длина, мм *</label>
                          <input
                            id="cbx-len"
                            type="number"
                            min={10}
                            max={3000}
                            inputMode="numeric"
                            placeholder="240"
                            value={customL}
                            onChange={(e) => setCustomL(e.target.value)}
                            className="cbx-input"
                          />
                        </div>
                        <div className="cbx-field">
                          <label htmlFor="cbx-wid">Ширина, мм *</label>
                          <input
                            id="cbx-wid"
                            type="number"
                            min={10}
                            max={3000}
                            inputMode="numeric"
                            placeholder="180"
                            value={customW}
                            onChange={(e) => setCustomW(e.target.value)}
                            className="cbx-input"
                          />
                        </div>
                        <div className="cbx-field">
                          <label htmlFor="cbx-hei">Высота, мм *</label>
                          <input
                            id="cbx-hei"
                            type="number"
                            min={10}
                            max={2000}
                            inputMode="numeric"
                            placeholder="80"
                            value={customH}
                            onChange={(e) => setCustomH(e.target.value)}
                            className="cbx-input"
                          />
                        </div>
                      </div>
                    )}

                    <div className="cbx-wiz__nav">
                      <button
                        type="button"
                        className="cbx-btn cbx-btn--ghost"
                        onClick={() => goStep(1)}
                      >
                        <ArrowLeft size={15} /> Назад
                      </button>
                      <button
                        type="button"
                        className="cbx-btn cbx-btn--primary"
                        disabled={isCustomActive && !selectedDims}
                        onClick={() => goStep(3)}
                      >
                        Далее <ArrowRight size={15} />
                      </button>
                    </div>
                  </div>
                )}

                {step === 3 && (
                  <div className="cbx-wiz__pane">
                    <h2 className="cbx-wiz__title">3. Картон и тираж</h2>

                    <div className="cbx-pill-row">
                      {activeCardboards.map((cb) => {
                        const isSelected = currentCardboard?.id === cb.id;
                        return (
                          <button
                            key={cb.id}
                            type="button"
                            aria-pressed={isSelected}
                            title={[cb.flute ? `Профиль ${cb.flute}` : "", cb.layers, cb.description]
                              .filter(Boolean)
                              .join(" · ")}
                            onClick={() => {
                              setSelectedCardboardId(cb.id);
                              goStep(4);
                            }}
                            className={`cbx-pill${isSelected ? " is-selected" : ""}`}
                          >
                            {cb.code} — {cb.color || cb.name}
                            {cb.badge ? ` · ${cb.badge}` : ""}
                          </button>
                        );
                      })}
                    </div>

                    <div className="cbx-wiz__subtitle">
                      Тираж (минимум {general.minQty.toLocaleString("ru-RU")} шт.)
                    </div>
                    <div className="cbx-qty-row">
                      <input
                        id="cbx-qty"
                        type="number"
                        min={general.minQty}
                        max={100000}
                        step={50}
                        inputMode="numeric"
                        value={quantity}
                        onChange={(e) => setQuantity(e.target.value)}
                        className="cbx-input cbx-qty-input"
                        aria-label="Тираж коробок в штуках"
                      />
                      <div className="cbx-pill-row">
                        {qtyPresets.map((val) => {
                          const isSelected = Number(quantity) === val;
                          return (
                            <button
                              key={val}
                              type="button"
                              onClick={() => setQuantity(String(val))}
                              className={`cbx-pill${isSelected ? " is-selected" : ""}`}
                            >
                              {val.toLocaleString("ru-RU")} шт.
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="cbx-wiz__nav">
                      <button
                        type="button"
                        className="cbx-btn cbx-btn--ghost"
                        onClick={() => goStep(2)}
                      >
                        <ArrowLeft size={15} /> Назад
                      </button>
                      <button
                        type="button"
                        className="cbx-btn cbx-btn--primary"
                        onClick={() => goStep(4)}
                      >
                        Показать модель и цену <ArrowRight size={15} />
                      </button>
                    </div>
                  </div>
                )}

                {step === 4 && (
                  <div className="cbx-wiz__pane">
                    <h2 className="cbx-wiz__title">4. Ваша коробка</h2>

                    {currentFefco && fefcoVariants.length > 1 && (
                      <div className="cbx-variants" role="group" aria-label="Вариант конструкции">
                        <span className="cbx-variants__label">Вариант:</span>
                        {fefcoVariants.map((v, vi) => {
                          const label =
                            v.label?.trim() || dieModels[v.dieId]?.name || `Вариант ${vi + 1}`;
                          const isActive = currentVariant?.id === v.id;
                          return (
                            <button
                              key={v.id || v.dieId}
                              type="button"
                              aria-pressed={isActive}
                              className={`cbx-variants__chip${isActive ? " is-active" : ""}`}
                              onClick={() => setSelectedVariantId(v.id)}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <div className="cbx-final-grid">
                      {currentFefco && (
                        <div className="cbx-model-big">
                          <BoxModelViewer
                            code={currentFefco.code}
                            dieModel={currentDieModel}
                            L={modelDims.l}
                            W={modelDims.w}
                            H={modelDims.h}
                            thicknessMm={modelThicknessMm}
                            lightCardboard={lightCardboard}
                            onBlank={(w, h) => setModelBlank({ key: modelDimsKey, w, h })}
                          />
                        </div>
                      )}

                      <div className="cbx-chars">
                        <div className="cbx-chars__row">
                          <label className="cbx-chars__label" htmlFor="q-fefco">
                            Конструкция
                          </label>
                          <select
                            id="q-fefco"
                            className="cbx-input"
                            value={currentFefco?.id ?? ""}
                            onChange={(e) => setSelectedFefcoId(e.target.value)}
                          >
                            {activeFefco.map((item) => (
                              <option key={item.id} value={item.id}>
                                FEFCO {item.code} — {item.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        {currentVariant && fefcoVariants.length === 1 && (
                          <div className="cbx-chars__row">
                            <span className="cbx-chars__label">Вариант</span>
                            <strong className="cbx-chars__val">{currentVariantLabel}</strong>
                          </div>
                        )}

                        <div className="cbx-chars__row">
                          <label className="cbx-chars__label" htmlFor="q-size">
                            Размер, мм
                          </label>
                          <div>
                            <select
                              id="q-size"
                              className="cbx-input"
                              value={isCustomActive ? "__custom" : (currentSizePreset?.id ?? "")}
                              onChange={(e) => {
                                if (e.target.value === "__custom") {
                                  setSizeMode("custom");
                                } else {
                                  setSizeMode("preset");
                                  setSelectedSizeId(e.target.value);
                                }
                              }}
                            >
                              {activeSizes.map((size) => (
                                <option key={size.id} value={size.id}>
                                  {size.label}
                                </option>
                              ))}
                              {general.allowCustomSize && (
                                <option value="__custom">Свой размер…</option>
                              )}
                            </select>
                            {isCustomActive && (
                              <div className="cbx-chars__custom">
                                <input
                                  type="number"
                                  min={10}
                                  max={3000}
                                  inputMode="numeric"
                                  placeholder="Длина"
                                  aria-label="Длина, мм"
                                  value={customL}
                                  onChange={(e) => setCustomL(e.target.value)}
                                  className="cbx-input"
                                />
                                <input
                                  type="number"
                                  min={10}
                                  max={3000}
                                  inputMode="numeric"
                                  placeholder="Ширина"
                                  aria-label="Ширина, мм"
                                  value={customW}
                                  onChange={(e) => setCustomW(e.target.value)}
                                  className="cbx-input"
                                />
                                <input
                                  type="number"
                                  min={10}
                                  max={2000}
                                  inputMode="numeric"
                                  placeholder="Высота"
                                  aria-label="Высота, мм"
                                  value={customH}
                                  onChange={(e) => setCustomH(e.target.value)}
                                  className="cbx-input"
                                />
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="cbx-chars__row">
                          <label className="cbx-chars__label" htmlFor="q-cardboard">
                            Картон
                          </label>
                          <select
                            id="q-cardboard"
                            className="cbx-input"
                            value={currentCardboard?.id ?? ""}
                            onChange={(e) => setSelectedCardboardId(e.target.value)}
                          >
                            {activeCardboards.map((cb) => (
                              <option key={cb.id} value={cb.id}>
                                {cb.code} — {cb.color || cb.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="cbx-chars__row">
                          <label className="cbx-chars__label" htmlFor="q-qty">
                            Тираж
                          </label>
                          <div className="cbx-qty-row">
                            <input
                              id="q-qty"
                              type="number"
                              min={general.minQty}
                              max={100000}
                              step={50}
                              inputMode="numeric"
                              value={quantity}
                              onChange={(e) => setQuantity(e.target.value)}
                              className="cbx-input cbx-qty-input"
                              aria-label="Тираж коробок в штуках"
                            />
                            <div className="cbx-pill-row">
                              {qtyPresets.map((val) => {
                                const isSelected = Number(quantity) === val;
                                return (
                                  <button
                                    key={val}
                                    type="button"
                                    onClick={() => setQuantity(String(val))}
                                    className={`cbx-pill${isSelected ? " is-selected" : ""}`}
                                  >
                                    {val.toLocaleString("ru-RU")}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>

                        <div className="cbx-chars__row">
                          <span className="cbx-chars__label">Срок</span>
                          <strong className="cbx-chars__val">
                            до {general.leadTimeNormalDays} дн. (при загрузке до{" "}
                            {general.leadTimeBusyDays} дн.)
                          </strong>
                        </div>

                        <div className="cbx-chars__price">
                          <div className="cbx-chars__price-label">
                            {priceEstimate ? "Стоимость за шт." : "Стоимость"}
                          </div>
                          <div className="cbx-chars__price-val">
                            {priceEstimateLabel || general.priceNote}
                          </div>
                        </div>

                        <p className="cbx-summary__note">
                          Перед запуском партии обязательно изготавливается образец на
                          согласование. Без утверждения образца ответственность за партию
                          не несём.
                        </p>

                        <div className="cbx-summary__contacts">
                          <a href={phoneHref} className="cbx-contact-link">
                            <Phone size={15} /> {phone}
                          </a>
                          {maxUrl && (
                            <a
                              href={maxUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="cbx-contact-link"
                            >
                              <MessageSquareText size={15} /> Написать в MAX
                            </a>
                          )}
                        </div>
                      </div>
                    </div>

                    <h3 className="cbx-wiz__subtitle">Контакты для расчёта</h3>
                    <div className="cbx-fields-2">
                      <div className="cbx-field">
                        <label htmlFor="cbx-name">Имя или компания</label>
                        <input
                          id="cbx-name"
                          type="text"
                          autoComplete="name"
                          placeholder="Анна / ООО «Пример»"
                          value={customerName}
                          onChange={(e) => setCustomerName(e.target.value)}
                          className="cbx-input"
                        />
                      </div>
                      <div className="cbx-field">
                        <label htmlFor="cbx-phone">Телефон *</label>
                        <input
                          id="cbx-phone"
                          type="tel"
                          inputMode="tel"
                          required
                          autoComplete="tel"
                          placeholder="+7 (913) 000-00-00"
                          value={phoneValue}
                          onChange={(e) =>
                            setPhoneValue(formatPhoneMask(e.target.value))
                          }
                          className="cbx-input"
                        />
                      </div>
                    </div>

                    <div className="cbx-fields-2">
                      <div className="cbx-field">
                        <label htmlFor="cbx-email">Email (необязательно)</label>
                        <input
                          id="cbx-email"
                          type="email"
                          autoComplete="email"
                          placeholder="mail@company.ru"
                          value={customerEmail}
                          onChange={(e) => setCustomerEmail(e.target.value)}
                          className="cbx-input"
                        />
                      </div>
                      <div className="cbx-field">
                        <label>Удобный способ связи</label>
                        <div className="cbx-pill-row">
                          {COMM_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              aria-pressed={commChannel === opt.id}
                              onClick={() => setCommChannel(opt.id)}
                              className={`cbx-pill${commChannel === opt.id ? " is-selected" : ""}`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="cbx-field">
                      <label htmlFor="cbx-comment">
                        Комментарий (печать логотипа, доставка, особые пожелания)
                      </label>
                      <textarea
                        id="cbx-comment"
                        placeholder="Например: нужна одноцветная печать логотипа на крышке, доставка по Новосибирску"
                        value={userComment}
                        onChange={(e) => setUserComment(e.target.value)}
                        className="cbx-textarea"
                      />
                    </div>

                    <label
                      className={`cbx-sample-check${sampleError ? " is-error" : ""}`}
                    >
                      <input
                        type="checkbox"
                        checked={sampleAck}
                        onChange={(e) => {
                          setSampleAck(e.target.checked);
                          if (e.target.checked) setSampleError(false);
                        }}
                      />
                      <span>
                        <AlertTriangle
                          size={14}
                          style={{
                            display: "inline",
                            verticalAlign: "-2px",
                            marginRight: 5,
                          }}
                        />
                        {general.sampleCheckboxLabel}
                      </span>
                    </label>

                    <ConsentCheckbox
                      checked={consent}
                      onChange={(v) => {
                        setConsent(v);
                        if (v) setConsentError(false);
                      }}
                      error={consentError}
                      purpose="расчёта стоимости изготовления самосборных коробов, согласования образца и обратной связи"
                      dataList="имя или компания, телефон, email, параметры коробки и комментарий"
                    />

                    <ConsentNote>
                      Нажимая «Отправить заявку», вы подтверждаете согласие
                    </ConsentNote>

                    {formState === "error" && errorMsg && (
                      <div className="cbx-error" role="alert">
                        {errorMsg}
                      </div>
                    )}

                    <div className="cbx-wiz__nav">
                      <button
                        type="button"
                        className="cbx-btn cbx-btn--ghost"
                        onClick={() => goStep(3)}
                      >
                        <ArrowLeft size={15} /> Назад
                      </button>
                      <button
                        type="submit"
                        disabled={formState === "loading"}
                        className="cbx-btn cbx-btn--dark"
                        style={{ flex: 1 }}
                      >
                        {formState === "loading" ? (
                          <>
                            <Loader2 size={17} className="animate-spin" /> Отправляем заявку...
                          </>
                        ) : (
                          <>
                            <Send size={16} /> Отправить заявку на расчёт
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}
                </div>
              </form>
            )}
          </div>
        </section>
      </div>

      {/* ── МОДАЛЬНОЕ ОКНО ПРОСМОТРА FEFCO ─────────────────── */}
      {zoomItem && (
        <div
          className="cbx-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Пример конструкции FEFCO ${zoomItem.code}`}
          onClick={() => setZoomItem(null)}
        >
          <div className="cbx-modal" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="cbx-modal__close"
              aria-label="Закрыть просмотр"
              onClick={() => setZoomItem(null)}
            >
              <X size={18} />
            </button>
            <div className="cbx-modal__media">
              <FefcoVisual
                item={zoomItem}
                broken={Boolean(brokenImages[zoomItem.id])}
                onBroken={() => markImageBroken(zoomItem.id)}
              />
            </div>
            <div className="cbx-modal__body">
              <div className="cbx-modal__title">
                FEFCO {zoomItem.code} — {zoomItem.name}
              </div>
              {zoomItem.description && (
                <p className="cbx-modal__desc">{zoomItem.description}</p>
              )}
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="cbx-btn cbx-btn--dark"
                  onClick={() => {
                    setSelectedFefcoId(zoomItem.id);
                    setZoomItem(null);
                    goStep(2);
                  }}
                >
                  <Check size={15} /> Выбрать эту конструкцию
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
