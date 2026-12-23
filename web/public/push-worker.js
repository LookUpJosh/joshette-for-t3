self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

self.addEventListener("push", event => {
  const { title, body, id, threadId, questionId } = event.data.json();
  event.waitUntil(self.registration.showNotification("Zeus - " + title, {
    body, tag: id, data: { threadId, questionId }, icon: "/icon-192.png",
  }).then(() => fetch("/api/push/displayed", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id }), credentials: "same-origin",
  }).catch(() => {})));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = new URL("/", self.location.origin);
  if (event.notification.data.questionId) url.searchParams.set("question", event.notification.data.questionId);
  else if (event.notification.data.threadId) url.searchParams.set("session", event.notification.data.threadId);
  event.waitUntil(self.clients.openWindow(url.href));
});
