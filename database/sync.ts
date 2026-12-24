import { PGlite } from "@electric-sql/pglite";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { collectBatch } from "../ingestion/batch.ts";
import { importArchive } from "../ingestion/archive.ts";
import { checkReference } from "../ingestion/source.ts";
import { fromCapture, halls } from "../ingestion/menu.ts";
import { prepare, totals } from "./db.ts";
import { batchPayload, batchSql } from "./payload.ts";

const usage = `npm run sync -- (--from YYYY-MM-DD [--to YYYY-MM-DD] | --input <batch.json|run-folder|menus.har>)
  [--run <checkpoint name>] [--expect <menu count>] [--apply <linked project ref>]
Defaults to an in-memory database preview. Live collection saves a reusable JSON batch
under data/menus. DINE49_VISITOR_ID is optional for the headed browser only.`;

async function loadBatch(path: string): Promise<unknown[]> {
  const info = await stat(path);
  if (info.isDirectory()) {
    const files = (await readdir(path)).filter(f => f.endsWith(".json")).sort();
    return Promise.all(files.map(async file => JSON.parse(await readFile(join(path, file), "utf8"))));
  }
  const data = JSON.parse(await readFile(path, "utf8"));
  if (data?.log?.entries) {
    const { menus, errors } = importArchive(data);
    if (errors.length) throw new Error(errors.join("\n"));
    // Use the archive export time rather than today's import time for replayed data.
    return menus.map(menu => ({ ...menu, collectedAt: info.mtime.toISOString() }));
  }
  return Array.isArray(data) ? data : [data];
}

async function sync() {
  const { values: opts } = parseArgs({ options: {
    from: { type: "string" }, to: { type: "string" }, input: { type: "string" },
    run: { type: "string" },
    expect: { type: "string" }, apply: { type: "string" }, help: { type: "boolean" },
  } });
  if (opts.help) return console.log(usage);
  if (!!opts.from === !!opts.input || (opts.input && (opts.to || opts.run))) throw new Error(usage);
  const visitor = process.env.DINE49_VISITOR_ID;
  delete process.env.DINE49_VISITOR_ID;
  const raw = opts.input ? await loadBatch(opts.input) :
    await collectBatch(opts.from!, opts.to ?? opts.from!, visitor, opts.run);
  const batch = batchPayload(raw);
  if (opts.expect !== undefined && batch.meals.length !== Number(opts.expect)) {
    throw new Error(`Expected ${opts.expect} menus, got ${batch.meals.length}`);
  }
  if (opts.input) {
    for (const capture of raw) await checkReference("data/menus", fromCapture(capture));
  }
  const sql = batchSql(batch);
  const db = new PGlite();
  try {
    await prepare(db, false);
    for (const [slug, id] of Object.entries(halls)) {
      await db.query("insert into locations (slug, name, provider_id) values ($1,$1,$2)", [slug, id]);
    }
    await db.exec(sql);
    const counts = (await db.query<{ menus: number; appearances: number; foods: number }>(totals)).rows[0];
    if (counts.menus !== batch.meals.length || counts.appearances !== batch.entries ||
        counts.foods !== batch.recipes) throw new Error("Preview totals disagree");
    console.log("Validated locally:", counts);
  } finally {
    await db.close();
  }
  await mkdir("data/menus", { recursive: true });
  const file = "data/menus/sync-" + randomUUID();
  if (!opts.input) {
    await writeFile(file + ".json", JSON.stringify(raw), { flag: "wx" });
    console.log("Saved", file + ".json");
  }
  if (!opts.apply) return console.log("Preview only. No remote writes.");
  const linked = (await readFile("supabase/.temp/project-ref", "utf8")).trim();
  if (opts.apply !== linked || !/^[a-z0-9]+$/.test(linked)) throw new Error("Linked project mismatch");
  const path = file + ".sql";
  await writeFile(path, sql, { flag: "wx" });
  try {
    execFileSync(process.execPath, ["node_modules/supabase/dist/supabase.js", "db", "query",
      "--remote=" + linked, "--file", path, "--yes"], { stdio: "inherit" });
    console.log("Applied", batch.meals.length, "menus to", linked);
  } finally {
    await unlink(path);
  }
}

sync().catch(error => {
  console.error(error.message.slice(0, 500));
  process.exitCode = 1;
});
