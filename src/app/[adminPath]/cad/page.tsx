// =========================================================
// FILE: src/app/[adminPath]/cad/page.tsx
// Объединённый раздел «Штанцы и CAD»: один пункт меню вместо
// четырёх отдельных (eps-dies, eps-layout, carton-calc,
// box-die-registry — их адреса теперь редиректят сюда с tab=).
// Вкладки: CAD-редактор (CartonLab из cad.zip), Штанцы из EPS,
// Раскладка EPS, Калькулятор картона, Штанцформы коробок/FEFCO.
// =========================================================

import { notFound } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";
import { getCartonCalcDatabase } from "@/lib/carton-calc-db";
import { getDieProducts } from "@/lib/eps-die/products";
import {
  getBoxDieRegistry,
  getCustomBoxesConfig,
  getProducts,
} from "@/lib/supabase-queries";
import { CadHubClient } from "@/components/admin/carton-cad/CadHubClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Штанцы и CAD — Админка СибГофроТорг",
};

export default async function AdminCadHubPage({
  params,
  searchParams,
}: {
  params: Promise<{ adminPath: string }>;
  searchParams: Promise<{ tab?: string | string[]; product?: string | string[] }>;
}) {
  const { adminPath } = await params;
  if (adminPath !== ADMIN_PATH) notFound();

  const session = await verifySession();
  if (!session) notFound();
  if (!canAccessAdminPage(session.role, `/${adminPath}/cad`, adminPath)) notFound();

  const [products, { formats }, registry, allProducts, customBoxes, query] =
    await Promise.all([
      getDieProducts(),
      getCartonCalcDatabase(),
      getBoxDieRegistry(),
      getProducts({ includeHidden: true, expandLinked: true }),
      getCustomBoxesConfig(),
      searchParams,
    ]);

  const productRows = allProducts.map((p) => ({
    id: p.id,
    name: p.name,
    lengthMm: p.dimensionLength ?? 0,
    widthMm: p.dimensionWidth ?? 0,
    heightMm: p.dimensionHeight ?? 0,
    price: p.price ?? 0,
  }));

  const sizeRows = customBoxes.sizes.map((s) => ({
    id: s.id,
    label: s.label,
    lengthMm: s.lengthMm,
    widthMm: s.widthMm,
    heightMm: s.heightMm,
    enabled: s.enabled,
  }));

  const tab = typeof query.tab === "string" ? query.tab : "";
  const productId = typeof query.product === "string" ? query.product : "";

  return (
    <CadHubClient
      products={products}
      initialFormats={formats}
      initialRegistry={registry}
      registryProducts={productRows}
      customSizes={sizeRows}
      initialTab={tab}
      productId={productId}
    />
  );
}
