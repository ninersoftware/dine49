import { PGlite } from "@electric-sql/pglite";
import { mkdir } from "node:fs/promises";
import { prepare, totals } from "./db.ts";

await mkdir("data", { recursive: true });
const db = new PGlite("data/postgres");
try {
  await prepare(db);
  await db.exec("set role anon");
  console.table((await db.query(totals)).rows);
  console.table((await db.query(`
    select service_date::text, location, meal, count(*)::int as items,
           count(distinct food_id)::int as recipes
    from daily_menu group by 1,2,3 order by 1,2,3`)).rows);
} finally {
  await db.close();
}
