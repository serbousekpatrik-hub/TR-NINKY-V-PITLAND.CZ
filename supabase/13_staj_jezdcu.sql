-- Pitland tréninky, krok 13: Stáj jezdců (karty klientů jen pro správce).
-- Karta jezdce: úroveň, dovednosti, cíle, výbava, milníky, poznámky trenéra.
-- Tréninky se berou z rezervací (bookings + trainings + ratings), nic se nezadává dvakrát.
-- Jde pustit opakovaně.

create table if not exists public.riders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users on delete set null, -- účet klienta v aplikaci (může chybět)
  name text not null check (length(trim(name)) between 1 and 120),
  aliases text[] not null default '{}', -- jména z ručních zápisů, která patří k tomuhle jezdci
  data jsonb not null default '{}'::jsonb, -- přezdívka, číslo, kontakty, úroveň, dovednosti, cíle, výbava, milníky, poznámky
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.riders enable row level security;
drop policy if exists "riders admin" on public.riders;
create policy "riders admin" on public.riders for all using (public.is_admin()) with check (public.is_admin());
revoke all on public.riders from anon;
grant select, insert, update, delete on public.riders to authenticated;

-- Všechny rezervace v období (pro měsíční přehled), jen pro správce.
create or replace function public.stable_trainings(p_from timestamptz, p_to timestamptz)
returns table (booking_id uuid, user_id uuid, name text, phone text, seats int, note text,
               training_id uuid, starts_at timestamptz, ends_at timestamptz, type text, title text, coach text,
               cancelled boolean, stars int, comment text)
language sql stable security definer set search_path = public as $$
  select b.id, b.user_id, b.name, b.phone, b.seats, b.note,
         t.id, t.starts_at, t.ends_at, t.type, t.title, t.coach, t.cancelled, r.stars, r.comment
  from public.bookings b
  join public.trainings t on t.id = b.training_id
  left join public.ratings r on r.booking_id = b.id
  where public.is_admin() and t.starts_at >= p_from and t.starts_at < p_to
  order by t.starts_at;
$$;

-- Souhrn za celou dobu: kolik tréninků kdo odjel a kdy naposledy.
create or replace function public.stable_totals()
returns table (user_id uuid, name text, total int, last_at timestamptz, first_at timestamptz)
language sql stable security definer set search_path = public as $$
  select b.user_id, max(b.name),
         count(*)::int, max(t.starts_at) filter (where t.starts_at < now()), min(t.starts_at)
  from public.bookings b
  join public.trainings t on t.id = b.training_id
  where public.is_admin() and not t.cancelled
  group by b.user_id, case when b.user_id is null then b.name end;
$$;

revoke all on function public.stable_trainings(timestamptz, timestamptz) from public, anon;
revoke all on function public.stable_totals() from public, anon;
grant execute on function public.stable_trainings(timestamptz, timestamptz) to authenticated;
grant execute on function public.stable_totals() to authenticated;
