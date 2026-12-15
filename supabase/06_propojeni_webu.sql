-- Pitland tréninky, krok 6: propojení s kalendářem kurzů na serbousek.eu.
-- Termíny z webu se stahují do aplikace a rezervace z webu ubírají místa i v aplikaci.
-- Jde pustit opakovaně.

alter table public.trainings add column if not exists web_event_id text;
alter table public.trainings add column if not exists web_booked int not null default 0;
alter table public.trainings add column if not exists web_synced_at timestamptz;
create unique index if not exists trainings_web_event_uniq on public.trainings (web_event_id) where web_event_id is not null;

-- Rozpis: obsazenost = rezervace z aplikace + rezervace z webu (bez jmen).
create or replace function public.schedule(p_token text default null, p_from timestamptz default now() - interval '12 hours')
returns table (
  id uuid, starts_at timestamptz, ends_at timestamptz, type text, title text, coach text,
  capacity int, price text, note text, cancelled boolean,
  booked int, attendees text[], my_booking uuid, my_seats int
)
language sql stable security definer set search_path = public as $$
  select t.id, t.starts_at, t.ends_at, t.type, t.title, t.coach, t.capacity, t.price, t.note, t.cancelled,
    (coalesce(sum(b.seats), 0) + t.web_booked)::int,
    coalesce(array_agg(public.short_name(b.name) || case when b.seats > 1 then ' +' || (b.seats - 1) else '' end
                       order by b.created_at) filter (where b.id is not null), '{}')
      || case when t.web_booked > 0 then array[t.web_booked || ' z webu'] else '{}'::text[] end,
    (array_agg(b.id) filter (where (b.user_id is not null and b.user_id = auth.uid()) or b.owner_hash = public.token_hash(p_token)))[1],
    (array_agg(b.seats) filter (where (b.user_id is not null and b.user_id = auth.uid()) or b.owner_hash = public.token_hash(p_token)))[1]
  from public.trainings t
  left join public.bookings b on b.training_id = t.id
  where t.ends_at >= p_from
  group by t.id
  order by t.starts_at;
$$;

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
  if used + t.web_booked + p_seats > t.capacity then raise exception 'full'; end if;
  insert into public.bookings (training_id, user_id, name, phone, seats)
  values (p_training, auth.uid(), p.name, p.phone, p_seats)
  returning id into bid;
  return bid;
end $$;

-- Starší rezervace přes odkaz: také počítá s místy z webu.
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
  if used + t.web_booked + p_seats > t.capacity then raise exception 'full'; end if;
  insert into public.bookings (training_id, owner_hash, name, phone, seats, note)
  values (p_training, h, trim(p_name), coalesce(trim(p_phone), ''), p_seats, coalesce(trim(p_note), ''))
  returning id into bid;
  return bid;
end $$;

-- Volá ji jen stahovací funkce (service role). p_events: [{id, product, startsAt, endsAt, price, capacity, free, bookable}]
create or replace function public.web_sync(p_events jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  e jsonb; tid uuid; ty text; nm text; st timestamptz; en timestamptz; cap int; fr int;
  n_new int := 0; n_upd int := 0; n_skip int := 0;
begin
  for e in select * from jsonb_array_elements(coalesce(p_events, '[]'::jsonb)) loop
    nm := trim(e->>'product');
    if nm ~* '(voln[ýé] j[ií]zd|silvestr)' then n_skip := n_skip + 1; continue; end if;
    ty := case when nm ~* 'trial' then 'Trialka' else 'Epit' end;
    st := (e->>'startsAt')::timestamptz; en := (e->>'endsAt')::timestamptz;
    cap := greatest(1, least(200, (e->>'capacity')::int));
    fr := greatest(0, (e->>'free')::int);
    select id into tid from public.trainings where web_event_id = e->>'id';
    if tid is null then
      -- Termín, který už v aplikaci je (zapsaný ručně), jen propojíme.
      select id into tid from public.trainings
       where web_event_id is null and type = ty and abs(extract(epoch from starts_at - st)) <= 3600
         and starts_at::date = st::date
       order by abs(extract(epoch from starts_at - st)) limit 1;
      if tid is not null then update public.trainings set web_event_id = e->>'id' where id = tid; end if;
    end if;
    if tid is null then
      insert into public.trainings (starts_at, ends_at, type, title, coach, capacity, price, note, web_event_id, web_booked, web_synced_at)
      values (st, en, ty, nm, 'Paťas', cap,
              case when (e->>'price') is not null then replace(to_char(((e->>'price')::numeric / 100), 'FM999G999'), ',', ' ') || ' Kč' else '' end,
              '', e->>'id', greatest(0, cap - fr), now());
      n_new := n_new + 1;
    else
      update public.trainings set starts_at = st, ends_at = en,
             web_booked = greatest(0, (e->>'capacity')::int - fr), web_synced_at = now()
       where id = tid;
      n_upd := n_upd + 1;
    end if;
  end loop;
  return jsonb_build_object('new', n_new, 'updated', n_upd, 'skipped', n_skip);
end $$;

revoke all on function public.web_sync(jsonb) from public, anon, authenticated;
grant execute on function public.web_sync(jsonb) to service_role;
