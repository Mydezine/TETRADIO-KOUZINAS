-- Συνδρομές (Stripe) και ομάδες με κωδικό χωρίς λογαριασμό. Τρέχει ξανά χωρίς πρόβλημα.
-- Χρειάζεται τα προηγούμενα αρχεία και την Edge Function billing (με το secret STRIPE_SECRET_KEY).

create table if not exists public.subscriptions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'pro', 'kitchen', 'season')),
  status text not null default 'active',
  period_end timestamptz,
  stripe_customer_id text,
  stripe_subscription_id text,
  granted_by_admin boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.subscriptions enable row level security;
create table if not exists public.billing_prices (lookup_key text primary key, price_id text not null);
alter table public.billing_prices enable row level security;
create table if not exists public.billing_secrets (name text primary key, value text not null);
alter table public.billing_secrets enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'subscriptions' and policyname = 'own subscription read') then
    create policy "own subscription read" on public.subscriptions for select to authenticated using ((select auth.uid()) = user_id);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'subscriptions' and policyname = 'admin reads subscriptions') then
    create policy "admin reads subscriptions" on public.subscriptions for select to authenticated using ((select public.is_admin()));
  end if;
end $$;

create or replace function public.plan_of(uid uuid)
returns text language sql stable security definer set search_path = ''
as $$
  select case
    when exists (select 1 from public.admins a where a.user_id = uid) then 'kitchen'
    else coalesce((select s.plan from public.subscriptions s
      where s.user_id = uid and s.status in ('active', 'trialing') and (s.period_end is null or s.period_end > now())), 'free')
  end
$$;
create or replace function public.my_plan()
returns text language sql stable security definer set search_path = ''
as $$ select public.plan_of((select auth.uid())) $$;
grant execute on function public.my_plan() to authenticated;

create or replace function public.admin_set_plan(uid uuid, new_plan text, until timestamptz)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  if new_plan not in ('free', 'pro', 'kitchen', 'season') then raise exception 'bad plan'; end if;
  insert into public.subscriptions (user_id, plan, status, period_end, granted_by_admin, updated_at)
    values (uid, new_plan, 'active', until, true, now())
  on conflict (user_id) do update set plan = excluded.plan, status = 'active', period_end = excluded.period_end, granted_by_admin = true, updated_at = now();
end $$;
grant execute on function public.admin_set_plan(uuid, text, timestamptz) to authenticated;

create or replace function private.enforce_recipe_limit()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if public.plan_of(new.user_id) = 'free' and (select count(*) from public.recipes where user_id = new.user_id) >= 30 then
    raise exception 'recipe_limit' using errcode = 'P0001';
  end if;
  return new;
end $$;
create or replace trigger recipes_limit before insert on public.recipes for each row execute function private.enforce_recipe_limit();

create or replace function private.enforce_team_plan()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if public.plan_of(new.owner_id) not in ('kitchen', 'season') then
    raise exception 'plan_required' using errcode = 'P0001';
  end if;
  return new;
end $$;
create or replace trigger teams_plan before insert on public.teams for each row execute function private.enforce_team_plan();

create or replace function public.admin_chef_list_v3()
returns table (id uuid, email text, full_name text, avatar_path text, kitchen_role text, plan text, plan_until timestamptz, plan_granted boolean, created_at timestamptz, last_sign_in_at timestamptz, recipes bigint, restaurants bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  return query
    select u.id, u.email::text, coalesce(p.full_name, ''), p.avatar_path, coalesce(p.kitchen_role, ''),
      public.plan_of(u.id), s.period_end, coalesce(s.granted_by_admin, false), u.created_at, u.last_sign_in_at,
      (select count(*) from public.recipes r where r.user_id = u.id),
      (select count(*) from public.restaurants r where r.user_id = u.id)
    from auth.users u left join public.profiles p on p.user_id = u.id left join public.subscriptions s on s.user_id = u.id
    order by u.created_at;
end $$;
grant execute on function public.admin_chef_list_v3() to authenticated;

insert into public.billing_secrets (name, value) values ('setup_token', encode(extensions.gen_random_bytes(24), 'hex')) on conflict do nothing;

-- ---------- Ομάδα: ο σεφ διαλέγει συνταγές, οι μάγειρες τις ανοίγουν με κωδικό ----------
alter table public.teams add column if not exists recipe_ids uuid[];

create or replace function public.team_can_read_recipe(rid uuid, rest uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.teams t join public.team_members m on m.team_id = t.id
    where m.user_id = (select auth.uid())
      and ((t.recipe_ids is not null and rid = any (t.recipe_ids)) or (t.recipe_ids is null and rest is not null and t.restaurant_id = rest)))
$$;
alter policy "team reads recipes" on public.recipes using ((select public.team_can_read_recipe(id, restaurant_id)));

create or replace function public.photo_is_readable(obj text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.recipes r
    where (
        (r.photo_path is not null and (r.photo_path = obj or regexp_replace(r.photo_path, '\.jpg$', '_t.jpg') = obj))
        or (r.plating_photo_path is not null and r.plating_photo_path = obj))
      and (r.share_token is not null
        or (r.restaurant_id is not null and public.team_can_read_restaurant(r.restaurant_id))
        or exists (select 1 from public.teams t where (t.recipe_ids is not null and r.id = any (t.recipe_ids)) or (t.recipe_ids is null and t.restaurant_id = r.restaurant_id))))
$$;

create or replace function public.team_by_code(code text)
returns json language sql stable security definer set search_path = ''
as $$
  select json_build_object(
    'team', t.name, 'chef_name', coalesce(nullif(p.full_name, ''), ''), 'chef_role', coalesce(p.kitchen_role, ''), 'restaurant', coalesce(rs.name, ''),
    'recipes', coalesce((
      select json_agg(json_build_object(
        'id', r.id, 'title', r.title, 'category', r.category, 'yield_qty', r.yield_qty, 'yield_unit', r.yield_unit,
        'prep_min', r.prep_min, 'cook_min', r.cook_min, 'ingredients', r.ingredients, 'steps', r.steps,
        'allergens', r.allergens, 'notes', r.notes, 'photo_path', r.photo_path, 'components', r.components,
        'plate', r.plate, 'plating_steps', r.plating_steps, 'plating_photo_path', r.plating_photo_path) order by r.title)
      from public.recipes r
      where r.user_id = t.owner_id
        and ((t.recipe_ids is not null and r.id = any (t.recipe_ids)) or (t.recipe_ids is null and r.restaurant_id = t.restaurant_id))), '[]'::json))
  from public.teams t
  left join public.profiles p on p.user_id = t.owner_id
  left join public.restaurants rs on rs.id = t.restaurant_id
  where length(coalesce(code, '')) >= 6 and t.invite_code = upper(trim(code))
$$;
grant execute on function public.team_by_code(text) to anon, authenticated;

create or replace function public.team_recipes(tid uuid)
returns json language plpgsql stable security definer set search_path = ''
as $$
declare t public.teams;
begin
  if not public.is_team_member(tid) and not public.is_team_owner(tid) then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into t from public.teams where id = tid;
  return coalesce((
    select json_agg(json_build_object(
      'id', r.id, 'restaurant_id', r.restaurant_id, 'title', r.title, 'category', r.category, 'yield_qty', r.yield_qty, 'yield_unit', r.yield_unit,
      'prep_min', r.prep_min, 'cook_min', r.cook_min, 'ingredients', r.ingredients, 'steps', r.steps,
      'allergens', r.allergens, 'notes', r.notes, 'photo_path', r.photo_path, 'components', r.components,
      'plate', r.plate, 'plating_steps', r.plating_steps, 'plating_photo_path', r.plating_photo_path) order by r.title)
    from public.recipes r
    where r.user_id = t.owner_id
      and ((t.recipe_ids is not null and r.id = any (t.recipe_ids)) or (t.recipe_ids is null and r.restaurant_id = t.restaurant_id))), '[]'::json);
end $$;
grant execute on function public.team_recipes(uuid) to authenticated;

-- ---------- Διακόπτης πληρωμών ----------
-- Όσο είναι 'false', όλοι οι μάγειρες έχουν όλες τις λειτουργίες και δεν ισχύουν όρια.
-- Όταν μπει το Stripe: update private.app_secrets set value = 'true' where name = 'billing_enabled';
insert into private.app_secrets (name, value) values ('billing_enabled', 'false') on conflict (name) do nothing;

create or replace function public.billing_enabled()
returns boolean language sql stable security definer set search_path = ''
as $$ select coalesce((select value from private.app_secrets where name = 'billing_enabled'), 'false') = 'true' $$;
grant execute on function public.billing_enabled() to anon, authenticated;

create or replace function public.plan_of(uid uuid)
returns text language sql stable security definer set search_path = ''
as $$
  select case
    when uid is not null and not public.billing_enabled() then 'kitchen'
    when exists (select 1 from public.admins a where a.user_id = uid) then 'kitchen'
    else coalesce((select s.plan from public.subscriptions s
      where s.user_id = uid and s.status in ('active', 'trialing') and (s.period_end is null or s.period_end > now())), 'free')
  end
$$;

-- ---------- Αγαπημένα και ετικέτες ----------
alter table public.recipes add column if not exists favorite boolean not null default false;
alter table public.recipes add column if not exists tags text[] not null default '{}';
-- (team_by_code και team_recipes επιστρέφουν πλέον και το πεδίο 'tags'.)
