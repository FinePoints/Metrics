const CACHE_NAME = "slide-metrics-v1.3.33";
const scope = self.registration.scope;

const sdk = ["app","auth","storage","functions","firestore"].map(name =>
  "https://www.gstatic.com/firebasejs/11.6.1/firebase-"+name+".js");
self.addEventListener("install", event => {
  event.waitUntil((async()=>{
    const cache=await caches.open(CACHE_NAME);
    await cache.addAll([
      ...sdk,
      new Request(new URL("shared.js",scope),{cache:"reload"}),
      new Request(new URL("shared.css",scope),{cache:"reload"}),
      new Request(new URL("operations.js",scope),{cache:"reload"}),
      new Request(new URL("operations.css",scope),{cache:"reload"}),
      new Request(new URL("display.js",scope),{cache:"reload"}),
      new Request(new URL("display.css",scope),{cache:"reload"}),
      new Request(new URL("display.html",scope),{cache:"reload"}),
      new Request(new URL("tv/index.html",scope),{cache:"reload"})
    ]);
    await cache.add(new Request(new URL("updates.js",scope),{cache:"reload"})).catch(()=>{});
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const obsolete = keys.filter(key =>
      /^slide-metrics-v\d+\.\d+\.\d+$/.test(key) && key !== CACHE_NAME);
    await Promise.all(obsolete.map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

// Offline navigation fallback contains no room data or admin controls.
function offlinePage() {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>WaltonCast offline</title>
    <style>body{display:grid;place-items:center;min-height:100vh;margin:0;background:#0053e2;color:white;text-align:center;font:16px Arial}
    button{font:inherit;padding:12px 20px;border:0;border-radius:24px;background:#ffc220;color:#001e60}</style>
    <main><h1>WaltonCast</h1><p>You’re offline. We’ll retry when you reconnect.</p>
    <button onclick="location.reload()">Try again</button></main>
    <script>addEventListener("online",()=>setTimeout(()=>location.reload(),500))</script></html>`,
    {status:503,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"}});
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method === "GET" && sdk.includes(request.url)) {
    event.respondWith(caches.open(CACHE_NAME).then(async cache=>
      await cache.match(request) || fetch(request)));
    return;
  }
  if (request.destination === "image" && request.mode === "no-cors" &&
      request.url.startsWith("https://firebasestorage.googleapis.com/")) {
    event.respondWith((async()=>{
      for (const key of await caches.keys()) {
        if (!key.startsWith("sm-media:")) continue;
        const hit=await caches.match(request,{cacheName:key});
        if(hit)return hit;
      }
      return fetch(request);
    })());
    return;
  }
  if (request.method !== "GET" || !request.url.startsWith(scope) ||
      request.headers.has("authorization") || request.headers.has("range")) return;
  const url = new URL(request.url);
  const path = url.pathname.slice(new URL(scope).pathname.length);
  const display = path === "display.html";
  const tvEntry = path === "tv" || path === "tv/" || path === "tv/index.html";
  const asset = /^((shared|operations|studio|display)\.(js|css)|figtree\.woff2|updates\.js|favicon\.svg|waltoncast\.svg|facts\.json)$/.test(path);
  // Always revalidate Control Center without saving it for offline use.
  if (path === "admin.html" && request.mode === "navigate") {
    event.respondWith(fetch(request,{cache:"no-cache"}).catch(offlinePage));
    return;
  }
  if (!display && !tvEntry && !asset && path !== "" && path !== "index.html") return;

  // Only static files use a shared key. Room and timestamp values stay out of storage.
  const allowed = display ? ["room", "kiosk", "trusted", "mode", "v"] : asset ? ["v", "t"] : ["v"];
  if (!asset) allowed.push("wcRefresh");
  for (const key of url.searchParams.keys()) if (!allowed.includes(key)) return;
  const applying = request.mode === "navigate" && url.searchParams.has("wcRefresh");
  url.search = "";
  const key = tvEntry ? new URL("tv/index.html", scope).href : url.href;
  const network = asset ? fetch(request) : fetch(request,{cache:applying ? "reload" : "no-cache"});
  event.waitUntil(network.then(async response => {
    if (response.status !== 200 || response.type !== "basic" || response.redirected ||
        /private|no-store/i.test(response.headers.get("cache-control") || "")) return;
    const copy = response.clone();
    const cache = await caches.open(CACHE_NAME);
    await cache.put(key, copy);
  }).catch(() => {}));

  event.respondWith((async () => {
    const response = await network.catch(() => null);
    if (response && response.status < 500) return response;
    try {
      const cache = await caches.open(CACHE_NAME);
      const saved = await cache.match(key);
      if (saved) return saved;
    } catch {}
    if (response) return response;
    if (request.mode === "navigate") return offlinePage();
    return new Response("Offline. Reconnect and reload WaltonCast.", {
      status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  })());
});
