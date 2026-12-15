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

      await cache.put(route, response);
      stored += 1;
    } catch (error) {
      if ((error as Error)?.name === "AbortError") return stored;
      console.error(`Error prefetching reader route ${ route }:`, error);
    }
  }

  return stored;
}
