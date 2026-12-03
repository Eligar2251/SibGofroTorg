// =========================================================
// FILE: src/app/[adminPath]/database/page.tsx
// Раздел «База Данных»: все таблицы, просмотр и правка ячеек.
// Доступ — владелец и администратор (canAccessDatabase).
// =========================================================

import { notFound, redirect } from "next/navigation";
import { hasPermission, verifySession } from "@/lib/auth";
import { canAccessDatabase } from "@/lib/admin-rbac";
import { DatabaseBrowser } from "@/components/admin/DatabaseBrowser";
import { DatabaseBackendSwitcher } from "@/components/admin/DatabaseBackendSwitcher";
import { DatabaseTransferPanel } from "@/components/admin/DatabaseTransferPanel";
import { isPcLocalServer } from "@/lib/pc-local-runtime";
import { PcLocalReadOnlyPanel } from "@/components/admin/PcLocalReadOnlyPanel";
import { PcScheduledFullBackupPanel } from "@/components/admin/PcScheduledFullBackup";
import { SqlDataDumpPanel } from "@/components/admin/SqlDataDumpPanel";
import { ADMIN_PATH } from "@/lib/admin-path";


export const dynamic = "force-dynamic";

export default async function AdminDatabasePage({
  params,
}: {
  params: Promise<{ adminPath: string }>;
}) {
  const { adminPath } = await params;
  if (adminPath !== ADMIN_PATH) notFound();

  const session = await verifySession();
  if (!session) redirect(`/${ADMIN_PATH}/login`);
  if (!canAccessDatabase(session.role) || !hasPermission(session, "view_database")) {
    redirect(`/${ADMIN_PATH}`);
  }

  return (
    <div>
      <h1 className="admin-h1">База данных</h1>
      <p className="admin-muted" style={{ marginTop: -6, marginBottom: 16 }}>
        Все таблицы с данными собраны в одном месте. Без SQL и без выдачи прав:
        просмотр уже созданных записей, правка значений прямо в таблице и удаление
        строки кнопкой <span style={{ display: "inline-flex", verticalAlign: "-2px" }}>🗑</span> с подтверждением в выбранной рабочей базе. Другие базы автоматически не обновляются.
        Строки не создаются — только правка и удаление существующих.
        {session.role === "owner" && (
          <> Правки денежных правок владельца видит только роль «Владелец».</>
        )}
      </p>
      {session.role === "owner" && <PcLocalReadOnlyPanel adminPath={ADMIN_PATH} />}
      {session.role === "owner" && <PcScheduledFullBackupPanel username={session.username} />}
      {session.role === "owner" && <SqlDataDumpPanel />}
      {session.role === "owner" && <DatabaseTransferPanel />}
      <DatabaseBackendSwitcher pcLocalSite={isPcLocalServer()} ownerUsername={session.role === "owner" ? session.username : undefined} />
      <DatabaseBrowser />
    </div>
  );
}
