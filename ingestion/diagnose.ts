import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { collectBatch } from "./batch.ts";
import { fromCapture, mealKey } from "./menu.ts";

function summary(raw: unknown) {
  const menu = fromCapture(raw);
  const rows = menu.period.categories.flatMap(c => c.items.map(i =>
    [c.name, i.name, i.mrnFull, i.id, i.calories ?? null]));
  return {
    key: [menu.date, menu.hall, mealKey(menu.period)].join("-"),
    count: rows.length,
    digest: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
  };
}

async function audit() {
  const baseline: ReturnType<typeof summary>[] = JSON.parse(await readFile("ops/reference.json", "utf8"));
  const [mode, path] = process.argv.slice(2);
  if (mode === "--baseline") {
    const files = (await readdir(path)).filter(p => p.endsWith(".json")).sort();
    const records = await Promise.all(files.map(async file => summary(JSON.parse(await readFile(join(path, file), "utf8")))));
    console.log(JSON.stringify(records, null, 2));
    return;
  }
  if (mode && mode !== "--reverse" && mode !== "--dec1") throw Error("Unexpected argument");
  const single = mode === "--dec1";
  const reference = single ? baseline.filter(r => r.key.startsWith("2026-12-01-")) : baseline;
  const meals = single ? 7 : 21;
  const entries = single ? 667 : 1980;
  if (reference.length !== meals || new Set(reference.map(r => r.key)).size !== meals || reference.reduce((n,r) => n + r.count, 0) !== entries)
    throw Error("Invalid diagnostic reference");
  const run = randomUUID();
  const dir = "data/menus/runs/" + run;
  const visitor = process.env.DINE49_VISITOR_ID;
  delete process.env.DINE49_VISITOR_ID;
  console.log("Personal visitor ID supplied:", Boolean(visitor));
  let failed = false;
  try {
    await collectBatch("2026-12-01", single ? "2026-12-01" : "2026-12-03", visitor, run, mode === "--reverse");
  } catch {
    failed = true;
  }
  const events = (await readFile(join(dir, "events.ndjson"), "utf8")).trim().split("\n").map(s => JSON.parse(s));
  for (const hall of ["social-704", "sovi"]) {
    const attempts = events.filter(e => e.hall === hall && Array.isArray(e.trace));
    const prefix = process.env.GITHUB_ACTIONS === "true" ? "::notice title=Navigation::" : "";
    if (!attempts.length) console.log(prefix + hall + " not started");
    for (const attempt of attempts) {
      console.log(prefix + attempt.date + " " + hall + " " + (attempt.trace.join(" -> ") || "no response"));
    }
  }
  let exact = 0, total = 0;
  const outcomes: string[] = [];
  for (const ref of reference) {
    const entry = events.find(e => [e.date, e.hall, e.meal].join("-") === ref.key);
    let result = "not collected";
    if (entry?.status === "saved") {
      const actual = summary(JSON.parse(await readFile(join(dir, ref.key + ".json"), "utf8")));
      if (actual.key === ref.key && actual.digest === ref.digest) {
        exact++;
        total += actual.count;
        result = "matched";
      } else result = "different";
    } else if (entry) result = "rejected";
    console.log(ref.key, result, entry?.count ?? "-", "/", ref.count);
    outcomes.push(ref.key + " " + result);
  }
  console.log("Exact meals", exact, "/", meals, "Matching entries", total, "/", entries);
  if (process.env.GITHUB_ACTIONS === "true") {
    const status = events.filter(e => e.http || e.document).map(e => e.http ?? e.document);
    console.log("::notice title=Menu comparison::Visitor supplied=" + Boolean(visitor) + ". " + exact + "/" + meals + " matched. " + total +
      "/" + entries + " entries. HTTP " + [...new Set(status)].join(",") + ". " + outcomes.join(", "));
  }
  if (failed || exact !== meals || events.filter(e => e.status === "saved").length !== meals) process.exitCode = 1;
}
audit().catch(e => { console.error(e.message.slice(0,200)); process.exitCode = 1; });
