// =========================================================
// FILE: src/lib/custom-boxes.ts
// Конфигурация страницы «Изготовление самосборных коробов на заказ».
//
// Хранится одним JSON-ключом в таблице settings (как шаблоны фото —
// без отдельной миграции БД). Модуль намеренно не тянет React или
// серверные API: его используют серверная страница, админка, API и тесты.
// =========================================================

export const CUSTOM_BOXES_SETTING_KEY = "custom_self_assembling_boxes_config";

/** Прямой URL закрытой (неиндексируемой) страницы. В меню и sitemap не выводим. */
export const CUSTOM_BOXES_PUBLIC_PATH = "/samosbornye-korobki-na-zakaz";

export const CUSTOM_BOXES_CONFIG_VERSION = 1 as const;
export const CUSTOM_BOXES_MAX_ITEMS = 60;

export interface CustomBoxSizeOption {
  id: string;
  label: string;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  description: string;
  /** Наценка за этот размер, ₽/шт (0 — без наценки). Настраивается в админке. */
  markupRub: number;
  enabled: boolean;
}

export interface CustomBoxCardboardOption {
  id: string;
  code: string;
  name: string;
  flute: string;
  layers: string;
  color: string;
  badge: string;
  description: string;
  /** Наценка за марку картона, % к цене (0 — без наценки). Настраивается в админке. */
  markupPct: number;
  /** Толщина картона этой марки, мм — для 3D-модели на сайте. */
  thicknessMm: number;
  /** Стандартный лист этой марки, мм (0×0 — не задан). */
  sheetWidthMm: number;
  sheetLengthMm: number;
  /** Цена материала за м² листа этой марки, ₽ (0 — расчёт стоимости не включён). */
  pricePerM2Rub: number;
  /**
   * Цена стандартного листа этой марки целиком, ₽ (0 — не задана).
   * Основной способ ввода в админке: цена за м² считается сама —
   * цена листа делится на площадь стандартного листа.
   */
  sheetPriceRub: number;
  enabled: boolean;
}

/** Один вариант штанца (заготовки) конструкции FEFCO, напр. вариант закрывания 0470. */
export interface CustomBoxDieVariant {
  id: string;
  /** Штанц из базы CAD/EPS (id записи eps_dies). */
  dieId: string;
  /** Название варианта для клиента и производства (пусто — имя штанца). */
  label: string;
}

export interface CustomBoxFefcoOption {
  id: string;
  code: string;
  name: string;
  description: string;
  bestFor: string;
  assemblyNote: string;
  imageUrl: string;
  imagePublicId: string;
  /**
   * Привязанный штанц из базы CAD/EPS (id записи eps_dies): его развёртка
   * используется для 3D/2D-модели этой конструкции на сайте.
   * Пусто — модель строится по встроенному шаблону CAD (если есть) или
   * показывается общая 2D-схема открытой коробки.
   */
  dieId: string;
  /**
   * Варианты конструкции (несколько штанцев с разными вариантами
   * закрывания на один FEFCO). Первый вариант дублируется в dieId
   * для совместимости. Клиент выбирает вариант на странице, модель
   * перестраивается сразу.
   */
  dieVariants: CustomBoxDieVariant[];
  enabled: boolean;
}

export interface CustomBoxGeneralConfig {
  pageTitle: string;
  heroSubtitle: string;
  priceNote: string;
  minQty: number;
  leadTimeQtyBase: number;
  leadTimeNormalDays: number;
  leadTimeBusyDays: number;
  leadTimeNote: string;
  samplePolicyTitle: string;
  samplePolicyText: string;
  sampleCheckboxLabel: string;
  allowCustomSize: boolean;
  customSizeHint: string;
  /** Наценка за свой (не пресетный) размер, ₽/шт. Настраивается в админке. */
  customSizeMarkupRub: number;
  /** Работа за одну обычную коробку, ₽ (расчёт стоимости, бета). */
  workFeeRub: number;
  /** Работа за одну большую коробку, ₽. */
  bigWorkFeeRub: number;
  /**
   * Минимальный размер большой коробки, мм: если наибольшая сторона
   * коробки не меньше этого значения — работа считается по большой ставке.
   */
  bigBoxThresholdMm: number;
  /** Наценка к себестоимости коробки, % (по умолчанию +60% сверху). */
  priceMarginPct: number;
  contactNote: string;
}

export interface CustomBoxesConfig {
  version: typeof CUSTOM_BOXES_CONFIG_VERSION;
  general: CustomBoxGeneralConfig;
  sizes: CustomBoxSizeOption[];
  cardboards: CustomBoxCardboardOption[];
  fefcoTypes: CustomBoxFefcoOption[];
}

export const DEFAULT_CUSTOM_BOXES_CONFIG: CustomBoxesConfig = {
  version: CUSTOM_BOXES_CONFIG_VERSION,
  general: {
    pageTitle: "Изготовление самосборных коробов на заказ",
    heroSubtitle:
      "Производим самосборные коробки из гофрокартона под ваши размеры и задачи: выбирайте конструкцию по FEFCO, марку картона и тираж — мы рассчитаем стоимость по заявке и изготовим образец на согласование.",
    priceNote: "Цена рассчитывается индивидуально по заявке",
    minQty: 500,
    leadTimeQtyBase: 1000,
    leadTimeNormalDays: 2,
    leadTimeBusyDays: 5,
    leadTimeNote:
      "1000 шт. коробок производится до 2 дней. При высокой загруженности производства срок может увеличиваться до 5 дней — точную дату подтверждаем при расчёте заявки.",
    samplePolicyTitle: "Сначала образец — потом производство партии",
    samplePolicyText:
      "Перед изготовлением тиража производится образец и передаётся клиенту для согласования. Только после утверждения образца запускается производство основной партии — в ином случае мы не несём ответственность за партию.",
    sampleCheckboxLabel:
      "Понимаю и согласен(на): производство партии запускается только после изготовления и согласования образца",
    allowCustomSize: true,
    customSizeHint: "Укажите внутренние размеры коробки: длина × ширина × высота (мм)",
    customSizeMarkupRub: 0,
    workFeeRub: 2,
    bigWorkFeeRub: 10,
    bigBoxThresholdMm: 400,
    priceMarginPct: 60,
    contactNote:
      "Менеджер свяжется с вами, уточнит детали заказа, посчитает точную стоимость и согласует изготовление пилотного образца.",
  },
  sizes: [
    {
      id: "size-200x150x80",
      label: "200 × 150 × 80 мм",
      lengthMm: 200,
      widthMm: 150,
      heightMm: 80,
      description: "Косметика, свечи, аксессуары, небольшие наборы",
      markupRub: 0,
      enabled: true,
    },
    {
      id: "size-250x180x100",
      label: "250 × 180 × 100 мм",
      lengthMm: 250,
      widthMm: 180,
      heightMm: 100,
      description: "Заказы маркетплейсов, гаджеты, уходовая продукция",
      markupRub: 0,
      enabled: true,
    },
    {
      id: "size-300x220x100",
      label: "300 × 220 × 100 мм",
      lengthMm: 300,
      widthMm: 220,
      heightMm: 100,
      description: "Подарочные боксы, текстиль, одежда, полиграфия",
      markupRub: 0,
      enabled: true,
    },
    {
      id: "size-320x320x45",
      label: "320 × 320 × 45 мм",
      lengthMm: 320,
      widthMm: 320,
      heightMm: 45,
      description: "Плоские заказы, пицца, пироги, альбомы",
      markupRub: 0,
      enabled: true,
    },
    {
      id: "size-350x250x120",
      label: "350 × 250 × 120 мм",
      lengthMm: 350,
      widthMm: 250,
      heightMm: 120,
      description: "Обувь, бытовая техника, крупные наборы",
      markupRub: 0,
      enabled: true,
    },
    {
      id: "size-400x300x150",
      label: "400 × 300 × 150 мм",
      lengthMm: 400,
      widthMm: 300,
      heightMm: 150,
      description: "Объёмные отправления и комплектация партий",
      markupRub: 0,
      enabled: true,
    },
  ],
  cardboards: [
    {
      id: "cb-t23e-kraft",
      code: "Т-23 Е",
      name: "Микрогофрокартон бурый",
      flute: "E",
      layers: "3 слоя (~1,5 мм)",
      color: "Бурый",
      badge: "Популярный",
      description:
        "Тонкий и аккуратный профиль для подарочной упаковки, косметики, электроники и маркетплейсов.",
      markupPct: 0,
      thicknessMm: 1.5,
      sheetWidthMm: 1440,
      sheetLengthMm: 1150,
      pricePerM2Rub: 0,
      sheetPriceRub: 0,
      enabled: true,
    },
    {
      id: "cb-t23e-white",
      code: "Т-23 Е бел.",
      name: "Микрогофрокартон белый",
      flute: "E",
      layers: "3 слоя (~1,5 мм)",
      color: "Белый",
      badge: "Презентация",
      description:
        "Белый внешний лайнер — чисто выглядит на полке и подходит под фирменную печать или наклейку.",
      markupPct: 0,
      thicknessMm: 1.5,
      sheetWidthMm: 1440,
      sheetLengthMm: 1150,
      pricePerM2Rub: 0,
      sheetPriceRub: 0,
      enabled: true,
    },
    {
      id: "cb-t24b-kraft",
      code: "Т-24 В",
      name: "Гофрокартон бурый",
      flute: "B",
      layers: "3 слоя (~3 мм)",
      color: "Бурый",
      badge: "Оптимальный",
      description:
        "Повышенная жёсткость и защита углов при доставке. Хорош для средних и тяжёлых вложений.",
      markupPct: 0,
      thicknessMm: 3,
      sheetWidthMm: 0,
      sheetLengthMm: 0,
      pricePerM2Rub: 0,
      sheetPriceRub: 0,
      enabled: true,
    },
    {
      id: "cb-t24b-white",
      code: "Т-24 В бел.",
      name: "Гофрокартон белый",
      flute: "B",
      layers: "3 слоя (~3 мм)",
      color: "Белый",
      badge: "",
      description:
        "Надёжная транспортная защита в сочетании с аккуратным светлым внешним видом.",
      markupPct: 0,
      thicknessMm: 3,
      sheetWidthMm: 0,
      sheetLengthMm: 0,
      pricePerM2Rub: 0,
      sheetPriceRub: 0,
      enabled: true,
    },
    {
      id: "cb-t25c-kraft",
      code: "Т-25 С",
      name: "Усиленный гофрокартон",
      flute: "C",
      layers: "3 слоя (~4 мм)",
      color: "Бурый",
      badge: "Усиленный",
      description:
        "Максимальная амортизация среди трёхслойных марок — для хрупких и тяжёлых товаров.",
      markupPct: 0,
      thicknessMm: 4,
      sheetWidthMm: 0,
      sheetLengthMm: 0,
      pricePerM2Rub: 0,
      sheetPriceRub: 0,
      enabled: true,
    },
  ],
  fefcoTypes: [
    {
      id: "fefco-0427",
      code: "0427",
      name: "Самосборный с крышкой и боковыми замками",
      description:
        "Классическая конструкция «с ушками»: откидная крышка закрывается с двойным усилением боковых стенок и надёжно фиксируется без скотча.",
      bestFor: "Маркетплейсы, косметика, подарки, e-commerce",
      assemblyNote: "Сборка без клея и скотча за ~10 сек",
      imageUrl: "/images/fefco/fefco-0427.jpg",
      imagePublicId: "",
      dieId: "",
      dieVariants: [],
      enabled: true,
    },
    {
      id: "fefco-0421",
      code: "0421",
      name: "Короб-шкатулка с двойными бортами",
      description:
        "Усиленная конструкция с подворотными двойными стенками и передним замком. Выдерживает штабелирование и отлично держит геометрию.",
      bestFor: "Электроника, тяжёлые наборы, премиум-упаковка",
      assemblyNote: "Повышенная жёсткость бортов",
      imageUrl: "/images/fefco/fefco-0421.jpg",
      imagePublicId: "",
      dieId: "",
      dieVariants: [],
      enabled: true,
    },
    {
      id: "fefco-0426",
      code: "0426",
      name: "Плоский короб (тип «для пиццы»)",
      description:
        "Низкий широкий короб с откидной крышкой и удобной выемкой для открывания. Быстро складывается и экономит место на складе.",
      bestFor: "Пицца, пироги, текстиль, плоская полиграфия",
      assemblyNote: "Минимум места в плоском виде",
      imageUrl: "/images/fefco/fefco-0426.jpg",
      imagePublicId: "",
      dieId: "",
      dieVariants: [],
      enabled: true,
    },
    {
      id: "fefco-0471",
      code: "0471",
      name: "Почтовый короб с язычковым замком",
      description:
        "Компактный самосборный короб с внутренними пылезащитными клапанами и центральным замком-язычком на передней стенке.",
      bestFor: "Книги, аксессуары, курьерские и почтовые отправки",
      assemblyNote: "Плотная фиксация крышки",
      imageUrl: "/images/fefco/fefco-0471.jpg",
      imagePublicId: "",
      dieId: "",
      dieVariants: [],
      enabled: true,
    },
  ],
};

function clipText(value: unknown, max: number, fallback = ""): string {
  const s = typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "";
  return (s || fallback).slice(0, max);
}

/** Денежная поправка (наценка): число с копейками в заданных границах. */
function moneyNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = Math.round((Number(value) || 0) * 100) / 100;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function positiveInt(value: unknown, fallback: number, min = 1, max = 100_000): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.min(max, n);
}

function cleanId(value: unknown, prefix: string, index: number): string {
  const raw = typeof value === "string" ? value.trim() : "";
  const safe = raw.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/-+/g, "-").slice(0, 60);
  return safe || `${prefix}-${index + 1}`;
}

export function createCustomBoxItemId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

/** Пропускает только безопасные относительные пути и http/https ссылки. */
export function sanitizeCustomBoxImageUrl(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "";
  if (raw.startsWith("/") && !raw.startsWith("//")) return raw.slice(0, 600);
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString().slice(0, 600);
    }
  } catch {
    /* ignore invalid URL */
  }
  return "";
}

function formatSizeLabel(lengthMm: number, widthMm: number, heightMm: number): string {
  return `${lengthMm} × ${widthMm} × ${heightMm} мм`;
}

function sanitizeGeneral(raw: unknown): CustomBoxGeneralConfig {
  const d = DEFAULT_CUSTOM_BOXES_CONFIG.general;
  const obj = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const leadTimeNormalDays = positiveInt(obj.leadTimeNormalDays, d.leadTimeNormalDays, 1, 90);
  const rawBusy = positiveInt(obj.leadTimeBusyDays, d.leadTimeBusyDays, 1, 180);
  const leadTimeBusyDays = Math.max(leadTimeNormalDays, rawBusy);

  return {
    pageTitle: clipText(obj.pageTitle, 140, d.pageTitle),
    heroSubtitle: clipText(obj.heroSubtitle, 450, d.heroSubtitle),
    priceNote: clipText(obj.priceNote, 160, d.priceNote),
    minQty: positiveInt(obj.minQty, d.minQty, 1, 100_000),
    leadTimeQtyBase: positiveInt(obj.leadTimeQtyBase, d.leadTimeQtyBase, 1, 100_000),
    leadTimeNormalDays,
    leadTimeBusyDays,
    leadTimeNote: clipText(obj.leadTimeNote, 500, d.leadTimeNote),
    samplePolicyTitle: clipText(obj.samplePolicyTitle, 140, d.samplePolicyTitle),
    samplePolicyText: clipText(obj.samplePolicyText, 800, d.samplePolicyText),
    sampleCheckboxLabel: clipText(obj.sampleCheckboxLabel, 260, d.sampleCheckboxLabel),
    allowCustomSize: typeof obj.allowCustomSize === "boolean" ? obj.allowCustomSize : d.allowCustomSize,
    customSizeHint: clipText(obj.customSizeHint, 220, d.customSizeHint),
    customSizeMarkupRub: moneyNumber(obj.customSizeMarkupRub, d.customSizeMarkupRub, -100_000, 100_000),
    // Отсутствующее поле (старые конфиги из базы) — дефолт, а не 0:
    // moneyNumber для undefined даёт 0, поэтому проверяем явно.
    workFeeRub:
      obj.workFeeRub === undefined || obj.workFeeRub === null || obj.workFeeRub === ""
        ? d.workFeeRub
        : moneyNumber(obj.workFeeRub, d.workFeeRub, 0, 100_000),
    bigWorkFeeRub:
      obj.bigWorkFeeRub === undefined || obj.bigWorkFeeRub === null || obj.bigWorkFeeRub === ""
        ? d.bigWorkFeeRub
        : moneyNumber(obj.bigWorkFeeRub, d.bigWorkFeeRub, 0, 100_000),
    bigBoxThresholdMm: positiveInt(obj.bigBoxThresholdMm, d.bigBoxThresholdMm, 10, 10_000),
    priceMarginPct:
      obj.priceMarginPct === undefined || obj.priceMarginPct === null || obj.priceMarginPct === ""
        ? d.priceMarginPct
        : moneyNumber(obj.priceMarginPct, d.priceMarginPct, -90, 1000),
    contactNote: clipText(obj.contactNote, 360, d.contactNote),
  };
}

function ensureUniqueIds<T extends { id: string }>(items: T[], prefix: string): T[] {
  const seen = new Set<string>();
  return items.map((item, idx) => {
    let id = item.id || `${prefix}-${idx + 1}`;
    if (seen.has(id)) {
      id = `${id}-${idx + 1}`;
      while (seen.has(id)) id = `${id}x`;
    }
    seen.add(id);
    return { ...item, id };
  });
}

function sanitizeSizes(raw: unknown): CustomBoxSizeOption[] {
  if (!Array.isArray(raw)) return DEFAULT_CUSTOM_BOXES_CONFIG.sizes.map((s) => ({ ...s }));
  const items: CustomBoxSizeOption[] = [];
  for (let i = 0; i < raw.length && items.length < CUSTOM_BOXES_MAX_ITEMS; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const lengthMm = positiveInt(obj.lengthMm, 0, 10, 3000);
    const widthMm = positiveInt(obj.widthMm, 0, 10, 3000);
    const heightMm = positiveInt(obj.heightMm, 0, 10, 2000);
    if (!lengthMm || !widthMm || !heightMm) continue;
    const label = clipText(obj.label, 80, formatSizeLabel(lengthMm, widthMm, heightMm));
    items.push({
      id: cleanId(obj.id, "size", i),
      label,
      lengthMm,
      widthMm,
      heightMm,
      description: clipText(obj.description, 180, ""),
      markupRub: moneyNumber(obj.markupRub, 0, -100_000, 100_000),
      enabled: obj.enabled !== false,
    });
  }
  return ensureUniqueIds(items, "size");
}

function sanitizeCardboards(raw: unknown): CustomBoxCardboardOption[] {
  if (!Array.isArray(raw)) return DEFAULT_CUSTOM_BOXES_CONFIG.cardboards.map((c) => ({ ...c }));
  const items: CustomBoxCardboardOption[] = [];
  for (let i = 0; i < raw.length && items.length < CUSTOM_BOXES_MAX_ITEMS; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const code = clipText(obj.code, 40, "");
    const name = clipText(obj.name, 100, "");
    if (!code && !name) continue;
    const sheetWidthMm = positiveInt(obj.sheetWidthMm, 0, 0, 5000);
    const sheetLengthMm = positiveInt(obj.sheetLengthMm, 0, 0, 5000);
    const pricePerM2Rub = moneyNumber(obj.pricePerM2Rub, 0, 0, 1_000_000);
    // Цена листа — основной ввод; если задана только цена за м²
    // (старые конфиги), цену листа выводим из неё и площади листа.
    let sheetPriceRub = moneyNumber(obj.sheetPriceRub, 0, 0, 10_000_000);
    if (!(sheetPriceRub > 0) && pricePerM2Rub > 0 && sheetWidthMm > 0 && sheetLengthMm > 0) {
      sheetPriceRub = Math.round(pricePerM2Rub * ((sheetWidthMm * sheetLengthMm) / 1_000_000) * 100) / 100;
    }
    items.push({
      id: cleanId(obj.id, "cb", i),
      code: code || name.slice(0, 40),
      name: name || code,
      flute: clipText(obj.flute, 16, ""),
      layers: clipText(obj.layers, 40, ""),
      color: clipText(obj.color, 40, ""),
      badge: clipText(obj.badge, 32, ""),
      description: clipText(obj.description, 260, ""),
      markupPct: moneyNumber(obj.markupPct, 0, -90, 1000),
      thicknessMm: moneyNumber(obj.thicknessMm, 0, 0, 30),
      sheetWidthMm,
      sheetLengthMm,
      pricePerM2Rub,
      sheetPriceRub,
      enabled: obj.enabled !== false,
    });
  }
  return ensureUniqueIds(items, "cb");
}

function sanitizeFefcoTypes(raw: unknown): CustomBoxFefcoOption[] {
  if (!Array.isArray(raw)) return DEFAULT_CUSTOM_BOXES_CONFIG.fefcoTypes.map((f) => ({ ...f, dieVariants: f.dieVariants.map((v) => ({ ...v })) }));
  const items: CustomBoxFefcoOption[] = [];
  for (let i = 0; i < raw.length && items.length < CUSTOM_BOXES_MAX_ITEMS; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const code = clipText(obj.code, 24, "");
    const name = clipText(obj.name, 120, "");
    if (!code && !name) continue;
    const dieVariants: CustomBoxDieVariant[] = [];
    if (Array.isArray(obj.dieVariants)) {
      obj.dieVariants.slice(0, 20).forEach((entry, vi) => {
        if (!entry || typeof entry !== "object") return;
        const v = entry as Record<string, unknown>;
        const vDieId = clipText(v.dieId, 120, "").replace(/\s+/g, "");
        if (!vDieId) return;
        dieVariants.push({
          id: cleanId(v.id, "dievar", vi),
          dieId: vDieId,
          label: clipText(v.label, 80, ""),
        });
      });
    }
    const seenVarIds = new Set<string>();
    dieVariants.forEach((v, vi) => {
      if (seenVarIds.has(v.id)) v.id = `${v.id}-${vi + 1}`;
      while (seenVarIds.has(v.id)) v.id = `${v.id}x`;
      seenVarIds.add(v.id);
    });
    // Старые конфиги: один штанц в dieId — превращаем в первый вариант.
    const legacyDieId = clipText(obj.dieId, 120, "").replace(/\s+/g, "");
    if (!dieVariants.length && legacyDieId) {
      dieVariants.push({ id: "dievar-1", dieId: legacyDieId, label: "" });
    }
    items.push({
      id: cleanId(obj.id, "fefco", i),
      code: code || "FEFCO",
      name: name || `Конструкция ${code}`,
      description: clipText(obj.description, 420, ""),
      bestFor: clipText(obj.bestFor, 160, ""),
      assemblyNote: clipText(obj.assemblyNote, 120, ""),
      imageUrl: sanitizeCustomBoxImageUrl(obj.imageUrl),
      imagePublicId: clipText(obj.imagePublicId, 240, ""),
      dieId: dieVariants[0]?.dieId ?? "",
      dieVariants,
      enabled: obj.enabled !== false,
    });
  }
  return ensureUniqueIds(items, "fefco");
}

export function cloneDefaultCustomBoxesConfig(): CustomBoxesConfig {
  return {
    version: CUSTOM_BOXES_CONFIG_VERSION,
    general: { ...DEFAULT_CUSTOM_BOXES_CONFIG.general },
    sizes: DEFAULT_CUSTOM_BOXES_CONFIG.sizes.map((s) => ({ ...s })),
    cardboards: DEFAULT_CUSTOM_BOXES_CONFIG.cardboards.map((c) => ({ ...c })),
    fefcoTypes: DEFAULT_CUSTOM_BOXES_CONFIG.fefcoTypes.map((f) => ({ ...f, dieVariants: f.dieVariants.map((v) => ({ ...v })) })),
  };
}

export function sanitizeCustomBoxesConfig(raw: unknown): CustomBoxesConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return cloneDefaultCustomBoxesConfig();
  }
  const obj = raw as Record<string, unknown>;
  return {
    version: CUSTOM_BOXES_CONFIG_VERSION,
    general: sanitizeGeneral(obj.general),
    sizes: sanitizeSizes(obj.sizes),
    cardboards: sanitizeCardboards(obj.cardboards),
    fefcoTypes: sanitizeFefcoTypes(obj.fefcoTypes),
  };
}

export function parseCustomBoxesConfig(raw: string | null | undefined): CustomBoxesConfig {
  if (!raw || typeof raw !== "string") return cloneDefaultCustomBoxesConfig();
  try {
    const parsed = JSON.parse(raw);
    return sanitizeCustomBoxesConfig(parsed);
  } catch {
    return cloneDefaultCustomBoxesConfig();
  }
}

export interface CustomBoxOrderDraft {
  fefcoCode: string;
  fefcoName: string;
  sizeText: string;
  isCustomSize: boolean;
  cardboardCode: string;
  cardboardName: string;
  quantity: number;
  sampleAcknowledged: boolean;
  userComment: string;
  leadTimeQtyBase: number;
  leadTimeNormalDays: number;
  leadTimeBusyDays: number;
  /** Наценка за марку картона, % (если учитывалась в примерной цене). */
  cardboardMarkupPct?: number;
  /** Наценка за размер, ₽/шт (если учитывалась в примерной цене). */
  sizeMarkupRub?: number;
  /** Привязанный к FEFCO штанц из CAD (название) — для производства. */
  dieName?: string;
  /** Выбранный вариант конструкции (название) — для производства. */
  dieVariantLabel?: string;
  /**
   * Примерная цена по подбору (диапазон по похожим коробкам прайса),
   * например «от 30 до 45 ₽/шт». Пусто — не считалась.
   */
  estimatedPriceText?: string;
}

/**
 * Формирует компактные и читаемые для менеджера поля `productInfo`, `quantity`, `comment`
 * под существующий POST /api/orders (type: "inquiry").
 */
export function buildCustomBoxOrderPayload(draft: CustomBoxOrderDraft): {
  productInfo: string;
  quantity: number;
  comment: string;
} {
  const qty = Math.min(100_000, Math.max(1, Math.round(Number(draft.quantity) || 1)));
  const productInfo = `Самосборный короб FEFCO ${draft.fefcoCode} | ${draft.sizeText} | ${draft.cardboardCode}`.slice(
    0,
    300
  );

  const lines: string[] = [
    "Заявка на изготовление самосборных коробов на заказ",
    `Конструкция: FEFCO ${draft.fefcoCode}${draft.fefcoName ? ` — ${draft.fefcoName}` : ""}`,
    `Размер: ${draft.sizeText}${draft.isCustomSize ? " (свой размер)" : " (стандартный пресет)"}`,
    `Тип картона: ${draft.cardboardCode}${draft.cardboardName ? ` — ${draft.cardboardName}` : ""}`,
    `Тираж: ${qty} шт.`,
    ...(draft.estimatedPriceText
      ? [`Примерная цена по подбору: ${draft.estimatedPriceText}`]
      : []),
    ...(draft.cardboardMarkupPct
      ? [`Наценка за марку картона: +${draft.cardboardMarkupPct}%`]
      : []),
    ...(draft.sizeMarkupRub
      ? [`Наценка за размер: +${draft.sizeMarkupRub} ₽/шт`]
      : []),
    ...(draft.dieVariantLabel ? [`Вариант конструкции: ${draft.dieVariantLabel}`] : []),
    ...(draft.dieName ? [`Штанц из CAD по FEFCO: ${draft.dieName}`] : []),
    "Цена: рассчитывается по заявке",
    `Сроки: ${draft.leadTimeQtyBase} шт. — до ${draft.leadTimeNormalDays} дн. (при большой загрузке до ${draft.leadTimeBusyDays} дн.)`,
    `Согласование образца: ${draft.sampleAcknowledged ? "подтверждено клиентом (запуск только после утверждения образца)" : "не подтверждено"}`,
  ];

  const extra = draft.userComment.trim();
  if (extra) {
    lines.push("", `Комментарий клиента: ${extra}`);
  }

  return {
    productInfo,
    quantity: qty,
    comment: lines.join("\n").slice(0, 2000),
  };
}

/** Проверяет, подходит ли цвет картона под светлую плашку (белый). */
export function isLightCardboardColor(color: string): boolean {
  const normalized = color.trim().toLowerCase();
  return normalized.includes("бел") || normalized.includes("white") || normalized.includes("светл");
}
