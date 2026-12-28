// =========================================================
// FILE: src/app/[adminPath]/eps-dies/page.tsx
// Старый адрес «Штанцы из EPS». Раздел объединён в «Штанцы и CAD»:
// всё — внутри самого CAD (панель «Сайт»), адрес сохранён для
// закладок и ведёт редиректом в CAD (?die=/?product=/?mode=
// прокидываются, чтобы CAD сам открыл нужный штанц).
// =========================================================

import { notFound, redirect } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";

export const dynamic = "force-dynamic";

export default async function AdminEpsDiesPage({
  params,
  searchParams,
}: {
  params: Promise<{ adminPath: string }>;
  searchParams: Promise<{ die?: string | string[]; product?: string | string[]; mode?: string | string[] }>;
}) {
  const { adminPath } = await params;
  if (adminPath !== ADMIN_PATH) notFound();

  const session = await verifySession();
  if (!session) notFound();
  if (!canAccessAdminPage(session.role, `/${adminPath}/eps-dies`, adminPath)) notFound();

  const q = await searchParams;
  const out = new URLSearchParams();
  for (const k of ["die", "product", "mode"] as const) {
    const v = q[k];
    if (typeof v === "string" && v) out.set(k, v);
  }
  const s = out.toString();
  redirect(`/${adminPath}/cad?tab=dies${s ? `&${s}` : ""}`);
}
