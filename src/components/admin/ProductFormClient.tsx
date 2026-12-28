// =========================================================
// FILE: src/components/admin/ProductFormClient.tsx
// =========================================================

"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Save,
  Loader2,
  Trash2,
  Bold,
  Italic,
  Heading3,
  List,
  ListOrdered,
  Link2,
  Quote,
  RefreshCw,
  Copy,
  Check,
  Palette,
  Scissors,
  X,
} from "lucide-react";
import { ImageUploader } from "./ImageUploader";
import { MarkdownText } from "@/components/catalog/MarkdownText";
import {
  LinkedProductsEditor,
  type LinkableProductSummary,
} from "./LinkedProductsEditor";
import {
  NEW_PRODUCT_LINK_TOKEN,
  type ProductLinkUpdateInput,
} from "@/lib/product-links";
import {
  buildColorTwinName,
  buildColorTwinSku,
  detectCardboardColor,
  ensureColorInName,
  resolveColorTwinMeta,
} from "@/lib/product-color-twin";
import {
  calculateBoxVolumeLiters,
  DEFAULT_PRODUCT_LABEL_COLOR,
  DEFAULT_PRODUCT_LABEL_TEXT_COLOR,
} from "@/lib/product-fields";
import { normalizeTag, parseTagList } from "@/lib/home-tiles";
import {
  DIMENSION_UNITS,
  initialDimensionValues,
  legacyColumnsFromValues,
  normalizeDimensionValues,
  resolveDimensionProfile,
  formatDimensionValues,
  type DimensionProfile,
  type DimensionValue,
} from "@/lib/dimension-profiles";
import { CLIENT_ADMIN_PATH } from "@/lib/admin-path-client";

interface Category {
  id: string;
  name: string;
  slug: string;
  dimensionProfileId?: string | null;
  createdAt?: string | null;
}

interface ProductImage {
  url: string;
  publicId: string;
}

interface ProductData {
  id?: string;
  name?: string | null;
  sku?: string | null;
  barcode?: string | null;
  categoryId?: string | null;
  description?: string | null;
  price?: number | null;
  purchasePrice?: number | null;
  priceWholesale?: number | null;
  minWholesaleQty?: number | null;
  stockQty?: number | null;
  stockWarnQty?: number | null;
  dimensionLength?: number | null;
  dimensionWidth?: number | null;
  dimensionHeight?: number | null;
  dimensionUnit?: string | null;
  dimensionProfileId?: string | null;
  dimensionValues?: DimensionValue[] | null;
  material?: string | null;
  packQty?: number | null;
  volume?: number | null;
  note?: string | null;
  inStock?: boolean | null;
  isPromo?: boolean | null;
  promoLabel?: string | null;
  tags?: string[] | null;
  promoLabelColor?: string | null;
  promoLabelTextColor?: string | null;
  madeToOrder?: boolean | null;
  madeToOrderMinQty?: number | null;
  /** Формат позиции: TRUE — услуга, а не складской товар. */
  isService?: boolean | null;
  isCuttable?: boolean | null;
  cutMetersPerRoll?: number | null;
  cutPricePerMeter?: number | null;
  cutUnitName?: string | null;
  discountType?: "percent" | "fixed" | null;
  discountValue?: number | null;
  discountBadge?: string | null;
  discountRounding?: number | null;
  saleStart?: string | null;
  saleEnd?: string | null;
  isVisible?: boolean | null;
  isFeatured?: boolean | null;
  isSale?: boolean | null;
  featuredOrder?: number | null;
  images?: ProductImage[];
  imageUrl?: string | null;
  linkGroupId?: string | null;
  isGroupPrimary?: boolean | null;
  linkedProductIds?: string[] | null;
  linkedGroupTitle?: string | null;
  linkedGroupLabels?: Record<string, string> | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

const FEATURED_ORDER_SETTING_KEY = "featured_products_order";

function normalizeFeaturedOrderIds(
  currentIds: string[],
  productId: string,
  isFeatured: boolean,
  requestedOrder: number | null,
): string[] {
  const clean = currentIds.filter((id) => id && id !== productId);
  if (!isFeatured) return clean;

  const insertAt =
    requestedOrder && Number.isFinite(requestedOrder) && requestedOrder > 0
      ? Math.min(clean.length, Math.max(0, requestedOrder - 1))
      : clean.length;

  clean.splice(insertAt, 0, productId);
  return [...new Set(clean)];
}

export function ProductFormClient({
  categories,
  product,
  copySource,
  featuredOrderIds = [],
  knownTags = [],
  dimensionProfiles = [],
  linkableProducts = [],
}: {
  categories: Category[];
  /** Типы размеров (Коробки / Скотч / …) — набор полей зависит от категории. */
  dimensionProfiles?: DimensionProfile[];
  product?: ProductData;
  /** Исходный товар, если форма открыта через «Копировать карточку». */
  copySource?: { id: string; name: string; sku: string | null };
  featuredOrderIds?: string[];
  /** Метки, уже использованные на сайте — подсказки при вводе. */
  knownTags?: string[];
  /** Все карточки каталога для объединения в одну карточку (как на Ozon). */
  linkableProducts?: LinkableProductSummary[];
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const [draftName, setDraftName] = useState(product?.name || "");
  const [draftSku, setDraftSku] = useState(product?.sku || "");
  const [draftMaterial, setDraftMaterial] = useState(product?.material || "");
  const [linkWithCopySource, setLinkWithCopySource] = useState(false);

  // ── Автосоздание связанной парной карточки другого цвета («бурый ↔ белый») ──
  const [colorTwinEnabled, setColorTwinEnabled] = useState(false);
  const [twinNameOverride, setTwinNameOverride] = useState<string | null>(null);
  const [twinSkuOverride, setTwinSkuOverride] = useState<string | null>(null);
  const [twinPriceOverride, setTwinPriceOverride] = useState<string>("");
  const [creatingExistingTwin, setCreatingExistingTwin] = useState(false);
  const [createdExistingTwin, setCreatedExistingTwin] = useState<{
    id: string;
    name: string;
  } | null>(null);

  const twinMeta = resolveColorTwinMeta(draftName, draftMaterial);
  const previewPrimaryName =
    detectCardboardColor(draftName, null) === null
      ? ensureColorInName(draftName, twinMeta.sourceColor)
      : draftName.trim();
  const computedTwinName = buildColorTwinName(
    previewPrimaryName || draftName,
    twinMeta.targetColor,
  );
  const computedTwinSku = buildColorTwinSku(draftSku, twinMeta.targetColor) || "";
  const effectiveTwinName =
    twinNameOverride !== null ? twinNameOverride : computedTwinName;
  const effectiveTwinSku =
    twinSkuOverride !== null ? twinSkuOverride : computedTwinSku;
  const [draftPrice, setDraftPrice] = useState<string>(
    product?.price != null ? String(product.price) : ""
  );
  const [productLinks, setProductLinks] = useState<ProductLinkUpdateInput>(() => {
    const initialIds = Array.isArray(product?.linkedProductIds)
      ? product!.linkedProductIds!.filter(Boolean)
      : [];
    const initialPrimary =
      initialIds.length >= 2
        ? product?.isGroupPrimary && product?.id
          ? product.id
          : initialIds[0]
        : null;
    return {
      linkedProductIds: initialIds.length >= 2 ? initialIds : [],
      primaryProductId: initialPrimary,
      labels: { ...(product?.linkedGroupLabels || {}) },
      groupTitle: product?.linkedGroupTitle ?? null,
    };
  });
  // Фото: если массив images пуст, но у товара есть главное фото
  // (image_url — обычно пришло импортом из Excel), подставляем его
  // как первый элемент. Иначе пересохранение формы ЗАТИРАЛО
  // главное фото: imageUrl считался из пустого images как null.
  const [images, setImages] = useState<ProductImage[]>(() => {
    const fromDb = product?.images || [];
    if (fromDb.length > 0) return fromDb;
    return product?.imageUrl ? [{ url: product.imageUrl, publicId: "" }] : [];
  });
  // Штрихкод — постоянный EAN-13. Контролируемое поле, чтобы
  // кнопка «Перегенерировать» могла сразу подставить новый код.
  const [barcodeValue, setBarcodeValue] = useState(product?.barcode || "");
  const [regeneratingBarcode, setRegeneratingBarcode] = useState(false);
  const [madeToOrderChecked, setMadeToOrderChecked] = useState(
    product?.madeToOrder ?? false
  );
  const [madeToOrderMinQty, setMadeToOrderMinQty] = useState<string>(
    product?.madeToOrderMinQty != null ? String(product.madeToOrderMinQty) : ""
  );
  const [isServiceChecked, setIsServiceChecked] = useState(product?.isService ?? false);
  const [isCuttableChecked, setIsCuttableChecked] = useState(product?.isCuttable ?? false);
  const [cutMetersPerRoll, setCutMetersPerRoll] = useState<string>(
    product?.cutMetersPerRoll != null ? String(product.cutMetersPerRoll) : "100"
  );
  const [cutPricePerMeter, setCutPricePerMeter] = useState<string>(
    product?.cutPricePerMeter != null ? String(product.cutPricePerMeter) : ""
  );
  const [cutUnitName, setCutUnitName] = useState<string>(product?.cutUnitName || "м");
  // ── Размеры по типу размеров категории ──
  // Набор полей и порядок задаёт тип (Коробки: Д×Ш×В, Скотч: Ш×Д×мкм),
  // у каждого поля своя единица. Значения храним по ключу поля, чтобы
  // при смене категории совпадающие поля (ширина/длина) не терялись.
  const [categoryId, setCategoryId] = useState<string>(product?.categoryId || "");
  const [dimensionProfileId, setDimensionProfileId] = useState<string>(
    product?.dimensionProfileId || ""
  );
  const categoryProfileId =
    categories.find((cat) => cat.id === categoryId)?.dimensionProfileId || null;
  const activeProfile = resolveDimensionProfile(
    dimensionProfiles,
    dimensionProfileId || null,
    categoryProfileId,
  );
  const categoryProfileName = resolveDimensionProfile(dimensionProfiles, null, categoryProfileId).name;
  const [dimValues, setDimValues] = useState<Record<string, { value: string; unit: string }>>(() => {
    // Сразу заполняем значения для всех типов — по ключу поля.
    const all: Record<string, { value: string; unit: string }> = {};
    const fieldsAll = [
      ...activeProfile.fields,
      ...dimensionProfiles.flatMap((p) => p.fields),
    ];
    const seen = new Set<string>();
    const uniq = fieldsAll.filter((f) => (seen.has(f.key) ? false : (seen.add(f.key), true)));
    Object.assign(all, initialDimensionValues(uniq, product));
    // Единицы активного типа приоритетнее единиц полей других типов.
    Object.assign(all, initialDimensionValues(activeProfile.fields, product));
    return all;
  });
  function dimFor(key: string, defaultUnit: string) {
    return dimValues[key] || { value: "", unit: defaultUnit };
  }
  function setDim(key: string, defaultUnit: string, patch: Partial<{ value: string; unit: string }>) {
    setDimValues((prev) => ({ ...prev, [key]: { ...(prev[key] || { value: "", unit: defaultUnit }), ...patch } }));
  }
  const currentDimensionValues: DimensionValue[] | null = normalizeDimensionValues(
    activeProfile.fields.map((f) => {
      const v = dimFor(f.key, f.unit);
      return { key: f.key, label: f.label, value: v.value === "" ? null : Number(v.value), unit: v.unit || f.unit };
    })
  );
  const legacyDims = legacyColumnsFromValues(currentDimensionValues);
  const hasBoxKeys = ["length", "width", "height"].every((k) =>
    activeProfile.fields.some((f) => f.key === k)
  );
  const [promoLabel, setPromoLabel] = useState(product?.promoLabel || "");
  // Метки товара («озон», «вб», «сдэк», «гост»...). По ним строятся
  // плитки на главной; у товара их может быть сколько угодно.
  const [tags, setTags] = useState<string[]>(() =>
    (product?.tags || []).map((t) => normalizeTag(t)).filter(Boolean)
  );
  const [tagInput, setTagInput] = useState("");

  function addTags(raw: string) {
    const next = parseTagList(raw);
    if (next.length === 0) return;
    setTags((prev) => [...new Set([...prev, ...next])].slice(0, 20));
    setTagInput("");
  }

  function removeTag(tag: string) {
    setTags((prev) => prev.filter((t) => t !== tag));
  }

  const [promoLabelColor, setPromoLabelColor] = useState(
    product?.promoLabelColor || DEFAULT_PRODUCT_LABEL_COLOR
  );
  const [promoLabelTextColor, setPromoLabelTextColor] = useState(
    product?.promoLabelTextColor || DEFAULT_PRODUCT_LABEL_TEXT_COLOR
  );
  const calculatedVolume = hasBoxKeys
    ? calculateBoxVolumeLiters(
        legacyDims.dimensionLength,
        legacyDims.dimensionWidth,
        legacyDims.dimensionHeight,
        "мм",
      )
    : null;

  // Markdown-редактор описания
  const [descValue, setDescValue] = useState(product?.description || "");
  const [descPreview, setDescPreview] = useState(false);
  const descRef = useRef<HTMLTextAreaElement>(null);

  /* Оборачивает выделенный текст маркерами (**текст**, [текст](url)) */
  function descWrap(before: string, after: string, placeholder = "текст") {
    const ta = descRef.current;
    if (!ta) return;
    const { selectionStart: s, selectionEnd: e, value } = ta;
    const selected = value.slice(s, e) || placeholder;
    setDescValue(value.slice(0, s) + before + selected + after + value.slice(e));
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(
        s + before.length,
        s + before.length + selected.length
      );
    });
  }

  /* Добавляет префикс в начало текущей строки (списки, заголовок, цитата) */
  function descPrefix(prefix: string) {
    const ta = descRef.current;
    if (!ta) return;
    const { selectionStart: s, value } = ta;
    const lineStart = value.lastIndexOf("\n", Math.max(0, s - 1)) + 1;
    setDescValue(value.slice(0, lineStart) + prefix + value.slice(lineStart));
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(s + prefix.length, s + prefix.length);
    });
  }

  const isEdit = !!product?.id;

  // Принудительно сменить штрихкод товара (ручное действие админа).
  // Сервер сохраняет новый код сразу; поле подставляется в форму.
  async function handleRegenerateBarcode() {
    if (!product?.id) {
      // Новый товар ещё не сохранён в БД — код присвоится автоматом
      // при сохранении карточки.
      return;
    }
    if (
      !confirm(
        "Товар получит НОВЫЙ штрихкод. Старые напечатанные этикетки перестанут находить товар сканером. Продолжить?"
      )
    ) {
      return;
    }
    setRegeneratingBarcode(true);
    setError("");
    try {
      const res = await fetch("/api/admin/products/barcodes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: product.id }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.barcode) {
        throw new Error(data?.error || "Не удалось сгенерировать штрихкод");
      }
      setBarcodeValue(data.barcode);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ошибка генерации штрихкода");
    } finally {
      setRegeneratingBarcode(false);
    }
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError("");

    const form = e.currentTarget;
    const data = new FormData(form);
    const cleanPromoLabel = promoLabel.trim();

    const isFeatured = data.get("isFeatured") === "on";
    const featuredOrderRaw = String(data.get("featuredOrder") || "").trim();
    const featuredOrder = featuredOrderRaw ? Number(featuredOrderRaw) : null;

    const stockQtyRaw = String(data.get("stockQty") ?? "").trim();
    const parsedStock = stockQtyRaw !== "" ? Number(stockQtyRaw) : 0;
    const safeStockQty = Number.isFinite(parsedStock) ? parsedStock : 0;

    const body = {
      // У услуги склада нет. Остаток не переписываем (иначе отметка
      // «услуга» обнулила бы реальные цифры), и на сайт её не пускаем.
      ...(isServiceChecked
        ? {}
        : {
            stockQty: safeStockQty,
            stockWarnQty:
              data.get("stockWarnQty") !== "" ? Number(data.get("stockWarnQty")) : null,
          }),
      name: data.get("name"),
      sku: data.get("sku") || null,
      // Штрихкод из контролируемого поля (форма его всегда
      // отправляет — так код из БД сохраняется даже у товаров,
      // где он пока только вычислялся на лету). Пустое значение
      // = «очистить», сервер потом дозапишет новый генерацией.
      barcode: barcodeValue.replace(/\s+/g, "") || null,
      categoryId: data.get("categoryId") || null,
      description: data.get("description") || null,
      price: data.get("price") ? Number(data.get("price")) : null,
      purchasePrice: data.get("purchasePrice") ? Number(data.get("purchasePrice")) : null,
      priceWholesale: data.get("priceWholesale")
        ? Number(data.get("priceWholesale"))
        : null,
      minWholesaleQty: data.get("minWholesaleQty")
        ? Number(data.get("minWholesaleQty"))
        : null,
      // Старые колонки (мм) — для подбора коробок/объёма/поиска;
      // источник правды для вывода — dimensionValues.
      dimensionLength: legacyDims.dimensionLength,
      dimensionWidth: legacyDims.dimensionWidth,
      dimensionHeight: legacyDims.dimensionHeight,
      dimensionUnit: legacyDims.dimensionUnit,
      dimensionValues: currentDimensionValues,
      dimensionProfileId: dimensionProfileId || null,
      material: data.get("material") || null,
      packQty: data.get("packQty") ? Number(data.get("packQty")) : null,
      volume: calculatedVolume,
      note: data.get("note") || null,
      ...(isServiceChecked ? {} : { inStock: Math.floor(safeStockQty) >= 1 }),
      isPromo: data.get("isPromo") === "on",
      promoLabel: cleanPromoLabel || null,
      tags,
      promoLabelColor: cleanPromoLabel ? promoLabelColor : null,
      promoLabelTextColor: cleanPromoLabel ? promoLabelTextColor : null,
      madeToOrder: madeToOrderChecked,
      madeToOrderMinQty: madeToOrderChecked && madeToOrderMinQty !== "" ? Math.max(1, Math.floor(Number(madeToOrderMinQty) || 1)) : null,
      isService: isServiceChecked,
      // Услуги — внутренние позиции учёта: на витрине их быть не должно.
      isVisible: isServiceChecked ? false : data.get("isVisible") === "on",
      isCuttable: isCuttableChecked,
      cutMetersPerRoll: isCuttableChecked && cutMetersPerRoll !== "" ? Math.max(0.01, Number(cutMetersPerRoll) || 0) : null,
      cutPricePerMeter: isCuttableChecked && cutPricePerMeter !== "" ? Math.max(0, Number(cutPricePerMeter) || 0) : null,
      cutUnitName: isCuttableChecked ? (cutUnitName || "м") : null,
      discountType: data.get("discountType") || null,
      discountValue: data.get("discountValue")
        ? Number(data.get("discountValue"))
        : null,
      discountBadge: data.get("discountBadge") || null,
      discountRounding: data.get("discountRounding")
        ? Number(data.get("discountRounding"))
        : null,
      saleStart: data.get("saleStart") || null,
      saleEnd: data.get("saleEnd") || null,
      isFeatured,
      isSale: data.get("isSale") === "on",
      images,
      // Главное фото — первое в массиве. Затирания больше нет
      // благодаря инициализации images из product.imageUrl выше
      // (Excel-товары), поэтому НЕ добавляем сюда фоллбек на
      // product.imageUrl: иначе удалить последнее фото у товара
      // стало бы невозможно (старое «воскресало» при сохранении).
      imageUrl: images[0]?.url || null,
      productLinks:
        !isEdit && copySource && linkWithCopySource && productLinks.linkedProductIds.length < 2
          ? {
              linkedProductIds: [copySource.id, NEW_PRODUCT_LINK_TOKEN],
              primaryProductId: copySource.id,
              labels: {},
              groupTitle: null,
            }
          : productLinks,
      ...(!isEdit && colorTwinEnabled
        ? {
            createColorTwin: {
              enabled: true,
              twinName: effectiveTwinName.trim() || undefined,
              twinSku: twinSkuOverride !== null ? effectiveTwinSku : undefined,
              twinPrice: twinPriceOverride.trim() !== "" ? Number(twinPriceOverride) : undefined,
            },
          }
        : {}),
    };

    try {
      const url = isEdit
        ? `/api/admin/products/${product.id}`
        : "/api/admin/products";
      const method = isEdit ? "PUT" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      const resBody = await res.json().catch(() => ({}));

      if (!res.ok) {
        throw new Error(
          (resBody as Record<string, string>).error || "Ошибка сохранения"
        );
      }

      const productId = product?.id || (resBody as Record<string, string>).id;
      const hadFeatured = Boolean(product?.isFeatured);
      const previousOrder = product?.featuredOrder ?? null;
      const requestedOrder =
        Number.isFinite(featuredOrder ?? NaN) && (featuredOrder ?? 0) > 0
          ? featuredOrder
          : null;
      const featuredOrderChanged =
        hadFeatured !== isFeatured || previousOrder !== requestedOrder;

      // Порядок популярных — отдельная настройка. Если её обновление
      // внезапно упадёт, сам товар уже всё равно сохранён и юзера
      // нельзя оставлять на форме с ощущением «ничего не сохранилось».
      if (productId && featuredOrderChanged) {
        try {
          const nextOrderIds = normalizeFeaturedOrderIds(
            featuredOrderIds,
            productId,
            isFeatured,
            requestedOrder
          );
          await fetch("/api/admin/settings", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              [FEATURED_ORDER_SETTING_KEY]: JSON.stringify(nextOrderIds),
            }),
          });
        } catch (err) {
          console.error("featured order update error:", err);
        }
      }

      // router.push сам подтянет свежие данные списка
      // (страница принудительно динамическая) — лишний
      // router.refresh() здесь только перезагружал
      // страницу после выхода из редактирования.
      router.push(`/${CLIENT_ADMIN_PATH}/products`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Произошла ошибка");
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!product?.id) return;
    if (!confirm("Удалить товар? Это действие необратимо.")) return;
    setDeleting(true);

    try {
      await fetch(`/api/admin/products/${product.id}`, { method: "DELETE" });
      router.push(`/${CLIENT_ADMIN_PATH}/products`);
    } catch {
      setError("Ошибка удаления");
      setDeleting(false);
    }
  }

  async function handleCreateExistingColorTwin() {
    if (!product?.id) return;
    setCreatingExistingTwin(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/products/${product.id}/color-twin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || "Не удалось создать парный вариант");
      }
      setCreatedExistingTwin({ id: data.twinId, name: data.twinName });
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ошибка создания парного варианта");
    } finally {
      setCreatingExistingTwin(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="admin-form admin-form--wide admin-stack--lg">
      {copySource && !isEdit && (
        <div
          className="admin-card"
          style={{
            borderColor: "rgba(44, 94, 79, 0.35)",
            background: "rgba(44, 94, 79, 0.04)",
          }}
        >
          <div className="admin-card__pad" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700 }}>
              <Copy size={16} />
              <span>
                Копия карточки «{copySource.name}»
                {copySource.sku ? ` (арт. оригинала: ${copySource.sku})` : ""}
              </span>
            </div>
            <div style={{ fontSize: 13, color: "var(--adm-muted, #555)" }}>
              Все характеристики, размеры, цены и фото уже подставлены (складской остаток обнулён, штрихкод присвоится новый). Измените только нужные поля и нажмите «Создать товар».
            </div>
            <label className="admin-check" style={{ marginTop: 2 }}>
              <input
                type="checkbox"
                checked={linkWithCopySource}
                onChange={(e) => setLinkWithCopySource(e.target.checked)}
              />
              <span>
                Сразу связать новую карточку с «{copySource.name}» в единую карточку на сайте (как на Ozon)
              </span>
            </label>
          </div>
        </div>
      )}

      {isEdit && product?.id && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            alignItems: "center",
          }}
        >
          <Link
            href={`/${CLIENT_ADMIN_PATH}/products/new?copyFrom=${encodeURIComponent(product.id)}`}
            prefetch={false}
            className="admin-btn admin-btn--outline"
            title="Открыть форму нового товара со всеми заполненными данными этой карточки"
          >
            <Copy size={15} />
            Создать копию карточки
          </Link>
          <Link
            href={`/${CLIENT_ADMIN_PATH}/eps-layout?product=${encodeURIComponent(product.id)}`}
            prefetch={false}
            className="admin-btn admin-btn--outline"
            title="Открыть заготовку этого товара и разложить её на листе"
          >
            <Scissors size={15} />
            Заготовка из EPS
          </Link>
          <button
            type="button"
            className="admin-btn admin-btn--outline"
            onClick={handleCreateExistingColorTwin}
            disabled={creatingExistingTwin}
            title={`Автоматически создать связанную карточку «${computedTwinName}» и объединить их по цвету`}
          >
            {creatingExistingTwin ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <Palette size={15} />
            )}
            {twinMeta.buttonLabel} (создать связанный дубликат)
          </button>
          {createdExistingTwin && (
            <span className="admin-badge admin-badge--green" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Check size={12} /> Создана и связана:{" "}
              <Link
                href={`/${CLIENT_ADMIN_PATH}/products/${createdExistingTwin.id}`}
                style={{ color: "inherit", textDecoration: "underline", fontWeight: 700 }}
              >
                {createdExistingTwin.name} →
              </Link>
            </span>
          )}
        </div>
      )}

      <div className="admin-card">
        <div className="admin-card__pad">
          <h2 className="admin-h2">Фотографии товара</h2>
          {/* Фото товара: новое фото заменяет текущее (галочку можно
              снять, если нужна галерея из нескольких снимков). */}
          <ImageUploader images={images} onChange={setImages} defaultReplace />
        </div>
      </div>

      <div className="admin-card">
        <div className="admin-card__pad admin-stack">
          <h2 className="admin-h2">Основная информация</h2>

          <div className="admin-grid-2">
            <div className="admin-field">
              <label className="admin-label">Название *</label>
              <input
                name="name"
                type="text"
                required
                defaultValue={product?.name || ""}
                onChange={(e) => setDraftName(e.target.value)}
                className="admin-input"
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Артикул / Номер</label>
              <input
                name="sku"
                type="text"
                defaultValue={product?.sku || ""}
                onChange={(e) => setDraftSku(e.target.value)}
                className="admin-input"
              />
            </div>
          </div>

          {!isEdit && (
            <div
              style={{
                padding: "12px 14px",
                borderRadius: 10,
                border: colorTwinEnabled
                  ? "1.5px solid var(--adm-pine, #2c5e4f)"
                  : "1px dashed var(--adm-border, rgba(0,0,0,0.18))",
                background: colorTwinEnabled
                  ? "rgba(44, 94, 79, 0.06)"
                  : "rgba(0, 0, 0, 0.015)",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                    Парный вариант другого цвета (связанная карточка)
                  </div>
                  <div style={{ fontSize: 12, color: "var(--adm-muted, #666)" }}>
                    Нажмите кнопку — и вместе с этой карточкой сразу создастся и привяжется карточка противоположного цвета (бурый ↔ белый).
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setColorTwinEnabled((v) => !v)}
                  className={
                    colorTwinEnabled
                      ? "admin-btn admin-btn--primary"
                      : "admin-btn admin-btn--outline"
                  }
                >
                  {colorTwinEnabled ? <Check size={15} /> : <Palette size={15} />}
                  {twinMeta.buttonLabel}
                </button>
              </div>

              {colorTwinEnabled && (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                    gap: 10,
                    paddingTop: 8,
                    borderTop: "1px solid rgba(44, 94, 79, 0.16)",
                  }}
                >
                  <div className="admin-field" style={{ margin: 0 }}>
                    <label className="admin-label" style={{ fontSize: 12 }}>
                      Название связанного дубликата ({twinMeta.targetLabel.toLowerCase()})
                    </label>
                    <input
                      type="text"
                      className="admin-input"
                      value={effectiveTwinName}
                      onChange={(e) => setTwinNameOverride(e.target.value)}
                      placeholder={computedTwinName}
                    />
                    {detectCardboardColor(draftName, null) === null && draftName.trim() && (
                      <span className="admin-hint">
                        Основная сохранится как «{previewPrimaryName}», а парная — «{effectiveTwinName}».
                      </span>
                    )}
                  </div>
                  <div className="admin-field" style={{ margin: 0 }}>
                    <label className="admin-label" style={{ fontSize: 12 }}>
                      Цена {twinMeta.targetLabel === "Белый" ? "белого" : "бурого"} варианта (₽)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      className="admin-input"
                      value={twinPriceOverride}
                      onChange={(e) => setTwinPriceOverride(e.target.value)}
                      placeholder="Оставьте пустым — будет та же цена"
                    />
                  </div>
                  <div className="admin-field" style={{ margin: 0 }}>
                    <label className="admin-label" style={{ fontSize: 12 }}>
                      Артикул 2-й карточки
                    </label>
                    <input
                      type="text"
                      className="admin-input"
                      value={effectiveTwinSku}
                      onChange={(e) => setTwinSkuOverride(e.target.value)}
                      placeholder="Необязательно"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="admin-field">
            <label className="admin-label">Штрихкод (EAN-13)</label>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                name="barcode"
                type="text"
                inputMode="numeric"
                value={barcodeValue}
                onChange={(e) =>
                  setBarcodeValue(e.target.value.replace(/[^\d\s]/g, ""))
                }
                maxLength={16}
                placeholder={
                  isEdit
                    ? "Сгенерируется автоматически"
                    : "Присвоится автоматически при сохранении"
                }
                className="admin-input"
                style={{ fontFamily: "var(--f-mono, monospace)" }}
              />
              {isEdit && (
                <button
                  type="button"
                  className="admin-btn admin-btn--ghost"
                  onClick={handleRegenerateBarcode}
                  disabled={regeneratingBarcode}
                  title="Выдать товару новый штрихкод (ручная смена — по кнопке «Обновить штрихкоды» в списке товары с рабочим кодом не трогаются)"
                >
                  {regeneratingBarcode ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <RefreshCw size={14} />
                  )}
                  Новый код
                </button>
              )}
            </div>
            <div className="admin-hint">
              Постоянный код товара: присваивается один раз и не меняется при
              правках. Здесь его можно изменить вручную — например, если
              этикетка повреждена и нужно перевыпустить код.
            </div>
          </div>

          <div className="admin-field">
            <label className="admin-label">Категория</label>
            <select
              name="categoryId"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="admin-select"
            >
              <option value="">Без категории</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </div>

          <div className="admin-field">
            <div className="md-editor__head">
              <label className="admin-label" htmlFor="pf-description">
                Описание
              </label>
              <div className="md-tabs">
                <button
                  type="button"
                  className={`md-tab${!descPreview ? " md-tab--active" : ""}`}
                  onClick={() => setDescPreview(false)}
                >
                  Текст
                </button>
                <button
                  type="button"
                  className={`md-tab${descPreview ? " md-tab--active" : ""}`}
                  onClick={() => setDescPreview(true)}
                >
                  Предпросмотр
                </button>
              </div>
            </div>

            {descPreview ? (
              <div className="md-preview">
                {descValue.trim() ? (
                  <MarkdownText text={descValue} />
                ) : (
                  <span className="md-preview__empty">
                    Пусто — переключитесь на «Текст» и напишите описание
                  </span>
                )}
              </div>
            ) : (
              <>
                <div className="md-toolbar">
                  <button
                    type="button"
                    className="md-tool-btn"
                    title="Жирный"
                    onClick={() => descWrap("**", "**")}
                  >
                    <Bold size={13} />
                  </button>
                  <button
                    type="button"
                    className="md-tool-btn"
                    title="Курсив"
                    onClick={() => descWrap("*", "*")}
                  >
                    <Italic size={13} />
                  </button>
                  <button
                    type="button"
                    className="md-tool-btn"
                    title="Заголовок"
                    onClick={() => descPrefix("### ")}
                  >
                    <Heading3 size={13} />
                  </button>
                  <button
                    type="button"
                    className="md-tool-btn"
                    title="Список"
                    onClick={() => descPrefix("- ")}
                  >
                    <List size={13} />
                  </button>
                  <button
                    type="button"
                    className="md-tool-btn"
                    title="Нумерованный список"
                    onClick={() => descPrefix("1. ")}
                  >
                    <ListOrdered size={13} />
                  </button>
                  <button
                    type="button"
                    className="md-tool-btn"
                    title="Ссылка"
                    onClick={() => descWrap("[", "](https://)", "текст ссылки")}
                  >
                    <Link2 size={13} />
                  </button>
                  <button
                    type="button"
                    className="md-tool-btn"
                    title="Цитата"
                    onClick={() => descPrefix("> ")}
                  >
                    <Quote size={13} />
                  </button>
                </div>
                <textarea
                  id="pf-description"
                  ref={descRef}
                  name="description"
                  rows={6}
                  value={descValue}
                  onChange={(e) => setDescValue(e.target.value)}
                  className="admin-textarea"
                  placeholder={
                    "Короб для переезда и хранения.\n\n- выдерживает до 20 кг\n- **5-слойный** картон\n- размер в сборе: 400×300×300 мм"
                  }
                />
                <div className="md-hint">
                  Поддерживается Markdown: **жирный**, *курсив*, ### заголовок,
                  - список, 1. нумерованный, [текст ссылки](https://)
                </div>
              </>
            )}
          </div>

          <div className="admin-field">
            <label className="admin-label">Примечание</label>
            <input
              name="note"
              type="text"
              defaultValue={product?.note || ""}
              placeholder='например: "под заказ", "двойные борта"'
              className="admin-input"
            />
          </div>
        </div>
      </div>

      <div className="admin-card">
        <div className="admin-card__pad admin-stack">
          <h2 className="admin-h2">Цены и Скидки</h2>
          <div className="admin-grid-4">
            <div className="admin-field">
              <label className="admin-label">Розничная цена, ₽</label>
              <input
                name="price"
                type="number"
                step="0.01"
                defaultValue={product?.price ?? ""}
                onChange={(e) => setDraftPrice(e.target.value)}
                placeholder="0.00"
                className="admin-input"
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Закупочная цена, ₽</label>
              <input
                name="purchasePrice"
                type="number"
                step="0.01"
                defaultValue={product?.purchasePrice ?? ""}
                placeholder="0.00"
                className="admin-input"
              />
              <span className="admin-hint">Для расчёта прибыли в отчётах. Берётся, если нет цены из поставки.</span>
            </div>
            <div className="admin-field">
              <label className="admin-label">Оптовая цена, ₽</label>
              <input
                name="priceWholesale"
                type="number"
                step="0.01"
                defaultValue={product?.priceWholesale ?? ""}
                className="admin-input"
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Мин. опт (шт.)</label>
              <input
                name="minWholesaleQty"
                type="number"
                defaultValue={product?.minWholesaleQty ?? ""}
                className="admin-input"
              />
            </div>
          </div>

          <div className="admin-grid-3" style={{ marginTop: 12 }}>
            <div className="admin-field">
              <label className="admin-label">Тип скидки</label>
              <select
                name="discountType"
                defaultValue={product?.discountType || ""}
                className="admin-select"
              >
                <option value="">Без скидки</option>
                <option value="percent">Процент (%)</option>
                <option value="fixed">Сумма в рублях (₽)</option>
              </select>
            </div>
            <div className="admin-field">
              <label className="admin-label">Величина скидки</label>
              <input
                name="discountValue"
                type="number"
                step="0.01"
                defaultValue={product?.discountValue ?? ""}
                placeholder="Напр. 15 или 500"
                className="admin-input"
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Бейдж скидки (текст)</label>
              <input
                name="discountBadge"
                type="text"
                defaultValue={product?.discountBadge || ""}
                placeholder="Напр. -15% или Скидка"
                className="admin-input"
              />
            </div>
          </div>

          <div className="admin-grid-3" style={{ marginTop: 12 }}>
            <div className="admin-field">
              <label className="admin-label">Округление цены со скидкой</label>
              <select
                name="discountRounding"
                defaultValue={product?.discountRounding ? String(product.discountRounding) : ""}
                className="admin-select"
              >
                <option value="">Как обычно (процент — до рубля)</option>
                <option value="0.5">До 0,5 ₽</option>
                <option value="1">До 1 ₽</option>
              </select>
            </div>
            <div className="admin-field">
              <label className="admin-label">Распродажа: начало акции</label>
              <input
                name="saleStart"
                type="date"
                defaultValue={product?.saleStart || ""}
                className="admin-input"
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Распродажа: конец акции</label>
              <input
                name="saleEnd"
                type="date"
                defaultValue={product?.saleEnd || ""}
                className="admin-input"
              />
              <span className="admin-hint">
                Пусто — бессрочно. Даты работают вместе с флагом «Распродажа
                остатков»: секция на главной показывает товары только в периоде.
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="admin-card">
        <div className="admin-card__pad admin-stack">
          <h2 className="admin-h2">Характеристики</h2>
          {dimensionProfiles.length > 0 && (
            <div className="admin-field" style={{ maxWidth: 420 }}>
              <label className="admin-label">Тип размеров</label>
              <select
                value={dimensionProfileId}
                onChange={(e) => setDimensionProfileId(e.target.value)}
                className="admin-select"
              >
                <option value="">Как у категории — {categoryProfileName}</option>
                {dimensionProfiles.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
              <span className="admin-hint">
                Набор и порядок полей задаются в «Товары → Категории → Типы размеров».
              </span>
            </div>
          )}
          <div className="admin-grid-4">
            {activeProfile.fields.map((f) => {
              const v = dimFor(f.key, f.unit);
              const units = Array.from(new Set<string>([...DIMENSION_UNITS, f.unit, v.unit].filter(Boolean)));
              return (
                <div className="admin-field" key={f.key}>
                  <label className="admin-label">{f.label}</label>
                  <div style={{ display: "flex", gap: 6 }}>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={v.value}
                      onChange={(event) => setDim(f.key, f.unit, { value: event.target.value })}
                      className="admin-input"
                      style={{ flex: 1, minWidth: 0 }}
                      aria-label={f.label}
                    />
                    <select
                      value={v.unit}
                      onChange={(event) => setDim(f.key, f.unit, { unit: event.target.value })}
                      className="admin-select"
                      style={{ width: 78, flex: "none" }}
                      aria-label={`Единица: ${f.label}`}
                    >
                      {units.map((u) => (
                        <option key={u} value={u}>{u}</option>
                      ))}
                    </select>
                  </div>
                </div>
              );
            })}
            {hasBoxKeys && (
              <div className="admin-field">
                <label className="admin-label">Объём, л</label>
                <input
                  name="volume"
                  type="number"
                  step="0.001"
                  value={calculatedVolume ?? ""}
                  readOnly
                  placeholder="Заполните Д × Ш × В"
                  className="admin-input"
                  aria-describedby="product-volume-hint"
                />
                <span id="product-volume-hint" className="admin-hint">
                  {calculatedVolume != null
                    ? "Рассчитан автоматически по трём размерам"
                    : "Появится автоматически, когда заполнены длина, ширина и высота"}
                </span>
              </div>
            )}
          </div>
          <div className="admin-hint">
            На сайте: <strong>{formatDimensionValues(currentDimensionValues) || "размеры не заданы"}</strong>
          </div>

          <div className="admin-grid-3">
            <div className="admin-field">
              <label className="admin-label">Материал</label>
              <input
                name="material"
                type="text"
                defaultValue={product?.material || ""}
                onChange={(e) => setDraftMaterial(e.target.value)}
                placeholder="Т23К, микрогофра..."
                className="admin-input"
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Остаток на складе (шт.)</label>
              <input
                name="stockQty"
                type="number"
                defaultValue={product?.stockQty ?? 0}
                placeholder="0"
                className="admin-input"
              />
              <span className="admin-hint">
                Наличие определяется автоматически: при остатке ≥ 1 шт. товар доступен к заказу, при 0 — «Под заказ».
              </span>
            </div>
            <div className="admin-field">
              <label className="admin-label">Предупреждать при остатке ≤</label>
              <input
                name="stockWarnQty"
                type="number"
                min={0}
                defaultValue={product?.stockWarnQty ?? ""}
                placeholder="Напр. 10"
                className="admin-input"
              />
              <span className="admin-hint">На дашборде появится «пополните» при этом остатке.</span>
            </div>
            <div className="admin-field">
              <label className="admin-label">В упаковке (шт.)</label>
              <input
                name="packQty"
                type="number"
                min="0"
                defaultValue={product?.packQty ?? ""}
                className="admin-input"
              />
            </div>
          </div>

        </div>
      </div>

      <div className="admin-card">
        <div className="admin-card__pad admin-stack">
          <h2 className="admin-h2">Связка карточек (как на Ozon)</h2>
          <LinkedProductsEditor
            productId={product?.id}
            currentCard={{
              id: product?.id || NEW_PRODUCT_LINK_TOKEN,
              name: draftName || product?.name || "Новый товар",
              sku: draftSku || null,
              price: draftPrice !== "" ? Number(draftPrice) : null,
              stockQty: product?.stockQty ?? 0,
              imageUrl: images[0]?.url || null,
              categoryId: categoryId || null,
              dimensionLength: legacyDims.dimensionLength,
              dimensionWidth: legacyDims.dimensionWidth,
              dimensionHeight: legacyDims.dimensionHeight,
              dimensionUnit: legacyDims.dimensionUnit,
              dimensionValues: currentDimensionValues,
            }}
            allProducts={linkableProducts}
            initialLinkedIds={productLinks.linkedProductIds}
            initialPrimaryId={productLinks.primaryProductId}
            initialLabels={productLinks.labels || {}}
            initialGroupTitle={productLinks.groupTitle}
            onChange={setProductLinks}
          />
        </div>
      </div>

      <div className="admin-card">
        <div className="admin-card__pad admin-stack">
          <h2 className="admin-h2">Настройки</h2>
          <div className="admin-grid-2">
            {[
              {
                name: "isVisible",
                label: "Показывать на сайте",
                defaultChecked: product?.isVisible ?? true,
              },
              {
                name: "isPromo",
                label: "Акционный товар",
                defaultChecked: product?.isPromo ?? false,
              },
              {
                name: "isFeatured",
                label: "Популярный товар",
                defaultChecked: product?.isFeatured ?? false,
              },
              {
                name: "isSale",
                label: "Распродажа остатков (показывать в секции на главной)",
                defaultChecked: product?.isSale ?? false,
              },
            ].map((flag) => {
              const lockedByService = flag.name === "isVisible" && isServiceChecked;
              return (
                <label key={flag.name} className="admin-check">
                  <input
                    name={flag.name}
                    type="checkbox"
                    defaultChecked={flag.defaultChecked}
                    disabled={lockedByService}
                  />
                  <span>
                    {flag.label}
                    {lockedByService && (
                      <span style={{ color: "var(--adm-sand)", fontSize: 12 }}>
                        {" "}— у услуги недоступно
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </div>

          <div
            className="admin-field"
            style={{
              marginTop: 12,
              padding: 14,
              border: "1px solid var(--adm-border)",
              borderRadius: 10,
              background: isServiceChecked ? "rgba(16,122,87,0.07)" : "transparent",
            }}
          >
            <label className="admin-check" style={{ marginBottom: 8 }}>
              <input
                type="checkbox"
                checked={isServiceChecked}
                onChange={(e) => setIsServiceChecked(e.target.checked)}
              />
              <span style={{ fontWeight: 700 }}>Это услуга, а не складской товар</span>
            </label>
            <p className="admin-hint" style={{ margin: 0 }}>
              {isServiceChecked
                ? "Позиция с ценой: её можно указывать в поставке и в заказе, но остаток на складе, резерв, инвентаризация и себестоимость склада её не касаются — при проведении документа склад не меняется. Размеры и артикул заполнять не нужно, на сайте позиция не показывается. Подходит для резки, доставки, упаковки, нанесения логотипа, аренды."
                : "Включите, если позиция — работа или услуга, а не коробку, которую кладовщик считает на складе."}
            </p>
          </div>

          <div
            className="admin-field"
            style={{
              marginTop: 12,
              padding: 14,
              border: "1px solid var(--adm-border)",
              borderRadius: 10,
              background: madeToOrderChecked ? "rgba(200,134,10,0.06)" : "transparent",
            }}
          >
            <label className="admin-check" style={{ marginBottom: 8 }}>
              <input
                name="madeToOrder"
                type="checkbox"
                checked={madeToOrderChecked}
                onChange={(e) => setMadeToOrderChecked(e.target.checked)}
              />
              <span style={{ fontWeight: 700 }}>Под заказ (без цены на сайте)</span>
            </label>
            {madeToOrderChecked && (
              <div style={{ display: "flex", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
                <div className="admin-field" style={{ margin: 0, minWidth: 220 }}>
                  <label className="admin-label">Минимальное кол-во для заказа, шт.</label>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={madeToOrderMinQty}
                    onChange={(e) => setMadeToOrderMinQty(e.target.value)}
                    placeholder="например: 100"
                    className="admin-input"
                  />
                  <span className="admin-hint">От какого количества изготавливаем. На сайте покажется «От N шт.»</span>
                </div>
                <div style={{ fontSize: 12, color: "var(--adm-muted)", maxWidth: 320, lineHeight: 1.4 }}>
                  Если указано — на карточке товара и в каталоге будет «Под заказ от {madeToOrderMinQty || "…"} шт.» и в отдельной вкладке «Товары под заказ» можно массово менять это число.
                </div>
              </div>
            )}
          </div>

          <div
            className="admin-field"
            style={{
              marginTop: 12,
              padding: 14,
              border: "1px solid var(--adm-border)",
              borderRadius: 10,
              background: isCuttableChecked ? "rgba(59,130,246,0.06)" : "transparent",
            }}
          >
            <label className="admin-check" style={{ marginBottom: 8 }}>
              <input
                type="checkbox"
                checked={isCuttableChecked}
                onChange={(e) => setIsCuttableChecked(e.target.checked)}
              />
              <span style={{ fontWeight: 700 }}>Можно продавать рулонами и метрами (плёнка, отмотка)</span>
            </label>
            {isCuttableChecked && (
              <div style={{ display: "flex", gap: 12, alignItems: "flex-start", flexWrap: "wrap", marginTop: 8 }}>
                <div className="admin-field" style={{ margin: 0, minWidth: 160 }}>
                  <label className="admin-label">Метров в рулоне</label>
                  <input
                    type="number"
                    min={0.01}
                    step={0.01}
                    value={cutMetersPerRoll}
                    onChange={(e) => setCutMetersPerRoll(e.target.value)}
                    placeholder="100"
                    className="admin-input"
                  />
                  <span className="admin-hint">Обычно 100 м</span>
                </div>
                <div className="admin-field" style={{ margin: 0, minWidth: 160 }}>
                  <label className="admin-label">Цена за метр, ₽</label>
                  <input
                    type="number"
                    min={0}
                    step={0.01}
                    value={cutPricePerMeter}
                    onChange={(e) => setCutPricePerMeter(e.target.value)}
                    placeholder="например: 12"
                    className="admin-input"
                  />
                  <span className="admin-hint">Если не указана — считается из цены рулона</span>
                </div>
                <div className="admin-field" style={{ margin: 0, minWidth: 100 }}>
                  <label className="admin-label">Ед. изм.</label>
                  <input
                    type="text"
                    value={cutUnitName}
                    onChange={(e) => setCutUnitName(e.target.value)}
                    placeholder="м"
                    className="admin-input"
                    maxLength={5}
                  />
                </div>
                <div style={{ fontSize: 12, color: "var(--adm-muted)", maxWidth: 340, lineHeight: 1.4 }}>
                  Товар можно будет добавить в заказ как рулоны и как метры. Остаток показывается автоматом: напр. 5 рулонов по 100 м + 90 м = 5.9 рулона. При отмотке 10 м остаток станет 5 рул. + 80 м. На карточке сайта будет пометка «Можно рулоном и метрами».
                </div>
              </div>
            )}
          </div>

          <div className="admin-grid-2" style={{ marginTop: 12 }}>
            <div className="admin-field">
              <label className="admin-label">Метка товара</label>
              <input
                name="promoLabel"
                type="text"
                value={promoLabel}
                onChange={(event) => setPromoLabel(event.target.value)}
                placeholder='например: "Хит", "Акция"'
                className="admin-input"
              />
              <div className="product-label-colors">
                <label className="product-label-color">
                  <span>Цвет метки</span>
                  <input
                    name="promoLabelColor"
                    type="color"
                    value={promoLabelColor}
                    onChange={(event) => setPromoLabelColor(event.target.value)}
                  />
                  <code>{promoLabelColor}</code>
                </label>
                <label className="product-label-color">
                  <span>Цвет текста</span>
                  <input
                    name="promoLabelTextColor"
                    type="color"
                    value={promoLabelTextColor}
                    onChange={(event) => setPromoLabelTextColor(event.target.value)}
                  />
                  <code>{promoLabelTextColor}</code>
                </label>
              </div>
              <div className="product-label-preview" aria-live="polite">
                <span
                  style={{
                    backgroundColor: promoLabelColor,
                    color: promoLabelTextColor,
                  }}
                >
                  {promoLabel || "Пример метки"}
                </span>
              </div>
            </div>
            <div className="admin-field">
              <label className="admin-label">Метки товара (плитки на главной)</label>
              <div className="product-tags">
                {tags.map((t) => (
                  <span key={t} className="product-tag">
                    {t}
                    <button
                      type="button"
                      onClick={() => removeTag(t)}
                      aria-label={`Убрать метку ${t}`}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
                {tags.length === 0 && (
                  <span className="product-tags__empty">Меток нет</span>
                )}
              </div>
              <input
                type="text"
                value={tagInput}
                onChange={(e) => {
                  const v = e.target.value;
                  // Запятая = «добавить метку»
                  if (v.includes(",")) addTags(v);
                  else setTagInput(v);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addTags(tagInput);
                  }
                }}
                onBlur={() => addTags(tagInput)}
                className="admin-input"
                placeholder="озон, вб, сдэк, гост — Enter для добавления"
                list="product-known-tags"
              />
              <datalist id="product-known-tags">
                {knownTags.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
              {knownTags.length > 0 && (
                <div className="product-tags product-tags--suggest">
                  {knownTags
                    .filter((t) => !tags.includes(t))
                    .slice(0, 12)
                    .map((t) => (
                      <button
                        key={t}
                        type="button"
                        className="product-tag product-tag--add"
                        onClick={() => addTags(t)}
                      >
                        + {t}
                      </button>
                    ))}
                </div>
              )}
              <span className="admin-hint">
                По меткам собираются плитки разделов на главной. У товара может
                быть несколько меток сразу (озон, вб, сдэк, гост). Бейдж товара
                («Хит») тоже работает как метка.
              </span>
            </div>

            <div className="admin-field">
              <label className="admin-label">Порядок в популярных</label>              <input
                name="featuredOrder"
                type="number"
                min={1}
                step={1}
                defaultValue={product?.featuredOrder ?? ""}
                placeholder="1 — самый первый"
                className="admin-input"
              />
              <span className="admin-hint">
                Работает для товаров с флагом «Популярный товар». Если оставить пустым — товар будет добавлен в конец блока.
              </span>
            </div>
          </div>
        </div>
      </div>

      {error && <div className="admin-error">{error}</div>}

      <div className="admin-form-actions">
        <div className="admin-form-actions__left">
          <button
            type="submit"
            disabled={saving}
            className="admin-btn admin-btn--primary"
          >
            {saving ? (
              <>
                <Loader2 size={16} className="animate-spin" /> Сохранение...
              </>
            ) : (
              <>
                <Save size={16} />{" "}
                {isEdit
                  ? "Сохранить"
                  : colorTwinEnabled
                    ? `Создать 2 связанные карточки (${twinMeta.sourceLabel.toLowerCase()} + ${twinMeta.targetLabel.toLowerCase()})`
                    : "Создать товар"}
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => router.back()}
            className="admin-btn admin-btn--ghost"
          >
            Отмена
          </button>
        </div>

        {isEdit && (
          <button
            type="button"
            onClick={handleDelete}
            disabled={deleting}
            className="admin-btn admin-btn--danger"
          >
            {deleting ? (
              <Loader2 size={16} className="animate-spin" />
            ) : (
              <Trash2 size={16} />
            )}
            Удалить товар
          </button>
        )}
      </div>
    </form>
  );
}
