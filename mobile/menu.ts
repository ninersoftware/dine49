export const halls = { sovi: 'SoVi', 'social-704': 'Social 704' };
export type Hall = keyof typeof halls;
export type Menu = { id: string; location: Hall; service_date: string; meal: string };
export type Food = {
  item_id: string; food_id: string; station: string; name: string;
  calories: number | null; portion: string | null; description: string | null;
  ingredients: string | null;
  nutrients: { name: string; value: string; uom: string | null }[];
};

async function read<T>(query: string, signal?: AbortSignal): Promise<T[]> {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const apikey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !apikey?.startsWith('sb_publishable_')) throw Error('Missing Supabase configuration');
  const response = await fetch(url + '/rest/v1/' + query, { headers: { apikey }, signal });
  if (!response.ok) throw Error('Menu request failed (' + response.status + ')');
  return response.json();
}

export function menus(signal?: AbortSignal) {
  return read<Menu>('menus?select=id,location,service_date,meal&location=in.(sovi,social-704)&order=service_date.desc,meal&limit=100', signal);
}

export function items(id: string, signal?: AbortSignal) {
  return read<Food>('daily_menu?select=item_id,food_id,station,name,calories,portion,description,ingredients,nutrients&menu_id=eq.' +
    encodeURIComponent(id) + '&order=station_position,item_position', signal);
}

export function stations(foods: Food[], query: string, favorites?: string[]) {
  const groups = new Map<string, Food[]>();
  const term = query.trim().toLowerCase();
  for (const food of foods) {
    if (favorites && !favorites.includes(food.food_id)) continue;
    if (!(food.name + ' ' + food.station).toLowerCase().includes(term)) continue;
    if (!groups.has(food.station)) groups.set(food.station, []);
    groups.get(food.station)!.push(food);
  }
  return Array.from(groups, ([title, data]) => ({ title, data }));
}
