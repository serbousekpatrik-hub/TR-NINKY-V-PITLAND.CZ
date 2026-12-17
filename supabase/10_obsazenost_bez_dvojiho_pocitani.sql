-- Obsazenost = klienti z aplikace + větší z (obsazeno na webu, ručně zapsaní trenérem v aplikaci).
-- Ručně zapsané trenér obvykle zapíše i na web, takže se nesčítají dvakrát.
-- Použito v: taken(), push_booked(), book(), join_training(), schedule(). Nasazeno 17. 12. 2026.
create or replace function public.taken(p_training uuid) returns int language sql stable security definer set search_path = public as $$
  select coalesce((select sum(seats) from bookings where training_id = p_training and user_id is not null), 0)::int
       + greatest(coalesce((select web_booked from trainings where id = p_training), 0),
                  coalesce((select sum(seats) from bookings where training_id = p_training and user_id is null), 0)::int);
$$;
-- (book, join_training a schedule: kontrola kapacity přes public.taken(); schedule počítá stejně a
--  „N z webu“ ukazuje jen web_booked minus ručně zapsaní.)
