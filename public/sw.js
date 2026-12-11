// Shows NepTune Feedback's notifications and opens the post when one is clicked.
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data.json(); } catch { data = { title: 'NepTune Feedback', body: event.data?.text() || '' }; }
  event.waitUntil(self.registration.showNotification(data.title || 'NepTune Feedback', {
    body: data.body || '', icon: '/apple-touch-icon.png', badge: '/favicon-96x96.png', data: { url: data.url || '/' }, tag: data.url,
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil((async () => {
    const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = tabs.find(t => t.url === url);
    return open ? open.focus() : self.clients.openWindow(url);
  })());
});
