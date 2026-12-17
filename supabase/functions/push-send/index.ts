// Rozesílá push oznámení z fronty push_outbox na telefony klientů a trenéra.
// Spouští se hned po vložení do fronty (trigger push_kick) a každých 10 minut (cron push-send).
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

Deno.serve(async () => {
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: cfg, error: e1 } = await db.rpc("push_config");
  if (e1 || !cfg) return Response.json({ error: e1?.message || "chybí VAPID klíče" }, { status: 500 });
  webpush.setVapidDetails(cfg.subject, cfg.public_key, cfg.private_key);

  const { data: rows, error: e2 } = await db.rpc("push_queue");
  if (e2) return Response.json({ error: e2.message }, { status: 500 });

  const ids = new Set<number>(), dead: string[] = [];
  let ok = 0, fail = 0;
  await Promise.all((rows || []).map(async (r: any) => {
    ids.add(r.id);
    const payload = JSON.stringify({ title: r.title, body: r.body, url: r.url || "#rozpis", tag: r.tag || undefined });
    try {
      await webpush.sendNotification({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, payload, { TTL: 24 * 3600, urgency: "high" });
      ok++;
    } catch (err: any) {
      fail++;
      if (err?.statusCode === 404 || err?.statusCode === 410) dead.push(r.endpoint);
      console.error("push", err?.statusCode, err?.body || err?.message);
    }
  }));
  const { error: e3 } = await db.rpc("push_done", { p_ids: [...ids], p_dead: dead, p_result: `ok ${ok}, chyba ${fail}` });
  return Response.json({ messages: ids.size, sent: ok, failed: fail, removed: dead.length, error: e3?.message });
});
