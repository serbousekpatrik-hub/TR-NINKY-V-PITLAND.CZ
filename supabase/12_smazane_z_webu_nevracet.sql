-- Smazaný trénink, který pochází z webu, se při stahování z webu už nevrací.
create table if not exists public.web_ignored (
  web_event_id text primary key, title text, starts_at timestamptz, deleted_at timestamptz default now());
alter table public.web_ignored enable row level security;

create or replace function public.remember_deleted_web() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.web_event_id is not null then
    insert into public.web_ignored(web_event_id, title, starts_at)
    values (old.web_event_id, old.title, old.starts_at) on conflict do nothing;
  end if;
  return old;
end $$;
create or replace trigger trainings_remember_deleted after delete on public.trainings
  for each row execute function public.remember_deleted_web();

-- Dva termíny 29.12., které PAŤAS smazal 27.12. a stahování je vrátilo.
insert into public.web_ignored(web_event_id, title, starts_at)
select web_event_id, title, starts_at from public.trainings
 where id in ('acd0bfa2-f55a-4bd4-95c5-4bcf4ce9f667', 'a8e10ff6-a111-4bb7-9b63-f9e5f6c1ff74')
on conflict do nothing;

create or replace function public.web_sync(p_events jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  e jsonb; tid uuid; ty text; nm text; st timestamptz; en timestamptz; cap int; fr int; skip boolean;
  n_new int := 0; n_upd int := 0; n_skip int := 0;
begin
  for e in select * from jsonb_array_elements(coalesce(p_events, '[]'::jsonb)) loop
    nm := trim(e->>'product');
    skip := nm ~* '(voln[ýé] j[ií]zd|silvestr)';
    ty := case when nm ~* 'trial' then 'Trialka' else 'Epit' end;
    st := (e->>'startsAt')::timestamptz; en := (e->>'endsAt')::timestamptz;
    cap := greatest(1, least(200, (e->>'capacity')::int));
    fr := greatest(0, (e->>'free')::int);
    tid := null;
    select id into tid from public.trainings where web_event_id = e->>'id';
    -- Termín, který admin v aplikaci smazal, se nevrací.
    if tid is null and exists (select 1 from public.web_ignored w where w.web_event_id = e->>'id') then
      n_skip := n_skip + 1; continue;
    end if;
    if tid is null then
      select id into tid from public.trainings
       where web_event_id is null and type = ty and abs(extract(epoch from starts_at - st)) <= 3600
         and starts_at::date = st::date
       order by abs(extract(epoch from starts_at - st)) limit 1;
      if tid is not null then update public.trainings set web_event_id = e->>'id' where id = tid; end if;
    end if;
    -- Volné jízdy se z webu samy nepřidávají, jen se propojí s ručně zapsaným termínem.
    if tid is null and skip then n_skip := n_skip + 1; continue; end if;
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
select count(*) as ignorovane from public.web_ignored;
