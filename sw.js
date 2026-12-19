// Cache-first so the app opens at the gym with no signal; refreshes in the background,
// so a new version shows up the next time it's opened.
const CACHE = "playbook-v2";
const SHELL = ["./", "index.html", "app.css", "app.js", "core.js", "data/program.json", "data/exercises.json", "data/food.json", "icon-192.png", "audio/session-loop.m4a"];
const cacheable = (url) => url.startsWith(self.registration.scope) || /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(url);

self.addEventListener("install", (event) => {
  // the form loops are what you need at the gym, often with no signal: cache all of them up front
  event.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(SHELL);
    const { exercises } = await (await fetch("data/exercises.json")).json();
    await c.addAll(exercises.flatMap((e) => [`ex/${e.id}.webp`, `ex/${e.id}-still.webp`]).concat(["img/chicken-fried-rice.webp", "img/yakhni-pulao.webp"]));
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || !cacheable(request.url) || request.headers.has("range")) return;
  const fresh = fetch(request).then(async (response) => {
    if (response.ok || response.type === "opaque") await (await caches.open(CACHE)).put(request, response.clone());
    return response;
  });
  event.waitUntil(fresh.catch(() => {}));
  event.respondWith(caches.open(CACHE).then((c) => c.match(request)).then((hit) => hit || fresh));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: "window" }).then((w) => (w[0] ? w[0].focus() : self.clients.openWindow("./"))));
});
