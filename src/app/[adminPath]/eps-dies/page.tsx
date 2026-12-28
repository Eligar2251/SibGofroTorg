// =========================================================
// FILE: src/app/[adminPath]/eps-dies/page.tsx
// Старый адрес «Штанцы из EPS». Раздел объединён в «Штанцы и CAD»
// (/{adminPath}/cad?tab=eps) — адрес сохранён для закладок и ссылок
// из карточек товаров, ведёт редиректом в общую вкладку.
// =========================================================

import { notFound, redirect } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";

export const dynamic = "force-dynamic";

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

  redirect(`/${adminPath}/cad?tab=eps`);
}
