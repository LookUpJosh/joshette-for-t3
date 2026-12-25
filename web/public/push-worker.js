self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

// Kept until Zeus confirms it, because the phone may not be connected to Zeus when an alert arrives.
// The app sends what is left when it is next opened (sendLateReceipts in api.ts). No alert text is stored.
async function report(receipt) {
  const key = "/push-receipt/" + encodeURIComponent(receipt.id);
  const kept = await caches.open("zeus-push-receipts").catch(() => null);
  await kept?.put(key, new Response(JSON.stringify(receipt))).catch(() => {});
  const res = await fetch("/api/push/displayed", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(receipt), credentials: "same-origin",
  });
  if (res.ok) await kept?.delete(key);
}

// The number on the app's icon. Zeus works it out and sends it with each alert; nothing is added up here. `rev` grows
// with every change, and the newest one seen is kept (the open app keeps it too, in badge.ts), so an alert that
// arrives late cannot bring an old number back. Without the feature, or without the number, nothing happens.
async function setBadge(count, rev) {
  if (!Number.isInteger(count) || count < 0 || typeof rev !== "number" || !self.navigator?.setAppBadge) return;
  const kept = await caches.open("zeus-badge").catch(() => null);
  const last = Number(await kept?.match("/badge-rev").then(r => r?.text()).catch(() => 0)) || 0;
  if (rev < last) return;
  await kept?.put("/badge-rev", new Response(String(rev))).catch(() => {});
  await (count ? self.navigator.setAppBadge(count) : self.navigator.clearAppBadge());
}

self.addEventListener("push", event => {
  const { title, body, id, threadId, questionId, device, badge, badgeRev } = event.data.json();
  const receipt = { id, device, received: Date.now() };
  // The alert is always shown, whatever becomes of the number.
  event.waitUntil(Promise.all([self.registration.showNotification("Zeus - " + title, {
    body, tag: id, data: { threadId, questionId }, icon: "/icon-192.png",
  }).then(() => { receipt.displayed = Date.now(); }, e => { receipt.error = e?.name || "Error"; })
    .then(() => report(receipt)).catch(() => {}), setBadge(badge, badgeRev).catch(() => {})]));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = new URL("/", self.location.origin);
  if (event.notification.data.questionId) url.searchParams.set("question", event.notification.data.questionId);
  else if (event.notification.data.threadId) url.searchParams.set("session", event.notification.data.threadId);
  event.waitUntil(self.clients.openWindow(url.href));
});
