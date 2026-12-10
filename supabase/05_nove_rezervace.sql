-- Pitland tréninky, krok 5: nové rezervace ve Správě, trenér je odklikne jako zapsané.
-- Jde pustit opakovaně.

alter table public.bookings add column if not exists seen_at timestamptz;
create index if not exists bookings_unseen_idx on public.bookings (created_at) where seen_at is null;

-- Co zapíše trenér ručně, je rovnou „zapsané“.
create or replace function public.bookings_mark_manual() returns trigger
language plpgsql as $$
begin
  if new.user_id is null and new.owner_hash is null and public.is_admin() then new.seen_at := now(); end if;
  return new;
end $$;
drop trigger if exists bookings_mark_manual on public.bookings;
create trigger bookings_mark_manual before insert on public.bookings
  for each row execute function public.bookings_mark_manual();

-- Neodkliknuté rezervace, nejnovější nahoře (jen pro trenéra).
create or replace function public.new_bookings()
returns table (booking_id uuid, created_at timestamptz, name text, phone text, seats int, note text,
               training_id uuid, title text, type text, starts_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path = public as $$
  select b.id, b.created_at, b.name, b.phone, b.seats, b.note, t.id, t.title, t.type, t.starts_at, t.ends_at
  from public.bookings b join public.trainings t on t.id = b.training_id
  where public.is_admin() and b.seen_at is null
  order by b.created_at desc
  limit 200;
$$;

-- Odkliknutí jedné rezervace, nebo všech najednou (p_booking = null).
create or replace function public.mark_booking_seen(p_booking uuid default null)
returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  update public.bookings set seen_at = now()
   where seen_at is null and (p_booking is null or id = p_booking);
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.new_bookings() from public, anon;
revoke all on function public.mark_booking_seen(uuid) from public, anon;
grant execute on function public.new_bookings() to authenticated;
grant execute on function public.mark_booking_seen(uuid) to authenticated;
