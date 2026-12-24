import assert from "node:assert/strict";
import { test } from "node:test";
import { assertAgreement, halls } from "./menu.ts";
import { checkDefault, jsonSource } from "./source.ts";

const date = "2026-12-01";
const breakfast = { id: "today", name: "Breakfast" };
const item = { name: "Eggs", mrnFull: "2032.23", id: "entry", sortOrder: 1 };
const meal = {
  locationId: halls.sovi, date,
  period: { ...breakfast, categories: [{ name: "Homestyle", items: [item] }] },
};
const day = { locationId: halls.sovi, date, menu: meal, periods: [breakfast] };

test("direct client discovers period IDs before fetching the default meal", async () => {
  const calls: string[] = [];
  const source = jsonSource("sovi", date, async url => {
    calls.push(String(url));
    return Response.json(calls.length === 1 ? day : meal);
  });
  assert.equal((await checkDefault(await source.day(), "sovi", source.readMeal))?.itemCount, 1);
  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[1]).searchParams.get("period"), "today");
  assert.equal(new URL(calls[1]).searchParams.get("date"), date);
});

test("same count and valid IDs cannot mask a different dish or station", async () => {
  const other = structuredClone(meal);
  other.period.categories[0].items[0].name = "Mustard";
  await assert.rejects(checkDefault(day, "sovi", async () => other), /disagree/);
  const moved = structuredClone(meal);
  moved.period.categories[0].name = "Deli";
  assert.throws(() => assertAgreement(meal, moved, "test"), /disagree/);
});

test("regenerated IDs are fine but duplicate servings matter", () => {
  const other = structuredClone(meal);
  other.period.id = "later";
  assertAgreement(meal, other, "test");
  other.period.categories[0].items.push(item);
  assert.throws(() => assertAgreement(meal, other, "test"), /disagree/);
});

test("direct client stops at HTTP denial without retries", async () => {
  let calls = 0;
  const source = jsonSource("sovi", date, async () => {
    calls++;
    return new Response(null, { status: 403 });
  });
  await assert.rejects(source.day(), /HTTP 403/);
  assert.equal(calls, 1);
});
