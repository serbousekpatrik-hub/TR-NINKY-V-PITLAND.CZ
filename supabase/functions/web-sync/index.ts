// Stáhne termíny kurzů ze serbousek.eu/kurzy a zapíše je do aplikace (public.web_sync).
// Spouští se každých 10 minut (pg_cron). Nic na webu nemění, jen čte veřejný kalendář.
import { createClient } from "npm:@supabase/supabase-js@2";

const SITE = "https://serbousek.eu";
const FN = "906bcf68a3a58eab18b30c6e81779232a4d564015a557159ccacc68c838ece9d";

type Ev = { id: string; product: string; startsAt: string; endsAt: string; price: number | null; capacity: number; free: number };

// Dekodér formátu, ve kterém web posílá data (seroval JSON).
function decode(n: any): any {
  if (n === null || typeof n !== "object") return n;
  switch (n.t) {
    case 0: case 1: return n.s;
    case 2: return n.s === 2 ? true : n.s === 3 ? false : null;
    case 9: return (n.a || []).map(decode);
    case 10: case 11: { const o: any = {}; (n.p?.k || []).forEach((k: string, i: number) => { o[k] = decode(n.p.v[i]); }); return o; }
    default: return null;
  }
}

function fromData(products: any[], events: any[]): Ev[] {
  const names: Record<string, string> = {};
  for (const p of products || []) names[p.id] = p.translations?.cs?.name || "Trénink";
  return (events || []).map((e: any) => ({ id: e.id, product: names[e.productId] || "Trénink", startsAt: e.startsAt, endsAt: e.endsAt, price: e.price ?? null, capacity: e.capacity, free: e.free }));
}

async function month(m: string): Promise<Ev[]> {
  const payload = { t: { t: 10, i: 0, p: { k: ["data"], v: [{ t: 10, i: 1, p: { k: ["month"], v: [{ t: 1, s: m }] }, o: 0 }] }, o: 0 }, f: 127, m: [] };
  const r = await fetch(`${SITE}/_serverFn/${FN}?payload=${encodeURIComponent(JSON.stringify(payload))}`);
  if (!r.ok) throw new Error("serverFn " + r.status);
  const res = decode(JSON.parse(await r.text()))?.result;
  if (!res || res.status !== "ok") throw new Error("serverFn bad result");
  return fromData(res.products, res.events);
}

// Záloha, kdyby se adresa výše po úpravě webu změnila: data přímo ze stránky /kurzy.
async function page(): Promise<Ev[]> {
  const h = await (await fetch(`${SITE}/kurzy`)).text();
  const names: Record<string, string> = {};
  for (const m of h.matchAll(/\{id:"([0-9a-f-]{36})",translations:\$R\[\d+\]=\{cs:\$R\[\d+\]=\{name:"((?:[^"\\]|\\.)*)"/g)) names[m[1]] = JSON.parse(`"${m[2]}"`);
  const out: Ev[] = [];
  for (const m of h.matchAll(/\{id:"([0-9a-f-]{36})",productId:"([0-9a-f-]{36})",startsAt:"([^"]+)",endsAt:"([^"]+)",price:(\d+),currency:"[A-Z]+",capacity:(\d+),free:(\d+),bookable:(!0|!1)\}/g))
    out.push({ id: m[1], product: names[m[2]] || "Trénink", startsAt: m[3], endsAt: m[4], price: +m[5], capacity: +m[6], free: +m[7] });
  return out;
}

Deno.serve(async () => {
  const now = new Date(), all = new Map<string, Ev>();
  let source = "serverFn";
  try {
    for (let i = 0; i < 3; i++) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
      for (const e of await month(d.toISOString().slice(0, 7))) all.set(e.id, e);
    }
  } catch (_) {
    source = "page";
    for (const e of await page()) all.set(e.id, e);
  }
  const events = [...all.values()].filter((e) => new Date(e.endsAt) > now);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data, error } = await sb.rpc("web_sync", { p_events: events });
  const body = { source, fetched: events.length, result: data, error: error?.message ?? null };
  return new Response(JSON.stringify(body), { status: error ? 500 : 200, headers: { "content-type": "application/json" } });
});
