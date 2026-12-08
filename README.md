# Pitland tréninky

Mobilní webová aplikace, kde se klienti zapisují na tréninky. Bez registrace a bez placení předem.

- **Rozpis:** tréninky po dnech, typ, trenér, čas od–do, volná místa, kdo jede (např. „Petr N.“).
- **Rezervace:** jméno, telefon, počet míst. Místo hned ubude a jméno se objeví v seznamu.
- **Moje tréninky:** budoucí rezervace a odhlášení. Rezervace se pamatují v telefonu klienta.
- **Správa:** přihlášení trenéra, přidání a úprava tréninků, kopie na další týden, seznam přihlášených s telefony.

## Jak to funguje

- Statické soubory (`index.html`, `app.js`, `style.css`, `config.js`) jde hostovat kdekoli (Vercel, GitHub Pages).
- Data jsou v Supabase projektu `pitland-treninky` (schéma v `supabase/schema.sql`).
- Kapacitu hlídá databáze (funkce `book`), takže se na poslední místo nezapíšou dva lidé najednou.
- Telefony klientů vidí jen správce. Ostatní vidí jen zkrácená jména.

## Správce

1. Supabase → Authentication → Users → Add user → Create new user (e-mail + heslo, Auto Confirm User).
2. Supabase → SQL Editor → vlož celý `supabase/schema.sql` → Run. Každý účet v Authentication se stane správcem (klienti účty nemají).
