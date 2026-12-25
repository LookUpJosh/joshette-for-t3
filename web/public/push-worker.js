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
// Looking up the newest `rev`, comparing, keeping the new one and setting the icon are one step: two alerts handled
// at once, or an alert and the open app, take turns. The lock is shared with the page. Where a browser has no
// locks, the worker's own alerts still take turns among themselves. A lock that refuses, or that is never given,
// must not leave the number stuck: after a few seconds the step is done without it, and never twice.
const LOCK_WAIT_MS = 4000;
let badgeTurn = Promise.resolve();
function setBadge(count, rev) {
  if (!Number.isInteger(count) || count < 0 || typeof rev !== "number" || !self.navigator?.setAppBadge) return Promise.resolve();
  const step = async () => {
    const kept = await caches.open("zeus-badge").catch(() => null);
    const last = Number(await kept?.match("/badge-rev").then(r => r?.text()).catch(() => 0)) || 0;
    if (rev < last) return;
    await kept?.put("/badge-rev", new Response(String(rev))).catch(() => {});
    await (count ? self.navigator.setAppBadge(count) : self.navigator.clearAppBadge());
  };
  const inTurn = () => (badgeTurn = badgeTurn.then(step, step));
  if (!self.navigator.locks?.request) return inTurn();
  let work, timer;
  const once = () => (work ??= inTurn());
  const stop = new AbortController();
  const late = new Promise(r => { timer = setTimeout(r, LOCK_WAIT_MS, "late"); });
  return Promise.race([Promise.resolve().then(() => self.navigator.locks.request("zeus-badge", { signal: stop.signal }, once)), late])
    .then(how => { if (how === "late" && !work) stop.abort(); }, () => {})
    .then(() => { clearTimeout(timer); return once(); });
}

self.addEventListener("push", event => {
  const { title, body, id, threadId, questionId, device, badge, badgeRev, channelId } = event.data.json();
  const receipt = { id, device, received: Date.now() };
  // The alert is always shown, whatever becomes of the number.
  event.waitUntil(Promise.all([self.registration.showNotification("Zeus - " + title, {
    body, tag: id, data: { threadId, questionId, channelId }, icon: "/icon-192.png",
  }).then(() => { receipt.displayed = Date.now(); }, e => { receipt.error = e?.name || "Error"; })
    .then(() => report(receipt)).catch(() => {}), setBadge(badge, badgeRev).catch(() => {})]));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = new URL("/", self.location.origin);
  if (event.notification.data.questionId) url.searchParams.set("question", event.notification.data.questionId);
  else if (event.notification.data.threadId) url.searchParams.set("session", event.notification.data.threadId);
  const { channelId } = event.notification.data;
  if (typeof channelId !== "string" || !channelId) return event.waitUntil(self.clients.openWindow(url.href));
  // A reply: the chat it is in. A page that is already open, on whatever chat, is told to go there; a closed app
  // starts there. Both are done, because which of them brings the app forward differs between systems.
  url.searchParams.set("channel", channelId);
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true })
    .then(pages => { for (const page of pages) page.postMessage({ zeusOpenChat: channelId }); }, () => {})
    .then(() => self.clients.openWindow(url.href)));
});
