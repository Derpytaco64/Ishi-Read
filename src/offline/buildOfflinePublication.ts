import { EmptyFetcher, Manifest, Publication } from "@readium/shared";

import { OfflineAudiobookRecord } from "./offlineBookStore";
import { registerOfflineHref, unregisterOfflineHref } from "./offlineHrefRegistry";

export interface OfflinePublicationResult {
  manifestObj: Manifest;
  publication: Publication;
  manifestJson: unknown;
  /** Call on reader unmount -- these blob: URLs are only valid for this page's lifetime. */
  cleanup: () => void;
}

type ManifestLinkJson = { href?: string; rel?: string | string[]; children?: ManifestLinkJson[] };

// CLAUDE-ADDED: Rewrites every TOC entry that points at the audio file we've just swapped for a
// blob: URL, keeping each entry's own fragment.
//
// A multi-chapter .m4b has one reading-order track and a TOC whose entries are all that same href
// with a different `#t=` media fragment. Rewriting only the reading-order href left those TOC
// entries still naming the original file, which made the offline TOC disagree with the offline
// reading order -- and buildTocTree marks an entry navigable by testing `readingOrderHrefs.has(
// href)`, so every chapter came out non-navigable, and anything resolving a chapter back to its
// track (useTimeline's current-entry tracking) found nothing. Chapters have to be rewritten in
// lockstep with the track they belong to or the two halves describe different books.
function rewriteTocHrefs(items: ManifestLinkJson[] | undefined, originalHref: string, blobUrl: string): void {
  if (!items) return;

  for (const item of items) {
    if (item.href) {
      const hashIndex = item.href.indexOf("#");
      const bare = hashIndex === -1 ? item.href : item.href.slice(0, hashIndex);
      const fragment = hashIndex === -1 ? "" : item.href.slice(hashIndex);
      if (bare === originalHref) item.href = `${ blobUrl }${ fragment }`;
    }

    rewriteTocHrefs(item.children, originalHref, blobUrl);
  }
}

const hasCoverRel = (rel: string | string[] | undefined): boolean =>
  rel === "cover" || (Array.isArray(rel) && rel.includes("cover"));

// CLAUDE-ADDED: Builds a Publication entirely from what downloadAudiobookForOffline stored, with no
// network access at all. The stored manifest JSON keeps its original hrefs (blob: URLs can't be
// persisted -- they're only valid for the page that created them), so the one-and-only reading-
// order href (every .m4b this app scans is a single track, see bookIdentity.ts) and the cover href
// are rewritten to fresh object URLs here, each time this is called. @readium/navigator's
// AudioPoolManager resolves a reading-order Link to a URL via `link.toURL(publication.baseURL)`
// (see its pickPlayableHref) and hands that straight to an <audio> element's src -- a blob: URL is
// already absolute, so `toURL` returns it unchanged regardless of baseURL, which is why patching
// the href string is enough; no custom Fetcher is needed for actual playback. A Fetcher is still
// required to construct a Publication, but nothing offline ever reads through it -- EmptyFetcher
// throws if it's ever called, which would mean this publication tried to fetch something over the
// network it shouldn't have.
export function buildOfflinePublication(record: OfflineAudiobookRecord): OfflinePublicationResult {
  const manifestJson = JSON.parse(JSON.stringify(record.manifestJson)) as {
    readingOrder?: ManifestLinkJson[];
    resources?: ManifestLinkJson[];
    links?: ManifestLinkJson[];
    toc?: ManifestLinkJson[];
  };

  const objectUrls: string[] = [];
  const audioObjectUrl = URL.createObjectURL(record.audioBlob);
  objectUrls.push(audioObjectUrl);

  const track = manifestJson.readingOrder?.[0];
  if (!track) throw new Error("Stored offline manifest has no audio track");

  // CLAUDE-ADDED: Remembered before the href is overwritten so saved positions can be normalised
  // back to the real href on their way to the server -- see offlineHrefRegistry.ts for why that
  // matters (the navigator stamps whatever href it finds here onto every locator it saves).
  const originalTrackHref = track.href;
  if (originalTrackHref) registerOfflineHref(audioObjectUrl, originalTrackHref);
  track.href = audioObjectUrl;

  // Chapters point at the same file as the track, so they move with it -- see rewriteTocHrefs.
  if (originalTrackHref) rewriteTocHrefs(manifestJson.toc, originalTrackHref, audioObjectUrl);

  if (record.coverBlob) {
    const coverObjectUrl = URL.createObjectURL(record.coverBlob);
    objectUrls.push(coverObjectUrl);

    // CLAUDE-ADDED: readingOrder is searched too, matching Readium's own Manifest.linkWithRel
    // (which is what picked this cover at download time) -- a cover declared there rather than in
    // resources/links would otherwise keep pointing at the network and silently fail offline.
    for (const collection of [manifestJson.resources, manifestJson.links, manifestJson.readingOrder]) {
      const coverEntry = collection?.find((item) => hasCoverRel(item.rel));
      if (coverEntry) coverEntry.href = coverObjectUrl;
    }
  }

  const manifestObj = Manifest.deserialize(manifestJson);
  if (!manifestObj) throw new Error("Failed to parse stored offline manifest");

  // Keeps the Publication's identity as the real manifestUrl (not a blob: URL) -- positionApi.ts,
  // getBookProgress.ts, and everything else that keys sync/progress off this URL needs it to stay
  // the same whether the book is being read online or from an offline download.
  manifestObj.setSelfLink(record.manifestUrl);

  const publication = new Publication({
    manifest: manifestObj,
    fetcher: new EmptyFetcher(),
  });

  return {
    manifestObj,
    publication,
    manifestJson,
    cleanup: () => {
      for (const url of objectUrls) {
        unregisterOfflineHref(url);
        URL.revokeObjectURL(url);
      }
    },
  };
}
