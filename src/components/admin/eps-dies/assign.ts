// =========================================================
// FILE: src/components/admin/eps-dies/assign.ts
// После сохранения штанца доводит его до остальных баз сайта:
//   · если к штанцу привязаны товары — в реестр «Штанцформы коробок»
//     (товар → FEFCO + габарит A×B; PUT реестра сам выгружает
//     штанцформы в калькулятор картона и FEFCO виден на сайте);
//   · если товаров нет — штанцформа кладётся в базу калькулятора
//     картона напрямую (id «cad-<id штанца>»), чтобы её можно было
//     выбрать и посчитать цену листа.
// Ошибка этого шага штанц не откатывает — её текст возвращаем рядом.
// =========================================================

import {
  cadCartonDieId,
  cartonDieFromEpsDie,
  upsertRegistryEntriesForDie,
} from "@/lib/carton-cad/cad-adapter";
import type { BoxDieRegistry } from "@/lib/box-die-registry";
import type { EpsDieInfo } from "@/lib/eps-die/store";
import { request, sendJson, type DieProduct } from "./api";

/** «300×200×150» → [300, 200, 150]; чего нет — 0. */
export function parseProductSizeMm(size: string): [number, number, number] {
  const nums = String(size ?? "")
    .split(/[×x*]/i)
    .map((part) => Math.round(Number(part.trim().replace(",", "."))) || 0);
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
}

/**
 * Доводит сохранённый штанц до реестра и калькулятора. Возвращает
 * человеческую строку для статуса («…в калькуляторе картона»).
 * Бросает ошибку с текстом сервера, если шаг записи не прошёл.
 */
export async function syncDieAssignment(
  die: EpsDieInfo,
  products: readonly DieProduct[],
): Promise<string> {
  const fefco = die.summary.fefco ?? "";
  if (die.summary.productIds.length > 0) {
    const { registry } = await request<{ registry: BoxDieRegistry }>(
      "/api/admin/box-die-registry",
      "Не удалось прочитать реестр штанцформ",
    );
    const infos = products.map((p) => {
      const [lengthMm, widthMm, heightMm] = parseProductSizeMm(p.size);
      return { id: p.id, name: p.name, lengthMm, widthMm, heightMm };
    });
    const next = upsertRegistryEntriesForDie(registry, {
      name: die.name,
      w: die.w,
      h: die.h,
      fefco,
      productIds: die.summary.productIds,
      products: infos,
    });
    await request(
      "/api/admin/box-die-registry",
      "Не удалось записать реестр штанцформ",
      sendJson("PUT", { registry: next }),
    );
    // Прямая штанцформа этого штанца в калькуляторе больше не нужна:
    // её заменяет regdie-запись, которую PUT реестра уже выгрузил.
    try {
      const calc = await request<{ database: { dies?: unknown[]; formats?: unknown[] } }>(
        "/api/admin/carton-calc",
        "Не удалось прочитать базу калькулятора картона",
      );
      const database = calc.database ?? { dies: [], formats: [] };
      const dies = Array.isArray(database.dies) ? database.dies : [];
      const kept = dies.filter(
        (d) => !(d && typeof d === "object" && (d as { id?: string }).id === cadCartonDieId(die.id)),
      );
      if (kept.length !== dies.length) {
        await request(
          "/api/admin/carton-calc",
          "Не удалось убрать прямую штанцформу из калькулятора",
          sendJson("PUT", { database: { ...database, dies: kept } }),
        );
      }
    } catch {
      // Дублирование одной штанцформы в калькуляторе не критично.
    }
    return fefco
      ? `Номер FEFCO ${fefco} и развёртка ${Math.round(die.w)}×${Math.round(die.h)} записаны в реестр штанцформ коробок (и в калькулятор картона).`
      : `Развёртка ${Math.round(die.w)}×${Math.round(die.h)} записана в реестр штанцформ коробок (и в калькулятор картона).`;
  }

  // Товаров у штанца больше нет: убираем его прежние записи из реестра
  // (те, что сами и писали — по нашей пометке «Развёртка: <имя>»).
  try {
    const { registry } = await request<{ registry: BoxDieRegistry }>(
      "/api/admin/box-die-registry",
      "Не удалось прочитать реестр штанцформ",
    );
    const marker = `Развёртка: ${die.name}`;
    const keptEntries = registry.entries.filter(
      (e) => !(e.target === "product" && e.note.includes(marker)),
    );
    if (keptEntries.length !== registry.entries.length) {
      await request(
        "/api/admin/box-die-registry",
        "Не удалось убрать прежние записи из реестра",
        sendJson("PUT", { registry: { ...registry, entries: keptEntries } }),
      );
    }
  } catch {
    // Не получилось прибрать реестр — штанц в калькулятор всё равно попадёт.
  }

  const body = await request<{ database: { dies?: unknown[]; formats?: unknown[] } }>(
    "/api/admin/carton-calc",
    "Не удалось прочитать базу калькулятора картона",
  );
  const database = body.database ?? { dies: [], formats: [] };
  const cartonDie = cartonDieFromEpsDie({
    id: die.id,
    name: die.name,
    w: die.w,
    h: die.h,
    fefco,
  });
  const dies = [
    ...(Array.isArray(database.dies) ? database.dies : []).filter(
      (d) => !(d && typeof d === "object" && (d as { id?: string }).id === cartonDie.id),
    ),
    cartonDie,
  ];
  await request(
    "/api/admin/carton-calc",
    "Не удалось записать штанцформу в калькулятор картона",
    sendJson("PUT", { database: { ...database, dies } }),
  );
  return `Штанцформа ${Math.round(die.w)}×${Math.round(die.h)} добавлена в калькулятор картона — её можно выбрать для расчёта цены.`;
}
