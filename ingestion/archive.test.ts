import assert from "node:assert/strict";
import { test } from "node:test";
import { importArchive } from "./archive.ts";
import { halls } from "./menu.ts";

function capture(name: string, endpoint = "menu", date = "2026-12-01") {
  const period = { id: "b", name: "Breakfast" };
  const item = { name, id: "entry", sortOrder: 1, mrnFull: "2032.23" };
  const menu = { date, locationId: halls.sovi, period: { ...period, categories: [{ name: "Homestyle", items: [item] }] } };
  const data = endpoint === "menu" ? menu : { date, locationId: halls.sovi, periods: [period], menu };
  const url = `https://apiv4.dineoncampus.com/locations/${halls.sovi}/${endpoint}?date=${date}&period=b`;
  return { request: { method: "GET", url }, response: { status: 200, content: { text: JSON.stringify(data), encoding: "" } } };
}

test("deduplicates embedded and standalone menus and decodes base64", () => {
  const second = capture("Toast", "menu", "2026-12-02");
  second.response.content.encoding = "base64";
  second.response.content.text = Buffer.from(second.response.content.text).toString("base64");
  const entries = [capture("Eggs", "periods"), capture("Eggs"), second];
  const result = importArchive({ log: { entries } });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.menus.map(m => m.date), ["2026-12-01", "2026-12-02"]);
});

test("ignores unrelated requests and rejects conflicting menus, missing bodies and wrong dates", () => {
  const unrelated = capture("Other");
  unrelated.request.url = "https://example.org/";
  const missing = capture("Eggs");
  missing.response.content.text = "";
  const wrong = capture("Eggs");
  wrong.request.url = wrong.request.url.replace("12-01", "12-02");
  const entries = [unrelated, missing, wrong, capture("Eggs"), capture("Toast"), capture("Eggs")];
  const result = importArchive({ log: { entries } });
  assert.equal(result.menus.length, 0);
  assert.equal(result.errors.length, 3);
});
