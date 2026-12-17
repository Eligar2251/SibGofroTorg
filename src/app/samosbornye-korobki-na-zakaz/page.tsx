// =========================================================
// FILE: src/app/samosbornye-korobki-na-zakaz/page.tsx
// Закрытая (не выведена в меню, каталог и sitemap) страница
// «Изготовление самосборных коробов на заказ».
// Доступна по прямой ссылке; настройки редактируются в админке.
// =========================================================

import type { Metadata } from "next";
import { getCustomBoxesConfig } from "@/lib/supabase-queries";
import { localizeMediaDeep } from "@/lib/media";
import { CustomBoxesLanding } from "@/components/custom-boxes/CustomBoxesLanding";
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
  const rawConfig = await getCustomBoxesConfig();
  const config = localizeMediaDeep(rawConfig);

  return <CustomBoxesLanding config={config} />;
}
