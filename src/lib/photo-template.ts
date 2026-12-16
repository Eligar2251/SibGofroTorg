import {
  formatDimensionValues,
  normalizeDimensionValues,
  type DimensionProfile,
  type DimensionValue,
} from "./dimension-profiles";
// =========================================================
// FILE: src/lib/photo-template.ts
// Модель «шаблона фото» для авто-генерации карточек товаров:
// типы элементов канваса, плейсхолдеры ({{size}}, {{name}} …)
// и подстановка данных товара. Используется в админке
// (PhotoTemplateGenerator) — серверных зависимостей нет.
// =========================================================

export interface PhotoTextElement {
  id: string;
  type: "text";
  x: number;
  y: number;
  text: string;
  fontSize: number;
  fontFamily: string;
  color: string;
  /** 400 / 700 / 900 */
  fontWeight: number;
  italic: boolean;
  align: "left" | "center" | "right";
  /** Максимальная ширина текста (px) — по ней идёт перенос строк */
  width: number;
  /** Множитель межстрочного интервала (1 = размер шрифта) */
  lineHeight: number;
  /** Трекинг, px */
  letterSpacing: number;
  /** Поворот вокруг центра, градусы */
  rotation?: number;
  /** Фоновая подложка под текстом (видимый блок) */
  background?: { color: string; radius: number } | null;
  /** Горизонтальный отступ текста до краёв блока, px */
  paddingX?: number;
  /** Вертикальный отступ текста до краёв блока, px */
  paddingY?: number;
  /** Выравнивание текста внутри блока по вертикали */
  verticalAlign?: "top" | "middle" | "bottom";
  /** Тень под блоком текста */
  shadow?: { x: number; y: number; blur: number; color: string } | null;
}

export interface PhotoRectElement {
  id: string;
  type: "rect";
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  radius: number;
  /** Поворот вокруг центра, градусы */
  rotation?: number;
}

export interface PhotoImageElement {
  id: string;
  type: "image";
  x: number;
  y: number;
  width: number;
  height: number;
  src: string;
  fit: "cover" | "contain";
  radius: number;
  /** Поворот вокруг центра, градусы */
  rotation?: number;
}

/** Стрелка: прямая линия от (x, y) до (x2, y2) с наконечником. */
export interface PhotoArrowElement {
  id: string;
  type: "arrow";
  x: number;
  y: number;
  x2: number;
  y2: number;
  color: string;
  /** Толщина линии, px */
  width: number;
  /** Размер наконечника, px */
  headSize: number;
}

/**
 * Группа элементов. Дети хранятся в ЛОКАЛЬНЫХ координатах (относительно
 * левого верхнего угла общей обёртки детей). Трансформация группы:
 * translate(x, y) → rotate(rotation) вокруг центра обёртки. Дети при
 * этом сохраняют собственные координаты/поворот — как во Figma.
 */
export interface PhotoGroupElement {
  id: string;
  type: "group";
  x: number;
  y: number;
  rotation?: number;
  items: PhotoTemplateElement[];
}

export type PhotoTemplateElement =
  | PhotoTextElement
  | PhotoRectElement
  | PhotoImageElement
  | PhotoArrowElement
  | PhotoGroupElement;

export interface PhotoTemplate {
  width: number;
  height: number;
  background:
    | { type: "color"; color: string }
    | { type: "image"; src: string; fit: "cover" | "contain" };
  elements: PhotoTemplateElement[];
}

/** Товар, нужный для подстановки токенов и предпросмотра. */
export interface PhotoProduct {
  id: string;
  name: string;
  sku: string | null;
  price: number | null;
  categoryId: string | null;
  dimensionLength: number | null;
  dimensionWidth: number | null;
  dimensionHeight: number | null;
  dimensionUnit: string | null;
  dimensionValues?: import("@/lib/dimension-profiles").DimensionValue[] | null;
  material: string | null;
  volume: number | null;
  barcode: string | null;
  imageUrl: string | null;
}

/** Справочник доступных плейсхолдеров (для подсказок в UI). */
export const PHOTO_PLACEHOLDERS: {
  token: string;
  label: string;
  example: string;
}[] = [
  { token: "{{size}}", label: "Размер (все параметры)", example: "600×400×400 мм" },
  { token: "{{length}}", label: "Длина (ед.: {{length_unit}})", example: "600" },
  { token: "{{width}}", label: "Ширина (ед.: {{width_unit}})", example: "400" },
  { token: "{{height}}", label: "Высота (ед.: {{height_unit}})", example: "400" },
  { token: "{{thickness}}", label: "Толщина (ед.: {{thickness_unit}})", example: "45" },
  { token: "{{unit}}", label: "Ед. измерения", example: "мм" },
  { token: "{{name}}", label: "Название товара", example: "Короб Т-23" },
  { token: "{{sku}}", label: "Артикул", example: "Т-23" },
  { token: "{{price}}", label: "Цена", example: "35 ₽" },
  { token: "{{volume}}", label: "Объём", example: "96 л" },
  { token: "{{material}}", label: "Материал", example: "3-слойный" },
  { token: "{{barcode}}", label: "Штрихкод", example: "2000000000007" },
];

const BUILTIN_DIMENSION_KEYS = ["length", "width", "height", "thickness"] as const;

/** Список плейсхолдеров с учётом пользовательских полей из типов размеров. */
export function buildPhotoPlaceholders(
  profiles?: readonly Pick<DimensionProfile, "fields">[] | null
): { token: string; label: string; example: string }[] {
  const out = [...PHOTO_PLACEHOLDERS];
  const seen = new Set(out.map((ph) => ph.token.toLowerCase()));
  for (const profile of profiles || []) {
    for (const field of profile.fields || []) {
      const key = String(field.key || "").trim().toLowerCase();
      if (!key || !/^[a-z0-9_]+$/.test(key)) continue;
      const token = `{{${key}}}`;
      if (seen.has(token)) continue;
      seen.add(token);
      out.splice(5, 0, {
        token,
        label: `${field.label} (ед.: {{${key}_unit}})`,
        example: field.unit || "",
      });
    }
  }
  return out;
}

/** Собирает все известные ключи полей размеров из профилей и товаров. */
export function collectDimensionKeys(
  profiles?: readonly Pick<DimensionProfile, "fields">[] | null,
  products?: readonly Pick<PhotoProduct, "dimensionValues">[] | null
): string[] {
  const keys = new Set<string>(BUILTIN_DIMENSION_KEYS);
  for (const profile of profiles || []) {
    for (const field of profile.fields || []) {
      const key = String(field.key || "").trim().toLowerCase();
      if (key && /^[a-z0-9_]+$/.test(key)) keys.add(key);
    }
  }
  for (const product of products || []) {
    const normalized = normalizeDimensionValues(product.dimensionValues);
    for (const dv of normalized || []) {
      const key = String(dv.key || "").trim().toLowerCase();
      if (key && /^[a-z0-9_]+$/.test(key)) keys.add(key);
    }
  }
  return Array.from(keys);
}

/** Есть ли у товара заполненные размеры (по профилю или в старых колонках Д×Ш×В). */
export function hasProductDimensions(
  product: PhotoProduct | null | undefined
): boolean {
  if (!product) return false;
  const normalized = normalizeDimensionValues(product.dimensionValues);
  if (normalized && normalized.length > 0) return true;
  return (
    (product.dimensionLength != null && product.dimensionLength > 0) ||
    (product.dimensionWidth != null && product.dimensionWidth > 0) ||
    (product.dimensionHeight != null && product.dimensionHeight > 0)
  );
}

const FONT_FAMILIES = ["Oswald", "Inter", "Montserrat", "Georgia", "Arial"];

export function photoFontFamilies(): string[] {
  return FONT_FAMILIES;
}

/** Число без хвостовых нулей (до 3 знаков): 600 → "600", 0.495 → "0.495". */
function trimNum(value: number): string {
  if (!Number.isFinite(value)) return "";
  return String(Math.round(value * 1000) / 1000);
}

function resolveDimField(
  dimMap: Map<string, { value: string; unit: string }>,
  key: string,
  legacyValue: number | null | undefined,
  defaultUnit: string
): { value: string; unit: string } {
  const fromProfile = dimMap.get(key);
  if (fromProfile) return fromProfile;
  if (legacyValue != null && legacyValue > 0) {
    return { value: trimNum(legacyValue), unit: defaultUnit };
  }
  return { value: "", unit: "" };
}

/**
 * Формирует карту токенов для товара. Ключи — без фигурных скобок.
 * Значения берутся в первую очередь из dimensionValues (скотч, стрейч и любые
 * типы размеров), с откатом к старым колонкам dimensionLength/Width/Height.
 */
export function buildProductTokens(
  product: PhotoProduct | null | undefined,
  extraDimensionKeys?: readonly string[]
): Record<string, string> {
  const p = product;
  if (!p) {
    const out: Record<string, string> = Object.fromEntries(
      PHOTO_PLACEHOLDERS.map((ph) => [
        ph.token.slice(2, -2),
        `[${ph.label}]`,
      ])
    );
    for (const rawKey of extraDimensionKeys || []) {
      const key = String(rawKey || "").trim().toLowerCase();
      if (!key) continue;
      if (!(key in out)) out[key] = `[${key}]`;
      const unitKey = `${key}_unit`;
      if (!(unitKey in out)) out[unitKey] = `[Ед.: ${key}]`;
    }
    return out;
  }

  const normalizedValues: DimensionValue[] | null = normalizeDimensionValues(
    p.dimensionValues
  );
  const filledValues = (normalizedValues || []).filter(
    (v) => v.value != null && v.value > 0
  );
  const dimMap = new Map<string, { value: string; unit: string }>();
  for (const dv of filledValues) {
    const key = String(dv.key || "").trim().toLowerCase();
    if (!key || dimMap.has(key)) continue;
    dimMap.set(key, {
      value: trimNum(dv.value as number),
      unit: (dv.unit || "").trim(),
    });
  }

  const fallbackUnit = (p.dimensionUnit || "мм").trim();
  const profileUnits = new Set(filledValues.map((v) => (v.unit || "").trim()).filter(Boolean));
  const unit = profileUnits.size === 1 ? Array.from(profileUnits)[0] : fallbackUnit;

  const dims = [p.dimensionLength, p.dimensionWidth, p.dimensionHeight]
    .map((v) => (v != null && v > 0 ? trimNum(v) : null))
    .filter((v): v is string => v !== null);
  const size =
    formatDimensionValues(normalizedValues) ||
    (dims.length > 0 ? `${dims.join("×")} ${unit}` : "");

  const lengthField = resolveDimField(dimMap, "length", p.dimensionLength, fallbackUnit);
  const widthField = resolveDimField(dimMap, "width", p.dimensionWidth, fallbackUnit);
  const heightField = resolveDimField(dimMap, "height", p.dimensionHeight, fallbackUnit);
  const thicknessField = resolveDimField(dimMap, "thickness", null, fallbackUnit);

  const price =
    p.price != null ? `${p.price.toLocaleString("ru-RU")} ₽` : "по запросу";
  const volume = p.volume != null ? `${trimNum(p.volume)} л` : "";

  const tokens: Record<string, string> = {
    size,
    length: lengthField.value,
    length_unit: lengthField.unit,
    width: widthField.value,
    width_unit: widthField.unit,
    height: heightField.value,
    height_unit: heightField.unit,
    thickness: thicknessField.value,
    thickness_unit: thicknessField.unit,
    unit,
    name: p.name || "",
    sku: p.sku || "",
    price,
    volume,
    material: p.material || "",
    barcode: p.barcode || "",
  };

  for (const rawKey of extraDimensionKeys || []) {
    const key = String(rawKey || "").trim().toLowerCase();
    if (!key) continue;
    if (!(key in tokens)) {
      const entry = dimMap.get(key);
      tokens[key] = entry?.value ?? "";
    }
    const unitKey = `${key}_unit`;
    if (!(unitKey in tokens)) {
      const entry = dimMap.get(key);
      tokens[unitKey] = entry?.unit ?? "";
    }
  }

  for (const [key, entry] of dimMap.entries()) {
    if (!(key in tokens)) tokens[key] = entry.value;
    const unitKey = `${key}_unit`;
    if (!(unitKey in tokens)) tokens[unitKey] = entry.unit;
  }

  return tokens;
}

/** Подставляет {{токены}} в строку по карте значений. */
export function substituteTokens(
  text: string,
  tokens: Record<string, string>
): string {
  return text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => {
    const value = tokens[key] ?? tokens[key.toLowerCase()];
    return value != null ? value : match;
  });
}

export function createElementId(): string {
  return `el_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

export function createDefaultTemplate(): PhotoTemplate {
  const W = 1000;
  const H = 1000;
  return {
    width: W,
    height: H,
    background: { type: "color", color: "#f4f1ea" },
    elements: [
      {
        id: createElementId(),
        type: "rect",
        x: 0,
        y: 0,
        width: W,
        height: 120,
        color: "#2d6a4f",
        radius: 0,
      },
      {
        id: createElementId(),
        type: "text",
        x: 60,
        y: 34,
        text: "{{name}}",
        fontSize: 64,
        fontFamily: "Oswald",
        color: "#ffffff",
        fontWeight: 700,
        italic: false,
        align: "left",
        width: 880,
        lineHeight: 1.1,
        letterSpacing: 0,
      },
      {
        id: createElementId(),
        type: "rect",
        x: 380,
        y: 400,
        width: 240,
        height: 150,
        color: "#2d6a4f",
        radius: 18,
      },
      {
        id: createElementId(),
        type: "text",
        x: 500,
        y: 430,
        text: "{{size}}",
        fontSize: 78,
        fontFamily: "Oswald",
        color: "#ffffff",
        fontWeight: 700,
        italic: false,
        align: "center",
        width: 900,
        lineHeight: 1,
        letterSpacing: 0,
      },
      {
        id: createElementId(),
        type: "text",
        x: 500,
        y: 700,
        text: "Гофротара · Новосибирск",
        fontSize: 40,
        fontFamily: "Inter",
        color: "#1e4d38",
        fontWeight: 700,
        italic: false,
        align: "center",
        width: 900,
        lineHeight: 1.1,
        letterSpacing: 0,
      },
    ],
  };
}

/* ─────────────────  Сохранённые шаблоны  ───────────────── */

/**
 * Именованный шаблон карточки. Хранится в settings под ключом
 * PHOTO_TEMPLATES_SETTING_KEY (JSON-массив). Нужен, чтобы не собирать
 * дизайн заново: шаблон можно применить, скопировать и доработать.
 */
export interface SavedPhotoTemplate {
  id: string;
  name: string;
  /** ISO-дата последнего сохранения */
  updatedAt: string;
  template: PhotoTemplate;
}

export const PHOTO_TEMPLATES_SETTING_KEY = "photo_templates";

/** Максимум шаблонов в библиотеке (защита от разрастания настроек). */
export const PHOTO_TEMPLATES_LIMIT = 50;

export function createTemplateId(): string {
  return `tpl_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

/** Глубокая копия шаблона с новыми id элементов (чтобы не пересекались). */
export function cloneTemplate(template: PhotoTemplate): PhotoTemplate {
  const cloneElements = (items: PhotoTemplateElement[]): PhotoTemplateElement[] =>
    items.map((el) =>
      el.type === "group"
        ? { ...el, id: createElementId(), items: cloneElements(el.items) }
        : { ...el, id: createElementId() }
    );
  return {
    ...template,
    background: { ...template.background },
    elements: cloneElements(template.elements || []),
  };
}

/** Разбор JSON из настроек в список шаблонов (без падений на мусоре). */
export function parseSavedTemplates(raw: unknown): SavedPhotoTemplate[] {
  if (!raw) return [];
  let data: unknown = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(data)) return [];
  return data
    .filter(
      (item): item is SavedPhotoTemplate =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as any).id === "string" &&
        Boolean((item as any).template)
    )
    .map((item) => ({
      id: item.id,
      name: String(item.name || "Без названия").slice(0, 120),
      updatedAt: String(item.updatedAt || ""),
      template: item.template,
    }))
    .slice(0, PHOTO_TEMPLATES_LIMIT);
}
