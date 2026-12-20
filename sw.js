// Cache-first so the app opens at the gym with no signal; refreshes in the background,
// so a new version shows up the next time it's opened.
const CACHE = "playbook-v4";
const SHELL = ["./", "index.html", "app.css", "app.js", "core.js", "data/program.json", "data/exercises.json", "data/food.json", "icon-192.png", "audio/session-loop.m4a"];
const cacheable = (url) => url.startsWith(self.registration.scope) || /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(url);

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(SHELL);
    await self.skipWaiting();
    // every exercise video, so form help works at the gym with no signal (about 25 MB, fetched in the background)
    const { exercises } = await (await fetch("data/exercises.json")).json();
    for (const e of exercises) await c.addAll([`vid/${e.id}.mp4`, `vid/${e.id}.jpg`]).catch((err) => console.error(`event=precache_failed id=${e.id} cause=${err.message}`));
  })());
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Safari asks for video in byte ranges; answer them from the cached file.
async function ranged(request) {
  const hit = await caches.match(request.url);
  if (!hit) return fetch(request);
  const buf = await hit.arrayBuffer(), size = buf.byteLength;
  const m = /bytes=(\d*)-(\d*)/.exec(request.headers.get("range"));
  const start = m[1] ? Number(m[1]) : size - Number(m[2]);
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return new Response(buf.slice(start, end + 1), { status: 206, headers: { "Content-Type": hit.headers.get("Content-Type") || "video/mp4", "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1), "Accept-Ranges": "bytes" } });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || !cacheable(request.url)) return;
  if (request.headers.has("range")) { event.respondWith(ranged(request)); return; }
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
