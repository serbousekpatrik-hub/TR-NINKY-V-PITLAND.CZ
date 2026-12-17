// Servisní skript Pitland tréninků: jen přijímá push oznámení (nic nekešuje).
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Pitland tréninky', {
    body: d.body || '', icon: 'icon-192.png', badge: 'icon-192.png', tag: d.tag, data: { url: d.url || '#rozpis' }
  }));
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
