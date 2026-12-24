import { test } from "node:test";
import assert from "node:assert/strict";
import { fromCapture, halls, schedule, selectMeals, slug, validateMenu } from "./menu.ts";

const date = "2026-12-01";
const locationId = halls.sovi;
const breakfast = { id: "b", name: "Breakfast" };
const late = { id: "l", name: "Late Night", slug: "late-night" };
const item = { id: "entry", name: "Waffle", mrnFull: "62119.1", calories: 300, sortOrder: 1 };
function fixture(items: unknown[] = [item]) {
  return { locationId, date, period: { ...breakfast, categories: [{ name: "Kitchen", items }] } };
}

test("empty schedule without an embedded menu", () => {
  assert.deepEqual(schedule({ locationId, date, periods: [] }, "sovi", date).periods, []);
});

test("periods are selected by name or slug and unavailable meals stay empty", () => {
  const periods = [breakfast, late];
  assert.deepEqual(selectMeals(periods, slug("Late Night")), [late]);
  assert.deepEqual(selectMeals(periods, "lunch"), []);
  assert.deepEqual(selectMeals(periods, "all"), periods);
});

test("embedded meal may omit location only after schedule validation", () => {
  const menu = { ...fixture(), locationId: undefined };
  const day = schedule({ locationId, date, periods: [breakfast], menu }, "sovi", date);
  assert.equal(validateMenu(day.menu, "sovi", date, breakfast, true).itemCount, 1);
  assert.throws(() => validateMenu(day.menu, "sovi", date, breakfast));
  assert.throws(() => schedule(day, "social-704", date));
});

test("recipe counts preserve trailing zeros, portions and repeated entries", () => {
  const data = fixture([item, { ...item, id: "second", calories: 150 }, { ...item, id: "third", mrnFull: "62119.10" }]);
  const menu = validateMenu(data, "sovi", date, breakfast);
  assert.equal(menu.itemCount, 3);
  assert.equal(menu.recipeCount, 2);
  assert.deepEqual(menu.period.categories, data.period.categories);
});

test("mismatched hall, date or meal cannot overwrite a menu", () => {
  assert.throws(() => validateMenu(fixture(), "social-704", date, breakfast));
  assert.throws(() => validateMenu(fixture(), "sovi", "2026-12-02", breakfast));
  assert.throws(() => validateMenu(fixture(), "sovi", date, late));
});

test("reject empty menus and missing, blank or numeric recipe IDs", () => {
  assert.throws(() => validateMenu(fixture([]), "sovi", date, breakfast));
  for (const mrnFull of [null, " ", undefined, 62119.1]) {
    assert.throws(() => validateMenu(fixture([{ ...item, mrnFull }]), "sovi", date, breakfast));
  }
});

test("reject mixed-up station items even with real-looking recipe IDs", () => {
  const mixed = fixture([{ ...item, sortOrder: 17 }, item]);
  assert.throws(() => fromCapture(mixed), /inconsistent item order/);
});

test("offline menu and periods imports agree and require a known location", () => {
  const raw = fixture();
  const embedded = { locationId, date, periods: [breakfast], menu: raw };
  assert.deepEqual(fromCapture(raw), fromCapture(embedded));
  assert.throws(() => fromCapture({ ...raw, locationId: "unknown" }));
  assert.throws(() => fromCapture({ ...embedded, periods: [late] }));
});
