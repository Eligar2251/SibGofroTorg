// =========================================================
// FILE: src/app/[adminPath]/cad/page.tsx
// Раздел «Штанцы и CAD»: вкладка CAD-редактора (CartonLab —
// размещение на листе, выбор штанцев и листов картона, цены и
// сохранение живут внутри него) и вкладка «Штанцы» (база EPS:
// загрузка/перезапись файлов, правка, товары, удаление).
// Старые адреса (eps-dies, eps-layout, carton-calc,
// box-die-registry) редиректят сюда.
// =========================================================

import { notFound } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";
import { getDieProducts } from "@/lib/eps-die/products";
import { CadHubClient } from "@/components/admin/carton-cad/CadHubClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Штанцы и CAD — Админка СибГофроТорг",
};

export default async function AdminCadPage({
  params,
  searchParams,
}: {
  params: Promise<{ adminPath: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const { adminPath } = await params;
  if (adminPath !== ADMIN_PATH) notFound();

  const session = await verifySession();
  if (!session) notFound();
  if (!canAccessAdminPage(session.role, `/${adminPath}/cad`, adminPath)) notFound();

  const [products, query] = await Promise.all([getDieProducts(), searchParams]);
  const tab = typeof query.tab === "string" ? query.tab : "";

  return <CadHubClient products={products} initialTab={tab} />;
}
