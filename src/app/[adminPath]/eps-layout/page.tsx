// =========================================================
// FILE: src/app/[adminPath]/eps-layout/page.tsx
// Админ-страница «Раскладка из EPS»: заготовка из файла EPS и её
// размещение на листе. Всё считается в браузере, в базу не пишется.
// =========================================================

import { notFound } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";
import { EpsLayoutClient } from "@/components/admin/eps-layout/EpsLayoutClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Раскладка из EPS — Админка СибГофроТорг",
};

export default async function AdminEpsLayoutPage({
  params,
}: {
  params: Promise<{ adminPath: string }>;
}) {
  const { adminPath } = await params;
  if (adminPath !== ADMIN_PATH) notFound();

  const session = await verifySession();
  if (!session) notFound();
  if (!canAccessAdminPage(session.role, `/${adminPath}/eps-layout`, adminPath)) notFound();

  return <EpsLayoutClient />;
}
