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

self.addEventListener("push", event => {
  const { title, body, id, threadId, questionId, device } = event.data.json();
  const receipt = { id, device, received: Date.now() };
  event.waitUntil(self.registration.showNotification("Zeus - " + title, {
    body, tag: id, data: { threadId, questionId }, icon: "/icon-192.png",
  }).then(() => { receipt.displayed = Date.now(); }, e => { receipt.error = e?.name || "Error"; })
    .then(() => report(receipt)).catch(() => {}));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = new URL("/", self.location.origin);
  if (event.notification.data.questionId) url.searchParams.set("question", event.notification.data.questionId);
  else if (event.notification.data.threadId) url.searchParams.set("session", event.notification.data.threadId);
  event.waitUntil(self.clients.openWindow(url.href));
});
