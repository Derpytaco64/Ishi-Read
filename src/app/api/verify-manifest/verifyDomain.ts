// CLAUDE-ADDED: Returns the server's actual answer, or null when there wasn't one.
//
// This used to return `false` from its catch, which conflated "the server says this manifest's
// domain is not allowed" with "we couldn't ask the server at all". Those need different handling:
// /api/verify-manifest is an API route, and the service worker deliberately never caches /api/*, so
// with no connection this fetch always throws -- which meant every offline book open resolved to
// `false` and the reader rendered a "Domain not allowed" error instead of the book. Every book in
// the library goes through /read/manifest/[manifest], so that was every book, downloaded or not.
//
// Null is not "allowed". It's "unanswered", and the callers decide -- see the read routes, which
// only block on an explicit false. Nothing is loosened while online: a reachable server that says
// no still returns false, exactly as before.
export async function verifyManifestUrl(url: string): Promise<boolean | null> {
  if (!url) return false;

  try {
    // Decode the URL first in case it's encoded
    const decodedUrl = decodeURIComponent(url);
    const response = await fetch(`/api/verify-manifest?url=${ encodeURIComponent(decodedUrl) }`);
    return response.ok;
  } catch {
    return null;
  }
}
