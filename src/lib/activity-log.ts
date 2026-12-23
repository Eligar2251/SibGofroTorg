// =========================================================
// FILE: src/lib/activity-log.ts
// Логирование действий администраторов
// =========================================================

import { getAdminDb } from "./supabase";

export type ActionType =
  | "create"
  | "update"
  | "delete"
  | "status_change"
  | "issue"
  | "post"
  | "cancel"
  | "login"
  | "logout"
  | "export"
  | "bulk_update"
  | "bulk_delete";

export type EntityType =
  | "order"
  | "deal"
  | "payment"
  | "receipt"
  | "assembly"
  | "product"
  | "transport"
  | "delivery"
  | "settings"
  | "category"
  | "review"
  | "counterparty"
  | "salary"
  | "admin-user"
  | "cash-collection"
  | "purchase-plan"
  | "production-plan"
  | "client-request"
  | "wp-intake"
  | "wp-shipment"
  | "wp-payment"
  | "wp-transport"
  | "wp-counterparty"
  | "wp-product"
  | "wp-stock"
  | "wp-transfer"
  | "rent-org"
  | "rent-tenant"
  | "rent-invoice"
  | "rent-payment"
  | "rent-electricity"
  // Прямая правка денежного счёта владельцем (без документа). Такие
  // записи журнала видит только роль owner.
  | "money-adjustment"
  // Правка данных через раздел «База Данных».
  | "database"
  // Сохранённые расчёты штанцформ (админка → «Штанцформа»).
  | "die-calc"
  // Калькулятор гофрокартона (админка → «Инструменты» → «Калькулятор картона»).
  | "carton-calc"
  // Реестр «коробка → FEFCO + штанцформа» (админка → «Штанцформы коробок»).
  | "box-die-registry"
  // Штанцформы из файлов EPS (админка → «Штанцы из EPS»).
  | "eps-die";

/**
 * Типы записей журнала, которые скрыты от всех ролей, кроме владельца.
 * Обычный администратор видит остальные действия, но не движения денег,
 * сделанные владельцем напрямую.
 */
export const OWNER_ONLY_LOG_ENTITIES: readonly string[] = ["money-adjustment"];

interface LogEntry {
  adminId?: string;
  adminName: string;
  adminRole: string;
  action: ActionType;
  entityType: EntityType;
  entityId?: string;
  entityLabel?: string;
  details?: Record<string, any>;
  ipAddress?: string;
}

/**
 * Записать действие в лог.
 * Не бросает ошибки — молча логирует в консоль при сбое.
 */
export async function logActivity(entry: LogEntry): Promise<void> {
  try {
    const db = getAdminDb();
    await db.from("activity_logs").insert({
      admin_id: entry.adminId || null,
      admin_name: entry.adminName || "Система",
      admin_role: entry.adminRole || "system",
      action: entry.action,
      entity_type: entry.entityType,
      entity_id: entry.entityId || "",
      entity_label: entry.entityLabel || "",
      details: entry.details || {},
      ip_address: entry.ipAddress || "",
    });
  } catch (error) {
    console.error("Activity log error:", error);
  }
}

/**
 * Вспомогательная функция: логирование с контекстом администратора.
 * Используется в API-маршрутах после requireAdminApi().
 */
export async function logAdminAction(
  adminName: string,
  adminRole: string,
  action: ActionType,
  entityType: EntityType,
  entityId: string,
  entityLabel: string,
  details?: Record<string, any>
): Promise<void> {
  await logActivity({
    adminName,
    adminRole,
    action,
    entityType,
    entityId,
    entityLabel,
    details,
  });
}

/**
 * Хелпер: получить имя и роль админа из сессии.
 * Возвращает объект для передачи в logAdminAction.
 */
export function getAdminContext(session: { username?: string; role?: string; display_name?: string } | null) {
  return {
    name: session?.display_name || session?.username || "Неизвестно",
    role: session?.role || "admin",
  };
}
