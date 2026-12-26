(function () {
  'use strict';
  var CFG = window.PITLAND_CONFIG || {};
  var TZ = CFG.timeZone || 'Europe/Prague';
  var DEMO = !(CFG.supabaseUrl && CFG.supabaseAnonKey) || !window.supabase;

  // ---------- helpers ----------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem('pitland:' + k) || 'null'); localStorage.setItem('pitland:' + k, JSON.stringify(v)); } catch (e) { return null; } }
  var fmtTime = new Intl.DateTimeFormat('cs-CZ', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
  var fmtDay = new Intl.DateTimeFormat('cs-CZ', { weekday: 'long', day: 'numeric', month: 'numeric', timeZone: TZ });
  var fmtDayShort = new Intl.DateTimeFormat('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric', timeZone: TZ });
  var fmtKey = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: TZ });
  function dayKey(iso) { return fmtKey.format(new Date(iso)); }
  function dayLabel(iso) {
    var k = dayKey(iso), today = fmtKey.format(new Date()), tm = fmtKey.format(new Date(Date.now() + 864e5));
    var base = fmtDay.format(new Date(iso));
    return k === today ? 'Dnes, ' + base : k === tm ? 'Zítra, ' + base : base;
  }
  function timeRange(t) { return fmtTime.format(new Date(t.starts_at)) + '–' + fmtTime.format(new Date(t.ends_at)); }
  // local input values (date + time in Prague) -> ISO
  function localParts(iso) {
    var d = new Date(iso);
    var p = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ }).formatToParts(d);
    var o = {}; p.forEach(function (x) { o[x.type] = x.value; });
    return { date: o.year + '-' + o.month + '-' + o.day, time: (o.hour === '24' ? '00' : o.hour) + ':' + o.minute };
  }
  function toIso(date, time) {
    // interpret date+time as wall clock in TZ
    var guess = new Date(date + 'T' + time + ':00Z');
    var p = localParts(guess.toISOString());
    var shown = new Date(p.date + 'T' + p.time + ':00Z');
    return new Date(guess.getTime() - (shown.getTime() - guess.getTime())).toISOString();
  }
  function free(t) { return Math.max(0, t.capacity - t.booked); }
  function seatWord(n) { return n + (n === 1 ? ' místo' : n < 5 ? ' místa' : ' míst'); }
  var toastTimer;
  function toast(msg) { var el = $('#toast'); el.textContent = msg; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.hidden = true; }, 3500); }
  var ERRORS = {
    full: 'Termín se mezitím zaplnil. Zkus jiný.',
    already_booked: 'Na tenhle trénink už jsi zapsaný.',
    training_started: 'Trénink už začal, rezervovat nejde.',
    training_unavailable: 'Trénink byl zrušený nebo už neexistuje.',
    not_signed_in: 'Rezervace se nepodařila. Obnov stránku a zkus to znovu.',
    cannot_cancel: 'Rezervaci už nejde zrušit. Trénink začal nebo ji zapsal trenér, napiš mu.',
    bad_seats: 'Počet míst musí být 1 až 6.',
    bad_name: 'Napiš prosím jméno a příjmení.',
    bad_stars: 'Vyber počet hvězdiček.',
    not_finished: 'Hodnotit jde až po skončení tréninku.',
    cannot_rate: 'Tenhle trénink hodnotit nemůžeš.',
    no_profile: 'Doplň si v záložce Účet jméno, pak se můžeš přihlašovat na tréninky.',
    confirm_needed: 'Účet je vytvořený, ale musí se potvrdit e-mailem. Dej vědět trenérovi.',
    anon_disabled: 'Rezervace zatím nejsou zapnuté. Dej prosím vědět trenérovi.',
    network: 'Nepodařilo se spojit se serverem. Zkontroluj internet a zkus to znovu.'
  };
  function errText(e) {
    var m = (e && (e.message || e.error_description || e.msg)) || String(e || '');
    for (var k in ERRORS) if (m.indexOf(k) !== -1) return ERRORS[k];
    if (/anonymous/i.test(m)) return ERRORS.anon_disabled;
    if (/fetch|network/i.test(m)) return ERRORS.network;
    if (/invalid login/i.test(m)) return 'Špatný e-mail nebo heslo.';
    if (/already registered|already been registered/i.test(m)) return 'Účet s tímhle e-mailem už existuje. Přihlas se.';
    if (/password should be at least|weak password/i.test(m)) return 'Heslo musí mít aspoň 6 znaků.';
    if (/email not confirmed/i.test(m)) return 'E-mail ještě není potvrzený. Dej vědět trenérovi.';
    if (/signups not allowed|signup.*disabled/i.test(m)) return 'Registrace jsou vypnuté. Dej vědět trenérovi.';
    if (/invalid.*email|email.*invalid/i.test(m)) return 'Zkontroluj prosím e-mail.';
    return 'Něco se nepovedlo: ' + m;
  }

  // ---------- data layer ----------
  var api = DEMO ? demoApi() : supabaseApi();

  function supabaseApi() {
    var sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'pitland-auth' } });
    function unwrap(r) { if (r.error) throw r.error; return r.data; }
    function token() {
      var t = store('device');
      if (!t || String(t).length < 20) {
        var a = new Uint8Array(24); (window.crypto || window.msCrypto).getRandomValues(a);
        t = Array.prototype.map.call(a, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
        store('device', t);
      }
      return t;
    }
    return {
      async session() { return (await sb.auth.getSession()).data.session; },
      async schedule() { return unwrap(await sb.rpc('schedule', { p_token: store('device') || null })) || []; },
      async book(id, f) { return unwrap(await sb.rpc('book', { p_token: token(), p_training: id, p_name: f.name, p_phone: f.phone, p_seats: f.seats, p_note: f.note })); },
      async cancel(bookingId) { return unwrap(await sb.rpc('cancel_booking', { p_token: token(), p_booking: bookingId })); },
      async join(id, n) { return unwrap(await sb.rpc('join_training', { p_training: id, p_seats: n || 1 })); },
      async setSeats(bookingId, n) { return unwrap(await sb.rpc('change_seats', { p_booking: bookingId, p_seats: n })); },
      async leave(bookingId) {
        var r = await sb.rpc('leave_training', { p_booking: bookingId });
        if (r.error && store('device')) r = await sb.rpc('cancel_booking', { p_token: store('device'), p_booking: bookingId });
        return unwrap(r);
      },
      async signUp(f) {
        var r = unwrap(await sb.auth.signUp({ email: f.email, password: f.password, options: { data: { name: f.name, phone: f.phone } } }));
        if (!r.session) throw new Error('confirm_needed');
      },
      async profile() { var s = await this.session(); if (!s) return null; var r = unwrap(await sb.from('profiles').select('name,phone').eq('user_id', s.user.id).maybeSingle()); return r; },
      async history() { return unwrap(await sb.rpc('my_history', { p_limit: 50 })) || []; },
      async rate(bookingId, stars, comment) { return unwrap(await sb.rpc('rate_training', { p_booking: bookingId, p_stars: stars, p_comment: comment || '' })); },
      async recentRatings() { return unwrap(await sb.rpc('recent_ratings', { p_limit: 30 })) || []; },
      async newBookings() { return unwrap(await sb.rpc('new_bookings')) || []; },
      async markSeen(bookingId) { return unwrap(await sb.rpc('mark_booking_seen', { p_booking: bookingId || null })); },
      async updateProfile(f) { return unwrap(await sb.rpc('update_profile', { p_name: f.name, p_phone: f.phone })); },
      async isAdmin() { var s = await this.session(); if (!s) return false; return !!unwrap(await sb.rpc('is_admin')); },
      async savePush(j) { return unwrap(await sb.rpc('save_push_sub', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth })); },
      async deletePush(endpoint) { return unwrap(await sb.rpc('delete_push_sub', { p_endpoint: endpoint })); },
      async adminEmail() { var s = await this.session(); return s ? s.user.email : ''; },
      async login(email, pw) { unwrap(await sb.auth.signInWithPassword({ email: email, password: pw })); },
      async logout() { await sb.auth.signOut(); },
      async bookings(trainingId) { return unwrap(await sb.from('bookings').select('id,name,phone,seats,note,user_id,created_at').eq('training_id', trainingId).order('created_at')); },
      async saveTraining(t) {
        var row = { starts_at: t.starts_at, ends_at: t.ends_at, type: t.type, title: t.title, coach: t.coach, capacity: t.capacity, price: t.price, note: t.note, cancelled: !!t.cancelled };
        if (t.id) return unwrap(await sb.from('trainings').update(row).eq('id', t.id).select());
        return unwrap(await sb.from('trainings').insert(row).select());
      },
      async deleteTraining(id) { return unwrap(await sb.from('trainings').delete().eq('id', id)); },
      async addBooking(trainingId, f) { return unwrap(await sb.from('bookings').insert({ training_id: trainingId, name: f.name, phone: f.phone || '', seats: f.seats || 1, note: f.note || '' })); },
      async removeBooking(id) { return unwrap(await sb.from('bookings').delete().eq('id', id)); }
    };
  }

  function demoApi() {
    function at(days, h, m) { var d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, m || 0, 0, 0); return d.toISOString(); }
    var uid = null, admin = false, seq = 1, prof = null, hist = {};
    var T = [
      { id: 't1', starts_at: at(1, 16), ends_at: at(1, 18), type: 'Trial', title: 'Trial pro začátečníky', coach: 'Honza', capacity: 8, price: '600 Kč na místě', note: 'Technika jízdy v terénu, rovnováha, překážky.', cancelled: false },
      { id: 't2', starts_at: at(3, 9), ends_at: at(3, 12), type: 'Okruh', title: 'Okruh: stopa a brzdění', coach: 'Pepa', capacity: 10, price: '900 Kč na místě', note: 'Pro jezdce, kteří už jezdí samostatně.', cancelled: false },
      { id: 't3', starts_at: at(3, 13), ends_at: at(3, 15), type: 'Děti', title: 'Dětský trénink 6–12 let', coach: 'Honza', capacity: 6, price: '450 Kč na místě', note: 'Motorku a výbavu půjčíme.', cancelled: false },
      { id: 't4', starts_at: at(8, 16), ends_at: at(8, 18), type: 'Trial', title: 'Trial pokročilí', coach: 'Honza', capacity: 6, price: '600 Kč na místě', note: '', cancelled: false }
    ];
    var B = [
      { id: 'b1', training_id: 't1', user_id: 'x1', name: 'Petr Novák', phone: '+420 777 111 222', seats: 1, note: '', created_at: at(0, 8), unseen: true },
      { id: 'b2', training_id: 't1', user_id: 'x2', name: 'Jana Malá', phone: '+420 777 333 444', seats: 2, note: 'Půjčit motorku', created_at: at(0, 9), unseen: true },
      { id: 'b3', training_id: 't3', user_id: 'x3', name: 'Tomáš Dvořák', phone: '', seats: 3, note: '' },
      { id: 'b4', training_id: 't3', user_id: 'x4', name: 'Eva Svobodová', phone: '', seats: 2, note: '' }
    ];
    function short(n) { var p = n.trim().split(/\s+/); return p.length > 1 ? p[0] + ' ' + p[p.length - 1][0].toUpperCase() + '.' : p[0]; }
    function wait(v) { return new Promise(function (r) { setTimeout(function () { r(v); }, 120); }); }
    function fail(code) { return Promise.reject(new Error(code)); }
    return {
      async savePush() {}, async deletePush() {},
      demo: true,
      session: function () { return wait(uid ? { user: { id: uid, email: admin ? 'trener@pitland.cz' : 'klient@pitland.cz' } } : null); },
      schedule: function () {
        var from = Date.now() - 12 * 36e5;
        return wait(T.filter(function (t) { return new Date(t.ends_at) >= from; }).sort(function (a, b) { return a.starts_at < b.starts_at ? -1 : 1; }).map(function (t) {
          var bs = B.filter(function (b) { return b.training_id === t.id; });
          var mine = bs.filter(function (b) { return b.user_id === uid; })[0];
          return Object.assign({}, t, { booked: bs.reduce(function (a, b) { return a + b.seats; }, 0), attendees: bs.map(function (b) { return short(b.name) + (b.seats > 1 ? ' +' + (b.seats - 1) : ''); }), my_booking: mine ? mine.id : null, my_seats: mine ? mine.seats : null });
        }));
      },
      book: function (id, f) {
        var t = T.filter(function (x) { return x.id === id; })[0];
        if (!t || t.cancelled) return fail('training_unavailable');
        if (new Date(t.starts_at) <= new Date()) return fail('training_started');
        if (B.some(function (b) { return b.training_id === id && b.user_id === uid; })) return fail('already_booked');
        var used = B.filter(function (b) { return b.training_id === id; }).reduce(function (a, b) { return a + b.seats; }, 0);
        if (used + f.seats > t.capacity) return fail('full');
        B.push({ id: 'n' + (seq++), training_id: id, user_id: uid, name: f.name, phone: f.phone, seats: f.seats, note: f.note, created_at: new Date().toISOString(), unseen: true });
        return wait(true);
      },
      cancel: function (bid) { var n = B.length; B = B.filter(function (b) { return !(b.id === bid && b.user_id === uid); }); return n === B.length ? fail('cannot_cancel') : wait(); },
      join: function (id, n) { if (!uid) return fail('not_signed_in'); return this.book(id, { name: prof.name, phone: prof.phone, seats: n || 1, note: '' }); },
      setSeats: function () { return Promise.resolve(); },
      leave: function (bid) { return this.cancel(bid); },
      signUp: function (f) { uid = 'me'; prof = { name: f.name, phone: f.phone }; return wait(); },
      profile: function () { return wait(uid ? prof : null); },
      history: function () {
        if (!uid) return wait([]);
        return wait([{ booking_id: 'h1', training_id: 'old1', starts_at: at(-5, 16), ends_at: at(-5, 18), type: 'Trial', title: 'Trial pro začátečníky', coach: 'Honza', seats: 1, cancelled: false, stars: hist.h1 ? hist.h1.s : null, comment: hist.h1 ? hist.h1.c : '' },
          { booking_id: 'h2', training_id: 'old2', starts_at: at(-12, 9), ends_at: at(-12, 12), type: 'Okruh', title: 'Okruh: stopa a brzdění', coach: 'Pepa', seats: 1, cancelled: false, stars: 5, comment: 'Skvělé, konečně mi jde brzdění.' }]);
      },
      rate: function (bid, s, c) { hist[bid] = { s: s, c: c }; return wait(); },
      newBookings: function () {
        if (!admin) return wait([]);
        return wait(B.filter(function (b) { return b.unseen; }).sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; }).map(function (b) {
          var t = T.filter(function (x) { return x.id === b.training_id; })[0] || {};
          return { booking_id: b.id, created_at: b.created_at, name: b.name, phone: b.phone, seats: b.seats, note: b.note, training_id: t.id, title: t.title, type: t.type, starts_at: t.starts_at, ends_at: t.ends_at };
        }));
      },
      markSeen: function (bid) { B.forEach(function (b) { if (!bid || b.id === bid) b.unseen = false; }); return wait(); },
      recentRatings: function () { return wait([{ title: 'Okruh: stopa a brzdění', starts_at: at(-12, 9), name: 'Ukázkový Klient', stars: 5, comment: 'Skvělé, konečně mi jde brzdění.' }]); },
      updateProfile: function (f) { prof = { name: f.name, phone: f.phone }; return wait(); },
      isAdmin: function () { return wait(admin); },
      adminEmail: function () { return wait(uid ? (admin ? 'trener@pitland.cz' : 'klient@pitland.cz') : ''); },
      login: function (email) { uid = 'me'; admin = /trener/.test(email); prof = prof || { name: admin ? 'Patrik Trenér' : 'Ukázkový Klient', phone: '' }; return wait(); },
      logout: function () { admin = false; uid = null; return wait(); },
      bookings: function (tid) { return wait(B.filter(function (b) { return b.training_id === tid; }).map(function (b) { return Object.assign({}, b); })); },
      saveTraining: function (t) {
        if (t.id) { var o = T.filter(function (x) { return x.id === t.id; })[0]; Object.assign(o, t); }
        else { t.id = 'n' + (seq++); T.push(t); }
        return wait();
      },
      deleteTraining: function (id) { T = T.filter(function (x) { return x.id !== id; }); B = B.filter(function (b) { return b.training_id !== id; }); return wait(); },
      addBooking: function (tid, f) { B.push({ id: 'n' + (seq++), training_id: tid, user_id: null, name: f.name, phone: f.phone || '', seats: f.seats || 1, note: '' }); return wait(); },
      removeBooking: function (id) { B = B.filter(function (b) { return b.id !== id; }); return wait(); }
    };
  }

  // ---------- state ----------
  var S = { list: [], loaded: false, error: '', filter: store('filter') || '', isAdmin: false, adminEmail: '', signedIn: false, profile: null, regMode: false, pending: store('pending') || null, history: null, rateOpen: null, rateStars: 0, ratings: null, shareDays: 2, seatPick: {}, inbox: [], dirty: false, open: {}, editing: null, peopleFor: null, people: [] };

  async function refresh() {
    try {
      S.list = await api.schedule(); S.error = ''; S.loaded = true;
    } catch (e) { S.error = errText(e); S.loaded = true; }
    await loadInbox();
    render();
  }

  async function loadInbox() {
    if (!S.isAdmin) { S.inbox = []; return false; }
    var before = S.inbox.map(function (x) { return x.booking_id; }).join();
    try { S.inbox = await api.newBookings(); } catch (e) { return false; }
    return before !== S.inbox.map(function (x) { return x.booking_id; }).join();
  }


  // ---------- push oznámení ----------
  var PUSH_OK = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!CFG.vapidPublicKey;
  var IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var STANDALONE = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  S.push = 'loading';
  var swReady = ('serviceWorker' in navigator) ? navigator.serviceWorker.register('sw.js').then(function () { return navigator.serviceWorker.ready; }).catch(function () { return null; }) : Promise.resolve(null);
  function b64u(k) { var p = '='.repeat((4 - k.length % 4) % 4), r = atob((k + p).replace(/-/g, '+').replace(/_/g, '/')), a = new Uint8Array(r.length); for (var i = 0; i < r.length; i++) a[i] = r.charCodeAt(i); return a; }
  async function pushSub() { var reg = await swReady; return reg && reg.pushManager ? reg.pushManager.getSubscription() : null; }
  async function pushCheck() {
    var st;
    if (IOS && !STANDALONE) st = 'ios-browser';
    else if (!PUSH_OK) st = 'unsupported';
    else if (Notification.permission === 'denied') st = 'denied';
    else { var sub = null; try { sub = await pushSub(); } catch (e) {} st = sub ? 'on' : 'off'; if (sub && S.signedIn) { try { await api.savePush(sub.toJSON()); } catch (e) {} } }
    var changed = st !== S.push; S.push = st;
    if (changed && (route() === 'ucet' || route() === 'rozpis' || route() === 'navod')) render();
  }
  async function pushOn() {
    if (!S.signedIn) { location.hash = '#ucet'; toast('Nejdřív se přihlas.'); return; }
    var perm = await Notification.requestPermission();
    if (perm !== 'granted') { S.push = perm === 'denied' ? 'denied' : 'off'; render(); toast('Upozornění nejsou povolená.'); return; }
    var reg = await swReady; if (!reg) throw new Error('Tenhle prohlížeč oznámení neumí.');
    var sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(CFG.vapidPublicKey) });
    await api.savePush(sub.toJSON());
    S.push = 'on'; render(); toast('Upozornění jsou zapnutá 🔔');
  }
  async function pushOff(silent) {
    var sub = null; try { sub = await pushSub(); } catch (e) {}
    if (sub) { try { await api.deletePush(sub.endpoint); } catch (e) {} try { await sub.unsubscribe(); } catch (e) {} }
    if (!silent) { S.push = 'off'; render(); toast('Upozornění jsou vypnutá.'); }
  }
  // Červené číslo na ikoně aplikace: trenér vidí počet nových rezervací, klient ho po otevření vynuluje.
  function syncBadge() {
    if (document.hidden || !('setAppBadge' in navigator)) return;
    var n = S.isAdmin ? (S.inbox || []).length : 0;
    try { caches.open('pitland-badge').then(function (c) { return c.put('n', new Response(String(n))); }).catch(function () {}); } catch (e) {}
    (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(function () {});
  }
  function pushBox(compact) {
    var st = S.push, h = '';
    if (st === 'loading' || st === 'unsupported') return compact ? '' : (st === 'unsupported' ? '<div class="box push"><h3>🔔 Upozornění</h3><p class="hint">Tenhle prohlížeč oznámení neumí. Na Androidu použij Chrome, na iPhonu přidej aplikaci na plochu.</p></div>' : '');
    if (compact) {
      if (st !== 'off' || store('pushHide')) return '';
      return '<div class="box push compact"><div><b>🔔 Chceš vědět o volných místech?</b><p class="hint">Zapni si upozornění: potvrzení, připomínky a nové tréninky.</p></div><div class="actions"><button class="primary" data-act="push-on">Zapnout</button><button class="link" data-act="push-hide">Teď ne</button></div></div>';
    }
    h = '<div class="box push"><h3>🔔 Upozornění na telefon</h3>';
    if (st === 'on') h += '<p class="hint">✔ Upozornění jsou zapnutá. Přijde ti potvrzení rezervace, připomínka den předem, nový trénink a uvolněné místo.</p><div class="actions"><button class="small" data-act="push-off">Vypnout upozornění</button></div>';
    else if (st === 'off') h += '<p class="hint">Přijde ti potvrzení rezervace, připomínka den předem, nový trénink v rozpisu a zpráva, když se uvolní místo.</p><div class="actions"><button class="primary" data-act="push-on">Zapnout upozornění</button></div>';
    else if (st === 'denied') h += '<p class="hint">Upozornění máš v telefonu zakázaná. Povol je v Nastavení telefonu → Oznámení → Pitland (nebo v nastavení prohlížeče) a pak se sem vrať.</p>';
    else if (st === 'ios-browser') h += '<p class="hint">Na iPhonu upozornění fungují, jen když máš aplikaci přidanou na plochu a otevřeš ji z ikony. <a href="#navod">Jak na to</a></p>';
    return h + '</div>';
  }

  // ---------- rendering ----------
  function route() { var h = (location.hash || '#rozpis').slice(1); return ['rozpis', 'moje', 'ucet', 'navod', 'sprava'].indexOf(h) >= 0 ? h : 'rozpis'; }

  function render() {
    var r = route();
    $all('#tabs a').forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-tab') === r); });
    $('#tab-admin').hidden = !S.isAdmin;
    $('#tab-admin').innerHTML = 'Správa' + (S.isAdmin && S.inbox.length ? ' <span class="dot">' + S.inbox.length + '</span>' : '');
    S.dirty = false;
    syncBadge();
    var html = '';
    if (DEMO) html += '<div class="demo"><b>Ukázka.</b> Aplikace ještě není napojená na databázi, rezervace se neukládají a po obnovení stránky zmizí. Jako trenér se přihlásíš e-mailem obsahujícím slovo „trener“.</div>';
    if (r === 'rozpis') html += viewSchedule();
    else if (r === 'moje') html += viewMine();
    else if (r === 'ucet') html += viewAccount();
    else if (r === 'navod') html += viewGuide();
    else html += viewAdmin();
    $('#view').innerHTML = html;
    bindView(r);
    if (typeof FOCUS !== 'undefined' && FOCUS && S.loaded) setTimeout(focusShared, 50);
  }


  function viewGuide() {
    var standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
    return '' +
      '<div class="box guide"><video class="guide-video" src="img/navod.mp4" poster="img/navod.jpg" controls playsinline preload="metadata"></video></div>' +
      (standalone ? '<p class="hint">✔ Aplikaci už máš na ploše telefonu.</p>' : '') +
      '<div class="box guide"><h3>Aplikace na plochu telefonu</h3>' +
      '<p><b>iPhone (Safari):</b> dole klepni na tlačítko Sdílet <span aria-hidden="true">⬆︎</span>, vyber <b>Přidat na plochu</b> a potvrď <b>Přidat</b>.</p>' +
      '<p><b>Android (Chrome):</b> vpravo nahoře klepni na <b>⋮</b>, vyber <b>Přidat na plochu</b> a potvrď <b>Přidat</b>.</p></div>' +
      '<div class="box guide"><h3>Co v aplikaci najdeš</h3><ul>' +
      '<li><b>Rozpis</b> – volné tréninky a rezervace jedním klepnutím.</li>' +
      '<li><b>Potvrzovací e-mail</b> – po rezervaci ti přijde e-mail, ze kterého si trénink přidáš do Google kalendáře. 48 hodin předem ti ještě připomeneme.</li>' +
      '<li><b>Pozvat kamaráda</b> – v Mých trénincích pošleš kamarádovi odkaz na trénink přes WhatsApp.</li>' +
      '<li><b>Upozornění</b> – v záložce Účet si zapneš oznámení na telefon: potvrzení, připomínku den předem, nové tréninky a uvolněná místa. Na iPhonu jen z ikony na ploše.</li>' +
      '<li><b>Moje tréninky</b> – tvoje rezervace, historie a hodnocení.</li></ul></div>';
  }

  function seats(t) {
    var c = Math.min(t.capacity, 40), b = Math.min(t.booked, c), mine = t.my_seats || 0, h = '';
    for (var i = 0; i < c; i++) h += '<span class="seat' + (i < mine ? ' m' : i < b ? ' t' : '') + '"></span>';
    return '<div class="grid" role="img" aria-label="Obsazeno ' + t.booked + ' z ' + t.capacity + ' míst">' + h + '</div>';
  }
  function pill(t) {
    if (t.cancelled) return '<span class="pill off">Zrušeno</span>';
    var f = free(t);
    if (f <= 0) return '<span class="pill full">Obsazeno</span>';
    return '<span class="pill ' + (f <= Math.max(2, Math.round(t.capacity * .2)) ? 'low' : 'ok') + '">Volno ' + f + ' z ' + t.capacity + '</span>';
  }
  function whoLine(t, myName) {
    if (!t.attendees || !t.attendees.length) return '<p class="who"><span>Zatím nikdo není zapsaný.</span></p>';
    var meShort = myName ? shortName(myName) : null, marked = false;
    var names = t.attendees.map(function (a) {
      if (t.my_booking && !marked && meShort && a.indexOf(meShort) === 0) { marked = true; return '<span class="me">' + esc(a) + ' (ty)</span>'; }
      return esc(a);
    });
    return '<p class="who"><span>Jedou:</span> ' + names.join(', ') + '</p>';
  }
  function shortName(n) { var p = String(n || '').trim().split(/\s+/); return p.length > 1 ? p[0] + ' ' + p[p.length - 1].charAt(0).toUpperCase() + '.' : p[0]; }

  var fmtWd = new Intl.DateTimeFormat('cs-CZ', { weekday: 'long', timeZone: TZ });
  var fmtDM = new Intl.DateTimeFormat('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric', timeZone: TZ });
  function whenBox(t) {
    var d = new Date(t.starts_at);
    return '<div class="when"><div class="when-date"><span class="when-wd">' + esc(fmtWd.format(d)) + '</span><b>' + esc(fmtDM.format(d)) + '</b></div>' +
      '<div class="when-time"><span class="when-wd">čas</span><b>' + esc(timeRange(t)) + '</b></div></div>';
  }
  function card(t, opts) {
    opts = opts || {};
    var me = S.profile || store('me') || {};
    var started = new Date(t.starts_at) <= new Date();
    var h = '<article class="card' + (t.my_booking ? ' mine' : '') + (t.cancelled ? ' cancelled' : '') + '" data-id="' + esc(t.id) + '">' +
      '<div class="row"><div>' + '<span class="type">' + normType(t.type) + '</span>' + '<h2>' + esc(t.title || 'Trénink') + '</h2></div>' +
      '</div>' + whenBox(t) +
      '<div class="meta">' + (t.coach ? '<span>Trenér: <b>' + esc(t.coach) + '</b></span>' : '') + (t.price ? '<span>' + esc(t.price) + '</span>' : '') + '</div>' +
      (t.note ? '<p class="desc">' + esc(t.note) + '</p>' : '') +
      seats(t) + whoLine(t, me.name) +
      '<div class="actions">' + pill(t);
    if (t.my_booking) {
      h += '<span class="mine-tag">Jsi zapsaný' + (t.my_seats > 1 ? ' (' + seatWord(t.my_seats) + ')' : '') + '</span>';
      if (!started && !t.cancelled) {
        if (free(t) > 0 && t.my_seats < 6) h += '<button class="small" data-act="seat-add" data-b="' + esc(t.my_booking) + '">+ místo</button>';
        if (t.my_seats > 1) h += '<button class="small" data-act="seat-sub" data-b="' + esc(t.my_booking) + '">− místo</button>';
        h += '<button class="small danger" data-act="cancel" data-b="' + esc(t.my_booking) + '">Odhlásit se</button>';
      }
    } else if (!t.cancelled && !started && free(t) > 0) {
      var n = Math.min(S.seatPick[t.id] || 1, free(t), 6);
      if (S.signedIn && free(t) > 1) h += '<span class="seat-pick"><button class="small" data-act="pick-sub" aria-label="Méně míst"' + (n <= 1 ? ' disabled' : '') + '>−</button><b>' + seatWord(n) + '</b><button class="small" data-act="pick-add" aria-label="Více míst"' + (n >= Math.min(free(t), 6) ? ' disabled' : '') + '>+</button></span>';
      h += '<button class="primary" data-act="book">' + (S.signedIn ? (n > 1 ? 'Zarezervovat ' + seatWord(n) : 'Přihlásit se') : 'Přihlásit se na trénink') + '</button>';
    }
    if (!t.cancelled && !started) h += '<button class="small share-btn" data-act="share">Pozvat kamaráda</button>';
    return h + '</div></article>';
  }

  var TYPES = ['Epit', 'Trialka'];
  function normType(ty) { return /^tri/i.test(ty || '') ? 'Trialka' : 'Epit'; }
  function viewSchedule() {
    var h = '<p class="lead">' + (S.signedIn && S.profile ? 'Ahoj ' + esc(S.profile.name.split(' ')[0]) + '! Na trénink se přihlásíš jedním tlačítkem.' : 'Vyber si trénink a přihlas se. Uvidíš, kdo jede s tebou.') + '</p>';
    if (CFG.contactNote) h += '<span class="note-pill"><i></i>' + esc(CFG.contactNote) + '</span>';
    if (S.signedIn) h += pushBox(true);
    if (!S.loaded) return h + '<div class="empty">Načítám tréninky…</div>';
    if (S.error) return h + '<div class="empty">' + esc(S.error) + '<br><br><button class="small" data-act="reload">Zkusit znovu</button></div>';
    var types = TYPES;
    if (S.filter && types.indexOf(S.filter) < 0) S.filter = '';
    {
      h += '<div class="chips" role="tablist"><button class="chip' + (!S.filter ? ' on' : '') + '" data-filter="">Vše</button>' +
        types.map(function (ty) { return '<button class="chip' + (S.filter === ty ? ' on' : '') + '" data-filter="' + esc(ty) + '">' + esc(ty) + '</button>'; }).join('') + '</div>';
    }
    var list = S.list.filter(function (t) { return !t.cancelled || t.my_booking; }).filter(function (t) { return !S.filter || normType(t.type) === S.filter; });
    if (!list.length) return h + '<div class="empty">Zatím nejsou vypsané žádné tréninky. Mrkni sem později.</div>';
    var last = '';
    list.forEach(function (t) { var k = dayKey(t.starts_at); if (k !== last) { h += '<div class="day">' + esc(dayLabel(t.starts_at)) + '</div>'; last = k; } h += card(t); });
    return h;
  }

  function viewMine() {
    var h = '<div class="day">Nadcházející</div>';
    if (!S.loaded) return h + '<div class="empty">Načítám…</div>';
    if (S.error) return h + '<div class="empty">' + esc(S.error) + '</div>';
    var mine = S.list.filter(function (t) { return t.my_booking && new Date(t.ends_at) >= new Date(); });
    if (!mine.length) h += '<div class="empty">Zatím nemáš žádnou rezervaci.<br><br><a class="btn" href="#rozpis">Vybrat trénink</a></div>';
    else mine.forEach(function (t) { h += card(t, { withDay: true }); });
    if (!S.signedIn) return h + '<p class="hint"><a href="#ucet">Přihlas se</a> a uvidíš tu své tréninky a jejich historii.</p>';
    h += '<div class="day">Historie</div>';
    if (S.history === null) { loadHistory(); return h + '<div class="empty">Načítám historii…</div>'; }
    if (!S.history.length) return h + '<div class="empty">Zatím tu nejsou žádné odjeté tréninky. Po prvním tréninku ho tu najdeš a můžeš ho ohodnotit.</div>';
    var toRate = S.history.filter(function (x) { return !x.stars && !x.cancelled; }).length;
    if (toRate) h += '<p class="lead">' + (toRate === 1 ? 'Jeden trénink čeká na tvoje hodnocení.' : 'Tréninky čekající na hodnocení: ' + toRate + '.') + '</p>';
    S.history.forEach(function (x) { h += historyCard(x); });
    return h;
  }
  async function loadHistory() {
    try { S.history = await api.history(); } catch (e) { S.history = []; toast(errText(e)); }
    if (route() === 'moje') render();
  }
  function starsHtml(n, big) {
    var o = ''; for (var i = 1; i <= 5; i++) o += '<span class="star' + (i <= n ? ' on' : '') + '">★</span>';
    return '<span class="stars' + (big ? ' big' : '') + '" aria-label="' + n + ' z 5 hvězdiček">' + o + '</span>';
  }
  function historyCard(x) {
    var d = new Date(x.starts_at);
    var h = '<article class="card hist" data-b="' + esc(x.booking_id) + '">' +
      '<div class="row"><div>' + '<span class="type">' + normType(x.type) + '</span>' + '<h2>' + esc(x.title || 'Trénink') + '</h2></div></div>' +
      '<div class="meta"><span><b>' + esc(fmtWd.format(d)) + ' ' + esc(fmtDM.format(d)) + '</b></span><span>' + esc(timeRange(x)) + '</span>' + (x.coach ? '<span>Trenér: <b>' + esc(x.coach) + '</b></span>' : '') + '</div>';
    if (x.cancelled) return h + '<p class="hint">Trénink byl zrušený.</p></article>';
    if (S.rateOpen === x.booking_id) {
      var sel = S.rateStars || x.stars || 0, btns = '';
      for (var i = 1; i <= 5; i++) btns += '<button type="button" class="star-btn' + (i <= sel ? ' on' : '') + '" data-star="' + i + '" aria-label="' + i + ' z 5">★</button>';
      return h + '<form class="rate" data-form="rate"><div class="star-row" role="group" aria-label="Hodnocení">' + btns + '</div>' +
        '<label>Co se ti líbilo, co zlepšit? (nepovinné)<textarea id="rt-comment" maxlength="500">' + esc(x.comment || '') + '</textarea></label>' +
        '<div class="actions"><button class="primary" type="submit"' + (sel ? '' : ' disabled') + '>Odeslat hodnocení</button><button type="button" class="small" data-act="rate-close">Zrušit</button></div></form></article>';
    }
    if (x.stars) {
      return h + '<div class="actions">' + starsHtml(x.stars) + '<button class="link" data-act="rate-open">Upravit hodnocení</button></div>' +
        (x.comment ? '<p class="desc">„' + esc(x.comment) + '“</p>' : '') + '</article>';
    }
    return h + '<div class="actions"><button class="primary" data-act="rate-open">Ohodnotit trénink</button></div></article>';
  }

  function trainingForm(t) {
    var s = t && t.id ? localParts(t.starts_at) : { date: '', time: '16:00' };
    var e = t && t.id ? localParts(t.ends_at) : { time: '18:00' };
    t = t || { capacity: 8 };
    var types = uniq('type'), coaches = uniq('coach');
    return '<form class="box" id="t-form"><h3>' + (t.id ? 'Upravit trénink' : 'Nový trénink') + '</h3><div class="fields">' +
      '<label class="full">Název<input id="tf-title" required value="' + esc(t.title) + '" placeholder="např. Trial pro začátečníky"></label>' +
      '<label>Datum<input id="tf-date" type="date" required value="' + esc(s.date) + '"></label>' +
      '<label>Míst<input id="tf-cap" type="number" min="1" max="200" required value="' + esc(t.capacity) + '"></label>' +
      '<label>Od<input id="tf-start" type="time" required value="' + esc(s.time) + '"></label>' +
      '<label>Do<input id="tf-end" type="time" required value="' + esc(e.time) + '"></label>' +
      '<label>Typ<select id="tf-type">' + TYPES.map(function (ty) { return '<option' + (normType(t.type) === ty ? ' selected' : '') + '>' + ty + '</option>'; }).join('') + '</select></label>' +
      '<label>Trenér<input id="tf-coach" list="dl-coach" value="' + esc(t.coach) + '"></label>' +
      '<label class="full">Cena<input id="tf-price" value="' + esc(t.price) + '" placeholder="např. 600 Kč na místě"></label>' +
      '<label class="full">Popis<textarea id="tf-note">' + esc(t.note) + '</textarea></label>' +
      (t.id ? '<label class="full" style="flex-direction:row;align-items:center;gap:8px;color:var(--ink)"><input id="tf-cancelled" type="checkbox" style="width:auto"' + (t.cancelled ? ' checked' : '') + '> Trénink je zrušený (zůstane vidět přihlášeným)</label>' : '') +
      '</div><datalist id="dl-type">' + types + '</datalist><datalist id="dl-coach">' + coaches + '</datalist>' +
      '<p class="err" id="tf-err" hidden></p>' +
      '<div class="actions"><button class="primary" type="submit">' + (t.id ? 'Uložit změny' : 'Přidat trénink') + '</button>' +
      (t.id ? '<button type="button" class="small" data-act="copy-week">Zkopírovat na další týden</button><button type="button" class="small" data-act="edit-close">Zavřít</button>' : '') + '</div></form>';
  }
  function uniq(k) { var seen = {}, o = ''; S.list.forEach(function (t) { if (t[k] && !seen[t[k]]) { seen[t[k]] = 1; o += '<option value="' + esc(t[k]) + '"></option>'; } }); return o; }

  function viewAccount() {
    if (!S.signedIn) {
      if (S.regMode) {
        return '<form class="box" id="reg"><h3>Nový účet</h3><p class="hint">Účet si založíš jednou. Pak se na trénink přihlásíš jedním tlačítkem.</p><div class="fields">' +
          '<label class="full">Jméno a příjmení<input id="rg-name" required autocomplete="name"></label>' +
          '<label class="full">Telefon<input id="rg-phone" type="tel" autocomplete="tel"></label>' +
          '<label class="full">E-mail<input id="rg-email" type="email" autocomplete="email" required></label>' +
          '<label class="full">Heslo (aspoň 6 znaků)<input id="rg-pw" type="password" autocomplete="new-password" minlength="6" required></label></div>' +
          '<p class="hint">Ostatní uvidí jen tvoje křestní jméno a první písmeno příjmení. Telefon vidí jen trenér.</p>' +
          '<p class="err" id="rg-err" hidden></p><div class="actions"><button class="primary" type="submit">Založit účet</button><button type="button" class="link" data-act="reg-toggle">Už mám účet</button></div></form>';
      }
      return '<form class="box" id="login"><h3>Přihlášení</h3><div class="fields">' +
        '<label class="full">E-mail<input id="lg-email" type="email" autocomplete="username" required></label>' +
        '<label class="full">Heslo<input id="lg-pw" type="password" autocomplete="current-password" required></label></div>' +
        '<p class="err" id="lg-err" hidden></p><div class="actions"><button class="primary" type="submit">Přihlásit</button><button type="button" class="link" data-act="reg-toggle">Nemám účet, založit</button></div>' +
        '<p class="hint">Přihlásíš se jen jednou, telefon si tě zapamatuje. Zapomenuté heslo ti obnoví trenér.</p></form>';
    }
    var p = S.profile || { name: '', phone: '' };
    return '<form class="box" id="prof"><h3>Můj účet</h3><p class="hint">Přihlášen jako ' + esc(S.adminEmail) + '</p><div class="fields">' +
      '<label class="full">Jméno a příjmení<input id="pf-name" required value="' + esc(p.name) + '"></label>' +
      '<label class="full">Telefon<input id="pf-phone" type="tel" value="' + esc(p.phone) + '"></label></div>' +
      '<p class="err" id="pf-err" hidden></p><div class="actions"><button class="primary" type="submit">Uložit</button><button type="button" class="small" data-act="logout">Odhlásit se</button></div></form>' +
      pushBox(false) +
      (S.isAdmin ? '<a class="btn" href="#sprava">Otevřít správu tréninků</a>' : '');
  }

  async function afterSignIn() {
    S.signedIn = true; S.history = null;
    try { S.isAdmin = await api.isAdmin(); S.adminEmail = await api.adminEmail(); S.profile = await api.profile(); } catch (e) {}
    pushCheck();
    await refresh();
    if (S.pending) {
      var id = S.pending; S.pending = null; store('pending', null);
      var t = find(id);
      if (t && !t.my_booking && free(t) > 0 && S.profile) {
        try { await api.join(id); toast('Jsi přihlášený na trénink.'); } catch (e) { toast(errText(e)); }
        location.hash = '#rozpis'; return refresh();
      }
    }
    location.hash = S.profile ? '#rozpis' : '#ucet';
  }

  function viewAdmin() {
    if (!S.isAdmin) return '<div class="empty">Správa je jen pro trenéra. Přihlas se v záložce <a href="#ucet">Účet</a> trenérským účtem.</div>';
    var h = '<div class="actions" style="justify-content:space-between"><span class="hint">Přihlášen: ' + esc(S.adminEmail) + '</span><button class="small" data-act="logout">Odhlásit</button></div>';
    h += inboxBox();
    h += shareBox();
    var editing = S.editing && S.list.filter(function (t) { return t.id === S.editing; })[0];
    h += editing ? trainingForm(editing) : trainingForm(null);
    h += '<div class="day">Vypsané tréninky</div>';
    if (!S.list.length) h += '<div class="empty">Zatím žádné. Přidej první trénink formulářem nahoře.</div>';
    S.list.forEach(function (t) {
      h += '<article class="card' + (t.cancelled ? ' cancelled' : '') + '" data-id="' + esc(t.id) + '"><div class="row"><div>' + '<span class="type">' + normType(t.type) + '</span>' +
        '<h2>' + esc(t.title || 'Trénink') + '</h2></div></div>' + whenBox(t) +
        '<div class="actions">' + pill(t) + '<button class="small" data-act="people">' + (S.peopleFor === t.id ? 'Skrýt přihlášené' : 'Přihlášení (' + t.booked + ')') + '</button><button class="small" data-act="edit">Upravit</button><button class="small" data-act="share">Sdílet</button><button class="small danger" data-act="delete">Smazat</button></div>';
      if (S.peopleFor === t.id) h += peopleBox(t);
      h += '</article>';
    });
    h += '<div class="day">Hodnocení od klientů</div>';
    if (S.ratings === null) { loadRatings(); h += '<div class="empty">Načítám hodnocení…</div>'; }
    else if (!S.ratings.length) h += '<div class="empty">Zatím žádné hodnocení.</div>';
    else {
      var sum = S.ratings.reduce(function (a, r) { return a + r.stars; }, 0);
      h += '<div class="box"><p class="lead">Průměr ' + (sum / S.ratings.length).toFixed(1).replace('.', ',') + ' z 5 (' + S.ratings.length + ' hodnocení)</p><ul class="people">' +
        S.ratings.map(function (r) { return '<li><div><b>' + esc(r.name) + '</b> ' + starsHtml(r.stars) + '<small>' + esc(r.title || 'Trénink') + ', ' + esc(fmtDayShort.format(new Date(r.starts_at))) + '</small>' + (r.comment ? '<span class="desc">„' + esc(r.comment) + '“</span>' : '') + '</div></li>'; }).join('') + '</ul></div>';
    }
    return h;
  }
  function placesWord(n) { return n === 1 ? 'volné místo' : n < 5 ? 'volná místa' : 'volných míst'; }
  function shareText(days) {
    var now = Date.now(), until = now + days * 864e5;
    var list = S.list.filter(function (t) { var st = new Date(t.starts_at).getTime(); return !t.cancelled && st > now && st <= until && free(t) > 0; });
    if (!list.length) return '';
    var link = location.href.split('#')[0];
    return '🏍️ Volná místa v Pitlandu\n\n' + list.map(function (t) {
      var dl = dayLabel(t.starts_at);
      return '📅 ' + dl.charAt(0).toUpperCase() + dl.slice(1) + ', ' + timeRange(t) + '\n' + (t.title || 'Trénink') + (t.coach ? ' (' + t.coach + ')' : '') + ': ještě ' + free(t) + ' ' + placesWord(free(t));
    }).join('\n\n') + '\n\nPřihlas se jedním ťuknutím tady: ' + link;
  }
  function shareBox() {
    var opts = [[1, 'Zítra'], [2, '2 dny'], [7, 'Týden']];
    var h = '<div class="day" id="pozvat">Pozvat skupinu na volná místa</div><div class="box">' +
      '<div class="chips">' + opts.map(function (o) { return '<button class="chip' + (S.shareDays === o[0] ? ' on' : '') + '" data-act="share-days" data-d="' + o[0] + '">' + o[1] + '</button>'; }).join('') + '</div>';
    var txt = shareText(S.shareDays);
    if (!txt) return h + '<p class="hint">V tomhle období není žádný trénink s volným místem.</p></div>';
    return h + '<pre class="share-preview">' + esc(txt) + '</pre>' +
      '<div class="actions"><a class="btn primary" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(txt) + '">Poslat do WhatsAppu</a>' +
      '<button class="small" data-act="share-copy">Zkopírovat text</button></div>' +
      '<p class="hint">Otevře se WhatsApp, vybereš skupinu a dáš Odeslat.</p></div>';
  }
  function inboxBox() {
    var n = S.inbox.length;
    var h = '<div class="day">Nové rezervace' + (n ? ' <span class="dot">' + n + '</span>' : '') + '</div>';
    if (!n) return h + '<div class="empty">Nic nového. Všechny rezervace máš odkliknuté.</div>';
    h += '<p class="hint">Až si rezervaci zapíšeš, odklikni ji tlačítkem Zapsáno.</p>';
    S.inbox.forEach(function (x) {
      var st = new Date(x.starts_at), en = new Date(x.ends_at);
      h += '<article class="card inbox" data-b="' + esc(x.booking_id) + '"><div class="row"><div>' + '<span class="type">' + normType(x.type) + '</span>' +
        '<h2>' + esc(x.name) + (x.seats > 1 ? ' (' + x.seats + ' místa)' : '') + '</h2></div><span class="pill new">Nová</span></div>' +
        '<p class="lead"><b>' + esc(x.title || 'Trénink') + '</b><br>' + esc(dayLabel(x.starts_at)) + ', ' + esc(fmtTime.format(st)) + '–' + esc(fmtTime.format(en)) + '</p>' +
        '<p class="hint">' + (x.phone ? 'Tel. <a href="tel:' + esc(x.phone.replace(/\s+/g, '')) + '">' + esc(x.phone) + '</a> · ' : '') + 'rezervace ' + esc(fmtDayShort.format(new Date(x.created_at))) + ' v ' + esc(fmtTime.format(new Date(x.created_at))) +
        (x.note ? '<br>Poznámka: ' + esc(x.note) : '') + '</p>' +
        '<div class="actions"><button class="primary" data-act="seen" data-b="' + esc(x.booking_id) + '">Zapsáno ✓</button></div></article>';
    });
    if (n > 1) h += '<div class="actions"><button class="small" data-act="seen-all">Odkliknout všech ' + n + '</button></div>';
    return h;
  }
  async function loadRatings() {
    try { S.ratings = await api.recentRatings(); } catch (e) { S.ratings = []; }
    if (route() === 'sprava') render();
  }

  function peopleBox(t) {
    var li = S.people.map(function (b) {
      return '<li><div><b>' + esc(b.name) + '</b>' + (b.seats > 1 ? ' (' + b.seats + ' místa)' : '') + '<small>' + esc(b.phone || 'bez telefonu') + (b.note ? ' · ' + esc(b.note) : '') + (b.user_id ? '' : ' · zapsáno ručně') + '</small></div><button class="small danger" data-act="rm" data-b="' + esc(b.id) + '">Odebrat</button></li>';
    }).join('');
    return '<div class="box" style="padding:12px">' + (li ? '<ul class="people">' + li + '</ul>' : '<p class="hint">Zatím nikdo.</p>') +
      '<form class="fields" data-form="add-person"><label>Jméno<input name="n" required placeholder="Zapsat ručně"></label><label>Telefon<input name="p" type="tel"></label>' +
      '<label>Míst<input name="k" type="number" min="1" max="6" value="1"></label><div class="actions" style="align-items:flex-end"><button class="small primary" type="submit">Přidat</button></div></form></div>';
  }

  // ---------- sheet (booking) ----------
  function openBooking(t) {
    var me = store('me') || {};
    var max = Math.min(6, free(t)), opts = '';
    for (var i = 1; i <= max; i++) opts += '<option value="' + i + '">' + i + '</option>';
    var root = $('#sheet-root');
    root.innerHTML = '<div class="sheet-bg" data-act="close"><form class="sheet" role="dialog" aria-modal="true" aria-labelledby="bk-title">' +
      '<h3 id="bk-title">' + esc(t.title || 'Trénink') + '</h3><p class="hint">' + esc(dayLabel(t.starts_at)) + ', ' + esc(timeRange(t)) + (t.coach ? ' · trenér ' + esc(t.coach) : '') + '</p>' +
      '<div class="fields"><label class="full">Jméno a příjmení<input id="bk-name" required autocomplete="name" value="' + esc(me.name || '') + '"></label>' +
      '<label>Telefon<input id="bk-phone" type="tel" autocomplete="tel" value="' + esc(me.phone || '') + '"></label>' +
      '<label>Počet míst<select id="bk-seats">' + opts + '</select></label>' +
      '<label class="full">Poznámka (nepovinné)<textarea id="bk-note" placeholder="Např. jedu poprvé, půjčit motorku…"></textarea></label></div>' +
      '<p class="hint">Ostatní uvidí jen tvoje křestní jméno a první písmeno příjmení. Telefon vidí jen trenér. Nic se neplatí předem.</p>' +
      '<p class="err" id="bk-err" hidden></p>' +
      '<div class="actions"><button class="primary" type="submit" id="bk-go">Zarezervovat</button><button type="button" data-act="close">Zrušit</button></div></form></div>';
    var form = $('.sheet', root);
    $('#bk-name').focus();
    root.querySelector('.sheet-bg').addEventListener('click', function (e) { if (e.target.getAttribute('data-act') === 'close') closeSheet(); });
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var f = { name: $('#bk-name').value.trim(), phone: $('#bk-phone').value.trim(), seats: parseInt($('#bk-seats').value, 10) || 1, note: $('#bk-note').value.trim() };
      var err = $('#bk-err');
      if (f.name.length < 2) { err.textContent = 'Napiš prosím jméno a příjmení.'; err.hidden = false; return; }
      $('#bk-go').disabled = true; err.hidden = true;
      try {
        await api.book(t.id, f);
        store('me', { name: f.name, phone: f.phone });
        closeSheet(); toast('Hotovo, jsi zapsaný. Místo je tvoje.');
        await refresh();
      } catch (ex) { err.textContent = errText(ex); err.hidden = false; $('#bk-go').disabled = false; refresh(); }
    });
  }
  function trainingLink(t) { return location.href.split('#')[0].split('?')[0] + '?t=' + encodeURIComponent(t.id) + '#rozpis'; }
  function inviteText(t) {
    var f = free(t), admin = route() === 'sprava';
    var head = admin ? '🏍️ Trénink s Paťasem' : '🏍️ Pojď se mnou na trénink!';
    return head + '\n' + (t.title || 'Trénink') + '\n📅 ' + dayLabel(t.starts_at) + ', ' + timeRange(t) +
      (t.price ? '\n💰 ' + t.price : '') + (f > 0 ? '\nVolná místa: ' + f + ' z ' + t.capacity : '\nTeď je plno, ale sleduj uvolněná místa.') +
      '\n\nPřihlásíš se tady: ' + trainingLink(t);
  }
  async function shareTraining(t) {
    var text = inviteText(t);
    if (navigator.share) {
      try { await navigator.share({ title: t.title || 'Trénink', text: text }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    var root = $('#sheet-root');
    root.innerHTML = '<div class="sheet-bg" data-act="close"><div class="sheet" role="dialog" aria-modal="true"><h3>Sdílet trénink</h3>' +
      '<pre class="share-preview">' + esc(text) + '</pre><div class="actions">' +
      '<a class="btn primary" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(text) + '">Poslat přes WhatsApp</a>' +
      '<button type="button" class="small" id="sh-copy">Zkopírovat</button><button type="button" class="small" data-act="close">Zavřít</button></div></div></div>';
    root.querySelector('.sheet-bg').addEventListener('click', function (e) { if (e.target.getAttribute('data-act') === 'close') closeSheet(); });
    $('#sh-copy').onclick = async function () { try { await navigator.clipboard.writeText(text); toast('Zkopírováno, vlož to kamarádovi.'); } catch (e) { toast('Kopírování nejde, použij WhatsApp.'); } };
  }
  function closeSheet() { $('#sheet-root').innerHTML = ''; }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });

  // ---------- events ----------
  function find(id) { return S.list.filter(function (t) { return t.id === id; })[0]; }
  function bindView(r) {
    var view = $('#view');
    $all('[data-filter]', view).forEach(function (b) { b.onclick = function () { S.filter = b.getAttribute('data-filter'); store('filter', S.filter); render(); }; });
    $all('[data-act]', view).forEach(function (b) {
      var act = b.getAttribute('data-act'), card = b.closest('[data-id]'), t = card && find(card.getAttribute('data-id'));
      b.onclick = async function () {
        if (act === 'reload') return refresh();
        var hc = b.closest('.hist');
        if (act === 'rate-open') { S.rateOpen = hc.getAttribute('data-b'); S.rateStars = 0; return render(); }
        if (act === 'rate-close') { S.rateOpen = null; return render(); }
        if (act === 'share') return shareTraining(t);
        if (act === 'book') {
          if (!S.signedIn) { S.pending = t.id; store('pending', t.id); location.hash = '#ucet'; toast('Nejdřív se přihlas nebo si založ účet.'); return; }
          var cnt = Math.min(S.seatPick[t.id] || 1, free(t), 6);
          b.disabled = true; b.textContent = 'Přihlašuji…';
          try { await api.join(t.id, cnt); delete S.seatPick[t.id]; toast(cnt > 1 ? 'Zarezervováno ' + seatWord(cnt) + '.' : 'Jsi přihlášený na trénink.'); } catch (e) { toast(errText(e)); }
          return refresh();
        }
        if (act === 'pick-add' || act === 'pick-sub') {
          var cur = S.seatPick[t.id] || 1;
          S.seatPick[t.id] = Math.max(1, Math.min(cur + (act === 'pick-add' ? 1 : -1), free(t), 6));
          return render();
        }
        if (act === 'seat-add' || act === 'seat-sub') {
          var want = (t.my_seats || 1) + (act === 'seat-add' ? 1 : -1);
          b.disabled = true;
          try { await api.setSeats(b.getAttribute('data-b'), want); toast('Máš zarezervováno ' + seatWord(want) + '.'); } catch (e) { toast(errText(e)); }
          return refresh();
        }
        if (act === 'reg-toggle') { S.regMode = !S.regMode; return render(); }
        if (act === 'cancel') {
          if (!b.getAttribute('data-sure')) { b.setAttribute('data-sure', '1'); b.textContent = 'Opravdu odhlásit?'; return; }
          b.disabled = true;
          try { await api.leave(b.getAttribute('data-b')); toast('Odhlášeno. Místo se uvolnilo.'); } catch (e) { toast(errText(e)); }
          return refresh();
        }
        if (act === 'push-on') { b.disabled = true; try { await pushOn(); } catch (e) { toast(errText(e)); b.disabled = false; } return; }
        if (act === 'push-off') { b.disabled = true; await pushOff(); return; }
        if (act === 'push-hide') { store('pushHide', 1); render(); return; }
        if (act === 'logout') { await pushOff(true); await api.logout(); S.isAdmin = false; S.signedIn = false; S.profile = null; S.history = null; S.ratings = null; S.editing = null; S.peopleFor = null; location.hash = '#rozpis'; return refresh(); }
        if (act === 'edit') { S.editing = t.id; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
        if (act === 'edit-close') { S.editing = null; return render(); }
        if (act === 'copy-week') {
          var src = find(S.editing); if (!src) return;
          var c = Object.assign({}, src, { id: null, cancelled: false, starts_at: new Date(new Date(src.starts_at).getTime() + 7 * 864e5).toISOString(), ends_at: new Date(new Date(src.ends_at).getTime() + 7 * 864e5).toISOString() });
          try { await api.saveTraining(c); toast('Zkopírováno na ' + fmtDayShort.format(new Date(c.starts_at)) + '.'); } catch (e) { toast(errText(e)); }
          return refresh();
        }
        if (act === 'delete') {
          if (!b.getAttribute('data-sure')) { b.setAttribute('data-sure', '1'); b.textContent = t.booked ? 'Smazat i s ' + t.booked + ' rezervacemi?' : 'Opravdu smazat?'; return; }
          try { await api.deleteTraining(t.id); toast('Trénink smazán.'); } catch (e) { toast(errText(e)); }
          if (S.editing === t.id) S.editing = null;
          return refresh();
        }
        if (act === 'share-days') { S.shareDays = parseInt(b.getAttribute('data-d'), 10) || 2; return render(); }
        if (act === 'share-copy') {
          var tx = shareText(S.shareDays);
          try { await navigator.clipboard.writeText(tx); toast('Text zkopírovaný, vlož ho do skupiny.'); } catch (e) { toast('Kopírování nejde, použij tlačítko WhatsApp.'); }
          return;
        }
        if (act === 'seen' || act === 'seen-all') {
          b.disabled = true;
          try { await api.markSeen(act === 'seen' ? b.getAttribute('data-b') : null); } catch (e) { toast(errText(e)); b.disabled = false; return; }
          var id = b.getAttribute('data-b');
          S.inbox = act === 'seen' ? S.inbox.filter(function (x) { return x.booking_id !== id; }) : [];
          toast(act === 'seen' ? 'Odkliknuto.' : 'Vše odkliknuto.');
          return render();
        }
        if (act === 'people') {
          if (S.peopleFor === t.id) { S.peopleFor = null; return render(); }
          S.peopleFor = t.id; S.people = [];
          try { S.people = await api.bookings(t.id); } catch (e) { toast(errText(e)); }
          return render();
        }
        if (act === 'rm') {
          if (!b.getAttribute('data-sure')) { b.setAttribute('data-sure', '1'); b.textContent = 'Opravdu?'; return; }
          try { await api.removeBooking(b.getAttribute('data-b')); S.people = await api.bookings(S.peopleFor); } catch (e) { toast(errText(e)); }
          return refresh();
        }
      };
    });
    var login = $('#login');
    if (login) login.onsubmit = async function (e) {
      e.preventDefault(); var err = $('#lg-err'); err.hidden = true;
      try { await api.login($('#lg-email').value.trim(), $('#lg-pw').value); await afterSignIn(); }
      catch (ex) { err.textContent = errText(ex); err.hidden = false; }
    };
    var reg = $('#reg');
    if (reg) reg.onsubmit = async function (e) {
      e.preventDefault(); var err = $('#rg-err'); err.hidden = true;
      var f = { name: $('#rg-name').value.trim(), phone: $('#rg-phone').value.trim(), email: $('#rg-email').value.trim(), password: $('#rg-pw').value };
      if (f.name.length < 2) { err.textContent = 'Napiš prosím jméno a příjmení.'; err.hidden = false; return; }
      try { await api.signUp(f); S.regMode = false; toast('Účet je založený.'); await afterSignIn(); }
      catch (ex) { err.textContent = errText(ex); err.hidden = false; }
    };
    var rf = $('[data-form="rate"]', view);
    if (rf) {
      $all('.star-btn', rf).forEach(function (sb) { sb.onclick = function () {
        S.rateStars = +sb.getAttribute('data-star');
        $all('.star-btn', rf).forEach(function (o) { o.classList.toggle('on', +o.getAttribute('data-star') <= S.rateStars); });
        $('button[type=submit]', rf).disabled = false;
      }; });
      rf.onsubmit = async function (e) {
        e.preventDefault();
        var x = S.history.filter(function (y) { return y.booking_id === S.rateOpen; })[0];
        var stars = S.rateStars || (x && x.stars) || 0; if (!stars) return;
        var c = $('#rt-comment').value.trim();
        $('button[type=submit]', rf).disabled = true;
        try { await api.rate(S.rateOpen, stars, c); if (x) { x.stars = stars; x.comment = c; } S.rateOpen = null; toast('Díky za hodnocení!'); }
        catch (ex) { toast(errText(ex)); }
        render();
      };
    }
    var prof = $('#prof');
    if (prof) prof.onsubmit = async function (e) {
      e.preventDefault(); var err = $('#pf-err'); err.hidden = true;
      var f = { name: $('#pf-name').value.trim(), phone: $('#pf-phone').value.trim() };
      try { await api.updateProfile(f); S.profile = f; toast('Uloženo.'); refresh(); }
      catch (ex) { err.textContent = errText(ex); err.hidden = false; }
    };
    var tf = $('#t-form');
    if (tf) tf.onsubmit = async function (e) {
      e.preventDefault(); var err = $('#tf-err'); err.hidden = true;
      var date = $('#tf-date').value, st = $('#tf-start').value, en = $('#tf-end').value;
      var t = {
        id: S.editing || null, title: $('#tf-title').value.trim(), type: $('#tf-type').value.trim(), coach: $('#tf-coach').value.trim(),
        capacity: parseInt($('#tf-cap').value, 10) || 1, price: $('#tf-price').value.trim(), note: $('#tf-note').value.trim(),
        cancelled: $('#tf-cancelled') ? $('#tf-cancelled').checked : false,
        starts_at: toIso(date, st), ends_at: toIso(date, en)
      };
      if (t.ends_at <= t.starts_at) { err.textContent = 'Konec musí být po začátku.'; err.hidden = false; return; }
      try { await api.saveTraining(t); toast(S.editing ? 'Uloženo.' : 'Trénink přidán.'); S.editing = null; tf.reset(); } catch (ex) { err.textContent = errText(ex); err.hidden = false; return; }
      refresh();
    };
    var ap = $('[data-form="add-person"]', view);
    if (ap) ap.onsubmit = async function (e) {
      e.preventDefault();
      var f = { name: ap.n.value.trim(), phone: ap.p.value.trim(), seats: parseInt(ap.k.value, 10) || 1 };
      if (f.name.length < 2) return;
      try { await api.addBooking(S.peopleFor, f); S.people = await api.bookings(S.peopleFor); toast('Přidáno.'); } catch (ex) { toast(errText(ex)); }
      refresh();
    };
  }

  // ---------- boot ----------
  var START_HASH = (location.hash || '').replace('#', '');
  var FOCUS = (location.search.match(/[?&]t=([^&#]+)/) || [])[1] || null;
  if (FOCUS) { FOCUS = decodeURIComponent(FOCUS); START_HASH = 'rozpis'; S.filter = ''; if (location.hash !== '#rozpis') location.hash = '#rozpis'; }
  function focusShared() {
    if (!FOCUS || route() !== 'rozpis') return;
    var el = document.querySelector('[data-id="' + FOCUS.replace(/"/g, '') + '"]');
    if (!el) return;
    el.classList.add('focus'); el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    FOCUS = null;
    history.replaceState(null, '', location.pathname + '#rozpis');
  }
  if (CFG.title) { $('#app-title').textContent = CFG.title; document.title = CFG.title; }
  $('#mode-badge').hidden = !DEMO;
  function setThemeBtn() { $('#theme-btn').textContent = document.body.classList.contains('dark') ? '☀' : '☾'; }
  setThemeBtn();
  $('#theme-btn').onclick = function () {
    var dark = document.body.classList.toggle('dark');
    store('tema', dark ? 'tmave' : 'svetle'); setThemeBtn();
    var m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = dark ? '#07090b' : '#15191e';
  };
  window.addEventListener('hashchange', function () { closeSheet(); render(); window.scrollTo(0, 0); });
  // Background refresh only redraws the list views, never a page with a form being filled in.
  function bgRefresh() {
    if (document.hidden || $('#sheet-root').innerHTML) return;
    var r = route();
    var a = document.activeElement, typing = a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
    if (r === 'sprava' || (r !== 'rozpis' && r !== 'moje')) {
      // Jinde jen tiše obnovíme nové rezervace; Správu překreslíme, jen když se nic nevyplňuje.
      loadInbox().then(function (changed) {
        if (!changed) return;
        if (r === 'sprava' && !typing && !S.dirty) render();
        else { $('#tab-admin').innerHTML = 'Správa' + (S.inbox.length ? ' <span class="dot">' + S.inbox.length + '</span>' : ''); syncBadge(); }
      });
      return;
    }
    if (typing) return;
    refresh();
  }
  $('#view').addEventListener('input', function () { S.dirty = true; });
  document.addEventListener('visibilitychange', bgRefresh);
  document.addEventListener('visibilitychange', syncBadge);
  setInterval(bgRefresh, 30000);
  (async function () {
    render();
    try {
      S.signedIn = !!(await api.session());
      if (S.signedIn) { S.isAdmin = await api.isAdmin(); S.adminEmail = await api.adminEmail(); S.profile = await api.profile(); }
    } catch (e) { S.isAdmin = false; }
    // Nepřihlášený začíná na přihlášení (pokud neotevřel konkrétní záložku odkazem).
    if (!S.signedIn && !START_HASH) location.hash = '#ucet';
    pushCheck();
    refresh();
  })();
})();
