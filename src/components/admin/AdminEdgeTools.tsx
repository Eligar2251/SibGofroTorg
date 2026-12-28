// =========================================================
// FILE: src/components/admin/AdminEdgeTools.tsx
// Заявки и уведомления уезжают за правый край экрана: видна
// только узкая ручка-вкладка с шевроном, клик раскрывает
// оба кружка (как раньше — fixed-позиция в правом верхнем углу).
// Дети (AdminRequestAlerts, AdminNotifications) внутри
// перебиваются в position:static слоем .adm-edge-tools
// в admin.css, их панели открываются как раньше.
// =========================================================

"use client";

import { useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

export function AdminEdgeTools({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  return (
    <div className={`adm-edge-tools${open ? " is-open" : ""}`}>
      <button
        type="button"
        className="adm-edge-tools__handle"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={
          open
            ? "Скрыть заявки и уведомления"
            : "Показать заявки и уведомления"
        }
        title="Заявки и уведомления"
      >
        {open ? (
          <ChevronRight size={16} aria-hidden="true" />
        ) : (
          <ChevronLeft size={16} aria-hidden="true" />
        )}
      </button>
      <div className="adm-edge-tools__icons">{children}</div>
    </div>
  );
}
