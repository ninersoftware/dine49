import assert from "node:assert/strict";
import { test } from "node:test";
import { displayMismatch } from "./browser.ts";

const menu = { period: { categories: [
  { name: "Kitchen", items: [{ name: "Eggs", calories: 90 }, { name: "Tea", calories: 0 }] },
  { name: "Grill", items: [{ name: "Eggs", calories: 120 }] },
] } };
const rows: Parameters<typeof displayMismatch>[1] = [
  ["Kitchen", " Eggs\u00a0", "90"], ["Kitchen", "Tea", "0"], ["Grill", "Eggs", "120"],
];

test("rendered rows preserve duplicate dishes, zero calories and normalized whitespace", () => {
  assert.equal(displayMismatch(menu, rows), undefined);
  assert.match(displayMismatch(menu, rows.slice(1))!, /2 rows/);
  assert.match(displayMismatch(menu, [])!, /0 rows/);
});

test("a matching count cannot hide a changed station, dish, serving or order", () => {
  for (const [field, value] of ["Grill", "Mustard", "120"].entries()) {
    const changed = structuredClone(rows);
    changed[0][field] = value;
    assert.match(displayMismatch(menu, changed)!, /row 1/);
  }
  assert.match(displayMismatch(menu, rows.toReversed())!, /row 1/);
});
