// =========================================================
// FILE: src/app/[adminPath]/eps-layout/page.tsx
// Старый адрес «Раскладка из EPS». Раздел объединён в «Штанцы и CAD»
// (/{adminPath}/cad?tab=layout) — адрес сохранён для ссылок из
// карточек товаров (?product=id), ведёт редиректом во вкладку
// раскладки с тем же товаром.
// =========================================================

import { notFound, redirect } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";

export const dynamic = "force-dynamic";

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

  const { product } = await searchParams;
  const productId = typeof product === "string" ? product : "";
  redirect(
    `/${adminPath}/cad?tab=layout${productId ? `&product=${encodeURIComponent(productId)}` : ""}`,
  );
}
