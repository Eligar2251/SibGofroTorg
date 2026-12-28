// =========================================================
// FILE: src/components/admin/carton-cad/CadHubClient.tsx
// Объединённый раздел админки «Штанцы и CAD»: один пункт меню
// вместо четырёх (Штанцы EPS / Раскладка EPS / Калькулятор
// картона / Штанцформы коробок). Внутри — вкладки поверх тех же
// клиентов, что жили на отдельных страницах; CAD-редактор из
// архива cad.zip — первой вкладкой. Уже открытую вкладку не
// размонтируем при переключении: несохранённые правки и состояние
// iframe CAD не теряются.
// =========================================================

"use client";

import { useCallback, useState } from "react";
import type { BoxDieRegistry } from "@/lib/box-die-registry";
import type { SheetFormat } from "@/lib/carton-calc/types";
import type { DieProduct } from "../eps-dies/api";
import { EpsDiesClient } from "../eps-dies/EpsDiesClient";
import { EpsLayoutClient } from "../eps-layout/EpsLayoutClient";
import { CartonCalcClient } from "../CartonCalc/CartonCalcClient";
import { BoxDieRegistryClient, type BoxDieProductRow, type BoxDieSizeRow } from "../BoxDieRegistryClient";
import { CartonCadPanel } from "./CartonCadPanel";
import "./cad-hub.css";

export type CadHubTab = "cad" | "eps" | "layout" | "calc" | "registry";

const TABS: Array<{ id: CadHubTab; label: string }> = [
  { id: "cad", label: "CAD-редактор" },
  { id: "eps", label: "Штанцы из EPS" },
  { id: "layout", label: "Раскладка EPS" },
  { id: "calc", label: "Калькулятор картона" },
  { id: "registry", label: "Штанцформы коробок · FEFCO" },
];

export function isCadHubTab(value: unknown): value is CadHubTab {
  return TABS.some((t) => t.id === value);
}

export function CadHubClient({
  products,
  initialFormats,
  initialRegistry,
  registryProducts,
  customSizes,
  initialTab,
  productId,
}: {
  products: DieProduct[];
  initialFormats: SheetFormat[];
  initialRegistry: BoxDieRegistry;
  registryProducts: BoxDieProductRow[];
  customSizes: BoxDieSizeRow[];
  initialTab: string;
  productId: string;
}) {
  const [tab, setTab] = useState<CadHubTab>(() => (isCadHubTab(initialTab) ? initialTab : "cad"));
  const [visited, setVisited] = useState<CadHubTab[]>(() => [isCadHubTab(initialTab) ? initialTab : "cad"]);
  /** После сохранения из CAD соседние вкладки перечитывают базы. */
  const [epoch, setEpoch] = useState(0);

  const openTab = useCallback((next: CadHubTab) => {
    setTab(next);
    setVisited((list) => (list.includes(next) ? list : [...list, next]));
  }, []);

  const bumpEpoch = useCallback(() => setEpoch((n) => n + 1), []);

  return (
    <div className="cad-hub">
      <div className="cad-hub__head">
        <h1 className="cad-hub__title">Штанцы и CAD</h1>
        <p className="cad-hub__note">
          Один раздел на всё про высечку: редактор развёрток CAD, база штанцев из EPS с привязкой к
          товарам и номерами FEFCO, раскладка на листе, калькулятор картона с ценами листов и реестр
          штанцформ коробок. Сохранённый в CAD штанц сразу виден в остальных вкладках.
        </p>
      </div>

      <div className="cad-hub__tabs" role="tablist" aria-label="Штанцы и CAD">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`cad-hub__tab${tab === t.id ? " cad-hub__tab--on" : ""}`}
            onClick={() => openTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {visited.includes("cad") && (
        <div className="cad-hub__panel" hidden={tab !== "cad"}>
          <CartonCadPanel products={products} initialFormats={initialFormats} onSaved={bumpEpoch} />
        </div>
      )}
      {visited.includes("eps") && (
        <div className="cad-hub__panel" hidden={tab !== "eps"}>
          <EpsDiesClient key={`eps-${epoch}`} products={products} />
        </div>
      )}
      {visited.includes("layout") && (
        <div className="cad-hub__panel" hidden={tab !== "layout"}>
          <EpsLayoutClient
            key={`layout-${productId}-${epoch}`}
            products={products}
            initialFormats={initialFormats}
            productId={productId}
          />
        </div>
      )}
      {visited.includes("calc") && (
        <div className="cad-hub__panel" hidden={tab !== "calc"}>
          <CartonCalcClient key={`calc-${epoch}`} />
        </div>
      )}
      {visited.includes("registry") && (
        <div className="cad-hub__panel" hidden={tab !== "registry"}>
          <BoxDieRegistryClient
            key={`registry-${epoch}`}
            initialRegistry={initialRegistry}
            products={registryProducts}
            customSizes={customSizes}
          />
        </div>
      )}
    </div>
  );
}
