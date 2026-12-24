import type { Page, Response } from "playwright";
import { halls, schedule, type Hall, type Period } from "./menu.ts";

function matches(response: Response, hall: Hall, endpoint: string, params: Record<string, string>) {
  const url = new URL(response.url());
  return url.origin === "https://apiv4.dineoncampus.com"
    && url.pathname.replace(/\/$/, "") === "/locations/" + halls[hall] + "/" + endpoint
    && Object.entries(params).every(([key, value]) => url.searchParams.get(key) === value);
}

async function read(response: Response) {
  if (!response.ok()) throw new Error("Menu service returned HTTP " + response.status());
  return response.json();
}

async function findDay(page: Page, date: string) {
  await page.locator("button").filter({ hasText: /^Date/ }).first().click();
  const first = page.locator('[role=gridcell][id^="dp-"][id$="-01"]:visible').filter({ hasText: /^1$/ }).first();
  const id = await first.getAttribute("id");
  if (!id) throw new Error("Cannot read calendar month");
  const monthIndex = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7));
  const start = id.slice(3);
  const cursor = new Date(start);
  const distance = monthIndex(date) - monthIndex(start);
  const arrow = page.getByRole("button", { name: distance < 0 ? "Previous month" : "Next month" });
  for (let i = 0; i < Math.abs(distance); i++) {
    if (await arrow.isDisabled()) throw new Error("Date outside available calendar");
    await arrow.click();
    // Adjacent-month cells can remain in the grid with empty text.
    cursor.setUTCMonth(cursor.getUTCMonth() + Math.sign(distance));
    const iso = cursor.toISOString().slice(0, 10);
    await page.locator("#dp-" + iso).filter({ hasText: /^1$/ }).waitFor();
  }
  return page.locator("#dp-" + date).filter({ hasText: /\d/ });
}

export async function openSchedule(page: Page, hall: Hall, date: string) {
  page.setDefaultTimeout(15000);
  const [initial] = await Promise.all([
    page.waitForResponse(r => matches(r, hall, "periods", {}), { timeout: 30000 }),
    page.goto("https://dineoncampus.com/unccharlotte/whats-on-the-menu/" + hall + "/", {
      waitUntil: "load", timeout: 30000,
    }).then(r => {
      if (!r?.ok()) throw new Error("Dining page returned HTTP " + r?.status());
    }),
  ]);
  const current = schedule(await read(initial), hall);
  // Let the page commit the initial location and menu before changing the date.
  await page.locator("button").filter({ hasText: hall === "sovi" ? /Location\s*SoVi/i : /Location\s*Social 704/i }).first().waitFor();
  await page.getByText(/^Loading menus/i).first().waitFor({ state: "hidden" });
  if (current.date === date) return current;
  const target = await findDay(page, date);
  const [response] = await Promise.all([
    page.waitForResponse(r => matches(r, hall, "periods", { date })),
    target.click(),
  ]);
  return schedule(await read(response), hall, date);
}

export function browserSource(page: Page, hall: Hall, date: string) {
  // The website requests the default meal before the date click may finish.
  const responses = new Map<string, Response>();
  page.on("response", r => {
    if (matches(r, hall, "menu", { date })) {
      const id = new URL(r.url()).searchParams.get("period");
      if (id) responses.set(id, r);
    }
  });
  let first = true;
  return {
    day: () => openSchedule(page, hall, date),
    async readMeal(meal: Period) {
      if (first) {
        first = false;
        const response = responses.get(meal.id) ?? await page.waitForResponse(
          r => matches(r, hall, "menu", { date, period: meal.id })
        );
        return read(response);
      }
      return selectMeal(page, hall, date, meal);
    },
  };
}

async function selectMeal(page: Page, hall: Hall, date: string, meal: Period) {
  const [response] = await Promise.all([
    page.waitForResponse(r => matches(r, hall, "menu", { date, period: meal.id })),
    (async () => {
      await page.locator("button").filter({ hasText: /^Menu/ }).first().click();
      await page.getByText(meal.name, { exact: true }).filter({ visible: true }).first().click();
    })(),
  ]);
  return read(response);
}
