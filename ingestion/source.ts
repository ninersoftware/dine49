import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { assertAgreement, fromCapture, halls, mealKey, schedule, validateMenu, type Hall, type Period } from "./menu.ts";

type Day = ReturnType<typeof schedule>;
export type ReadMeal = (period: Period) => Promise<unknown>;

export function jsonSource(hall: Hall, date: string, request = fetch) {
  const base = "https://apiv4.dineoncampus.com/locations/" + halls[hall];
  async function get(path: string, params: Record<string, string>) {
    const url = new URL(base + path);
    url.search = new URLSearchParams({ date, ...params }).toString();
    const response = await request(url, { signal: AbortSignal.timeout(15000), redirect: "error" });
    if (!response.ok) throw new Error("Direct JSON request returned HTTP " + response.status + ". Stopping.");
    return response.json();
  }
  return {
    day: async () => schedule(await get("/periods/", {}), hall, date),
    readMeal: (period: Period) => get("/menu", { period: period.id, locale: "en" }),
  };
}

export async function checkReference(root: string, menu: ReturnType<typeof validateMenu>) {
  const file = join(root, "imported", menu.date, menu.hall, mealKey(menu.period) + ".json");
  const saved = await readFile(file, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (saved === null) return false;
  const reference = fromCapture(JSON.parse(saved));
  if (reference.hall !== menu.hall || reference.date !== menu.date) throw new Error("Incorrect reference menu");
  assertAgreement(menu, reference, "Live and imported menus");
  return true;
}

export function defaultPeriod(day: Day) {
  const embedded = z.object({ period: z.object({ id: z.string() }) }).safeParse(day.menu);
  if (!embedded.success) throw new Error("No embedded menu available for cross-checking.");
  const period = day.periods.find(p => p.id === embedded.data.period.id);
  if (!period) throw new Error("The embedded meal is missing from the schedule.");
  return period;
}

export async function checkDefault(day: Day, hall: Hall, readMeal: ReadMeal) {
  if (!day.periods.length) return;
  const period = defaultPeriod(day);
  const standalone = await readMeal(period);
  assertAgreement(day.menu, standalone, "Embedded and standalone " + period.name);
  validateMenu(day.menu, hall, day.date, period, true);
  return validateMenu(standalone, hall, day.date, period);
}
