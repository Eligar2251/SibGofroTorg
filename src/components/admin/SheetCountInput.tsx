// =========================================================
// FILE: src/components/admin/SheetCountInput.tsx
// Сколько коробок на листе: поле с кнопками «−» и «+».
//
// Число ставит человек. Пустое поле — «пусть посчитает программа».
// Общее для «Калькулятора картона» и «Штанцформы».
// =========================================================

"use client";

import { useState } from "react";
import {
  MAX_BLANKS_ON_SHEET,
  parseSheetCount,
} from "@/lib/sheet-manual-layout";

export function SheetCountInput({
  value,
  onChange,
  label,
  inputClass,
  buttonClass,
}: {
  value: number;
  /** null — поле очистили: число снова считает программа. */
  onChange: (count: number | null) => void;
  /** Подпись для экранного диктора: у какой штанцформы меняем число. */
  label: string;
  inputClass?: string;
  buttonClass?: string;
}) {
  // Пока человек печатает, поле можно оставить пустым: иначе число
  // программы подставлялось бы прямо под курсор.
  const [draft, setDraft] = useState<string | null>(null);

  return (
    <span style={{ display: "flex", gap: 4 }}>
      <button
        type="button"
        className={buttonClass}
        disabled={value <= 1}
        onClick={() => onChange(value - 1)}
        aria-label={`${label}: убрать одну`}
      >
        −
      </button>
      <input
        className={inputClass}
        style={{ width: 72, minWidth: 0, textAlign: "center" }}
        type="number"
        inputMode="numeric"
        min={1}
        max={MAX_BLANKS_ON_SHEET}
        aria-label={label}
        value={draft ?? value}
        onChange={(e) => {
          setDraft(e.target.value);
          const count = parseSheetCount(e.target.value);
          if (count !== null) onChange(count);
        }}
        onBlur={() => {
          if (draft !== null && parseSheetCount(draft) === null) onChange(null);
          setDraft(null);
        }}
      />
      <button
        type="button"
        className={buttonClass}
        disabled={value >= MAX_BLANKS_ON_SHEET}
        onClick={() => onChange(value + 1)}
        aria-label={`${label}: добавить одну`}
      >
        +
      </button>
    </span>
  );
}
