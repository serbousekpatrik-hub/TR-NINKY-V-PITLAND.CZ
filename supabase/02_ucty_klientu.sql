-- Pitland tréninky, krok 2: účty klientů (e-mail + heslo) a rezervace jedním tlačítkem.
-- Jde pustit opakovaně.

create table if not exists public.profiles (
  user_id uuid primary key references auth.users on delete cascade,
  name text not null check (length(trim(name)) between 2 and 80),
  phone text not null default '' check (length(phone) <= 40),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;

drop policy if exists "profiles own read" on public.profiles;
create policy "profiles own read" on public.profiles for select using (user_id = auth.uid() or public.is_admin());
drop policy if exists "profiles own insert" on public.profiles;
create policy "profiles own insert" on public.profiles for insert with check (user_id = auth.uid());
drop policy if exists "profiles own update" on public.profiles;
create policy "profiles own update" on public.profiles for update using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update on public.profiles to authenticated;

-- Profil se založí sám při registraci (jméno a telefon z registračního formuláře).
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if length(trim(coalesce(new.raw_user_meta_data->>'name', ''))) >= 2 then
    insert into public.profiles (user_id, name, phone)
    values (new.id, trim(new.raw_user_meta_data->>'name'), left(trim(coalesce(new.raw_user_meta_data->>'phone', '')), 40))
    on conflict (user_id) do nothing;
  end if;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

alter table public.bookings add column if not exists user_id uuid references auth.users on delete cascade;
create unique index if not exists bookings_training_user_uniq on public.bookings (training_id, user_id);

-- Rozpis: "moje" rezervace podle přihlášeného účtu (nebo starého klíče z telefonu).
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
    (array_agg(b.id) filter (where (b.user_id is not null and b.user_id = auth.uid()) or b.owner_hash = public.token_hash(p_token)))[1],
    (array_agg(b.seats) filter (where (b.user_id is not null and b.user_id = auth.uid()) or b.owner_hash = public.token_hash(p_token)))[1]
  from public.trainings t
  left join public.bookings b on b.training_id = t.id
  where t.ends_at >= p_from
  group by t.id
  order by t.starts_at;
$$;

-- Přihlášení na trénink jedním tlačítkem: jméno a telefon se vezmou z profilu.
create or replace function public.join_training(p_training uuid, p_seats int default 1)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  t public.trainings;
  p public.profiles;
  used int;
  bid uuid;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  select * into p from public.profiles where user_id = auth.uid();
  if not found then raise exception 'no_profile'; end if;
  if p_seats is null or p_seats < 1 or p_seats > 6 then raise exception 'bad_seats'; end if;
  select * into t from public.trainings where id = p_training for update;
  if not found or t.cancelled then raise exception 'training_unavailable'; end if;
  if t.starts_at <= now() then raise exception 'training_started'; end if;
  if exists (select 1 from public.bookings where training_id = p_training and user_id = auth.uid()) then
    raise exception 'already_booked';
  end if;
  select coalesce(sum(seats), 0) into used from public.bookings where training_id = p_training;
  if used + p_seats > t.capacity then raise exception 'full'; end if;
  insert into public.bookings (training_id, user_id, name, phone, seats)
  values (p_training, auth.uid(), p.name, p.phone, p_seats)
  returning id into bid;
  return bid;
end $$;

create or replace function public.leave_training(p_booking uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  delete from public.bookings b
   using public.trainings t
   where b.id = p_booking and b.user_id = auth.uid() and t.id = b.training_id and t.starts_at > now();
  get diagnostics n = row_count;
  if n = 0 then raise exception 'cannot_cancel'; end if;
end $$;

-- Změna jména nebo telefonu se propíše i do budoucích rezervací.
create or replace function public.update_profile(p_name text, p_phone text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'bad_name'; end if;
  insert into public.profiles (user_id, name, phone) values (auth.uid(), trim(p_name), left(trim(coalesce(p_phone, '')), 40))
  on conflict (user_id) do update set name = excluded.name, phone = excluded.phone;
  update public.bookings b set name = trim(p_name), phone = left(trim(coalesce(p_phone, '')), 40)
    from public.trainings t
   where b.user_id = auth.uid() and t.id = b.training_id and t.starts_at > now();
end $$;

revoke all on function public.join_training(uuid, int) from public, anon;
revoke all on function public.leave_training(uuid) from public, anon;
revoke all on function public.update_profile(text, text) from public, anon;
grant execute on function public.join_training(uuid, int) to authenticated;
grant execute on function public.leave_training(uuid) to authenticated;
grant execute on function public.update_profile(text, text) to authenticated;
grant execute on function public.schedule(text, timestamptz) to anon, authenticated;
