-- Pitland tréninky, krok 4: historie tréninků klienta a hodnocení po skončení.
-- Jde pustit opakovaně.

create table if not exists public.ratings (
  booking_id uuid primary key references public.bookings on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  training_id uuid not null references public.trainings on delete cascade,
  stars int not null check (stars between 1 and 5),
  comment text not null default '' check (length(comment) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ratings_training_idx on public.ratings (training_id);
alter table public.ratings enable row level security;
drop policy if exists "ratings read" on public.ratings;
create policy "ratings read" on public.ratings for select using (user_id = auth.uid() or public.is_admin());
grant select on public.ratings to authenticated;

-- Odjeté tréninky přihlášeného klienta, nejnovější nahoře, i s jeho hodnocením.
create or replace function public.my_history(p_limit int default 50)
returns table (booking_id uuid, training_id uuid, starts_at timestamptz, ends_at timestamptz,
               type text, title text, coach text, seats int, cancelled boolean, stars int, comment text)
language sql stable security definer set search_path = public as $$
  select b.id, t.id, t.starts_at, t.ends_at, t.type, t.title, t.coach, b.seats, t.cancelled, r.stars, r.comment
  from public.bookings b
  join public.trainings t on t.id = b.training_id
  left join public.ratings r on r.booking_id = b.id
  where auth.uid() is not null and b.user_id = auth.uid() and t.ends_at < now()
  order by t.starts_at desc
  limit greatest(1, least(coalesce(p_limit, 50), 200));
$$;

-- Hodnocení: jen vlastní rezervace, jen po skončení tréninku. Jde později změnit.
create or replace function public.rate_training(p_booking uuid, p_stars int, p_comment text default '')
returns void
language plpgsql security definer set search_path = public as $$
declare b public.bookings; t public.trainings;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  if p_stars is null or p_stars < 1 or p_stars > 5 then raise exception 'bad_stars'; end if;
  select * into b from public.bookings where id = p_booking and user_id = auth.uid();
  if not found then raise exception 'cannot_rate'; end if;
  select * into t from public.trainings where id = b.training_id;
  if t.ends_at >= now() then raise exception 'not_finished'; end if;
  insert into public.ratings (booking_id, user_id, training_id, stars, comment)
  values (b.id, auth.uid(), t.id, p_stars, left(trim(coalesce(p_comment, '')), 500))
  on conflict (booking_id) do update set stars = excluded.stars, comment = excluded.comment, updated_at = now();
end $$;

-- Pro správce: poslední hodnocení napříč tréninky.
drop function if exists public.training_ratings(uuid);
create or replace function public.recent_ratings(p_limit int default 50)
returns table (title text, starts_at timestamptz, name text, stars int, comment text, rated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select t.title, t.starts_at, b.name, r.stars, r.comment, r.updated_at
  from public.ratings r
  join public.bookings b on b.id = r.booking_id
  join public.trainings t on t.id = r.training_id
  where public.is_admin()
  order by r.updated_at desc
  limit greatest(1, least(coalesce(p_limit, 50), 200));
$$;

revoke all on function public.my_history(int) from public, anon;
revoke all on function public.rate_training(uuid, int, text) from public, anon;
revoke all on function public.recent_ratings(int) from public, anon;
grant execute on function public.my_history(int) to authenticated;
grant execute on function public.rate_training(uuid, int, text) to authenticated;
grant execute on function public.recent_ratings(int) to authenticated;
