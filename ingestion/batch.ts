import { chromium, type Page } from "playwright";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { browserSource } from "./browser.ts";
import { assertAgreement, fromCapture, halls, mealKey, validateMenu, type Hall } from "./menu.ts";
import { checkReference, defaultPeriod } from "./source.ts";
import { mealPayload } from "../database/payload.ts";

export function datesBetween(from: string, to: string) {
  const start = Date.parse(z.iso.date().parse(from));
  const end = Date.parse(z.iso.date().parse(to));
  if (start > end) throw new Error("End date precedes start date");
  const dates = [];
  for (let t = start; t <= end; t += 86400000) dates.push(new Date(t).toISOString().slice(0, 10));
  return dates;
}

async function optional(path: string) {
  try { return await readFile(path, "utf8"); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

async function store(path: string, data: unknown) {
  const tmp = path + "." + randomUUID() + ".tmp";
  await writeFile(tmp, JSON.stringify(data), { flag: "wx" });
  await rename(tmp, path);
}

function reason(error: unknown) {
  if (error instanceof z.ZodError) return error.issues.length + " invalid fields, first: " + error.issues[0].path.join(".");
  return (error instanceof Error ? error.message : String(error)).split("\n")[0].slice(0, 220);
}

type Capture = ReturnType<typeof fromCapture> & { collectedAt: string };
type Report = (entry: Record<string, unknown>) => Promise<void>;
type Source = ReturnType<typeof browserSource>;

export async function collectDay(directory: string, hall: Hall, date: string,
  open: () => Promise<Source>, report: Report, visitor?: string) {
  const prefix = directory + "/" + date + "-" + hall;
  const plan = prefix + ".plan";
  const previous = await optional(plan);
  const saved = new Map<string, Capture>();
  const keys = previous ? z.array(z.string().regex(/^[a-z0-9-]+$/)).nonempty().parse(JSON.parse(previous)) : [];
  for (const key of keys) {
    const content = await optional(prefix + "-" + key + ".json");
    if (!content) continue;
    try {
      const parsed = JSON.parse(content);
      const capture = { ...fromCapture(parsed), collectedAt: parsed.collectedAt };
      if (capture.hall !== hall || capture.date !== date || mealKey(capture.period) !== key) throw Error("Wrong checkpoint");
      mealPayload(capture, new Map());
      await checkReference("data/menus", capture);
      saved.set(key, capture);
    } catch (error) {
      await report({ meal: key, status: "invalid checkpoint", reason: reason(error) });
    }
  }
  if (keys.length && keys.every(key => saved.has(key))) {
    for (const [meal, c] of saved) await report({ meal, status: "reused", count: c.itemCount });
    return [...saved.values()];
  }

  const source = await open();
  const day = await source.day();
  const first = defaultPeriod(day);
  const periods = [first, ...day.periods.filter(p => p.id !== first.id)];
  const names = periods.map(mealKey);
  if (new Set(names).size !== names.length || keys.some(key => !names.includes(key))) {
    throw Error("Conflicting meal schedule; start a separate run to review");
  }
  await store(plan, names);
  if (saved.has(mealKey(first))) source.skipDefault();
  for (const period of periods) {
    const meal = mealKey(period);
    const existing = saved.get(meal);
    if (existing) {
      await report({ meal, status: "reused", count: existing.itemCount });
      continue;
    }
    const info: Record<string, unknown> = { meal, period: period.id };
    try {
      const raw = await source.readMeal(period);
      info.display = true;
      const parsed = z.object({ period: z.object({ categories: z.array(z.object({
        items: z.array(z.object({ name: z.string(), mrnFull: z.string().nullish() })),
      })) }) }).parse(raw);
      const items = parsed.period.categories.flatMap(c => c.items);
      Object.assign(info, { count: items.length, missingRecipe: items.filter(i => !i.mrnFull).length, first: items[0]?.name });
      if (first === period) {
        info.embedded = false;
        assertAgreement(day.menu, raw, "Embedded and standalone " + period.name);
        info.embedded = true;
        validateMenu(day.menu, hall, date, period, true);
      }
      const menu = validateMenu(raw, hall, date, period);
      info.reference = await checkReference("data/menus", menu);
      const capture = { ...menu, collectedAt: new Date().toISOString() };
      mealPayload(capture, new Map());
      if (visitor && JSON.stringify(capture).includes(visitor)) throw Error("Unexpected visitor identifier in menu");
      await store(prefix + "-" + meal + ".json", capture);
      saved.set(meal, capture);
    } catch (err) {
      await report({ ...info, status: "rejected", reason: reason(err) });
      if (/HTTP (403|429)|browser has been closed/.test(reason(err))) throw err;
      continue;
    }
    await report({ ...info, status: "saved" });
  }
  if (saved.size !== periods.length) throw Error(`${saved.size}/${periods.length} valid meals`);
  return [...saved.values()];
}

function observe(page: Page, hall: Hall, date: string, report: Report) {
  const pending: Promise<void>[] = [];
  const trace: string[] = [];
  page.on("response", response => {
    const url = new URL(response.url());
    if (response.request().resourceType() === "document" && response.frame() === page.mainFrame()) {
      // Only emit known paths. Redirects can carry private query parameters.
      const path = "/unccharlotte/whats-on-the-menu/" + hall;
      const target = url.origin === "https://dineoncampus.com" ?
        (url.pathname === path || url.pathname === path + "/" ? url.host + url.pathname : "other dining page") :
        "external page";
      trace.push("document " + target + " " + response.status());
      pending.push(response.text().then(html => report({ document: response.status(),
        tables: (html.match(/<table\b/gi) ?? []).length, recipeField: html.includes("mrnFull"),
        containsBreakfast: html.includes("Scrambled Eggs"), bytes: Buffer.byteLength(html) }),
        () => report({ document: response.status(), unreadable: true })));
    }
    if (url.origin === "https://apiv4.dineoncampus.com" &&
        url.pathname.startsWith("/locations/" + halls[hall] + "/")) {
      const endpoint = url.pathname.split("/").filter(Boolean).at(-1);
      if (endpoint === "periods" || endpoint === "menu") {
        trace.push((url.searchParams.get("date") === date ? "target " : "initial ") + endpoint + " " + response.status());
      }
    }
    if (url.origin === "https://apiv4.dineoncampus.com" && url.searchParams.get("date") === date &&
        url.pathname.startsWith("/locations/" + halls[hall] + "/")) {
      pending.push(report({ endpoint: url.pathname.split("/").filter(Boolean).at(-1),
        period: url.searchParams.get("period"), http: response.status() }));
    }
  });
  return () => Promise.all([...pending, report({ trace })]);
}

export async function collectBatch(from: string, to: string, visitor?: string, run: string = randomUUID(), reverseDates = false) {
  const dates = datesBetween(from, to);
  if (reverseDates) dates.reverse();
  const captures: Capture[] = [];
  if (visitor) z.uuid().parse(visitor);
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(run)) throw Error("Invalid checkpoint name");
  const directory = "data/menus/runs/" + run;
  await mkdir(directory, { recursive: true });
  const range = JSON.stringify({ from, to });
  const previous = await optional(directory + "/range.plan");
  if (previous && previous !== range) throw Error("Run belongs to another date range");
  if (!previous) await store(directory + "/range.plan", { from, to });
  console.log("Validated menu checkpoints:", directory);
  const attempt = randomUUID();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let failed = 0;
  try {
    for (const date of dates) for (const hall of ["social-704", "sovi"] as const) {
      let page: Page | undefined;
      let drain: (() => Promise<void[]>) | undefined;
      const report: Report = async entry => {
        const line = JSON.stringify({ at: new Date().toISOString(), attempt, date, hall, ...entry });
        await appendFile(directory + "/events.ndjson", (visitor ? line.replaceAll(visitor, "[redacted]") : line) + "\n");
        const detail = String(entry.reason ?? "");
        if (entry.status) console.log(date, hall, entry.meal ?? "", entry.status, entry.count ?? "",
          visitor ? detail.replaceAll(visitor, "[redacted]") : detail);
      };
      const open = async () => {
        browser ??= await chromium.launch({ channel: "chrome", headless: false, chromiumSandbox: true });
        page = await browser.newPage({ viewport: null });
        drain = observe(page, hall, date, report);
        if (visitor) {
          const base = "https://apiv4.dineoncampus.com/locations/" + halls[hall];
          await page.route(url => url.searchParams.get("date") === date &&
            [base + "/periods/", base + "/menu"].includes(url.origin + url.pathname), route => {
            const req = route.request();
            return req.method() === "GET" ? route.continue({
              headers: { ...req.headers(), "x-visitor-id": visitor },
            }) : route.continue();
          });
        }
        return browserSource(page, hall, date);
      };
      try {
        captures.push(...await collectDay(directory, hall, date, open, report, visitor));
      } catch (err) {
        failed++;
        await report({ status: "incomplete", reason: reason(err) });
        if (/HTTP (403|429)|browser has been closed/.test(reason(err))) throw err;
      } finally {
        await drain?.();
        await page?.close();
      }
    }
  } finally {
    await browser?.close();
  }
  if (failed) throw Error(`${failed} incomplete hall-days. Resume with --run ${run}. No database changes.`);
  return captures;
}
