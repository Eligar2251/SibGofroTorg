// =========================================================
// FILE: src/components/admin/carton-cad/CadHubClient.tsx
// Раздел «Штанцы и CAD»: две вкладки —
//   CAD-редактор (CartonLab, всё внутри него: штанцы, листы,
//   раскладка, цены, сохранение);
//   Штанцы (база EPS: загрузка/перезапись файлов EPS, правка,
//   товары, FEFCO, удаление; «Открыть в CAD» ведёт в редактор).
// CAD при первом открытии остаётся смонтированным при переключении
// вкладок, чтобы не терять чертёж.
// =========================================================

"use client";

import { useState } from "react";
import { CartonCadPanel } from "./CartonCadPanel";
import { EpsDiesClient } from "../eps-dies/EpsDiesClient";
import type { DieProduct } from "../eps-dies/api";
import "./cad-hub.css";

type Tab = "cad" | "dies";

export function CadHubClient({
  products,
  initialTab,
}: {
  products: DieProduct[];
  initialTab: string;
}) {
  const [tab, setTab] = useState<Tab>(initialTab === "dies" ? "dies" : "cad");
  const [visited, setVisited] = useState<Partial<Record<Tab, boolean>>>({
    [initialTab === "dies" ? "dies" : "cad"]: true,
  });

  const pick = (next: Tab) => {
    setTab(next);
    setVisited((v) => (v[next] ? v : { ...v, [next]: true }));
  };

  return (
    <div className="cad-hub">
      <div className="cad-hub__tabs" role="tablist" aria-label="Штанцы и CAD">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "cad"}
          className={`cad-hub__tab${tab === "cad" ? " cad-hub__tab--on" : ""}`}
          onClick={() => pick("cad")}
        >
          CAD-редактор
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "dies"}
          className={`cad-hub__tab${tab === "dies" ? " cad-hub__tab--on" : ""}`}
          onClick={() => pick("dies")}
        >
          Штанцы
        </button>
      </div>
      {visited.cad && (
        <div className="cad-hub__panel" hidden={tab !== "cad"}>
          <CartonCadPanel />
        </div>
      )}
      {visited.dies && (
        <div className="cad-hub__panel" hidden={tab !== "dies"}>
          <EpsDiesClient products={products} />
        </div>
      )}
    </div>
  );
}
