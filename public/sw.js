// Minimal, deliberately conservative service worker.
//
// This exists to (a) make the site an installable PWA, (b) get Safari/iOS to treat this origin's
// storage (including the IndexedDB book downloads added later) as exempt from the 7-day
// no-interaction eviction it applies to regular tabs without an active service worker, and
// (c) let the app cold-launch (not just stay alive once already open) while fully offline.
//
// It intentionally does NOT cache /api/* responses, ever -- those carry per-account data, and
// this app supports multiple local user accounts in one browser. Cache Storage is shared
// per-origin regardless of who's logged in (cookies aren't part of the cache key), so caching an
// API response here would risk serving one account's data to another after a login switch.
//
// Pages ARE cached, but safely: every route in this app ("/", "/read/[identifier]", etc.) is a
// "use client" component that server-renders with empty/default state and only fills in
// per-account data after mount via its own fetch() calls to /api/* (see src/app/page.tsx's
// fetchMyLibrary). That means the navigated HTML/RSC shell itself contains nothing account-
// specific -- it's identical for every user -- so caching *it* carries none of the API risk above.
// Pages are cached network-first: the cache is only ever read from when the network request
// itself fails (truly offline), never instead of a live request, so a logged-in session is never
// shadowed by a stale cached page while online.
const STATIC_CACHE = "ishi-read-static-v1";
const PAGES_CACHE = "ishi-read-pages-v1";
const IMAGES_CACHE = "ishi-read-images-v1";

// CLAUDE-ADDED: The one cache written from the page rather than from here -- see
// src/offline/libraryPrefetch.ts, which walks the whole library while online and stores every
// book's cover art and Readium manifest so the library is actually usable with no connection
// (the Android app prefetches the same two things for the same reason). Kept separate from
// IMAGES_CACHE because that one is incidental and gets trimmed by size; this one is deliberate,
// is pruned only against the current library, and must not be evicted to make room for artwork
// the user happened to scroll past.
const OFFLINE_CACHE = "ishi-read-offline-v1";

const KNOWN_CACHES = [STATIC_CACHE, PAGES_CACHE, IMAGES_CACHE, OFFLINE_CACHE];

const OFFLINE_FALLBACK_URL = "/";

const STATIC_PATH_PREFIXES = ["/_next/static/", "/images/", "/fonts/", "/locales/", "/icons/"];
const STATIC_EXACT_PATHS = ["/favicon.ico", "/manifest.webmanifest"];

// Cover art does NOT come from this app's own /images/ folder -- src/app/api/books/route.ts builds
// each book's `cover` as an absolute URL against the Readium server's manifest
// (`new URL(coverHref, manifestUrl)`), and the documented deployment puts Readium behind the same
// nginx at a path like /readium/... (see README). That path matched none of the prefixes above, so
// every cover was a plain network-only passthrough and the whole library rendered coverless in
// airplane mode even though the page shell and book list came back fine.
//
// Covers are safe to cache where API responses are not: they're per-book artwork, identical for
// every account, and carry nothing personal. /api/ stays excluded, so the "no account data in
// Cache Storage" invariant this worker was built around still holds exactly as written.
const MAX_CACHED_IMAGES = 600;

// CLAUDE-ADDED: Every cache.match in here passes this. Next's App Router stamps responses with
// `Vary: RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Url`, and Cache Storage honours
// Vary when matching -- so a stored page could silently fail to match an otherwise identical
// later request purely because one of those headers was present on one and not the other. The
// symptom is the worst possible one: everything looks cached, and the offline cold launch still
// falls through to the browser's "you have no connection" error. We only ever store one response
// per URL here, so there is nothing for Vary to usefully disambiguate.
const MATCH_OPTIONS = { ignoreVary: true };

function isCacheableStatic(url) {
  if (url.origin !== self.location.origin) return false;
  if (STATIC_EXACT_PATHS.includes(url.pathname)) return true;
  return STATIC_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

function isApiRequest(url) {
  return url.origin === self.location.origin && url.pathname.startsWith("/api/");
}

// CLAUDE-ADDED: Deliberately not origin-scoped. Whether cover art is same-origin depends entirely
// on how the admin pointed the Readium URL setting (a path on this same host behind nginx, or a
// separate host/port), and a library that loses every cover offline because of a deployment detail
// is not a reasonable outcome. A cross-origin cover fetched without CORS is stored as an opaque
// response, which is fine for an <img>.
function isImageRequest(request) {
  return request.destination === "image";
}

// Writes are best-effort: a full origin quota (an audiobook download is three orders of magnitude
// bigger than everything else in here) makes cache.put reject, and an unhandled rejection in a
// fetch handler is a worse outcome than simply not caching this one response.
function putSafely(cache, request, response) {
  return cache.put(request, response).catch((error) => {
    console.error("Service worker cache write failed:", error);
  });
}

self.addEventListener("install", (event) => {
  self.skipWaiting();

  // CLAUDE-ADDED: Precaching the shell is what makes an offline cold launch deterministic. It used
  // to depend entirely on the user having previously *navigated* while the worker was already
  // controlling the page -- and the very first load after a registration is never controlled, so
  // "/" could easily have never been stored at all. That is the likeliest reason relaunching with
  // no connection produced a browser-level error instead of the library: there was nothing to fall
  // back to. Failure here is swallowed on purpose; install must not fail (which would leave the
  // previous worker in place) just because this one fetch didn't land.
  event.waitUntil(
    caches.open(PAGES_CACHE)
      .then((cache) => cache.add(OFFLINE_FALLBACK_URL))
      .catch((error) => {
        console.error("Service worker could not precache the app shell:", error);
      })
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Drops caches from older versions of this worker so a renamed bucket doesn't sit there
      // forever consuming quota that the audiobook downloads need.
      const names = await caches.keys();
      await Promise.all(names.filter((name) => !KNOWN_CACHES.includes(name)).map((name) => caches.delete(name)));
      await self.clients.claim();
    })()
  );
});

async function handleStatic(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request, MATCH_OPTIONS);
  if (cached) return cached;

  const response = await fetch(request);
  if (response.ok) putSafely(cache, request, response.clone());
  return response;
}

async function handleNavigation(request) {
  const cache = await caches.open(PAGES_CACHE);

  try {
    const response = await fetch(request);
    if (response.ok) putSafely(cache, request, response.clone());
    return response;
  } catch (networkError) {
    // Truly offline (fetch itself threw, not just a non-2xx response) -- serve this exact route
    // from cache if we've ever visited it online before, else fall back to the cached library
    // shell so a cold launch lands somewhere real instead of the browser's own offline page.
    const cachedExact = await cache.match(request, MATCH_OPTIONS);
    if (cachedExact) return cachedExact;

    const cachedFallback = await cache.match(OFFLINE_FALLBACK_URL, MATCH_OPTIONS);
    if (cachedFallback) return cachedFallback;

    throw networkError;
  }
}

// Covers never change for a given URL (api/books/route.ts fingerprints content and re-points the
// URL when a file is replaced), so cache-first is both correct and the fastest path. The
// deliberately-prefetched copy wins over the incidental one.
async function handleImage(request) {
  const offlineCache = await caches.open(OFFLINE_CACHE);
  const prefetched = await offlineCache.match(request, MATCH_OPTIONS);
  if (prefetched) return prefetched;

  const cache = await caches.open(IMAGES_CACHE);
  const cached = await cache.match(request, MATCH_OPTIONS);
  if (cached) return cached;

  const response = await fetch(request);
  if (response.ok || response.type === "opaque") {
    putSafely(cache, request, response.clone()).then(() => trimImageCache(cache));
  }
  return response;
}

// Keeps a large library's artwork from growing without bound -- and, more importantly on iOS, from
// crowding out the downloaded audiobooks themselves under the same origin quota. Oldest-inserted
// entries go first (Cache Storage preserves insertion order on keys()).
async function trimImageCache(cache) {
  const keys = await cache.keys();
  const excess = keys.length - MAX_CACHED_IMAGES;
  for (let i = 0; i < excess; i++) await cache.delete(keys[i]);
}

// CLAUDE-ADDED: Transparent while online -- it awaits the real network request and returns it
// untouched, caching nothing. Its only job is that, when the network throws, anything the library
// prefetch deliberately stored (a Readium manifest, most importantly, which is what lets a book's
// metadata resolve with no connection) is served instead of the request simply failing. Nothing
// reaches this cache except via src/offline/libraryPrefetch.ts, so offline behaviour here is
// limited to exactly what the app chose to store in advance.
async function handleWithOfflineFallback(request) {
  try {
    return await fetch(request);
  } catch (networkError) {
    const cache = await caches.open(OFFLINE_CACHE);
    const cached = await cache.match(request, MATCH_OPTIONS);
    if (cached) return cached;
    throw networkError;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }

  // Never touched, in either direction -- not read from, not written to.
  if (isApiRequest(url)) return;

  if (isImageRequest(request)) {
    event.respondWith(handleImage(request));
    return;
  }

  if (isCacheableStatic(url)) {
    event.respondWith(handleStatic(request));
    return;
  }

  // Readium manifests land here: same-origin when nginx proxies Readium at a path, cross-origin
  // when it's a separate host. Restricted to requests with no particular destination (a bare
  // fetch() for data) so this never interposes on media, scripts or stylesheets.
  if (request.destination === "") {
    event.respondWith(handleWithOfflineFallback(request));
  }
});
