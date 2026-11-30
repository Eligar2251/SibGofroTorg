// =========================================================
// FILE: src/app/[adminPath]/carton-calc/page.tsx
// Калькулятор гофрокартона и себестоимости коробок.
//
// Отдельная вкладка группы «Инструменты» в админке. Всё считается
// на клиенте (ядро — src/lib/carton-calc), база марок картона и
// штанцформ хранится в settings и подтягивается через API.
// =========================================================

import { notFound } from "next/navigation";
import { verifySession } from "@/lib/auth";
import { canAccessAdminPage } from "@/lib/admin-rbac";
import { ADMIN_PATH } from "@/lib/admin-path";
import { CartonCalcClient } from "@/components/admin/CartonCalc/CartonCalcClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Калькулятор гофрокартона — СибГофроТорг",
};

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

  return <CartonCalcClient />;
}
