import { PGlite } from "@electric-sql/pglite";
import { readFile, readdir } from "node:fs/promises";

export async function prepare(db: PGlite, seed = true) {
  await db.transaction(async tx => {
    await tx.exec(`
      do $$ begin
        if not exists (select from pg_roles where rolname = 'anon') then create role anon; end if;
        if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
      end $$;
      create table if not exists local_migrations (filename text primary key);
    `);
    for (const file of (await readdir("supabase/migrations")).filter(f => f.endsWith(".sql")).sort()) {
      const applied = await tx.query("select 1 from local_migrations where filename = $1", [file]);
      if (!applied.rows.length) {
        await tx.exec(await readFile("supabase/migrations/" + file, "utf8"));
        await tx.query("insert into local_migrations values ($1)", [file]);
      }
    }
    if (seed) await tx.exec(await readFile("supabase/seed.sql", "utf8"));
  });
}

export const totals = `select
  (select count(*)::int from locations) as halls,
  (select count(*)::int from menus) as menus,
  (select count(*)::int from foods) as foods,
  (select count(*)::int from menu_items) as appearances`;
