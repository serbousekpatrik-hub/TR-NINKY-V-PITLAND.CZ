-- Pitland tréninky, krok 7: každých 10 minut stáhne termíny ze serbousek.eu do aplikace.
-- (Volá Supabase funkci web-sync. Klíč níže je veřejný klíč aplikace, stejný jako v config.js.)
create extension if not exists pg_net;
create extension if not exists pg_cron;
select cron.unschedule('web-sync') where exists (select 1 from cron.job where jobname = 'web-sync');
select cron.schedule('web-sync', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://ativnykoxyvmpopdwrvp.supabase.co/functions/v1/web-sync',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF0aXZueWtveHl2bXBvcGR3cnZwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY3MjgxNzAsImV4cCI6MjExMjMwNDE3MH0.wcnMTqmE4dAkFWK8VT8xXxm6WK062R1xuwSYux3lIzk'),
    body := '{}'::jsonb, timeout_milliseconds := 30000);
$$);
-- Hned jednou spustit:
select net.http_post(
  url := 'https://ativnykoxyvmpopdwrvp.supabase.co/functions/v1/web-sync',
  headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF0aXZueWtveHl2bXBvcGR3cnZwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY3MjgxNzAsImV4cCI6MjExMjMwNDE3MH0.wcnMTqmE4dAkFWK8VT8xXxm6WK062R1xuwSYux3lIzk'),
  body := '{}'::jsonb, timeout_milliseconds := 30000);
