// =========================================================
// FILE: src/app/[adminPath]/custom-boxes/page.tsx
// Админ-редактор закрытой страницы «Самосборные коробы на заказ».
// =========================================================

import { notFound } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";
import { getCustomBoxesConfig } from "@/lib/supabase-queries";
import { localizeMediaDeep } from "@/lib/media";
import { CustomBoxesAdminClient } from "@/components/admin/CustomBoxesAdminClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Самосборные коробы на заказ — Админка СибГофроТорг",
};

export default async function AdminCustomBoxesPage({
  params,
}: {
  params: Promise<{ adminPath: string }>;
}) {
  const { adminPath } = await params;
  if (adminPath !== ADMIN_PATH) notFound();

  const session = await verifySession();
  if (!session) notFound();
  if (!canAccessAdminPage(session.role, `/${adminPath}/custom-boxes`, adminPath)) {
    notFound();
  }

  const config = localizeMediaDeep(await getCustomBoxesConfig());

  return <CustomBoxesAdminClient initialConfig={config} />;
}
