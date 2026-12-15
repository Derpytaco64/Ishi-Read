/**
 * Rewrites an absolute external URL through the local proxy API to avoid CORS issues.
 * Relative URLs, same-origin URLs, and non-http(s) URLs are returned unchanged.
 */
export const proxyUrl = (url: string | undefined): string | undefined => {
  if (!url) return undefined;

  try {
    const parsed = new URL(url, typeof location === "undefined" ? undefined : location.href);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return url;

    // CLAUDE-ADDED: A same-origin URL has no CORS problem to solve, so proxying it was always a
    // pointless server round-trip -- and once the app had to work offline it became an actual
    // failure. The documented deployment puts Readium behind the same nginx (see README), which
    // makes every cover same-origin, and /api/proxy is an API route the service worker
    // deliberately never caches. So the audiobook player asked for its cover through a URL that
    // cannot resolve without a connection, while the cover's real bytes sat in Cache Storage under
    // the direct URL the library grid uses. The grid showed its cover offline and the player
    // didn't, for no reason other than this rewrite.
    if (typeof location !== "undefined" && parsed.origin === location.origin) return url;

    return `/api/proxy?url=${ encodeURIComponent(url) }`;
  } catch {
    // relative or invalid — return as-is
  }

  return url;
}
