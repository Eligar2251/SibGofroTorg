// =========================================================
// FILE: src/lib/eps-die/products.ts
// Товары каталога для привязки заготовок из EPS (только сервер).
// =========================================================

import { getProducts } from "@/lib/supabase-queries";

export async function getDieProducts() {
  const products = await getProducts({ includeHidden: true, expandLinked: true });
  return products
    .map((p) => ({
      id: p.id,
      name: p.name,
      sku: p.sku ?? "",
      size: [p.dimensionLength, p.dimensionWidth, p.dimensionHeight].filter(Boolean).join("×"),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true }));
}
