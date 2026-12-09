-- Pitland tréninky, krok 3: upozornění trenérovi na nové rezervace (přes aplikaci ntfy).
-- Do zprávy nejde jméno ani telefon klienta, jen trénink a obsazenost.
create extension if not exists pg_net with schema extensions;

create table if not exists public.app_settings (key text primary key, value text not null);
alter table public.app_settings enable row level security;
insert into public.app_settings(key, value) values ('ntfy_topic', 'pitland-0075b5792682')
  on conflict (key) do update set value = excluded.value;

create or replace function public.notify_new_booking() returns trigger
language plpgsql security definer set search_path = public as $$
declare t public.trainings; topic text; msg text;
begin
  select value into topic from public.app_settings where key = 'ntfy_topic';
  if topic is null or topic = '' then return new; end if;
  select * into t from public.trainings where id = new.training_id;
  msg := coalesce(nullif(t.title, ''), 'Trénink') || ', '
    || to_char(t.starts_at at time zone 'Europe/Prague', 'DD. MM. HH24:MI')
    || E'\nObsazeno: ' || (select coalesce(sum(seats),0) from public.bookings where training_id = new.training_id) || '/' || t.capacity;
  perform net.http_post(
    url := 'https://ntfy.sh/',
    body := jsonb_build_object('topic', topic, 'title', 'Nová rezervace', 'message', msg, 'tags', jsonb_build_array('motorcycle'), 'priority', 4),
    headers := '{"Content-Type":"application/json"}'::jsonb
  );
  return new;
exception when others then
  return new; -- rezervace nikdy nespadne kvůli upozornění
end $$;

drop trigger if exists bookings_notify on public.bookings;
create trigger bookings_notify after insert on public.bookings
  for each row execute function public.notify_new_booking();

-- Zkušební upozornění hned po spuštění:
select net.http_post(url := 'https://ntfy.sh/',
  body := jsonb_build_object('topic','pitland-0075b5792682','title','Pitland tréninky','message','Upozornění na rezervace fungují','tags',jsonb_build_array('motorcycle')),
  headers := '{"Content-Type":"application/json"}'::jsonb);
