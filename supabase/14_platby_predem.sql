-- Pitland tréninky, krok 14: platby předem (od tréninků 1. 1. 2027).
-- • Rezervovat jde jen s účtem (stará rezervace bez registrace je vypnutá).
-- • Klient bez Full service: rezervace „čeká na platbu“ (QR převod s VS), místo drží do pay_until, pak se samo uvolní.
-- • Full service (příznak ve Stáji, vidí jen trenér): rezervace bez platby, fakturuje se později.
-- • Storno pro všechny: zdarma nejpozději 48 h před začátkem, pak už zrušit nejde (100 % propadá).
--   Zaplacená a včas zrušená rezervace se zapíše do vratek (refunds), trenér ji odklikne po vrácení peněz.
-- Jde pustit opakovaně.

create sequence if not exists public.booking_vs_seq start 270001;

alter table public.bookings add column if not exists pay_status text not null default 'none'
  check (pay_status in ('none', 'pending', 'paid', 'full_service'));
-- none = bez platby předem (staré rezervace, ruční zápis trenéra, trénink zdarma)
alter table public.bookings add column if not exists vs bigint unique default nextval('public.booking_vs_seq');
alter table public.bookings add column if not exists unit_price int; -- Kč za místo v době rezervace
alter table public.bookings add column if not exists pay_until timestamptz;
alter table public.bookings add column if not exists paid_at timestamptz;

alter table public.riders add column if not exists full_service boolean not null default false;

create table if not exists public.refunds (
  id bigint generated always as identity primary key,
  booking_vs bigint, user_id uuid, name text, phone text, email text,
  title text, starts_at timestamptz, seats int, amount int not null,
  reason text not null default 'storno',
  created_at timestamptz not null default now(),
  done_at timestamptz
);
alter table public.refunds enable row level security;
drop policy if exists "refunds admin" on public.refunds;
create policy "refunds admin" on public.refunds for all using (public.is_admin()) with check (public.is_admin());
revoke all on public.refunds from anon;
grant select, update on public.refunds to authenticated;

-- Od kdy platí nová pravidla.
create or replace function public.prepay_from() returns timestamptz language sql immutable as $$ select timestamptz '2027-01-01 00:00 Europe/Prague' $$;

-- "3 800 Kč" -> 3800, "1,-" -> 1, "" -> null
create or replace function public.price_czk(p text) returns int language sql immutable set search_path = '' as $$
  select nullif(regexp_replace(split_part(coalesce(p, ''), ',', 1), '\D', '', 'g'), '')::int
$$;

create or replace function public.is_full_service(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.riders where user_id = p_user and full_service)
$$;

-- Přihlášení na trénink.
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
  if t.starts_at >= public.prepay_from() and not exists (select 1 from public.admins where user_id = auth.uid()) then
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

-- Odhlášení: od 2027 jen do 48 h před začátkem. Zaplacené jde do vratek.
create or replace function public.leave_training(p_booking uuid)
returns void language plpgsql security definer set search_path = public as $$
declare b public.bookings; t public.trainings;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  select * into b from public.bookings where id = p_booking and user_id = auth.uid() for update;
  if not found then raise exception 'cannot_cancel'; end if;
  select * into t from public.trainings where id = b.training_id;
  if t.starts_at <= now() then raise exception 'cannot_cancel'; end if;
  if t.starts_at >= public.prepay_from() and b.pay_status <> 'pending' and t.starts_at - now() < interval '48 hours' then raise exception 'late_cancel'; end if;
  if b.pay_status = 'paid' then
    insert into public.refunds (booking_vs, user_id, name, phone, email, title, starts_at, seats, amount)
    values (b.vs, b.user_id, b.name, b.phone, (select email from auth.users where id = b.user_id), coalesce(t.title, t.type), t.starts_at, b.seats, coalesce(b.unit_price, 0) * b.seats);
  end if;
  delete from public.bookings where id = b.id;
end $$;

-- Změna počtu míst: zaplacenou rezervaci měnit nejde, ubrat jen do 48 h před začátkem.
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
  if p_seats < b.seats and b.pay_status <> 'pending' and t.starts_at >= prepay_from() and t.starts_at - now() < interval '48 hours' then raise exception 'late_cancel'; end if;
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

-- Moje platby (čekající i zaplacené budoucí rezervace).
create or replace function public.my_payments()
returns table (booking_id uuid, training_id uuid, title text, type text, starts_at timestamptz, seats int,
               pay_status text, vs bigint, unit_price int, amount int, pay_until timestamptz, paid_at timestamptz)
language sql stable security definer set search_path = public as $$
  select b.id, t.id, t.title, t.type, t.starts_at, b.seats, b.pay_status, b.vs, b.unit_price,
         coalesce(b.unit_price, 0) * b.seats, b.pay_until, b.paid_at
  from public.bookings b join public.trainings t on t.id = b.training_id
  where auth.uid() is not null and b.user_id = auth.uid() and t.ends_at > now() - interval '1 day'
  order by t.starts_at;
$$;

-- Trenér: platby a vratky.
create or replace function public.admin_payments()
returns table (booking_id uuid, name text, phone text, title text, type text, starts_at timestamptz, seats int,
               pay_status text, vs bigint, amount int, pay_until timestamptz, paid_at timestamptz, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select b.id, b.name, b.phone, t.title, t.type, t.starts_at, b.seats, b.pay_status, b.vs,
         coalesce(b.unit_price, 0) * b.seats, b.pay_until, b.paid_at, b.created_at
  from public.bookings b join public.trainings t on t.id = b.training_id
  where public.is_admin() and b.pay_status = 'pending'
  order by b.pay_until nulls last;
$$;

create or replace function public.mark_paid(p_booking uuid)
returns void language plpgsql security definer set search_path = public as $$
declare b public.bookings; t public.trainings;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  update public.bookings set pay_status = 'paid', paid_at = now(), pay_until = null, seen_at = coalesce(seen_at, now())
   where id = p_booking and pay_status = 'pending' returning * into b;
  if not found then raise exception 'not_found'; end if;
  select * into t from public.trainings where id = b.training_id;
  if b.user_id is not null then
    insert into push_outbox(target, user_id, title, body, url, tag) values
      ('user', b.user_id, 'Platba přijata, rezervace potvrzena ✔', coalesce(t.title, t.type, 'Trénink') || ' · ' || push_when(t.starts_at), '#moje', 'p-' || b.id);
  end if;
end $$;

-- Uvolní nezaplacená místa po lhůtě (pg_cron každých 5 minut).
create or replace function public.release_unpaid() returns int
language plpgsql security definer set search_path = public as $$
declare n int; r record;
begin
  n := 0;
  for r in select b.id, b.user_id, t.title, t.type, t.starts_at from public.bookings b join public.trainings t on t.id = b.training_id
           where b.pay_status = 'pending' and b.pay_until < now() for update of b loop
    if r.user_id is not null then
      insert into push_outbox(target, user_id, title, body, url, tag) values
        ('user', r.user_id, 'Rezervace zrušena, nepřišla platba', coalesce(r.title, r.type, 'Trénink') || ' · ' || push_when(r.starts_at) || '. Pokud jsi platil, napiš trenérovi.', '#rozpis', 'x-' || r.id);
    end if;
    delete from public.bookings where id = r.id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Push po rezervaci: u čekající platby jiný text.
create or replace function public.push_on_booking()
returns trigger language plpgsql security definer set search_path = public as $$
declare t trainings; is_adm boolean;
begin
  if tg_op = 'INSERT' then
    if new.user_id is null then return new; end if;
    select * into t from trainings where id = new.training_id;
    is_adm := exists (select 1 from admins where user_id = new.user_id);
    insert into push_outbox(target, user_id, title, body, url, tag) values
      ('user', new.user_id,
       case when new.pay_status = 'pending' then 'Rezervace čeká na platbu' else 'Rezervace potvrzena ✔' end,
       coalesce(t.title, t.type, 'Trénink') || ' · ' || push_when(t.starts_at) ||
         case when new.pay_status = 'pending' then '. Zaplať QR kódem v aplikaci, jinak se místo uvolní.' else '' end,
       '#moje', 'b-' || new.id);
    if not is_adm then
      insert into push_outbox(target, title, body, url, tag) values
        ('admins', 'Nová rezervace', coalesce(new.name, 'Klient') || (case when new.seats > 1 then ' (' || new.seats || ' místa)' else '' end) || ' · ' || coalesce(t.title, t.type, 'Trénink') || ' ' || push_when(t.starts_at) || case when new.pay_status = 'pending' then ' · čeká na platbu' when new.pay_status = 'full_service' then ' · full service' else '' end, '#sprava', 'a-' || new.id);
    end if;
    return new;
  else
    select * into t from trainings where id = old.training_id;
    if t.id is null or t.starts_at < now() or coalesce(t.cancelled, false) then return old; end if;
    if old.user_id is not null and not exists (select 1 from admins where user_id = old.user_id) then
      insert into push_outbox(target, title, body, url, tag) values
        ('admins', case when old.pay_status = 'pending' and old.pay_until < now() then 'Nezaplaceno, místo uvolněno' else 'Odhlášení z tréninku' end,
         coalesce(old.name, 'Klient') || ' · ' || coalesce(t.title, t.type, 'Trénink') || ' ' || push_when(t.starts_at) || case when old.pay_status = 'paid' then ' · vrátit ' || coalesce(old.unit_price, 0) * old.seats || ' Kč' else '' end, '#sprava', 'd-' || old.id);
    end if;
    if push_booked(t.id) < t.capacity and push_booked(t.id) + old.seats >= t.capacity then
      insert into push_outbox(target, training_id, title, body, url, tag) values
        ('clients', t.id, 'Uvolnilo se místo!', coalesce(t.title, t.type, 'Trénink') || ' · ' || push_when(t.starts_at) || '. Kdo dřív přijde…', '?t=' || t.id || '#rozpis', 'f-' || t.id);
    end if;
    return old;
  end if;
end $$;

-- Potvrzovací e-mail až po zaplacení.
create or replace function public.mail_queue()
returns table (booking_id uuid, kind text, email text, name text, seats integer, title text, type text, coach text, price text, starts_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path = public, auth as $$
  select b.id, 'confirm', u.email::text, b.name, b.seats, t.title, t.type, t.coach, t.price, t.starts_at, t.ends_at
  from public.bookings b join public.trainings t on t.id = b.training_id join auth.users u on u.id = b.user_id
  where b.confirm_sent_at is null and b.pay_status <> 'pending' and not t.cancelled and t.starts_at > now() and u.email is not null
  union all
  select b.id, 'remind', u.email::text, b.name, b.seats, t.title, t.type, t.coach, t.price, t.starts_at, t.ends_at
  from public.bookings b join public.trainings t on t.id = b.training_id join auth.users u on u.id = b.user_id
  where b.confirm_sent_at is not null and b.remind_sent_at is null and not t.cancelled
    and t.starts_at > now() + interval '2 hours' and t.starts_at <= now() + interval '48 hours' and u.email is not null
  limit 50;
$$;

-- Stáj: rezervace i se stavem platby.
drop function if exists public.stable_trainings(timestamptz, timestamptz);
create or replace function public.stable_trainings(p_from timestamptz, p_to timestamptz)
returns table (booking_id uuid, user_id uuid, name text, phone text, seats int, note text,
               training_id uuid, starts_at timestamptz, ends_at timestamptz, type text, title text, coach text,
               cancelled boolean, stars int, comment text, pay_status text, amount int)
language sql stable security definer set search_path = public as $$
  select b.id, b.user_id, b.name, b.phone, b.seats, b.note,
         t.id, t.starts_at, t.ends_at, t.type, t.title, t.coach, t.cancelled, r.stars, r.comment,
         b.pay_status, coalesce(b.unit_price, public.price_czk(t.price), 0) * b.seats
  from public.bookings b
  join public.trainings t on t.id = b.training_id
  left join public.ratings r on r.booking_id = b.id
  where public.is_admin() and t.starts_at >= p_from and t.starts_at < p_to
  order by t.starts_at;
$$;

-- Rezervace bez účtu vypnuté.
revoke all on function public.book(text, uuid, text, text, int, text) from public, anon, authenticated;
revoke all on function public.cancel_booking(text, uuid) from public, anon, authenticated;

grant usage on sequence public.booking_vs_seq to authenticated;
revoke all on function public.my_payments() from public, anon;
revoke all on function public.admin_payments() from public, anon;
revoke all on function public.mark_paid(uuid) from public, anon;
revoke all on function public.release_unpaid() from public, anon, authenticated;
revoke all on function public.is_full_service(uuid) from public, anon, authenticated;
revoke all on function public.stable_trainings(timestamptz, timestamptz) from public, anon;
grant execute on function public.my_payments() to authenticated;
grant execute on function public.admin_payments() to authenticated;
grant execute on function public.mark_paid(uuid) to authenticated;
grant execute on function public.stable_trainings(timestamptz, timestamptz) to authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'release-unpaid';
select cron.schedule('release-unpaid', '*/5 * * * *', 'select public.release_unpaid();');
