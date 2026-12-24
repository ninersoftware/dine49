import { parseArgs } from "node:util";
import { text } from "node:stream/consumers";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { importArchive } from "./archive.ts";
import { z } from "zod";
import { fromCapture, halls, mealKey, selectMeals, slug, validateMenu, type Hall } from "./menu.ts";
import { browserSource } from "./browser.ts";
import { checkDefault, checkReference, defaultPeriod, jsonSource } from "./source.ts";

const usage = `npm run collect -- [--date YYYY-MM-DD] [--hall sovi|social-704|all]
  [--meal breakfast|lunch|dinner|late-night|all] [--list] [--preview] [--offline] [--json] [--out directory]
--json uses direct HTTP requests without Chrome. Stops on HTTP errors.
Defaults: today in Charlotte, both halls, all available meals, data/menus.
--list shows published periods only. --preview prints foods without saving.
--offline reads imported meals for the selected date without opening Chrome.
Import: npm run collect -- --input response.json|menus.har|- [--preview] [--out directory]`;

function message(error: unknown) {
  if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    if (issue.path.at(-1) === "mrnFull") {
      const missing = error.issues.filter(i => i.path.at(-1) === "mrnFull").length;
      return `Rejected menu: ${missing} item(s) lack a valid recipe ID (mrnFull). No menu saved.`;
    }
    return "Rejected response at " + issue.path.join(".") + ": " + issue.message;
  }
  if (error instanceof Error && error.message.includes("Target page, context or browser has been closed")) {
    return "Chrome closed before the response arrived. Keep the window open or use --input with a sanitized HAR.";
  }
  return error instanceof Error ? error.message : String(error);
}

async function save(directory: string, key: string, menu: ReturnType<typeof validateMenu>) {
  await mkdir(directory, { recursive: true });
  const file = join(directory, key + ".json");
  const temp = file + "." + process.pid + ".tmp";
  try {
    await writeFile(temp, JSON.stringify({ collectedAt: new Date().toISOString(), ...menu }, null, 2) + "\n");
    await rename(temp, file);
    return file;
  } finally {
    await rm(temp, { force: true });
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    date: { type: "string" }, hall: { type: "string", default: "all" },
    meal: { type: "string", default: "all" }, out: { type: "string", default: "data/menus" },
    input: { type: "string" }, offline: { type: "boolean" }, list: { type: "boolean" },
    json: { type: "boolean" },
    preview: { type: "boolean" }, help: { type: "boolean", short: "h" },
  }});
  if (values.help) return console.log(usage);
  if (values.json && (values.offline || values.input !== undefined)) throw new Error(usage);
  async function output(menu: ReturnType<typeof fromCapture>) {
    console.log(menu.period.name, "-", menu.itemCount, "items,", menu.recipeCount, "recipes");
    if (values.preview || values.offline) {
      for (const c of menu.period.categories) console.log(" ", c.name, "-", c.items.map(i => i.name).join(", "));
    } else {
      const source = values.input ? "imported" : "live";
      console.log(" ", await save(join(values.out, source, menu.date, menu.hall), mealKey(menu.period), menu));
    }
  }
  if (values.input !== undefined) {
    if (values.offline || values.date || values.list || values.hall !== "all" || values.meal !== "all") throw new Error(usage);
    const raw = values.input === "-" ? await text(process.stdin) : await readFile(values.input, "utf8");
    let input;
    try { input = JSON.parse(raw.replace(/^\uFEFF/, "")); }
    catch { throw new Error("Expected a JSON response or a sanitized HAR file."); }
    const { menus, errors } = input?.log?.entries ? importArchive(input) : { menus: [fromCapture(input)], errors: [] };
    for (const error of errors) console.error(error);
    if (errors.length) process.exitCode = 1;
    if (!menus.length) throw new Error("No valid SoVi or Social 704 menu bodies found.");
    for (const menu of menus) {
      console.log(menu.hall, "/", menu.date, "(offline)");
      await output(menu);
    }
    return;
  }
  const date = values.date ?? new Intl.DateTimeFormat("sv-SE", { timeZone: "America/New_York" }).format();
  if (!z.iso.date().safeParse(date).success) throw new Error("Expected a valid date in YYYY-MM-DD format");
  const hall = slug(values.hall);
  const meal = slug(values.meal);
  if (hall !== "all" && !Object.hasOwn(halls, hall)) throw new Error(usage);
  if (!meal) throw new Error(usage);
  const selected = (Object.keys(halls) as Hall[]).filter(h => hall === "all" || h === hall);
  if (values.offline) {
    let found = 0;
    for (const h of selected) {
      const directory = join(values.out, "imported", date, h);
      const files = await readdir(directory).catch(error => {
        if (error.code === "ENOENT") return [] as string[];
        throw error;
      });
      const meals = files.filter(f => f.endsWith(".json")).map(f => f.slice(0, -5));
      console.log(h, date, "imported:", meals.join(", ") || "none");
      if (values.list) continue;
      for (const key of meals.filter(k => meal === "all" || meal === k)) {
        const menu = fromCapture(JSON.parse(await readFile(join(directory, key + ".json"), "utf8")));
        if (menu.hall !== h || menu.date !== date || mealKey(menu.period) !== key) throw new Error("Mismatched saved menu");
        await output(menu);
        found++;
      }
    }
    if (!found && !values.list) process.exitCode = 2;
    return;
  }
  const browser = values.json ? undefined :
    await (await import("playwright")).chromium.launch({ channel: "chrome", headless: false, chromiumSandbox: true });
  try {
    for (const h of selected) {
      console.log("\n" + h + " / " + date);
      const page = await browser?.newPage({ viewport: null });
      try {
        const source = page ? browserSource(page, h, date) : jsonSource(h, date);
        const day = await source.day();
        console.log("Periods:", day.periods.map(p => p.name).join(", ") || "none published");
        if (values.list) continue;
        const periods = selectMeals(day.periods, meal);
        if (!periods.length && meal !== "all") {
          console.warn("Unavailable:", meal);
          process.exitCode ??= 2;
        }
        if (!periods.length) continue;
        const first = defaultPeriod(day);
        const pending = [];
        for (const period of [first, ...periods.filter(p => p.id !== first.id)]) {
          try {
            const menu = period === first ? await checkDefault(day, h, source.readMeal)
              : validateMenu(await source.readMeal(period), h, day.date, period);
            if (!menu) throw new Error("Missing meal");
            const checked = await checkReference(values.out, menu);
            console.log("Verified", period.name, menu.itemCount, "items",
              page ? "against displayed menu" : "from JSON",
              checked ? "and local reference" : "(no local reference)");
            if (periods.includes(period)) pending.push(menu);
          } catch (error) {
            // Only preview can continue after a bad meal. Never save a partial hall on validation failure.
            if (!values.preview || !page || page.isClosed() || message(error).includes("HTTP ")) throw error;
            console.error(h, period.name, message(error));
            process.exitCode = 1;
          }
        }
        for (const menu of pending) await output(menu);
      } catch (error) {
        console.error(h, message(error));
        process.exitCode = 1;
        if (values.json && message(error).includes("HTTP ")) break;
      } finally {
        if (page && !page.isClosed()) await page.close();
      }
      if (browser && !browser.isConnected()) break;
    }
  } finally {
    await browser?.close();
  }
}

main().catch(error => {
  console.error(message(error));
  process.exitCode = 1;
});
