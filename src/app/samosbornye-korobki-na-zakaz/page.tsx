// =========================================================
// FILE: src/app/samosbornye-korobki-na-zakaz/page.tsx
// Закрытая (не выведена в меню, каталог и sitemap) страница
// «Изготовление самосборных коробов на заказ».
// Доступна по прямой ссылке; настройки редактируются в админке.
// =========================================================

import type { Metadata } from "next";
import {
  getBoxDieRegistry,
  getCustomBoxesConfig,
  getProducts,
} from "@/lib/supabase-queries";
import { localizeMediaDeep } from "@/lib/media";
import { customSizeFefcoMap } from "@/lib/box-die-registry";
import type { CatalogBoxPriceInput } from "@/lib/custom-box-price";
import { CustomBoxesLanding } from "@/components/custom-boxes/CustomBoxesLanding";
import type { BoxDieModel } from "@/components/custom-boxes/BoxModelViewer";
import { getEpsDie } from "@/lib/eps-die/store";
import { drawingToCadEnts } from "@/lib/carton-cad/cad-adapter";
import "./custom-boxes.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Изготовление самосборных коробов на заказ — СибГофроТорг",
  description:
    "Индивидуальное изготовление самосборных коробок по каталогу FEFCO. Тираж от 500 шт., расчёт стоимости по заявке, согласование образца перед запуском партии.",
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: {
      index: false,
      follow: false,
    },
  },
};

export default async function CustomSelfAssemblingBoxesPage() {
  const [rawConfig, products, registry] = await Promise.all([
    getCustomBoxesConfig(),
    getProducts(),
    getBoxDieRegistry(),
  ]);
  const config = localizeMediaDeep(rawConfig);

  // Коробки нашего прайса (каталога) с габаритами и ценами — по ним
  // страница показывает примерную цену за штуку для размера клиента.
  const boxPriceCatalog: CatalogBoxPriceInput[] = products
    .filter(
      (p) =>
        (p.dimensionLength ?? 0) > 0 &&
        (p.dimensionWidth ?? 0) > 0 &&
        (p.dimensionHeight ?? 0) > 0 &&
        (p.price ?? 0) > 0
    )
    .map((p) => ({
      id: p.id,
      name: p.name,
      lengthMm: p.dimensionLength ?? 0,
      widthMm: p.dimensionWidth ?? 0,
      heightMm: p.dimensionHeight ?? 0,
      price: p.price ?? 0,
    }));

  // Развёртки штанцев из CAD, привязанных к FEFCO в админке: по ним
  // страница строит 3D/2D-модель конструкции выбранного размера.
  const fefcoDieModels: Record<string, BoxDieModel | null> = {};
  await Promise.all(
    config.fefcoTypes
      .filter((f) => f.enabled && f.dieId)
      .map(async (f) => {
        try {
          const die = await getEpsDie(f.dieId);
          const ents = drawingToCadEnts(die.drawing);
          if (ents.length && ents.length <= 6000) {
            fefcoDieModels[f.id] = { ents, name: die.name, w: die.w, h: die.h };
          }
        } catch {
          /* штанц недоступен (нет таблицы/удалён) — модель упадёт в шаблон/2D */
        }
      }),
  );

  return (
    <CustomBoxesLanding
      config={config}
      boxPriceCatalog={boxPriceCatalog}
      sizeFefcoMap={customSizeFefcoMap(registry)}
      fefcoDieModels={fefcoDieModels}
    />
  );
}
