import { z } from "zod";

export const halls = {
  "social-704": "58711fef3191a200e44e67a1",
  sovi: "587124593191a200db4e68af",
};
export type Hall = keyof typeof halls;

const text = z.string().trim().min(1);
const periodSchema = z.object({ id: text, name: text, slug: text.nullish() });
export type Period = z.infer<typeof periodSchema>;

export function schedule(raw: unknown, hall: Hall, date?: string) {
  return z.object({
    locationId: z.literal(halls[hall]),
    date: date ? z.literal(date) : z.iso.date(),
    periods: z.array(periodSchema),
    menu: z.unknown().optional(),
  }).parse(raw);
}

export function slug(value: string) {
  return value.trim().toLowerCase().replace(/[\s_]+/g, "-");
}

export function mealKey(period: Period) {
  return z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).parse(slug(period.slug || period.name));
}

export function selectMeals(periods: Period[], filter: string) {
  return periods.filter(p => filter === "all" || filter === mealKey(p) || filter === slug(p.name));
}

const station = z.looseObject({
  name: text,
  items: z.array(z.looseObject({
    id: text,
    name: text,
    // Keep the exact string: 62119.1 and 62119.10 are different recipes.
    mrnFull: text,
    sortOrder: z.number().int().nonnegative(),
  })),
});

export function validateMenu(raw: unknown, hall: Hall, date: string, period: Period, embedded = false) {
  const location = z.literal(halls[hall]);
  const menu = z.object({
    locationId: embedded ? location.optional() : location,
    date: z.literal(date),
    period: z.object({
      id: z.literal(period.id),
      name: z.literal(period.name),
      categories: z.array(station).min(1),
    }),
  }).parse(raw);
  const items = menu.period.categories.flatMap(c => c.items);
  if (!items.length) throw new Error("Menu has no items");
  // Real captures have gaps and ties. Scrambled responses mixed entries from
  // unrelated stations, with decreasing sortOrder even when recipe IDs existed.
  for (const station of menu.period.categories) {
    if (station.items.some((item, i, arr) => i > 0 && item.sortOrder < arr[i - 1].sortOrder)) {
      const order = station.items.map(i => i.sortOrder).join(", ");
      throw new Error(`Rejected inconsistent item order at ${station.name} [${order}]. Check station contents before importing.`);
    }
  }
  return {
    hall, locationId: halls[hall], date, period: menu.period,
    itemCount: items.length,
    recipeCount: new Set(items.map(i => i.mrnFull)).size,
  };
}

export function fromCapture(raw: unknown) {
  const header = z.object({ locationId: text, date: z.iso.date() }).parse(raw);
  const hall = (Object.keys(halls) as Hall[]).find(h => halls[h] === header.locationId);
  if (!hall) throw new Error("Unknown dining hall");
  const { date } = header;
  if (raw && typeof raw === "object" && "periods" in raw) {
    const day = schedule(raw, hall, date);
    const { period } = z.object({ period: periodSchema }).parse(day.menu);
    const published = day.periods.find(p => p.id === period.id);
    if (!published) throw new Error("Embedded meal missing from period list");
    return validateMenu(day.menu, hall, date, published, true);
  }
  const { period } = z.object({ period: periodSchema }).parse(raw);
  return validateMenu(raw, hall, date, period);
}

// Compare station membership and recipe identity, ignoring regenerated provider
// IDs and the order of ties. Keep duplicates so a missing serving is detectable.
export function assertAgreement(left: unknown, right: unknown, sources: string) {
  const shape = z.object({ period: z.object({
    id: text, name: text,
    categories: z.array(z.object({
      name: text,
      items: z.array(z.object({ name: text, mrnFull: z.string().nullish() })),
    })),
  }) });
  function keys(raw: unknown) {
    const { period } = shape.parse(raw);
    return period.categories.flatMap(c => c.items.map(i =>
      JSON.stringify([period.name, c.name, i.mrnFull, i.name])
    )).sort();
  }
  const a = keys(left);
  const b = keys(right);
  if (a.length !== b.length || a.some((key, i) => key !== b[i])) {
    throw new Error(`${sources} disagree on food names, recipe IDs or station assignments. Skipping this hall and date.`);
  }
}
