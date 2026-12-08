-- Pitland tréninky: databáze pro rezervace
-- Spusť celé v Supabase: SQL Editor -> New query -> vložit -> Run.
-- Skript jde pustit opakovaně (nic nesmaže).

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- Správci (ty). Přidání: viz konec souboru.
create table if not exists public.admins (
  user_id uuid primary key references auth.users on delete cascade
);

create table if not exists public.trainings (
  id uuid primary key default gen_random_uuid(),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  type text not null default '',
  title text not null default '',
  coach text not null default '',
  capacity int not null check (capacity between 1 and 200),
  price text not null default '',
  note text not null default '',
  cancelled boolean not null default false,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  training_id uuid not null references public.trainings on delete cascade,
  owner_hash text, -- otisk tajného klíče z telefonu klienta; null = zapsal správce ručně
  name text not null check (length(trim(name)) between 2 and 80),
  phone text not null default '' check (length(phone) <= 40),
  seats int not null default 1 check (seats between 1 and 6),
  note text not null default '' check (length(note) <= 300),
  created_at timestamptz not null default now(),
  unique (training_id, owner_hash)
);
create index if not exists bookings_training_idx on public.bookings (training_id);
create index if not exists trainings_starts_idx on public.trainings (starts_at);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

-- "Petr Novák" -> "Petr N."
create or replace function public.short_name(n text) returns text
language sql immutable set search_path = '' as $$
  select case
    when array_length(regexp_split_to_array(trim(n), '\s+'), 1) > 1
      then split_part(trim(n), ' ', 1) || ' ' ||
           upper(left((regexp_split_to_array(trim(n), '\s+'))[array_length(regexp_split_to_array(trim(n), '\s+'), 1)], 1)) || '.'
    else trim(n)
  end;
$$;

alter table public.admins enable row level security;
alter table public.trainings enable row level security;
alter table public.bookings enable row level security;

drop policy if exists "admins read own" on public.admins;
create policy "admins read own" on public.admins for select using (user_id = auth.uid());

drop policy if exists "trainings read" on public.trainings;
create policy "trainings read" on public.trainings for select using (true);
drop policy if exists "trainings admin write" on public.trainings;
create policy "trainings admin write" on public.trainings for all using (public.is_admin()) with check (public.is_admin());

-- Přímo do tabulky smí jen správce. Klienti jdou přes funkce níže.
drop policy if exists "bookings read" on public.bookings;
create policy "bookings read" on public.bookings for select using (public.is_admin());
drop policy if exists "bookings admin insert" on public.bookings;
create policy "bookings admin insert" on public.bookings for insert with check (public.is_admin());
drop policy if exists "bookings admin update" on public.bookings;
create policy "bookings admin update" on public.bookings for update using (public.is_admin()) with check (public.is_admin());
drop policy if exists "bookings admin delete" on public.bookings;
create policy "bookings admin delete" on public.bookings for delete using (public.is_admin());

-- Rozpis pro všechny: obsazenost a zkrácená jména, bez telefonů.
drop function if exists public.schedule(timestamptz);
drop function if exists public.schedule(text, timestamptz);

create or replace function public.token_hash(p_token text) returns text
language sql immutable set search_path = '' as $$ select case when length(coalesce(p_token,'')) >= 20 then encode(extensions.digest(p_token, 'sha256'), 'hex') end $$;
create or replace function public.schedule(p_token text default null, p_from timestamptz default now() - interval '12 hours')
returns table (
  id uuid, starts_at timestamptz, ends_at timestamptz, type text, title text, coach text,
  capacity int, price text, note text, cancelled boolean,
  booked int, attendees text[], my_booking uuid, my_seats int
)
language sql stable security definer set search_path = public as $$
  select t.id, t.starts_at, t.ends_at, t.type, t.title, t.coach, t.capacity, t.price, t.note, t.cancelled,
    coalesce(sum(b.seats), 0)::int,
    coalesce(array_agg(public.short_name(b.name) || case when b.seats > 1 then ' +' || (b.seats - 1) else '' end
                       order by b.created_at) filter (where b.id is not null), '{}'),
    (array_agg(b.id) filter (where b.owner_hash = public.token_hash(p_token)))[1],
    (array_agg(b.seats) filter (where b.owner_hash = public.token_hash(p_token)))[1]
  from public.trainings t
  left join public.bookings b on b.training_id = t.id
  where t.ends_at >= p_from
  group by t.id
  order by t.starts_at;
$$;

-- Rezervace: kontrola kapacity pod zámkem, aby se na poslední místo nezapsali dva.
drop function if exists public.book(uuid, text, text, int, text);
create or replace function public.book(p_token text, p_training uuid, p_name text, p_phone text default '', p_seats int default 1, p_note text default '')
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  t public.trainings;
  used int;
  bid uuid;
  h text := public.token_hash(p_token);
begin
  if h is null then raise exception 'not_signed_in'; end if;
  if length(trim(coalesce(p_name,''))) < 2 then raise exception 'bad_name'; end if;
  if p_seats is null or p_seats < 1 or p_seats > 6 then raise exception 'bad_seats'; end if;
  select * into t from public.trainings where id = p_training for update;
  if not found or t.cancelled then raise exception 'training_unavailable'; end if;
  if t.starts_at <= now() then raise exception 'training_started'; end if;
  if exists (select 1 from public.bookings where training_id = p_training and owner_hash = h) then
    raise exception 'already_booked';
  end if;
  select coalesce(sum(seats), 0) into used from public.bookings where training_id = p_training;
  if used + p_seats > t.capacity then raise exception 'full'; end if;
  insert into public.bookings (training_id, owner_hash, name, phone, seats, note)
  values (p_training, h, trim(p_name), coalesce(trim(p_phone), ''), p_seats, coalesce(trim(p_note), ''))
  returning id into bid;
  return bid;
end $$;

-- Odhlášení klienta (jen vlastní rezervace, jen před začátkem).
drop function if exists public.cancel_booking(uuid);
create or replace function public.cancel_booking(p_token text, p_booking uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare n int; h text := public.token_hash(p_token);
begin
  if h is null then raise exception 'not_signed_in'; end if;
  delete from public.bookings b
   using public.trainings t
   where b.id = p_booking and b.owner_hash = h and t.id = b.training_id and t.starts_at > now();
  get diagnostics n = row_count;
  if n = 0 then raise exception 'cannot_cancel'; end if;
end $$;

grant select on public.trainings to anon, authenticated;
grant select, insert, update, delete on public.trainings, public.bookings to authenticated;
grant select on public.admins to authenticated;
grant execute on function public.book(text, uuid, text, text, int, text) to anon, authenticated;
grant execute on function public.cancel_booking(text, uuid) to anon, authenticated;
grant execute on function public.schedule(text, timestamptz) to anon, authenticated;
grant execute on function public.is_admin() to anon, authenticated;

-- Správce: NEJDŘÍV v Supabase vytvoř svůj účet (Authentication -> Users -> Add user -> Create new user,
-- e-mail + heslo, zaškrtni Auto Confirm User). Pak spusť tenhle soubor.
-- Klienti účty nemají, takže každý účet v Authentication je správce.
insert into public.admins (user_id)
  select id from auth.users
  on conflict do nothing;
