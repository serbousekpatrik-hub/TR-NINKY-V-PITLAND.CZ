-- Push oznámení přímo v aplikaci (Web Push).
-- Klíč VAPID (soukromý) se ukládá zvlášť do private.vapid, NENÍ v repozitáři.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.vapid(id int primary key default 1 check (id = 1), public_key text not null, private_key text not null, subject text not null);

create table if not exists public.push_subs(
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  p256dh text not null, auth text not null,
  created_at timestamptz not null default now());
alter table public.push_subs enable row level security;

create table if not exists public.push_outbox(
  id bigserial primary key,
  target text not null check (target in ('user','admins','clients')),
  user_id uuid, training_id uuid,
  title text not null, body text not null, url text, tag text,
  created_at timestamptz not null default now(), sent_at timestamptz, result text);
alter table public.push_outbox enable row level security;
create index if not exists push_outbox_unsent on public.push_outbox(id) where sent_at is null;

alter table public.bookings add column if not exists push_remind_at timestamptz;

-- Klient si uloží / zruší odběr oznámení
create or replace function public.save_push_sub(p_endpoint text, p_p256dh text, p_auth text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Nejdřív se přihlas.'; end if;
  insert into push_subs(endpoint, user_id, p256dh, auth) values (p_endpoint, auth.uid(), p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
end $$;
create or replace function public.delete_push_sub(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from push_subs where endpoint = p_endpoint and user_id = auth.uid();
$$;
revoke all on function public.save_push_sub(text,text,text), public.delete_push_sub(text) from public, anon;
grant execute on function public.save_push_sub(text,text,text), public.delete_push_sub(text) to authenticated;

-- Pomocné: hezké datum
create or replace function public.push_when(t timestamptz) returns text language sql immutable as $$
  select (array['ne','po','út','st','čt','pá','so'])[extract(dow from t at time zone 'Europe/Prague')::int + 1]
    || ' ' || to_char(t at time zone 'Europe/Prague', 'FMDD. FMMM. "v" HH24:MI');
$$;
create or replace function public.push_booked(p_training uuid) returns int language sql stable security definer set search_path = public as $$
  select coalesce((select sum(seats) from bookings where training_id = p_training), 0)::int
       + coalesce((select web_booked from trainings where id = p_training), 0);
$$;

-- Fronta pro rozesílací funkci (jen service_role)
create or replace function public.push_config() returns json language sql stable security definer set search_path = private as $$
  select json_build_object('public_key', public_key, 'private_key', private_key, 'subject', subject) from private.vapid where id = 1;
$$;
create or replace function public.push_queue()
returns table(id bigint, title text, body text, url text, tag text, endpoint text, p256dh text, auth text)
language sql stable security definer set search_path = public as $$
  select o.id, o.title, o.body, o.url, o.tag, s.endpoint, s.p256dh, s.auth
  from push_outbox o
  join push_subs s on
       (o.target = 'user' and s.user_id = o.user_id)
    or (o.target = 'admins' and s.user_id in (select user_id from admins))
    or (o.target = 'clients' and s.user_id not in (select user_id from admins)
        and (o.training_id is null or not exists (select 1 from bookings b where b.training_id = o.training_id and b.user_id = s.user_id)))
  where o.sent_at is null and o.created_at > now() - interval '1 day'
  order by o.id limit 500;
$$;
create or replace function public.push_done(p_ids bigint[], p_dead text[], p_result text)
returns void language plpgsql security definer set search_path = public as $$
begin
  update push_outbox set sent_at = now(), result = p_result where id = any(p_ids);
  -- staré nebo prázdné položky (bez odběratelů) taky uzavřeme
  update push_outbox set sent_at = now(), result = coalesce(result, 'bez odběratelů') where sent_at is null and created_at < now() - interval '1 minute' and id <> all(p_ids);
  delete from push_subs where endpoint = any(p_dead);
end $$;
revoke all on function public.push_config(), public.push_queue(), public.push_done(bigint[],text[],text) from public, anon, authenticated;
grant execute on function public.push_config(), public.push_queue(), public.push_done(bigint[],text[],text) to service_role;

-- Spouštěče, které plní frontu
create or replace function public.push_on_booking() returns trigger language plpgsql security definer set search_path = public as $$
declare t trainings; who text; is_adm boolean;
begin
  if tg_op = 'INSERT' then
    if new.user_id is null then return new; end if;
    select * into t from trainings where id = new.training_id;
    is_adm := exists (select 1 from admins where user_id = new.user_id);
    insert into push_outbox(target, user_id, title, body, url, tag) values
      ('user', new.user_id, 'Rezervace potvrzena ✔', coalesce(t.title, t.type, 'Trénink') || ' · ' || push_when(t.starts_at), '#moje', 'b-' || new.id);
    if not is_adm then
      insert into push_outbox(target, title, body, url, tag) values
        ('admins', 'Nová rezervace', coalesce(new.name, 'Klient') || (case when new.seats > 1 then ' (' || new.seats || ' místa)' else '' end) || ' · ' || coalesce(t.title, t.type, 'Trénink') || ' ' || push_when(t.starts_at), '#sprava', 'a-' || new.id);
    end if;
    return new;
  else -- DELETE
    select * into t from trainings where id = old.training_id;
    if t.id is null or t.starts_at < now() or coalesce(t.cancelled, false) then return old; end if;
    if old.user_id is not null and not exists (select 1 from admins where user_id = old.user_id) then
      insert into push_outbox(target, title, body, url, tag) values
        ('admins', 'Odhlášení z tréninku', coalesce(old.name, 'Klient') || ' · ' || coalesce(t.title, t.type, 'Trénink') || ' ' || push_when(t.starts_at), '#sprava', 'd-' || old.id);
    end if;
    if push_booked(t.id) < t.capacity and push_booked(t.id) + old.seats >= t.capacity then
      insert into push_outbox(target, training_id, title, body, url, tag) values
        ('clients', t.id, 'Uvolnilo se místo!', coalesce(t.title, t.type, 'Trénink') || ' · ' || push_when(t.starts_at) || '. Kdo dřív přijde…', '?t=' || t.id || '#rozpis', 'f-' || t.id);
    end if;
    return old;
  end if;
end $$;
drop trigger if exists push_on_booking_ins on public.bookings;
drop trigger if exists push_on_booking_del on public.bookings;
create trigger push_on_booking_ins after insert on public.bookings for each row execute function public.push_on_booking();
create trigger push_on_booking_del after delete on public.bookings for each row execute function public.push_on_booking();

create or replace function public.push_on_training() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.starts_at > now() and not coalesce(new.cancelled, false) then
    insert into push_outbox(target, training_id, title, body, url, tag) values
      ('clients', new.id, 'Nový trénink v rozpisu', coalesce(new.title, new.type, 'Trénink') || ' · ' || push_when(new.starts_at), '?t=' || new.id || '#rozpis', 'n-' || new.id);
  end if;
  return new;
end $$;
drop trigger if exists push_on_training_ins on public.trainings;
create trigger push_on_training_ins after insert on public.trainings for each row execute function public.push_on_training();

-- Připomínka 24 h předem (jen u rezervací udělaných dřív než 24 h před tréninkem)
create or replace function public.push_reminders() returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with due as (
    update bookings b set push_remind_at = now()
    from trainings t
    where t.id = b.training_id and b.user_id is not null and b.push_remind_at is null and not coalesce(t.cancelled, false)
      and t.starts_at > now() + interval '1 hour' and t.starts_at <= now() + interval '24 hours'
      and b.created_at < t.starts_at - interval '24 hours'
    returning b.id, b.user_id, t.title, t.type, t.starts_at)
  insert into push_outbox(target, user_id, title, body, url, tag)
  select 'user', user_id, 'Zítra trénink 🏁', coalesce(title, type, 'Trénink') || ' · ' || push_when(starts_at) || '. Nemůžeš? Odhlas se v aplikaci.', '#moje', 'r-' || id from due;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.push_reminders() from public, anon, authenticated;

-- Hned po vložení do fronty zavoláme rozesílací funkci
create or replace function public.push_kick() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
    url := 'https://ativnykoxyvmpopdwrvp.supabase.co/functions/v1/push-send',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF0aXZueWtveHl2bXBvcGR3cnZwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY3MjgxNzAsImV4cCI6MjExMjMwNDE3MH0.wcnMTqmE4dAkFWK8VT8xXxm6WK062R1xuwSYux3lIzk'),
    body := '{}'::jsonb, timeout_milliseconds := 30000);
  return null;
end $$;
drop trigger if exists push_kick on public.push_outbox;
create trigger push_kick after insert on public.push_outbox for each statement execute function public.push_kick();

select cron.unschedule('push-send') where exists (select 1 from cron.job where jobname = 'push-send');
select cron.schedule('push-send', '*/10 * * * *', $c$ select public.push_reminders(); $c$);
