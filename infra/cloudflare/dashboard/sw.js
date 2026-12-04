"use strict";

self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

self.addEventListener("push", event => {
  let payload;
  try { payload = event.data?.json(); } catch { /* Show the default notification. */ }
  event.waitUntil(self.registration.showNotification("PTIT Garden", {
    body: payload?.body ?? "Có thông báo mới.",
    icon: "/icon-192.png",
    tag: payload?.alertId ? "garden-" + payload.alertId : "garden-test",
    data: { alertId: payload?.alertId ?? null },
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = new URL("/#alerts", self.location.origin);
  const id = event.notification.data?.alertId;
  if (id) target.searchParams.set("alert", id);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const client = windows.find(item => new URL(item.url).origin === target.origin);
    if (client) {
      const navigated = await client.navigate(target.href);
      if (navigated) return navigated.focus();
    }
    return self.clients.openWindow(target.href);
  })());
});
