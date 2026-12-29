-- Pitland tréninky, krok 15: platby předem podle toho, kdy klient přišel do aplikace.
-- Účty založené před 1. 1. 2027: platba předem (a storno 48 h) až u tréninků od 1. 2. 2027.
-- Nové účty od 1. 1. 2027: u tréninků od 1. 1. 2027.
-- Jde pustit opakovaně.

create or replace function public.prepay_from_for(p_user uuid) returns timestamptz
language sql stable security definer set search_path = public, auth as $$
  select case when coalesce((select created_at from auth.users where id = p_user), now()) < timestamptz '2027-01-01 00:00 Europe/Prague'
              then timestamptz '2027-02-01 00:00 Europe/Prague' else timestamptz '2027-01-01 00:00 Europe/Prague' end
$$;
revoke all on function public.prepay_from_for(uuid) from public, anon, authenticated;

create or replace function public.my_prepay_from() returns timestamptz
language sql stable security definer set search_path = public as $$ select public.prepay_from_for(auth.uid()) $$;
revoke all on function public.my_prepay_from() from public, anon;
grant execute on function public.my_prepay_from() to authenticated;

create or replace function public.join_training(p_training uuid, p_seats integer default 1)
returns uuid language plpgsql security definer set search_path = public as $$
declare t public.trainings; p public.profiles; bid uuid; pr int; st text := 'none'; until timestamptz;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  select * into p from public.profiles where user_id = auth.uid();
  if not found then raise exception 'no_profile'; end if;
  if p_seats is null or p_seats < 1 or p_seats > 6 then raise exception 'bad_seats'; end if;
  select * into t from public.trainings where id = p_training for update;
  if not found or t.cancelled then raise exception 'training_unavailable'; end if;
  if t.starts_at <= now() then raise exception 'training_started'; end if;
  if exists (select 1 from public.bookings where training_id = p_training and user_id = auth.uid()) then raise exception 'already_booked'; end if;
  if public.taken(p_training) + p_seats > t.capacity then raise exception 'full'; end if;
  pr := public.price_czk(t.price);
  if t.starts_at >= public.prepay_from_for(auth.uid()) and not exists (select 1 from public.admins where user_id = auth.uid()) then
    if public.is_full_service(auth.uid()) then st := 'full_service';
    elsif coalesce(pr, 0) > 0 then
      st := 'pending';
      -- Na zaplacení 24 h; u tréninku do 48 h jen 2 h. Nikdy ne po začátku.
      until := least(now() + case when t.starts_at - now() < interval '48 hours' then interval '2 hours' else interval '24 hours' end,
                     t.starts_at - interval '30 minutes');
    end if;
  end if;
  insert into public.bookings (training_id, user_id, name, phone, seats, pay_status, unit_price, pay_until)
  values (p_training, auth.uid(), p.name, p.phone, p_seats, st, pr, until)
  returning id into bid;
  return bid;
end $$;

create or replace function public.leave_training(p_booking uuid)
returns void language plpgsql security definer set search_path = public as $$
declare b public.bookings; t public.trainings;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  select * into b from public.bookings where id = p_booking and user_id = auth.uid() for update;
  if not found then raise exception 'cannot_cancel'; end if;
  select * into t from public.trainings where id = b.training_id;
  if t.starts_at <= now() then raise exception 'cannot_cancel'; end if;
  if t.starts_at >= public.prepay_from_for(auth.uid()) and b.pay_status <> 'pending' and t.starts_at - now() < interval '48 hours' then raise exception 'late_cancel'; end if;
  if b.pay_status = 'paid' then
    insert into public.refunds (booking_vs, user_id, name, phone, email, title, starts_at, seats, amount)
    values (b.vs, b.user_id, b.name, b.phone, (select email from auth.users where id = b.user_id), coalesce(t.title, t.type), t.starts_at, b.seats, coalesce(b.unit_price, 0) * b.seats);
  end if;
  delete from public.bookings where id = b.id;
end $$;

create or replace function public.change_seats(p_booking uuid, p_seats integer)
returns void language plpgsql security definer set search_path = public as $$
declare b bookings; t trainings; was_full boolean;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  if p_seats is null or p_seats < 1 or p_seats > 6 then raise exception 'bad_seats'; end if;
  select * into b from bookings where id = p_booking and user_id = auth.uid() for update;
  if not found then raise exception 'not_found'; end if;
  select * into t from trainings where id = b.training_id for update;
  if t.cancelled then raise exception 'training_unavailable'; end if;
  if t.starts_at <= now() then raise exception 'training_started'; end if;
  if p_seats = b.seats then return; end if;
  if b.pay_status = 'paid' then raise exception 'paid_locked'; end if;
  if p_seats < b.seats and b.pay_status <> 'pending' and t.starts_at >= public.prepay_from_for(auth.uid()) and t.starts_at - now() < interval '48 hours' then raise exception 'late_cancel'; end if;
  was_full := public.taken(t.id) >= t.capacity;
  if p_seats > b.seats and public.taken(t.id) + (p_seats - b.seats) > t.capacity then raise exception 'full'; end if;
  update bookings set seats = p_seats, seen_at = case when p_seats > b.seats then null else seen_at end where id = b.id;
  if not exists (select 1 from admins where user_id = auth.uid()) then
    insert into push_outbox(target, title, body, url, tag) values
      ('admins', 'Změna rezervace', coalesce(b.name, 'Klient') || ': ' || b.seats || ' → ' || p_seats || ' míst · ' || coalesce(t.title, t.type, 'Trénink') || ' ' || push_when(t.starts_at), '#sprava', 's-' || b.id);
  end if;
  if was_full and public.taken(t.id) < t.capacity then
    insert into push_outbox(target, training_id, title, body, url, tag) values
      ('clients', t.id, 'Uvolnilo se místo!', coalesce(t.title, t.type, 'Trénink') || ' · ' || push_when(t.starts_at) || '. Kdo dřív přijde…', '?t=' || t.id || '#rozpis', 'f-' || t.id);
  end if;
end $$;
