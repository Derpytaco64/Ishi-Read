"use client";

// CLAUDE-ADDED: Maps the blob: URLs buildOfflinePublication swaps into a publication's reading
// order back to the real resource href they stand in for.
//
// Why this has to exist: @readium/navigator's AudioNavigator.createLocator() builds every saved
// position straight from `link.href` (see its source), so while playing an offline download, every
// position the reader saves would carry an href like "blob:https://host/9e1f2a3b-..." -- a URL that
// only means anything inside the one page session that created it. That locator then syncs to the
// server via positionApi, where it becomes the stored position *every* client reads, the Android
// app included.
//
// Neither client actually breaks on it (Android's resumeSecondsFrom() ignores href entirely and
// resumes off locations.fragments; the web re-points a stale href at the only track, see
// useAudioPlayerInit), but that's two independent fallbacks quietly covering for us writing
// meaningless data into shared state. Normalising the href on the way out (see positionApi's
// savePositionToServer) keeps the server's copy identical to what an online session would have
// written, so nothing about the Android setup has to tolerate anything new.
const blobHrefToOriginal = new Map<string, string>();

export function registerOfflineHref(blobUrl: string, originalHref: string): void {
  blobHrefToOriginal.set(blobUrl, originalHref);
}

export function unregisterOfflineHref(blobUrl: string): void {
  blobHrefToOriginal.delete(blobUrl);
}

// Returns the real href for a blob: URL this session swapped in, or the input unchanged for
// anything else -- so callers can run every href through it without caring whether the book
// being read is an offline download or a normal streamed one.
export function resolveOfflineHref(href: string): string {
  if (!href.startsWith("blob:")) return href;

  // A locator href can carry a fragment (the navigator's own `t=` media fragments live in
  // locations.fragments rather than here, but nothing guarantees that for every caller).
  const hashIndex = href.indexOf("#");
  const bare = hashIndex === -1 ? href : href.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? "" : href.slice(hashIndex);

  const original = blobHrefToOriginal.get(bare);
  return original ? `${ original }${ fragment }` : href;
}
