/* 나:옴 — sw.js (서비스 워커)
 * 폰에서 알림을 띄우고, 알림을 누르면 앱을 열어 주는 작은 파일이에요.
 * index.html 과 같은 폴더에 두기만 하면 돼요. */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      if (list.length) return list[0].focus();
      return self.clients.openWindow('./index.html');
    })
  );
});
