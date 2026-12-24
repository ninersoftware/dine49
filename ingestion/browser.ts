import type { Page, Response } from "playwright";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { halls, schedule, type Hall, type Period } from "./menu.ts";

const displaySchema = z.object({
  period: z.object({ categories: z.array(z.object({
    name: z.string(),
    items: z.array(z.object({ name: z.string(), calories: z.number().nullish() })),
  })) }),
});

type Row = [station: string, dish: string, calories: string];
const clean = (value: string) => value.trim().replace(/\s+/g, " ");

export function displayMismatch(raw: unknown, visible: Row[]) {
  const expected = displaySchema.parse(raw).period.categories.flatMap(c =>
    c.items.map((i): Row => [c.name, i.name, String(i.calories ?? "")]));
  if (!expected.length || expected.length !== visible.length) {
    return `page has ${visible.length} rows, JSON has ${expected.length}`;
  }
  const index = expected.findIndex((row, i) =>
    row.some((value, j) => clean(value) !== clean(visible[i][j])));
  if (index >= 0) return `row ${index + 1}: page [${visible[index]}], JSON [${expected[index]}]`;
}

async function checkDisplay(page: Page, raw: unknown, meal: Period) {
  // The response can arrive while the previous meal is still on screen.
  const deadline = Date.now() + 6000;
  let mismatch;
  do {
    const rows = await page.locator("table:visible").evaluateAll((tables): Row[] =>
      tables.flatMap(element => {
        const table = element as HTMLTableElement;
        let title = table.caption?.innerText || table.getAttribute("aria-label");
        let parent = table.parentElement;
        for (let depth = 0; !title && parent && depth < 5; depth++, parent = parent.parentElement) {
          const headings = Array.from(parent.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6,[role=heading]"));
          title = headings.filter(h => h.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING)
            .at(-1)?.innerText ?? null;
        }
        return Array.from(table.rows).filter(r => r.querySelector("td") && r.getClientRects().length)
          .map((r): Row => [title ?? "", r.cells[0].innerText.split("\n")[0], r.cells[2]?.innerText ?? ""]);
      }));
    mismatch = displayMismatch(raw, rows);
    if (!mismatch) return;
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error(`${meal.name} display mismatch: ${mismatch}`);
}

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
    skipDefault() { first = false; },
    async day() {
      try {
        return await openSchedule(page, hall, date);
      } catch (error) {
        if (!(error instanceof Error && /page\.goto: net::ERR_(NAME_NOT_RESOLVED|CONNECTION_RESET|TIMED_OUT)\b/.test(error.message))) throw error;
        console.warn(hall, "temporary network error; retrying navigation once");
        await delay(1500);
        responses.clear();
        return openSchedule(page, hall, date);
      }
    },
    async readMeal(meal: Period) {
      let raw: unknown;
      if (first) {
        first = false;
        const response = responses.get(meal.id) ?? await page.waitForResponse(
          r => matches(r, hall, "menu", { date, period: meal.id })
        );
        raw = await read(response);
      } else {
        raw = await selectMeal(page, hall, date, meal);
      }
      await checkDisplay(page, raw, meal);
      return raw;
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
