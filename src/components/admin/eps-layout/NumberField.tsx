// =========================================================
// FILE: src/components/admin/eps-layout/NumberField.tsx
// Поле числа: пока его правят, оно может быть пустым.
// =========================================================

"use client";

import { useState } from "react";

export function NumberField({
  label,
  value,
  min,
  max = 10_000,
  whole = false,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max?: number;
  whole?: boolean;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <label className="admin-field">
      <span className="admin-label">{label}</span>
      <input
        className="admin-input"
        inputMode={whole ? "numeric" : "decimal"}
        value={text ?? String(value).replace(".", ",")}
        onChange={(e) => {
          setText(e.target.value);
          const next = Number(e.target.value.trim().replace(",", ".") || NaN);
          if (next >= min && next <= max && (!whole || Number.isInteger(next))) onChange(next);
        }}
        onBlur={() => setText(null)}
      />
    </label>
  );
}
