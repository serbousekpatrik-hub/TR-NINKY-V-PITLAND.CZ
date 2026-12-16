// Posílá klientům aplikace potvrzení rezervace a připomínku 48 h před tréninkem.
// Odesílá přes Gmail (GMAIL_USER + GMAIL_APP_PASSWORD), nebo přes Resend (RESEND_API_KEY).
// Spouští se hned po nové rezervaci a každých 10 minut. Bez nastavení nic neposílá.
import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";

const APP = Deno.env.get("APP_URL") || "https://serbousekpatrik-hub.github.io/TR-NINKY-V-PITLAND.CZ/";
const FROM = Deno.env.get("MAIL_FROM") || "Paťas – tréninky <treninky@serbousek.eu>";
const REPLY = Deno.env.get("MAIL_REPLY_TO") || "patrik@serbousek.eu";
const PLACE = "Pitland, Ringhofferova 115/1, Praha 5 – Zličín";
const TZ = "Europe/Prague";

type Job = { booking_id: string; kind: "confirm" | "remind"; email: string; name: string; seats: number; title: string; type: string; coach: string; price: string; starts_at: string; ends_at: string };

const day = new Intl.DateTimeFormat("cs-CZ", { weekday: "long", day: "numeric", month: "numeric", year: "numeric", timeZone: TZ });
const hm = new Intl.DateTimeFormat("cs-CZ", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
const esc = (s: string) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const gdate = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

function gcal(j: Job) {
  const p = new URLSearchParams({ action: "TEMPLATE", text: `${j.title || "Trénink"} – Pitland`, details: `Trénink s Paťasem. Rezervace: ${APP}`, location: PLACE, ctz: TZ });
  return "https://calendar.google.com/calendar/render?" + p.toString() + `&dates=${gdate(j.starts_at)}/${gdate(j.ends_at)}`;
}

function mail(j: Job) {
  const s = new Date(j.starts_at), e = new Date(j.ends_at);
  const when = `${day.format(s)}, ${hm.format(s)}–${hm.format(e)}`;
  const first = (j.name || "").trim().split(/\s+/)[0] || "";
  const remind = j.kind === "remind";
  const subject = remind ? `Za dva dny máš trénink: ${when}` : `Rezervace potvrzena: ${j.title || "trénink"}, ${when}`;
  const lead = remind ? `připomínám, že za dva dny máš trénink.` : `máš místo na tréninku. Platí se až na místě.`;
  const btn = (href: string, label: string, bg: string, fg: string) => `<a href="${href}" style="display:inline-block;background:${bg};color:${fg};text-decoration:none;font-weight:700;padding:12px 18px;border-radius:8px;margin:4px 8px 4px 0">${label}</a>`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#15191e;max-width:520px">
<p>Ahoj${first ? " " + esc(first) : ""},</p><p>${lead}</p>
<div style="border:1px solid #d6d8dc;border-radius:10px;padding:14px 16px;margin:16px 0">
<div style="font-size:18px;font-weight:700">${esc(j.title || "Trénink")}</div>
<div style="font-size:17px;margin-top:4px"><b>${esc(when)}</b></div>
<div style="color:#555;margin-top:4px">${esc(PLACE)}${j.coach ? " · trenér " + esc(j.coach) : ""}${j.seats > 1 ? " · " + j.seats + " místa" : ""}${j.price ? " · " + esc(j.price) : ""}</div></div>
<p>${remind ? "" : btn(gcal(j), "Přidat do Google kalendáře", "#f2b705", "#1b1600")}${btn(APP + "#moje", "Moje tréninky", "#15191e", "#ffffff")}</p>
<p style="color:#555">Kdyby ses nemohl, odhlas se prosím v aplikaci v Moje tréninky, ať místo může dostat někdo jiný.</p>
<p>Těším se,<br>Paťas</p></div>`;
  const text = `Ahoj${first ? " " + first : ""},\n${lead}\n\n${j.title || "Trénink"}\n${when}\n${PLACE}\n\n${remind ? "" : "Přidat do Google kalendáře: " + gcal(j) + "\n"}Moje tréninky: ${APP}#moje\n\nKdyby ses nemohl, odhlas se prosím v aplikaci.\nPaťas`;
  return { subject, html, text };
}

Deno.serve(async () => {
  const key = Deno.env.get("RESEND_API_KEY");
  const guser = Deno.env.get("GMAIL_USER"), gpass = Deno.env.get("GMAIL_APP_PASSWORD");
  if (!key && !(guser && gpass)) return new Response(JSON.stringify({ skipped: "odesílání není nastavené" }), { headers: { "content-type": "application/json" } });
  const smtp = !key ? nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user: guser, pass: gpass!.replace(/\s+/g, "") } }) : null;
  const from = smtp ? `"${Deno.env.get("MAIL_NAME") || "Paťas – tréninky"}" <${guser}>` : FROM;
  const replyTo = smtp ? guser! : REPLY;
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data, error } = await sb.rpc("mail_queue");
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  const done: string[] = [], failed: string[] = [];
  for (const j of (data || []) as Job[]) {
    const m = mail(j);
    let ok = false, why = "";
    try {
      if (smtp) { await smtp.sendMail({ from, to: j.email, replyTo, subject: m.subject, html: m.html, text: m.text }); ok = true; }
      else {
        const r = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ from, to: [j.email], reply_to: replyTo, subject: m.subject, html: m.html, text: m.text }),
        });
        ok = r.ok; if (!ok) why = r.status + " " + (await r.text()).slice(0, 200);
      }
    } catch (e) { why = String((e as Error)?.message || e).slice(0, 200); }
    if (ok) { await sb.rpc("mail_mark", { p_booking: j.booking_id, p_kind: j.kind }); done.push(j.kind); }
    else failed.push(j.kind + " " + why);
  }
  return new Response(JSON.stringify({ via: smtp ? "gmail" : "resend", sent: done.length, failed }), { headers: { "content-type": "application/json" } });
});
