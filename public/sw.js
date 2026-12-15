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
const OFFLINE_FALLBACK_URL = "/";

// Cover art does NOT come from this app's own /images/ folder -- src/app/api/books/route.ts builds
// each book's `cover` as an absolute URL against the Readium server's manifest
// (`new URL(coverHref, manifestUrl)`), and the documented deployment puts Readium behind the same
// nginx at a path like /readium/... (see README). That path matched none of the prefixes below, so
// every cover was a plain network-only passthrough and the whole library rendered coverless in
// airplane mode even though the page shell and book list came back fine.
//
// Covers are safe to cache where API responses are not: they're per-book artwork, identical for
// every account, and carry nothing personal. The rule is deliberately narrow -- same-origin image
// requests only, never anything under /api/ -- so the "no account data in Cache Storage" invariant
// this worker was built around still holds exactly as written.
const MAX_CACHED_IMAGES = 600;

function isCacheableImage(request, url) {
  if (request.destination !== "image") return false;
  if (url.origin !== self.location.origin) return false;
  return !url.pathname.startsWith("/api/");
}

// Covers never change for a given URL (the route fingerprints content and re-points the URL when a
// file is replaced), so serving from cache first is both correct and the fastest path; a miss falls
// through to the network and backfills.
async function handleImage(request) {
  const cache = await caches.open(IMAGES_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response.ok) {
    cache.put(request, response.clone()).then(() => trimImageCache(cache));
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

const STATIC_PATH_PREFIXES = ["/_next/static/", "/images/", "/fonts/", "/locales/", "/icons/"];
const STATIC_EXACT_PATHS = ["/favicon.ico", "/manifest.webmanifest"];

function isCacheableStatic(url) {
  if (url.origin !== self.location.origin) return false;
  if (STATIC_EXACT_PATHS.includes(url.pathname)) return true;
  return STATIC_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

async function handleStatic(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

async function handleNavigation(request) {
  const cache = await caches.open(PAGES_CACHE);

  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (networkError) {
    // Truly offline (fetch itself threw, not just a non-2xx response) -- serve this exact route
    // from cache if we've ever visited it online before, else fall back to the cached library
    // shell so a cold launch lands somewhere real instead of the browser's own offline page.
    const cachedExact = await cache.match(request);
    if (cachedExact) return cachedExact;

    const cachedFallback = await cache.match(OFFLINE_FALLBACK_URL);
    if (cachedFallback) return cachedFallback;

    throw networkError;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }

  if (isCacheableStatic(url)) {
    event.respondWith(handleStatic(request));
    return;
  }

  if (isCacheableImage(request, url)) {
    event.respondWith(handleImage(request));
  }
  // Everything else (/api/*, cross-origin, etc.) is left untouched -- network-only passthrough.
});
