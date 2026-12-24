import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { batchPayload, batchSql } from "./payload.ts";
import { prepare, totals } from "./db.ts";
import { datesBetween } from "../ingestion/batch.ts";
import { halls } from "../ingestion/menu.ts";

const sample = {
  collectedAt: "2026-12-04T01:00:00.000Z", locationId: halls.sovi, date: "2026-12-01",
  period: { id: "1", name: "Breakfast", categories: [{ name: "Kitchen", items: [{
    id: "egg", mrnFull: "2032.23", name: "Scrambled Eggs", sortOrder: 1,
    nutrients: [], filters: [], calories: 210, desc: "Chef's breakfast",
  }] }] },
};

test("compact payload preserves repeated metadata, serving differences and order", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await prepare(db, false);
  await db.query("insert into locations values ('sovi','SoVi',$1)", [halls.sovi]);
  const nutrients = [{ name: "Protein", value: "8" }, { name: "Fat", value: "2" }];
  const filters = [{ name: "Vegetarian" }, { name: "Egg" }];
  const item = { ...sample.period.categories[0].items[0], nutrients, filters };
  const second = { ...item, id: "egg2", nutrients: [nutrients[1], ...nutrients], filters: filters.slice(1) };
  const menu = { ...sample, period: { ...sample.period, categories: [
    { name: "Kitchen", items: [item, second] },
    { name: "Grill", items: [{ ...item, id: "egg3" }] },
  ] } };
  await db.exec(batchSql(batchPayload([menu])));
  const result = await db.query("select item_id, station, nutrients, filters from daily_menu order by station_position, item_position");
  assert.deepEqual(result.rows, [
    { item_id: "egg", station: "Kitchen", nutrients, filters },
    { item_id: "egg2", station: "Kitchen", nutrients: second.nutrients, filters: second.filters },
    { item_id: "egg3", station: "Grill", nutrients, filters },
  ]);
});

test("inclusive dates, duplicate meal and unsafe SQL checks", () => {
  assert.deepEqual(datesBetween("2026-12-31", "2027-01-01"), ["2026-12-31", "2027-01-01"]);
  assert.throws(() => datesBetween("2026-12-03", "2026-12-01"));
  assert.throws(() => batchPayload([sample, sample]), /Duplicate meal/);
  const bad = structuredClone(sample);
  bad.period.categories[0].items[0].desc = "$sync$";
  assert.throws(() => batchSql(batchPayload([bad])), /delimiter/);
});

test("sync reuses recipes, preserves IDs and rolls back an entire stale batch", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await prepare(db, false);
  await db.query("insert into locations values ('sovi','SoVi',$1)", [halls.sovi]);
  const sql = batchSql(batchPayload([sample]));
  await db.exec(sql);
  const keys = "select menu_id,food_id from daily_menu";
  const before = (await db.query(keys)).rows;
  await db.exec(sql);
  assert.deepEqual((await db.query(keys)).rows, before);
  const next = { ...sample, date: "2026-12-02" };
  const stale = { ...sample, collectedAt: "2026-12-03T01:00:00.000Z" };
  await assert.rejects(db.exec(batchSql(batchPayload([next, stale]))), /Stale or incomplete/);
  assert.deepEqual((await db.query(keys)).rows, before);
  await db.exec(batchSql(batchPayload([sample, next])));
  assert.deepEqual((await db.query(totals)).rows, [{ halls: 1, menus: 2, foods: 1, appearances: 2 }]);
});
