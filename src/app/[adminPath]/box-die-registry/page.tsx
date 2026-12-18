// =========================================================
// FILE: src/app/[adminPath]/box-die-registry/page.tsx
// Админ-страница «Штанцформы коробок»: каждой коробке (товару или
// пресету самосборных коробок) присваиваются номер FEFCO и габарит
// штанцформы — штанцформы автоматически попадают в базу калькулятора
// листа картона, а FEFCO показывается на сайте.
// =========================================================

import { notFound } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";
import {
  getBoxDieRegistry,
  getCustomBoxesConfig,
  getProducts,
} from "@/lib/supabase-queries";
import { BoxDieRegistryClient } from "@/components/admin/BoxDieRegistryClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Штанцформы коробок — Админка СибГофроТорг",
};

export default async function AdminBoxDieRegistryPage({
  params,
}: {
  params: Promise<{ adminPath: string }>;
}) {
  const { adminPath } = await params;
  if (adminPath !== ADMIN_PATH) notFound();

  const session = await verifySession();
  if (!session) notFound();
  if (
    !canAccessAdminPage(session.role, `/${adminPath}/box-die-registry`, adminPath)
  ) {
    notFound();
  }

  const [registry, products, customBoxes] = await Promise.all([
    getBoxDieRegistry(),
    getProducts({ includeHidden: true, expandLinked: true }),
    getCustomBoxesConfig(),
  ]);

  const productRows = products.map((p) => ({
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

  return (
    <BoxDieRegistryClient
      initialRegistry={registry}
      products={productRows}
      customSizes={sizeRows}
    />
  );
}
