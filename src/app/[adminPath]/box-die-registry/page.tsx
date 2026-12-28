// =========================================================
// FILE: src/app/[adminPath]/box-die-registry/page.tsx
// Старый адрес «Штанцформы коробок». Раздел объединён в «Штанцы и CAD»:
// реестр FEFCO ведётся при сохранении из самого CAD — адрес
// сохранён для закладок и ведёт редиректом в CAD.
// =========================================================

import { notFound, redirect } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";

export const dynamic = "force-dynamic";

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

  redirect(`/${adminPath}/cad`);
}
