-- Pitland tréninky, krok 8: e-mail s potvrzením rezervace a připomínka 48 hodin před tréninkem.
-- E-maily dostanou jen klienti s účtem (ruční zápisy trenéra nemají e-mail). Jde pustit opakovaně.

alter table public.bookings add column if not exists confirm_sent_at timestamptz;
alter table public.bookings add column if not exists remind_sent_at timestamptz;
create table if not exists public.app_settings (key text primary key, value text not null);
-- Dosavadní rezervace už potvrzení nedostanou, připomínku 48 h předem ano.
update public.bookings set confirm_sent_at = now()
 where confirm_sent_at is null
   and not exists (select 1 from public.app_settings where key = 'mail_queue_started');
insert into public.app_settings(key, value) values ('mail_queue_started', now()::text) on conflict (key) do nothing;

-- Co je potřeba poslat (volá jen odesílací funkce se service role).
create or replace function public.mail_queue()
returns table (booking_id uuid, kind text, email text, name text, seats int,
               title text, type text, coach text, price text, starts_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path = public, auth as $$
  select b.id, 'confirm', u.email::text, b.name, b.seats, t.title, t.type, t.coach, t.price, t.starts_at, t.ends_at
  from public.bookings b join public.trainings t on t.id = b.training_id join auth.users u on u.id = b.user_id
  where b.confirm_sent_at is null and not t.cancelled and t.starts_at > now() and u.email is not null
  union all
  select b.id, 'remind', u.email::text, b.name, b.seats, t.title, t.type, t.coach, t.price, t.starts_at, t.ends_at
  from public.bookings b join public.trainings t on t.id = b.training_id join auth.users u on u.id = b.user_id
  where b.confirm_sent_at is not null and b.remind_sent_at is null and not t.cancelled
    and t.starts_at > now() + interval '2 hours' and t.starts_at <= now() + interval '48 hours' and u.email is not null
  limit 50;
$$;

create or replace function public.mail_mark(p_booking uuid, p_kind text)
returns void
language sql security definer set search_path = public as $$
  update public.bookings set
    confirm_sent_at = case when p_kind = 'confirm' then now() else confirm_sent_at end,
    -- Rezervace méně než 48 h předem: potvrzení stačí, připomínka už nepřijde.
    remind_sent_at = case when p_kind = 'remind' then now()
                          when p_kind = 'confirm' and (select starts_at from public.trainings where id = bookings.training_id) <= now() + interval '48 hours' then now()
                          else remind_sent_at end
  where id = p_booking;
$$;

revoke all on function public.mail_queue() from public, anon, authenticated;
revoke all on function public.mail_mark(uuid, text) from public, anon, authenticated;
grant execute on function public.mail_queue() to service_role;
grant execute on function public.mail_mark(uuid, text) to service_role;

-- Hned po nové rezervaci z aplikace zavolat odesílání (potvrzení přijde do minuty).
create extension if not exists pg_net;
create or replace function public.booking_mail_kick() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.user_id is not null then
    perform net.http_post(
      url := 'https://ativnykoxyvmpopdwrvp.supabase.co/functions/v1/booking-mail',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF0aXZueWtveHl2bXBvcGR3cnZwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY3MjgxNzAsImV4cCI6MjExMjMwNDE3MH0.wcnMTqmE4dAkFWK8VT8xXxm6WK062R1xuwSYux3lIzk'),
      body := '{}'::jsonb, timeout_milliseconds := 30000);
  end if;
  return new;
end $$;
drop trigger if exists booking_mail_kick on public.bookings;
create trigger booking_mail_kick after insert on public.bookings for each row execute function public.booking_mail_kick();

-- Připomínky (a pojistka pro potvrzení) každých 10 minut.
create extension if not exists pg_cron;
select cron.unschedule('booking-mail') where exists (select 1 from cron.job where jobname = 'booking-mail');
select cron.schedule('booking-mail', '*/10 * * * *', $c$
  select net.http_post(
    url := 'https://ativnykoxyvmpopdwrvp.supabase.co/functions/v1/booking-mail',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF0aXZueWtveHl2bXBvcGR3cnZwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY3MjgxNzAsImV4cCI6MjExMjMwNDE3MH0.wcnMTqmE4dAkFWK8VT8xXxm6WK062R1xuwSYux3lIzk'),
    body := '{}'::jsonb, timeout_milliseconds := 30000);
$c$);
