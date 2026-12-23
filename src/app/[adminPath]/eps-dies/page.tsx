// =========================================================
// FILE: src/app/[adminPath]/eps-dies/page.tsx
// Админ-страница «Штанцы из EPS»: пробная вкладка. Читает развёртку
// коробки из файла EPS и сохраняет её в миллиметрах. С калькуляторами
// пока не связана.
// =========================================================

import { notFound } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";
import { getDieProducts } from "@/lib/eps-die/products";
import { EpsDiesClient } from "@/components/admin/eps-dies/EpsDiesClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Штанцы из EPS — Админка СибГофроТорг",
};

export default async function AdminEpsDiesPage({
  params,
}: {
  params: Promise<{ adminPath: string }>;
}) {
  const { adminPath } = await params;
  if (adminPath !== ADMIN_PATH) notFound();

  const session = await verifySession();
  if (!session) notFound();
  if (!canAccessAdminPage(session.role, `/${adminPath}/eps-dies`, adminPath)) notFound();

  return <EpsDiesClient products={await getDieProducts()} />;
}
