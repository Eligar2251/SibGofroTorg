// =========================================================
// FILE: src/app/[adminPath]/carton-calc/page.tsx
// Старый адрес «Калькулятор картона». Раздел объединён в
// «Штанцы и CAD» (/{adminPath}/cad?tab=calc) — адрес сохранён
// для закладок и ведёт редиректом во вкладку калькулятора.
// =========================================================

import { notFound, redirect } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";

export const dynamic = "force-dynamic";

export default async function AdminCartonCalcPage({
  params,
}: {
  params: Promise<{ adminPath: string }>;
}) {
  const { adminPath } = await params;
  if (adminPath !== ADMIN_PATH) notFound();

  const session = await verifySession();
  if (!session) notFound();
  if (!canAccessAdminPage(session.role, `/${adminPath}/carton-calc`, adminPath)) {
    notFound();
  }

  redirect(`/${adminPath}/cad?tab=calc`);
}
