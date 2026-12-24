create schema if not exists dine49_private;
revoke all on schema dine49_private from public, anon, authenticated;

create table public.locations (
  slug text primary key,
  name text not null,
  provider_id text not null unique
);

create table public.foods (
  id uuid primary key default gen_random_uuid(),
  mrn_full text not null unique check (mrn_full ~ '^[0-9]+[.][0-9]+$'),
  mrn text generated always as (split_part(mrn_full, '.', 1)) stored,
  revision text generated always as (split_part(mrn_full, '.', 2)) stored,
  name text not null,
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null check (last_seen_at >= first_seen_at)
);
create index foods_name on public.foods (lower(name));

create table public.menus (
  id uuid primary key default gen_random_uuid(),
  location text not null references public.locations(slug),
  service_date date not null,
  meal text not null,
  period_id text not null,
  observed_at timestamptz not null,
  unique (location, service_date, meal)
);
create index menus_date on public.menus (service_date, location);

-- Preserve station order and serving details as they appeared on that menu.
create table public.menu_items (
  menu_id uuid not null references public.menus(id) on delete cascade,
  item_id text not null,
  food_id uuid not null references public.foods(id),
  station text not null,
  station_position int not null check (station_position > 0),
  item_position int not null check (item_position > 0),
  name text not null,
  description text,
  portion text,
  calories numeric check (calories >= 0),
  ingredients text,
  nutrients jsonb not null check (jsonb_typeof(nutrients) = 'array'),
  filters jsonb not null check (jsonb_typeof(filters) = 'array'),
  custom_allergens jsonb,
  has_allergen_report boolean,
  primary key (menu_id, item_id),
  unique (menu_id, station_position, item_position)
);
create index items_food on public.menu_items (food_id, menu_id);

create view public.daily_menu with (security_invoker = true) as
select m.location, m.service_date, m.meal, m.observed_at, i.*, f.mrn_full
from public.menus m
join public.menu_items i on i.menu_id = m.id
join public.foods f on f.id = i.food_id;

create view public.food_history with (security_invoker = true) as
select f.id, f.name, f.mrn_full, f.first_seen_at, f.last_seen_at,
       min(m.service_date) as first_listed_on,
       max(m.service_date) filter (
         where m.service_date <= (now() at time zone 'America/New_York')::date
       ) as last_listed_on,
       count(distinct m.id) as menu_count, count(i.item_id) as appearances
from public.foods f
left join public.menu_items i on i.food_id = f.id
left join public.menus m on m.id = i.menu_id
group by f.id;

-- Clients can browse without signing in. All menu writes run as the importer.
alter table public.locations enable row level security;
alter table public.foods enable row level security;
alter table public.menus enable row level security;
alter table public.menu_items enable row level security;
create policy browse_locations on public.locations for select to anon, authenticated using (true);
create policy browse_foods on public.foods for select to anon, authenticated using (true);
create policy browse_menus on public.menus for select to anon, authenticated using (true);
create policy browse_items on public.menu_items for select to anon, authenticated using (true);
revoke all on public.locations, public.foods, public.menus, public.menu_items,
  public.daily_menu, public.food_history from public, anon, authenticated;
grant select on public.locations, public.foods, public.menus, public.menu_items,
  public.daily_menu, public.food_history to anon, authenticated;

-- Trusted input is one complete, validated meal. A failure rolls back the meal.
create function dine49_private.import_meal(payload jsonb) returns void
language plpgsql security invoker set search_path = pg_catalog as $$
declare
  target uuid;
  observed timestamptz := (payload->>'collectedAt')::timestamptz;
  entries jsonb := payload->'items';
begin
  if coalesce(jsonb_array_length(entries), 0) = 0 then
    raise exception 'Cannot import an empty meal';
  end if;

  insert into public.menus(location, service_date, meal, period_id, observed_at)
  values (payload->>'hall', (payload->>'date')::date, payload->>'meal', payload->>'periodId', observed)
  on conflict (location, service_date, meal) do update
    set period_id = excluded.period_id, observed_at = excluded.observed_at
    where menus.observed_at <= excluded.observed_at
  returning id into target;
  if target is null then return; end if;

  insert into public.foods(mrn_full, name, first_seen_at, last_seen_at)
  select distinct on (j->>'mrnFull') j->>'mrnFull', j->>'name', observed, observed
  from jsonb_array_elements(entries) j order by j->>'mrnFull', j->>'name'
  on conflict (mrn_full) do update set
    first_seen_at = least(foods.first_seen_at, excluded.first_seen_at),
    last_seen_at = greatest(foods.last_seen_at, excluded.last_seen_at),
    name = case when foods.last_seen_at <= excluded.last_seen_at then excluded.name else foods.name end;

  delete from public.menu_items where menu_id = target;
  insert into public.menu_items(menu_id, item_id, food_id, station, station_position, item_position,
    name, description, portion, calories, ingredients, nutrients, filters, custom_allergens, has_allergen_report)
  select target, j->>'id', f.id, j->>'station', (j->>'stationPosition')::int, (j->>'itemPosition')::int,
    j->>'name', j->>'desc', j->>'portion', (j->>'calories')::numeric, j->>'ingredients',
    j->'nutrients', j->'filters', j->'customAllergens', (j->>'hasAllergenReport')::boolean
  from jsonb_array_elements(entries) j
  left join public.foods f on f.mrn_full = j->>'mrnFull';
end
$$;
revoke all on function dine49_private.import_meal(jsonb) from public, anon, authenticated;
