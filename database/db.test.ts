import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { prepare, totals } from "./db.ts";

test("reviewed menus survive reimport and have read-only mobile access", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await prepare(db);
  const rows = async (sql: string) => (await db.query(sql)).rows;
  const identity = "select id, mrn_full from foods order by mrn_full";
  const before = await rows(identity);
  await prepare(db);
  assert.deepEqual(await rows(identity), before);
  assert.deepEqual(await rows(totals), [{ halls: 2, menus: 4, foods: 179, appearances: 284 }]);
  assert.deepEqual(await rows(`
    select revision from foods where mrn_full in ('62119.1', '62119.10') order by revision
  `), [{ revision: "1" }, { revision: "10" }]);
  assert.deepEqual(await rows(`
    select count(distinct food_id)::int as recipes, count(distinct calories)::int as calories
    from daily_menu where location='social-704' and service_date='2026-12-01' and mrn_full='98443.0'
  `), [{ recipes: 1, calories: 2 }]);
  assert.deepEqual(await rows(`
    select count(*)::int as items from daily_menu
    where jsonb_array_length(nutrients) > 0 and ingredients is not null
  `), [{ items: 284 }]);
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    assert.deepEqual(await rows(`
      select first_listed_on::text, last_listed_on::text, menu_count::int
      from food_history where mrn_full='2032.23'
    `), [{ first_listed_on: "2026-12-01", last_listed_on: "2026-12-03", menu_count: 3 }]);
    assert.deepEqual(await rows("select count(*)::int as n from daily_menu"), [{ n: 284 }]);
    await assert.rejects(db.exec("update foods set name='test'"), /permission denied/);
    await assert.rejects(db.exec("select dine49_private.import_meal('{}')"), /permission denied/);
    await db.exec("reset role");
  }
});
