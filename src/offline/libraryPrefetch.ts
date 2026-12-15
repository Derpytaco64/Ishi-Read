"use client";

import { getManifestUrlFromBookUrl } from "@/helpers/getBookProgress";

// CLAUDE-ADDED: Warms an offline copy of the two things the library needs to render and describe
// itself with no connection -- every book's cover art and every book's Readium manifest. This is
// the web counterpart of what the Android app does on sync, and it exists because caching only
// what the user happened to scroll past left a relaunched-offline library showing titles against
// blank covers.
//
// Why Cache Storage rather than IndexedDB: these are fetched by URL by code that has no idea any
// of this exists -- <img src={publication.cover}> in PublicationGrid, and usePublication's plain
// fetch(manifestUrl). Storing them keyed by their own URL means the service worker can serve them
// transparently (see public/sw.js's OFFLINE_CACHE) with no call site changing at all. Putting them
// in IndexedDB would mean rewriting every one of those call sites to look here first.
//
// What is deliberately NOT prefetched: the audio/EPUB files themselves. Those are hundreds of MB
// each and stay an explicit, per-book user decision (see offlineDownloadQueue). This is only the
// few-KB-per-book metadata layer.

// Must stay in step with the same-named constants in public/sw.js -- that file is plain static
// JavaScript served as the worker, so it can't import from here.
const OFFLINE_CACHE = "ishi-read-offline-v1";
const PAGES_CACHE = "ishi-read-pages-v1";
const STATIC_CACHE = "ishi-read-static-v1";

// CLAUDE-ADDED: Next code-splits per route and names every chunk by content hash, so the JS the
// library page needs and the JS the reader needs are different files. The service worker's static
// cache is populated opportunistically -- it only ever holds assets that were actually requested --
// which meant loading "/" online cached the library's chunks and nothing else. Open a downloaded
// book offline after that and the cached reader document loads, React starts hydrating, asks for a
// reader chunk that was never fetched, the request throws, and the page dies with a bare
// "client-side exception". The audiobook was downloaded; the player wasn't.
//
// Caching a page's HTML without the scripts it loads is caching half a page. So every document this
// module stores gets its /_next/static/ references walked and stored too. Reading them out of the
// markup (rather than from a build-time asset list) keeps this correct across deploys with no build
// step to maintain and no hashes to keep in sync -- and this app uses no next/dynamic anywhere, so
// everything hydration needs is referenced in the initial HTML rather than requested later.
const NEXT_STATIC_REFERENCE = /\/_next\/static\/[A-Za-z0-9._/-]+/g;

// Requests run a few at a time rather than all at once. A library of several hundred books fired
// off in parallel would saturate a phone connection, and these are background work that must never
// compete with a download the user is actually waiting on.
const CONCURRENCY = 4;

export interface LibraryPrefetchBook {
  /** The book's route, e.g. "/read/manifest/<encoded manifest url>" -- manifest URL is derived. */
  url: string;
  cover?: string;
}

export interface LibraryPrefetchResult {
  stored: number;
  failed: number;
  pruned: number;
}

function isCacheStorageAvailable(): boolean {
  return typeof caches !== "undefined";
}

// CLAUDE-ADDED: A cover may be this app's own generic placeholder ("/images/genericCover.png", see
// api/books/route.ts's fallback) rather than real artwork. Those are already covered by the
// worker's static cache, so storing them again here would just duplicate bytes under a second key.
function isPrefetchableCover(cover: string | undefined): cover is string {
  if (!cover) return false;
  return !cover.startsWith("/images/");
}

/** Every URL this prefetch is responsible for, in no particular order. */
function collectUrls(books: LibraryPrefetchBook[]): string[] {
  const urls = new Set<string>();

  for (const book of books) {
    if (isPrefetchableCover(book.cover)) urls.add(book.cover);

    const manifestUrl = getManifestUrlFromBookUrl(book.url);
    if (manifestUrl) urls.add(manifestUrl);
  }

  return [...urls];
}

// CLAUDE-ADDED: One normalisation used for storing, for looking up, and for deciding what to
// prune. Cache Storage strips the fragment when it keys an entry, so a URL carrying one would be
// stored under a key that never equals the string we later compare against -- the entry would look
// absent on every launch (re-fetched) and simultaneously look stale to the prune pass (deleted),
// which is exactly the shape of "it downloads everything again every time the app opens". Making
// all three paths agree removes the possibility by construction rather than by assumption.
function cacheKeyFor(url: string): string {
  const absolute = new URL(url, location.href);
  absolute.hash = "";
  return absolute.toString();
}

/**
 * Stores every /_next/static/ asset the given page markup references, so the page can actually
 * boot with no connection rather than just render its first paint and then fail to hydrate.
 *
 * Returns how many were newly stored. Individual failures are counted, not thrown -- a page that
 * cached eleven of its twelve chunks is still worth having, and the twelfth may well be a
 * stylesheet for a route this device never opens.
 */
async function warmPageAssets(html: string, signal?: AbortSignal): Promise<number> {
  const paths = [...new Set(html.match(NEXT_STATIC_REFERENCE) ?? [])];
  if (paths.length === 0) return 0;

  const cache = await caches.open(STATIC_CACHE);
  let stored = 0;

  for (const path of paths) {
    if (signal?.aborted) return stored;

    try {
      const key = cacheKeyFor(path);
      if (await cache.match(key, { ignoreVary: true })) continue;

      const response = await fetch(key, { signal, credentials: "same-origin" });
      if (!response.ok) continue;

      await cache.put(key, response);
      stored += 1;
    } catch (error) {
      if ((error as Error)?.name === "AbortError") return stored;
      console.error(`Offline prefetch could not store asset ${ path }:`, error);
    }
  }

  return stored;
}

async function storeOne(cache: Cache, url: string, signal: AbortSignal): Promise<boolean> {
  const key = cacheKeyFor(url);

  // Already stored from a previous pass -- covers and manifests are immutable for a given URL
  // (the books route re-points the URL when the underlying file changes), so re-fetching one we
  // already hold would be pure waste on every app launch.
  const existing = await cache.match(key, { ignoreVary: true });
  if (existing) return false;

  const sameOrigin = new URL(key).origin === location.origin;

  // Cross-origin only matters when the Readium URL setting points at a separate host rather than a
  // path behind the same nginx. A cover there may well have no CORS headers -- it renders in an
  // <img> regardless, since images aren't subject to CORS unless you read their pixels -- so a
  // failed CORS fetch is retried as `no-cors`, which yields an opaque response. Opaque is fine to
  // store and serve back to an <img>; it just can't be inspected, which nothing here needs to do.
  let response: Response;
  try {
    response = await fetch(key, { signal, credentials: "same-origin" });
  } catch (error) {
    if (sameOrigin || (error as Error)?.name === "AbortError") throw error;
    response = await fetch(key, { signal, mode: "no-cors" });
  }

  // An opaque response reports status 0 / ok false, so `ok` alone would reject every cross-origin
  // cover we just went to the trouble of fetching.
  if (!response.ok && response.type !== "opaque") return false;

  // Surfaced rather than swallowed: a rejection here (a full quota, or a `Vary: *` response) is
  // the difference between "cached once" and "re-fetched on every single launch", and silence
  // would make that indistinguishable from working correctly.
  try {
    await cache.put(key, response);
  } catch (error) {
    console.error(`Offline prefetch could not store ${ key }:`, error);
    return false;
  }

  return true;
}

// CLAUDE-ADDED: Drops anything we hold that the current library no longer refers to -- books
// deleted from the server, or re-pointed to a new fingerprinted URL. Without this the cache would
// only ever grow, and on iOS that growth comes directly out of the quota the downloaded audiobooks
// need.
async function pruneStaleEntries(cache: Cache, keep: Set<string>): Promise<number> {
  const keys = await cache.keys();
  let pruned = 0;

  for (const request of keys) {
    if (keep.has(request.url)) continue;
    await cache.delete(request);
    pruned += 1;
  }

  return pruned;
}

/**
 * Stores every book's cover and manifest for offline use. Safe to call repeatedly -- anything
 * already stored is skipped, so a second call after the library refreshes only does work for
 * books that are actually new.
 */
export async function prefetchLibraryForOffline(
  books: LibraryPrefetchBook[],
  signal?: AbortSignal
): Promise<LibraryPrefetchResult> {
  const result: LibraryPrefetchResult = { stored: 0, failed: 0, pruned: 0 };
  if (!isCacheStorageAvailable() || books.length === 0) return result;

  const cache = await caches.open(OFFLINE_CACHE);
  const urls = collectUrls(books);

  // Same normalisation the entries were stored under, so prune can't delete what storeOne just
  // wrote (see cacheKeyFor).
  const keep = new Set(urls.map(cacheKeyFor));
  result.pruned = await pruneStaleEntries(cache, keep);

  let cursor = 0;
  const abortSignal = signal ?? new AbortController().signal;

  const worker = async () => {
    while (cursor < urls.length) {
      if (abortSignal.aborted) return;
      const url = urls[cursor++];

      try {
        if (await storeOne(cache, url, abortSignal)) result.stored += 1;
      } catch (error) {
        if ((error as Error)?.name === "AbortError") return;
        // A single unreachable cover must not stop the rest of the library being prefetched.
        result.failed += 1;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, urls.length) }, worker));

  return result;
}

/**
 * Refreshes the cached app shell and the scripts it needs to boot.
 *
 * The service worker precaches "/" on install, but it can't know which assets that document pulls
 * in without reading it, and its static cache otherwise only fills with whatever the current
 * session happened to request. After a deploy every chunk hash changes, so the previously-cached
 * set goes stale all at once -- this re-warms the shell on the next online launch rather than
 * leaving the installed app holding a document whose scripts no longer exist.
 */
export async function prefetchAppShell(signal?: AbortSignal): Promise<number> {
  if (!isCacheStorageAvailable()) return 0;

  try {
    const response = await fetch("/", { signal, credentials: "same-origin" });
    if (!response.ok) return 0;

    const html = await response.clone().text();

    const cache = await caches.open(PAGES_CACHE);
    await cache.put("/", response);

    return await warmPageAssets(html, signal);
  } catch (error) {
    if ((error as Error)?.name === "AbortError") return 0;
    console.error("Error prefetching the app shell for offline use:", error);
    return 0;
  }
}

/**
 * Stores the reader route's own page document for each given book route, so opening that book
 * with no connection actually lands on the reader.
 *
 * Without this, a downloaded audiobook is visible in an offline library and still unopenable: the
 * service worker's navigation handler falls back to the cached library shell for any route it has
 * never seen, so tapping the book bounces straight back to where you started. The library shell is
 * the right fallback for an arbitrary unknown route, but a book whose audio is sitting in IndexedDB
 * is not an arbitrary unknown route -- it's the one route the whole feature exists to reach.
 *
 * Scoped to downloaded books on purpose. Warming a document per book across a whole library would
 * be hundreds of HTML fetches to make routes reachable that have nothing to play once they open.
 */
export async function prefetchReaderRoutes(routes: string[], signal?: AbortSignal): Promise<number> {
  if (!isCacheStorageAvailable() || routes.length === 0) return 0;

  const cache = await caches.open(PAGES_CACHE);
  let stored = 0;

  for (const route of routes) {
    if (signal?.aborted) return stored;

    try {
      const existing = await cache.match(route, { ignoreVary: true });
      if (existing) continue;

      // Same-origin credentialed, because the reader route is behind the session cookie -- an
      // unauthenticated fetch would store the login redirect instead of the page.
      const response = await fetch(route, { signal, credentials: "same-origin" });
      if (!response.ok) continue;

      // Clone before caching: cache.put consumes the body, and the markup is needed afterwards to
      // find the reader's own script chunks.
      const html = await response.clone().text();
      await cache.put(route, response);
      stored += 1;

      // The whole point of this function. Without it the reader document is cached and the reader
      // code is not, which fails later and more confusingly than not caching the page at all.
      await warmPageAssets(html, signal);
    } catch (error) {
      if ((error as Error)?.name === "AbortError") return stored;
      console.error(`Error prefetching reader route ${ route }:`, error);
    }
  }

  return stored;
}
