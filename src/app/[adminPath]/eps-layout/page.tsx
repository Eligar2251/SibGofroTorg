// =========================================================
// FILE: src/app/[adminPath]/eps-layout/page.tsx
// Админ-страница «Раскладка из EPS»: заготовки из файлов EPS и из базы,
// привязка к товарам, размещение на листе. ?product=id открывает сразу
// заготовки этого товара.
// =========================================================

import { notFound } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";
import { getCartonCalcDatabase } from "@/lib/carton-calc-db";
import { getDieProducts } from "@/lib/eps-die/products";
import { EpsLayoutClient } from "@/components/admin/eps-layout/EpsLayoutClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Раскладка из EPS — Админка СибГофроТорг",
};

export default async function AdminEpsLayoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ adminPath: string }>;
  searchParams: Promise<{ product?: string | string[] }>;
}) {
  const { adminPath } = await params;
  if (adminPath !== ADMIN_PATH) notFound();

  const session = await verifySession();
  if (!session) notFound();
  if (!canAccessAdminPage(session.role, `/${adminPath}/eps-layout`, adminPath)) notFound();

  const [products, { formats }, { product }] = await Promise.all([
    getDieProducts(),
    getCartonCalcDatabase(),
    searchParams,
  ]);
  const productId = typeof product === "string" ? product : "";
  return (
    <EpsLayoutClient
      key={productId}
      products={products}
      initialFormats={formats}
      productId={productId}
    />
  );
}
