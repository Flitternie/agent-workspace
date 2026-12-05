// Notifications for the phone page: a push (encrypted on the computer, readable only here) shows as a
// notification; tapping it opens the agent it is about.
self.addEventListener('push', (event) => {
  let n = { title: 'Agent Workspace', body: '', taskId: '', tag: '' };
  try {
    n = { ...n, ...event.data.json() };
  } catch {
    /* not ours */
  }
  event.waitUntil(self.registration.showNotification(n.title, { body: n.body, tag: n.tag || undefined, data: { taskId: n.taskId }, icon: '/icon-192.png', badge: '/icon-192.png' }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.taskId ? `/#/task/${event.notification.data.taskId}` : '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) if ('focus' in c) return c.navigate(url).then((w) => w?.focus());
      return self.clients.openWindow(url);
    }),
  );
});
