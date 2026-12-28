// =========================================================
// FILE: src/components/admin/carton-cad/CartonCadPanel.tsx
// Раздел «Штанцы и CAD» — это сам CartonLab CAD (public/carton-cad/,
// мини-сайт из cad.zip, тёмная тема — только цвета) во весь экран.
// Всё остальное живёт внутри редактора: панель «Сайт» слева
// (сохранённые штанцы, листы картона с ценами, товары, FEFCO,
// сохранение) и цена коробки в режиме листа справа.
// Здесь только рамка iframe + прокидывание ?die=/?product=/?mode=
// из адреса админки в адрес CAD, чтобы он сам открыл нужный штанц.
// =========================================================

"use client";

import { useEffect, useState } from "react";
import { RotateCw, Scissors } from "lucide-react";
import "./cad-hub.css";

export function CartonCadPanel() {
  const [epoch, setEpoch] = useState(0);
  const [src, setSrc] = useState("/carton-cad/index.html");

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const out = new URLSearchParams();
    for (const k of ["product", "die", "mode"]) {
      const v = q.get(k);
      if (v) out.set(k, v);
    }
    const s = out.toString();
    setSrc(`/carton-cad/index.html${s ? `?${s}` : ""}`);
  }, []);

  return (
    <div className="cad-hub">
      <div className="cad-hub__head">
        <h1 className="cad-hub__title">
          <Scissors size={20} aria-hidden /> Штанцы и CAD
        </h1>
        <p className="cad-hub__note">
          Всё внутри самого CAD: панель «Сайт» слева — сохранённые штанцы с
          сайта (открыть или сразу положить на лист), листы картона с ценами,
          товары для развёртки, FEFCO и кнопка «Сохранить на сайт»; в режиме
          листа справа — цена коробки по выбранному листу.
        </p>
        <div>
          <button
            type="button"
            className="cad-reload"
            onClick={() => setEpoch((e) => e + 1)}
          >
            <RotateCw size={14} aria-hidden /> Перезагрузить CAD
          </button>
        </div>
      </div>
      <div className="cad-frame-wrap">
        <iframe
          key={epoch}
          className="cad-frame"
          src={src}
          title="CartonLab CAD — штанцы, раскладка на листе, цены"
        />
      </div>
    </div>
  );
}
