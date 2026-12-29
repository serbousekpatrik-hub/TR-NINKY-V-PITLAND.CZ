// Nastavení aplikace. Údaje najdeš v Supabase: Project Settings -> API.
// Oba údaje jsou veřejné (anon key je určený pro prohlížeč), nic tajného sem nepatří.
// Dokud jsou prázdné, aplikace běží v ukázkovém režimu a nic neukládá.
window.PITLAND_CONFIG = {
  supabaseUrl: "https://ativnykoxyvmpopdwrvp.supabase.co",
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF0aXZueWtveHl2bXBvcGR3cnZwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY3MjgxNzAsImV4cCI6MjExMjMwNDE3MH0.wcnMTqmE4dAkFWK8VT8xXxm6WK062R1xuwSYux3lIzk",
  title: "Pitland tréninky",
  contactNote: "Od 1. 1. 2027 se platí předem převodem (QR). Storno zdarma do 48 h před začátkem.",
  // Účet pro platby předem (QR platba). Formát: "123456789/0800" nebo "19-123456789/0100".
  bankAccount: "369959801/0300",
  timeZone: "Europe/Prague",
  // Veřejný klíč pro push oznámení (soukromý je jen v databázi).
  vapidPublicKey: "BED7Q-nvcfdfx8RyFi_KCujTZPO6rQWASujsh__YG7IoApTQaROV6ln_cREjpXw1Gb0VGUyMIUZyCJmDr2l93Sw"
};
