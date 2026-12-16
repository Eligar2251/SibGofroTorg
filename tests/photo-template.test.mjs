import test from "node:test";
import assert from "node:assert/strict";

import {
  buildPhotoPlaceholders,
  buildProductTokens,
  collectDimensionKeys,
  hasProductDimensions,
  substituteTokens,
} from "../src/lib/photo-template.ts";

function makePhotoProduct(overrides = {}) {
  return {
    id: "p1",
    name: "Товар",
    sku: "SKU-1",
    price: 150,
    categoryId: "cat-1",
    dimensionLength: null,
    dimensionWidth: null,
    dimensionHeight: null,
    dimensionUnit: "мм",
    dimensionValues: null,
    material: "БОПП",
    volume: null,
    barcode: "2000000000007",
    imageUrl: null,
    ...overrides,
  };
}

test("tape product (width/length/thickness in dimensionValues) substitutes all dimensions and units", () => {
  const tape = makePhotoProduct({
    name: "Скотч упаковочный прозрачный",
    dimensionValues: [
      { key: "width", label: "Ширина", value: 48, unit: "мм" },
      { key: "length", label: "Длина", value: 120, unit: "м" },
      { key: "thickness", label: "Толщина", value: 45, unit: "мкм" },
    ],
  });

  assert.equal(hasProductDimensions(tape), true);
  const tokens = buildProductTokens(tape);
  assert.equal(tokens.size, "48 мм × 120 м × 45 мкм");
  assert.equal(tokens.width, "48");
  assert.equal(tokens.width_unit, "мм");
  assert.equal(tokens.length, "120");
  assert.equal(tokens.length_unit, "м");
  assert.equal(tokens.thickness, "45");
  assert.equal(tokens.thickness_unit, "мкм");
  assert.equal(tokens.height, "");
  assert.equal(tokens.height_unit, "");

  assert.equal(
    substituteTokens("{{width}} {{width_unit}} × {{length}} {{length_unit}} × {{thickness}} {{thickness_unit}}", tokens),
    "48 мм × 120 м × 45 мкм",
  );
  assert.equal(
    substituteTokens("{{Thickness}} {{THICKNESS_UNIT}}", tokens),
    "45 мкм",
  );
});

test("stretch film preserves 3-decimal fractional dimensions", () => {
  const stretch = makePhotoProduct({
    name: "Стрейч-плёнка пищевая",
    dimensionValues: [
      { key: "width", label: "Ширина", value: 0.495, unit: "м" },
      { key: "length", label: "Длина", value: 250, unit: "м" },
      { key: "thickness", label: "Толщина", value: 17, unit: "мкм" },
    ],
  });

  const tokens = buildProductTokens(stretch);
  assert.equal(tokens.width, "0.495");
  assert.equal(tokens.length, "250");
  assert.equal(tokens.thickness, "17");
  assert.equal(tokens.size, "0.495 м × 250 м × 17 мкм");
});

test("legacy box product still works and clears missing thickness token", () => {
  const box = makePhotoProduct({
    name: "Короб Т-23",
    dimensionLength: 600,
    dimensionWidth: 400,
    dimensionHeight: 400,
    dimensionUnit: "мм",
  });

  assert.equal(hasProductDimensions(box), true);
  const tokens = buildProductTokens(box);
  assert.equal(tokens.size, "600×400×400 мм");
  assert.equal(tokens.length, "600");
  assert.equal(tokens.width, "400");
  assert.equal(tokens.height, "400");
  assert.equal(tokens.unit, "мм");
  assert.equal(tokens.thickness, "");
  assert.equal(tokens.thickness_unit, "");
  assert.equal(substituteTokens("{{length}}×{{width}}×{{height}} {{unit}}", tokens), "600×400×400 мм");
  assert.equal(substituteTokens("{{thickness}}", tokens), "");
});

test("uniform unit in dimensionValues overrides legacy dimensionUnit", () => {
  const boxCm = makePhotoProduct({
    dimensionLength: 600,
    dimensionWidth: 400,
    dimensionHeight: 400,
    dimensionUnit: "мм",
    dimensionValues: [
      { key: "length", label: "Длина", value: 60, unit: "см" },
      { key: "width", label: "Ширина", value: 40, unit: "см" },
      { key: "height", label: "Высота", value: 40, unit: "см" },
    ],
  });

  const tokens = buildProductTokens(boxCm);
  assert.equal(tokens.size, "60×40×40 см");
  assert.equal(tokens.unit, "см");
  assert.equal(tokens.length, "60");
  assert.equal(tokens.length_unit, "см");
});

test("custom dimension profile fields appear in placeholders and substitute cleanly", () => {
  const profiles = [
    {
      fields: [
        { key: "width", label: "Ширина", unit: "мм" },
        { key: "length", label: "Длина", unit: "м" },
        { key: "thickness", label: "Толщина", unit: "мкм" },
        { key: "diameter", label: "Диаметр втулки", unit: "мм" },
      ],
    },
  ];
  const withDiameter = makePhotoProduct({
    dimensionValues: [
      { key: "width", label: "Ширина", value: 500, unit: "мм" },
      { key: "diameter", label: "Диаметр втулки", value: 76, unit: "мм" },
    ],
  });
  const withoutDiameter = makePhotoProduct({
    dimensionLength: 400,
    dimensionWidth: 300,
    dimensionHeight: 200,
  });

  const placeholders = buildPhotoPlaceholders(profiles);
  const diameterPh = placeholders.find((p) => p.token === "{{diameter}}");
  assert.ok(diameterPh);
  assert.equal(
    placeholders.filter((p) => p.token === "{{width}}").length,
    1,
  );

  const keys = collectDimensionKeys(profiles, [withDiameter, withoutDiameter]);
  assert.ok(keys.includes("diameter"));

  const t1 = buildProductTokens(withDiameter, keys);
  assert.equal(t1.diameter, "76");
  assert.equal(t1.diameter_unit, "мм");

  const t2 = buildProductTokens(withoutDiameter, keys);
  assert.equal(t2.diameter, "");
  assert.equal(t2.diameter_unit, "");
});

test("product without any dimensions reports hasProductDimensions=false and empty tokens", () => {
  const empty = makePhotoProduct();
  assert.equal(hasProductDimensions(empty), false);
  const tokens = buildProductTokens(empty);
  assert.equal(tokens.size, "");
  assert.equal(tokens.length, "");
  assert.equal(tokens.width, "");
  assert.equal(tokens.height, "");
  assert.equal(tokens.thickness, "");
});

test("buildProductTokens(null) returns readable preview placeholders", () => {
  const tokens = buildProductTokens(null, ["diameter"]);
  assert.match(tokens.size, /^\[.+\]$/);
  assert.match(tokens.thickness, /^\[.+\]$/);
  assert.equal(tokens.diameter, "[diameter]");
});
