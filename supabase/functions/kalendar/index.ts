// Kalendářový odběr (iCal) všech vypsaných tréninků a kurzů z aplikace.
// Přidává se do Google Kalendáře jako „Z adresy URL“; Google si ho sám pravidelně obnovuje.
// Adresa je chráněná tajným klíčem (?k=…), který je v tabulce app_settings (ics_token).
// Obsahuje jen termíny a obsazenost, žádná jména ani telefony klientů.
import { createClient } from "npm:@supabase/supabase-js@2";

const APP = "https://serbousekpatrik-hub.github.io/TR-NINKY-V-PITLAND.CZ/";
const PLACE = "Pitland, Ringhofferova 115/1, Praha 5 – Zličín";
const esc = (s: string) => String(s ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const dt = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
// řádky iCal max. 75 bajtů – zalomíme bezpečně po 60 znacích
const fold = (l: string) => { const out: string[] = []; let s = l; while (s.length > 60) { out.push(s.slice(0, 60)); s = " " + s.slice(60); } out.push(s); return out.join("\r\n"); };

Deno.serve(async (req) => {
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const k = new URL(req.url).searchParams.get("k") || "";
  const { data: tok } = await db.from("app_settings").select("value").eq("key", "ics_token").maybeSingle();
  if (!tok?.value || k !== tok.value) return new Response("Not found", { status: 404 });

  const from = new Date(Date.now() - 60 * 864e5).toISOString();
  const { data: rows, error } = await db.rpc("schedule", { p_token: null, p_from: from });
  if (error) return new Response("Chyba: " + error.message, { status: 500 });

  const now = dt(new Date().toISOString());
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Pitland//Treninky//CS", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:Pitland tréninky", "X-WR-TIMEZONE:Europe/Prague", "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"];
  for (const t of rows || []) {
    if (t.cancelled) continue;
    const name = [t.type, t.title].filter(Boolean).join(" – ") || "Trénink";
    const full = t.booked >= t.capacity;
    const summary = `🏍️ ${name} (${t.booked}/${t.capacity}${full ? " plno" : ""})`;
    const desc = `Obsazeno ${t.booked} z ${t.capacity}.` + (t.coach ? ` Trenér: ${t.coach}.` : "") + (t.price ? ` ${t.price}.` : "") + `\nDetail a rezervace: ${APP}?t=${t.id}#rozpis`;
    lines.push("BEGIN:VEVENT", `UID:${t.id}@pitland-treninky`, `DTSTAMP:${now}`, `DTSTART:${dt(t.starts_at)}`, `DTEND:${dt(t.ends_at)}`,
      fold(`SUMMARY:${esc(summary)}`), fold(`DESCRIPTION:${esc(desc)}`), fold(`LOCATION:${esc(PLACE)}`), `URL:${APP}?t=${t.id}`, "TRANSP:OPAQUE", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return new Response(lines.join("\r\n") + "\r\n", { headers: { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "max-age=300" } });
});
