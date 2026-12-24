import { z } from "zod";
import { fromCapture, mealKey } from "../ingestion/menu.ts";

export function mealPayload(raw: unknown, recipes: Map<string, string>) {
  const { date, hall, period } = fromCapture(raw);
  const meal = mealKey(period);
  const { collectedAt } = z.object({ collectedAt: z.iso.datetime() }).parse(raw);
  const ids = new Set<string>();
  const items = period.categories.flatMap((station, s) => station.items.map((item, i) => {
    const { id, name, mrnFull, desc, portion, ingredients, calories, nutrients, filters,
      customAllergens, hasAllergenReport } = item;
    if (!/^\d+\.\d+$/.test(mrnFull)) throw new Error("Invalid recipe code for " + name);
    if (ids.has(id)) throw new Error("Duplicate item ID in " + meal);
    ids.add(id);
    if (!Array.isArray(nutrients) || !Array.isArray(filters)) throw new Error("Missing food metadata for " + name);
    if (recipes.has(mrnFull) && recipes.get(mrnFull) !== name) throw new Error("Conflicting names for " + mrnFull);
    recipes.set(mrnFull, name);
    return { station: station.name, stationPosition: s + 1, itemPosition: i + 1,
      id, name, mrnFull, desc, portion, ingredients, calories, nutrients, filters, customAllergens, hasAllergenReport };
  }));
  return { date, hall, meal, periodId: period.id, collectedAt, items };
}

export function batchPayload(raw: unknown) {
  if (!Array.isArray(raw) || !raw.length) throw new Error("Expected at least one complete menu");
  const recipes = new Map<string, string>();
  const keys = new Set<string>();
  const meals = raw.map(capture => {
    const menu = mealPayload(capture, recipes);
    const key = [menu.date, menu.hall, menu.meal].join("/");
    if (keys.has(key)) throw new Error("Duplicate meal " + key);
    keys.add(key);
    return menu;
  });
  return { meals, recipes: recipes.size, entries: meals.reduce((n, m) => n + m.items.length, 0) };
}

// One SQL statement so a failed validation or import rolls back the entire batch.
export function batchSql(batch: ReturnType<typeof batchPayload>) {
  // Store repeated records once to fit the hosted SQL API's request size limit.
  // An ordered list of indexes preserves duplicates and each serving's own nutrition.
  const indexes = new Map<string, number>();
  function intern(record: unknown) {
    const key = JSON.stringify(record);
    if (!indexes.has(key)) indexes.set(key, indexes.size);
    return indexes.get(key)!;
  }
  const meals = batch.meals.map(menu => ({
    ...menu,
    items: menu.items.map(({ nutrients, filters, id, station, stationPosition, itemPosition, ...rest }) => [
      id, station, stationPosition, itemPosition,
      intern({ ...rest, nutrients: nutrients.map(intern), filters: filters.map(intern) }),
    ]),
  }));
  const json = JSON.stringify({ meals, records: Array.from(indexes.keys(), key => JSON.parse(key)) });
  if (json.includes("$menus$") || json.includes("$sync$")) throw new Error("Unexpected SQL delimiter");
  return `do $sync$
  declare
    payload jsonb := $menus$${json}$menus$::jsonb;
    records jsonb := payload->'records';
    m jsonb;
    entries jsonb;
  begin
    for m in select value from jsonb_array_elements(payload->'meals') loop
      select jsonb_agg(recipe || jsonb_build_object(
        'id', row_data->0, 'station', row_data->1, 'stationPosition', row_data->2, 'itemPosition', row_data->3,
        'nutrients', (select coalesce(jsonb_agg(records->(idx::int) order by pos), '[]'::jsonb)
          from jsonb_array_elements_text(recipe->'nutrients') with ordinality n(idx,pos)),
        'filters', (select coalesce(jsonb_agg(records->(idx::int) order by pos), '[]'::jsonb)
          from jsonb_array_elements_text(recipe->'filters') with ordinality f(idx,pos))
      ) order by seq) into entries
      from jsonb_array_elements(m->'items') with ordinality i(row_data,seq)
      cross join lateral (select records->((row_data->>4)::int) as recipe) r;
      m := jsonb_set(m, '{items}', entries);
      perform dine49_private.import_meal(m);
      if (select count(*) from public.daily_menu
          where location=m->>'hall' and service_date=(m->>'date')::date and meal=m->>'meal'
            and observed_at=(m->>'collectedAt')::timestamptz) <> jsonb_array_length(m->'items') then
        raise exception 'Stale or incomplete menu: % % %', m->>'date', m->>'hall', m->>'meal';
      end if;
    end loop;
  end $sync$;`;
}
