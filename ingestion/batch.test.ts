import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectDay } from "./batch.ts";
import { halls, type Period } from "./menu.ts";

const date = "2026-01-15";
const periods = ["Breakfast", "Lunch", "Dinner"].map(name => ({ name, id: name }));
function response(period: Period) {
  return { date, locationId: halls.sovi, period: { ...period, categories: [
    { name: "Kitchen", items: [{ name: "Eggs", mrnFull: "1.1", id: "egg", sortOrder: 1,
      calories: 70, nutrients: [], filters: [] }] },
  ] } };
}
const report = async () => {};

test("resume fetches only missing or invalid meals and never reopens a completed day", async t => {
  const dir = await mkdtemp(join(tmpdir(), "dine49-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls: string[] = [];
  let broken = true;
  const open = async () => ({
    day: async () => ({ date, locationId: halls.sovi, menu: response(periods[0]), periods }),
    readMeal: async (p: Period) => {
      calls.push(p.name);
      if (broken && p.name === "Lunch") throw Error("Fixture mismatch");
      return response(p);
    },
    skipDefault: () => { calls.push("skip"); },
  });
  const collect = () => collectDay(dir, "sovi", date, open, report);
  await assert.rejects(collect(), /2\/3 valid/);
  assert.deepEqual(calls, ["Breakfast", "Lunch", "Dinner"]);
  assert.equal((await readdir(dir)).filter(f => f.endsWith(".json")).length, 2);
  broken = false;
  calls.length = 0;
  assert.equal((await collect()).length, 3);
  assert.deepEqual(calls, ["skip", "Lunch"]);
  assert.equal((await collectDay(dir, "sovi", date, async () => assert.fail("browser opened"), report)).length, 3);
  await writeFile(join(dir, date + "-sovi-breakfast.json"), "truncated");
  calls.length = 0;
  await collect();
  assert.deepEqual(calls, ["Breakfast"]);
});

test("a failed breakfast cross-check does not discard valid later meals", async t => {
  const dir = await mkdtemp(join(tmpdir(), "dine49-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const menu = response(periods[0]);
  menu.period.categories[0].items[0].name = "Mustard";
  const open = async () => ({
    day: async () => ({ date, locationId: halls.sovi, menu, periods }),
    readMeal: async (p: Period) => response(p),
    skipDefault: () => {},
  });
  await assert.rejects(collectDay(dir, "sovi", date, open, report), /2\/3 valid/);
  assert.deepEqual((await readdir(dir)).filter(f => f.endsWith(".json")).sort(),
    [date + "-sovi-dinner.json", date + "-sovi-lunch.json"]);
});
