// Caches the game's static assets so a case can be replayed with no
// connection, mirroring ela-pastry-kitchen/sw.js. The game already has no
// backend and persists nothing outside localStorage, so once these files
// are cached the whole thing works offline — this just makes that first
// cache happen proactively instead of relying on the browser's own HTTP
// cache (which a hard refresh or cleared cache can drop).
//
// Network-first, not cache-first: a cache-first shell means a code update
// pushed to Vercel never reaches a device that already has the game
// cached, since every reload keeps re-serving whatever was cached on the
// very first visit, forever. Network-first tries the real network on
// every load (so a fix ships immediately) and only drops back to the
// cached copy when that fetch actually fails (i.e. truly offline).
const CACHE_NAME = "root-and-bloom-case-files-v5";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./app.js",
  "./styles.css",
  "./engine/mystery-engine.js",
  "./engine/question-engine.js",
  "./engine/progress.js",
  "./engine/parent-sync.js",
  "./engine/case-lab.js",
  "./ui/accusation.js",
  "./ui/case-board.js",
  "./ui/case-closed.js",
  "./ui/case-lab.js",
  "./ui/celebration.js",
  "./ui/notebook.js",
  "./ui/parent-view.js",
  "./ui/question-card.js",
  "./ui/recipe-order-game.js",
  "./ui/sfx.js",
  "./ui/suspect-files.js",
  "./minigames/recipe-order.js",
  "./data/recipes.json",
  "./data/mystery-pools.json",
  "./data/case-flavors.json",
  "./study-modules/module-index.json",
  "./study-modules/vocab-set-a.json",
  "./study-modules/vocab-set-b.json",
  "./study-modules/spelling-week-1.json",
  "./study-modules/spelling-week-2.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Google Fonts (the theme's typefaces) are cached too, so a replay with no
// connection keeps the right look instead of falling back to Georgia.
const FONT_ORIGINS = ["https://fonts.googleapis.com", "https://fonts.gstatic.com"];

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const isFont = FONT_ORIGINS.includes(url.origin);
  if (url.origin !== self.location.origin && !isFont) return;
  if (event.request.method !== "GET") return;

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok || (isFont && res.type === "opaque")) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
