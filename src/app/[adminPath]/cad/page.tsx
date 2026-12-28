// =========================================================
// FILE: src/app/[adminPath]/cad/page.tsx
// Раздел «Штанцы и CAD» — один CAD на весь раздел: размещение на
// листе, выбор штанцев и листов картона, цены и сохранение живут
// внутри самого CartonLab (панель «Сайт» в редакторе), отдельных
// вкладок больше нет. Старые адреса (eps-dies, eps-layout,
// carton-calc, box-die-registry) редиректят сюда.
// =========================================================

import { notFound } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";
import { CartonCadPanel } from "@/components/admin/carton-cad/CartonCadPanel";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Штанцы и CAD — Админка СибГофроТорг",
};

export default async function AdminCadPage({
  params,
}: {
  params: Promise<{ adminPath: string }>;
}) {
  const { adminPath } = await params;
  if (adminPath !== ADMIN_PATH) notFound();

  const session = await verifySession();
  if (!session) notFound();
  if (!canAccessAdminPage(session.role, `/${adminPath}/cad`, adminPath)) notFound();

  return <CartonCadPanel />;
}
