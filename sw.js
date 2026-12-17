// Servisní skript Pitland tréninků: jen přijímá push oznámení (nic nekešuje).
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
// Červené číslo na ikoně: počítadlo nepřečtených oznámení (aplikace ho po otevření vynuluje).
function badgeGet() { return caches.open('pitland-badge').then(function (c) { return c.match('n'); }).then(function (r) { return r ? r.text() : '0'; }).then(function (t) { return parseInt(t, 10) || 0; }).catch(function () { return 0; }); }
function badgeSet(n) { return caches.open('pitland-badge').then(function (c) { return c.put('n', new Response(String(n))); }).catch(function () {}); }
function badgeBump() {
  return badgeGet().then(function (n) { n++; return badgeSet(n).then(function () { if (self.navigator && self.navigator.setAppBadge) return self.navigator.setAppBadge(n).catch(function () {}); }); });
}
self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { body: e.data && e.data.text() }; }
  e.waitUntil(Promise.all([self.registration.showNotification(d.title || 'Pitland tréninky', {
    body: d.body || '', icon: 'icon-192.png', badge: 'icon-192.png', tag: d.tag, data: { url: d.url || '#rozpis' }
  }), badgeBump()]));
});
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var base = self.registration.scope, u = (e.notification.data && e.notification.data.url) || '#rozpis';
  var target = new URL(u, base).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) { if (list[i].url.indexOf(base) === 0 && 'navigate' in list[i]) return list[i].navigate(target).then(function (c) { return c && c.focus(); }); }
    return self.clients.openWindow(target);
  }));
});
