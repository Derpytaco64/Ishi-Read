"use client";

import { useEffect, useRef, useState } from "react";
import { Link } from "@readium/shared";
import {   
  Manifest, 
  Publication, 
  Fetcher, 
  HttpFetcher, 
  Layout, 
  ReadingProgression,
  Feature,
  Profile
} from "@readium/shared";
import { useAppDispatch } from "@/lib/hooks";
import {
  setRTL,
  setFXL,
  setComic,
  setScriptMode,
  setPositionsList,
  setHasDisplayTransformability,
  setTocTree,
} from "@/lib/publicationReducer";
import { getScriptMode } from "@readium/navigator";
import { buildTocTree } from "@/helpers/buildTocTree";
import { setReaderProfile, ReaderProfile } from "@/lib/readerReducer";
import { deserializePositions } from "@/helpers/deserializePositions";
import { ErrorHandler, ProcessedError } from "@/helpers/errorHandler";
import { getOfflineAudiobook } from "@/offline/offlineBookStore";
import { isStandaloneDisplayMode } from "@/offline/useIsStandalonePwa";
import { buildOfflinePublication } from "@/offline/buildOfflinePublication";

export interface UsePublicationOptions {
  url: string;
  onError?: (error: ProcessedError) => void;
  fetcher?: Fetcher;
}

export interface UsePublicationReturn {
  // Loading states
  isLoading: boolean;
  error: ProcessedError | null;
  // CLAUDE-ADDED: True when loading failed specifically because the device is offline and this
  // book isn't one of its downloads -- so the reader can say that, instead of showing the generic
  // network error, which reads as "something is broken" rather than "you didn't download this one."
  // Reachable by opening a bookmark/shared link directly; the library grid already makes
  // non-downloaded audiobooks inert while offline (see page.tsx's isAudiobookUnavailableOffline).
  // Only ever true in the installed app -- see the check below for why a browser tab keeps the
  // plain network error instead.
  isUnavailableOffline: boolean;

  // Publication data
  publication: Publication | null;
  manifest: object | null;
  selfLink: string | null;
  localDataKey: string | null;

  // Profile detection
  profile: ReaderProfile | null;

  // Publication metadata
  isRTL: boolean;
  isFXL: boolean;
  hasDisplayTransformability: boolean;
}

// CLAUDE-ADDED: The bundled Go readium server's CBZ/Divina parser never emits a `toc` -- every page
// image ends up as one flat, untitled readingOrder entry, so the reader's TOC panel shows a bare list
// of however many pages the book has instead of chapters. The one place chapter structure actually
// survives is the CBZ's own folder layout (e.g. "Vol.01 Ch.0001 - The Still House.../03.png"), which
// the Go server's readingOrder hrefs already preserve faithfully -- group consecutive pages sharing a
// parent folder into one chapter entry, using the folder name as its title. A flat archive (everything
// at the zip root, one "folder") has nothing to group, so this returns empty and the pre-existing
// flat-list fallback in useTimeline/buildTocTree takes over unchanged.
function buildDivinaToc(readingOrder: unknown): { href: string; title: string }[] {
  if (!Array.isArray(readingOrder)) return [];

  const groups: { folder: string; href: string }[] = [];
  let lastFolder: string | null = null;

  for (const item of readingOrder) {
    const href = (item as { href?: unknown })?.href;
    if (typeof href !== "string") continue;

    let decoded = href;
    try {
      decoded = decodeURIComponent(href);
    } catch {
      // Malformed percent-encoding -- fall back to the raw href for grouping/titling.
    }
    const slashIndex = decoded.lastIndexOf("/");
    const folder = slashIndex >= 0 ? decoded.slice(0, slashIndex) : "";

    if (folder !== lastFolder) {
      groups.push({ folder, href });
      lastFolder = folder;
    }
  }

  if (groups.length <= 1) return [];
  return groups.map((g) => ({ href: g.href, title: g.folder || "…" }));
}

// CLAUDE-ADDED: The real chapter markers for a CBZ live in ComicInfo.xml's <Pages> list (a `Bookmark`
// attribute on the page where a chapter starts, e.g. "Chapter 1 - The Still House") -- the de facto
// ComicRack/Kavita/Komga standard, and already authored in exactly the title format readers expect.
// This supersedes buildDivinaToc's folder-name guess whenever it's present (see the call site): a
// scanlation group's folder names are an accident of how they packaged the release, not real chapter
// titles. `pageIndex` is 0-indexed and lines up directly with readingOrder's own order (both are the
// archive's entries sorted alphabetically by path -- confirmed by cross-referencing a real file's
// bookmarked indices against its sorted entry list), so this is a direct array lookup, no grouping.
function buildDivinaTocFromBookmarks(
  readingOrder: unknown,
  bookmarks: { pageIndex: number; title: string }[]
): { href: string; title: string }[] {
  if (!Array.isArray(readingOrder) || bookmarks.length === 0) return [];

  const toc: { href: string; title: string }[] = [];
  for (const bookmark of bookmarks) {
    const href = (readingOrder[bookmark.pageIndex] as { href?: unknown } | undefined)?.href;
    if (typeof href === "string") toc.push({ href, title: bookmark.title });
  }
  return toc;
}

const detectProfile = (manifest: Manifest): ReaderProfile => {
  // Check conformsTo in manifest metadata to determine profile
  const metadata = manifest.metadata;
  if (!metadata) return "webPub"; // Default to webPub when no metadata
  
  const conformsTo = metadata.conformsTo;
  if (!conformsTo) return "webPub"; // Default to webPub when no conformsTo
  
  // Handle both string and array formats
  const profiles = Array.isArray(conformsTo) ? conformsTo : [conformsTo];
  
  // Check for audiobook profile first
  if (profiles.some((profile: Profile) => 
    profile === Profile.AUDIOBOOK
  )) {
    return "audio";
  }
  
  // Check for epub profile
  if (profiles.some((profile: Profile) =>
    profile === Profile.EPUB
  )) {
    return "epub";
  }

  // CLAUDE-ADDED: @readium/navigator's WebPubNavigator (the "webPub" profile's reader, used below for
  // anything that isn't audio/epub) only ever builds HTML frames -- it throws "Unsupported media type
  // for WebPub: image/png" for any bitmap resource (confirmed via a live crash trace). EpubNavigator is
  // the one that actually supports bitmap pages: its own layout detection explicitly special-cases the
  // Divina profile to fixed-layout, which is the same pipeline FXL comic/manga EPUBs already use. So a
  // Divina/CBZ publication needs to be routed to the epub reader, despite not being an EPUB file --
  // "epub" here means "this navigator," not "this container format."
  if (profiles.some((profile: Profile) => profile === Profile.DIVINA)) {
    return "epub";
  }

  // Default to webPub for any other profile or no specific profile
  return "webPub";
};

export const usePublication = ({
  url,
  onError = () => {},
  fetcher: customFetcher
}: UsePublicationOptions): UsePublicationReturn => {
  const dispatch = useAppDispatch();

  // Basic states
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<ProcessedError | null>(null);
  const [isUnavailableOffline, setIsUnavailableOffline] = useState(false);
  const [manifest, setManifest] = useState<object | null>(null);
  const [selfLink, setSelfLink] = useState<string | null>(null);
  const [localDataKey, setLocalDataKey] = useState<string | null>(null);

  // Publication states
  const [publication, setPublication] = useState<Publication | null>(null);
  const [profile, setProfile] = useState<ReaderProfile | null>(null);

  // Metadata states
  const [isRTL, setIsRTL] = useState(false);
  const [isFXL, setIsFXL] = useState(false);
  const [hasDisplayTransformability, setHasDisplayTransformabilityState] = useState(false);

  // CLAUDE-ADDED: buildOfflinePublication's blob: object URLs are only valid for this page's
  // lifetime -- revoked on unmount/re-run below so repeatedly opening offline books in one session
  // (e.g. navigating between them without a full reload) doesn't leak each one's full file size.
  const offlineCleanupRef = useRef<(() => void) | null>(null);

  const handleManifestError = (error: unknown, context: string) => {
    console.error(`${ context }:`, error);
    const processedError = ErrorHandler.process(error, context);
    setError(processedError);
    setIsLoading(false);
  };

  // Basic URL validation and loading
  useEffect(() => {
    if (!url) {
      const validationError = ErrorHandler.process(new Error('Manifest URL is required'), 'Validation');
      setError(validationError);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);
    setIsUnavailableOffline(false);

    // Decode URL if needed
    const decodedUrl = decodeURIComponent(url);

    let cancelled = false;

    // CLAUDE-ADDED: Offline-downloaded audiobooks skip the network path entirely -- see
    // src/offline/buildOfflinePublication.ts. Checked first and falls through to the existing
    // online path (loadOnline, unchanged below) if nothing's downloaded for this URL. Only audio
    // downloads exist today (no EPUB/PDF/CBZ offline support yet); customFetcher callers (the demo
    // /manifest route) never have an offline record for their URL, so this never false-positives.
    (async () => {
      if (!customFetcher) {
        try {
          const offlineRecord = await getOfflineAudiobook(decodedUrl);
          if (offlineRecord && !cancelled) {
            const { manifestObj, publication: pub, manifestJson, cleanup } = buildOfflinePublication(offlineRecord);
            offlineCleanupRef.current = cleanup;

            setManifest(manifestJson as object);
            setSelfLink(decodedUrl);
            setLocalDataKey(`${ decodedUrl }-current-location`);

            const detectedProfile = detectProfile(manifestObj);
            setProfile(detectedProfile);
            dispatch(setReaderProfile(detectedProfile));

            if (detectedProfile === "audio") {
              const tocLinks = manifestObj.toc?.items && manifestObj.toc.items.length > 0
                ? manifestObj.toc.items
                : manifestObj.readingOrder?.items || [];
              const publicationTitle = manifestObj.metadata.title.getTranslation("en");
              let idCounter = 0;
              const idGenerator = () => `toc-${ ++idCounter }`;
              const readingOrderHrefs = new Set(manifestObj.readingOrder?.items.map((item) => item.href) || []);
              dispatch(setTocTree(buildTocTree(tocLinks, idGenerator, undefined, publicationTitle, readingOrderHrefs)));
            }

            setPublication(pub);
            setIsLoading(false);
            return;
          }
        } catch (offlineError) {
          console.error("Error loading offline audiobook, falling back to network:", offlineError);
        }

        // CLAUDE-ADDED: Nothing downloaded for this book and no connection to stream it with.
        // loadOnline() would get there eventually, but only by way of a failed fetch reported as a
        // generic network error -- so answer the actual question here instead. Checked after the
        // offline lookup, never before it, so a downloaded book still opens in airplane mode.
        //
        // Installed app only. In a regular browser tab there is no download UI at all, so telling
        // someone to "download it for offline listening" would point at a button that isn't there
        // -- a plain browser tab keeps the behaviour it has always had, falling through to
        // loadOnline() and reporting the real network failure.
        if (
          !cancelled
          && isStandaloneDisplayMode()
          && typeof navigator !== "undefined"
          && navigator.onLine === false
        ) {
          setIsUnavailableOffline(true);
          handleManifestError(new Error("Publication is not available offline"), "Offline");
          return;
        }
      }

      if (!cancelled) loadOnline();
    })();

    function loadOnline() {
    const manifestLink = new Link({ href: decodedUrl });
    const fetcher = customFetcher || new HttpFetcher(undefined);

    try {
      const fetched = fetcher.get(manifestLink);
      
      // Get self-link first
      fetched.link().then(async (link) => {
        try {
          const selfHref = link.toURL(decodedUrl);
          setSelfLink(selfHref || null);
          if (selfHref) {
            setLocalDataKey(`${ selfHref }-current-location`);
            
            // Create fetcher with selfHref for proper URL resolution
            const manifestFetcher = customFetcher || new HttpFetcher(undefined, selfHref);
            
            // Fetch manifest with proper fetcher
            const manifestFetched = manifestFetcher.get(manifestLink);
            const manifestData = await manifestFetched.readAsJSON() as {
              metadata?: { conformsTo?: string | string[]; readingProgression?: string; layout?: string };
              readingOrder?: unknown;
              toc?: unknown;
            };

            // CLAUDE-ADDED: The bundled Go readium server's CBZ/Divina parser never reads
            // ComicInfo.xml's <Manga> tag, so a manga CBZ's manifest always comes back without
            // readingProgression (defaulting to ltr). Since the browser fetches this manifest
            // directly from the Go server -- no Next.js route sits in between to patch it server-side
            // -- ask a small Next.js API route (which can read the file's ComicInfo.xml) and patch
            // the manifest here, before Manifest.deserialize/Publication ever see it. Everything
            // downstream (effectiveReadingProgression, the isRTL Redux state, arrow-button flipping)
            // already reacts to this field once it's set correctly.
            const conformsTo = manifestData.metadata?.conformsTo;
            const profiles = Array.isArray(conformsTo) ? conformsTo : conformsTo ? [conformsTo] : [];
            if (profiles.includes(Profile.DIVINA)) {
              // CLAUDE-ADDED: @readium/navigator picks its per-page frame builder off the publication's
              // *layout* (fixed vs reflowable), not directly off the Divina profile -- and the fixed
              // path is the only one that knows how to build an image frame at all (the reflowable one
              // throws "Unsupported media type for WebPub: image/png", confirmed against a live crash).
              // effectiveLayout is already supposed to default Divina to fixed on its own when this
              // field is absent (which the Go server's manifest always leaves it), so stamping it here
              // shouldn't change anything for a spec-compliant reader -- it just removes any dependence
              // on that inference running correctly before the navigator reads it.
              if (manifestData.metadata && !manifestData.metadata.layout) {
                manifestData.metadata.layout = "fixed";
              }

              let bookmarks: { pageIndex: number; title: string }[] = [];
              try {
                const progressionRes = await fetch(
                  `/api/books/reading-progression?manifestUrl=${encodeURIComponent(decodedUrl)}`
                );
                if (progressionRes.ok) {
                  const { readingProgression, bookmarks: fetchedBookmarks } = await progressionRes.json();
                  if (readingProgression === "rtl" && manifestData.metadata) {
                    manifestData.metadata.readingProgression = "rtl";
                  }
                  if (Array.isArray(fetchedBookmarks)) bookmarks = fetchedBookmarks;
                }
              } catch (err) {
                console.error("Could not fetch CBZ reading progression:", err);
              }

              if (!Array.isArray(manifestData.toc) || manifestData.toc.length === 0) {
                // CLAUDE-ADDED: ComicInfo.xml's own chapter markers (see buildDivinaTocFromBookmarks)
                // take priority over the folder-name guess -- they're the file's real chapter titles
                // ("Chapter 1 - The Still House"), not just however the scanlation group named its
                // release folders. Falls back to the folder grouping for CBZs with no <Pages>
                // bookmarks at all.
                const bookmarkToc = buildDivinaTocFromBookmarks(manifestData.readingOrder, bookmarks);
                const synthesizedToc = bookmarkToc.length > 0 ? bookmarkToc : buildDivinaToc(manifestData.readingOrder);
                if (synthesizedToc.length > 0) manifestData.toc = synthesizedToc;
              }
            }

            setManifest(manifestData as object);
            
            // Create publication
            const manifestObj = Manifest.deserialize(manifestData)!;
            manifestObj.setSelfLink(selfHref);

            // Detect profile from parsed manifest
            const detectedProfile = detectProfile(manifestObj);
            setProfile(detectedProfile);
            dispatch(setReaderProfile(detectedProfile));

            const pub = new Publication({
              manifest: manifestObj,
              fetcher: manifestFetcher
            });
            
            // CLAUDE-ADDED: Removed the blocking positionsFromManifest() call that used to run here — it forced a second sequential streamer request before the reader could mount, and duplicated the fetch already done by the metadata effect below, doubling the open-book wait.

            // For audio, build the TOC tree from the publication
            if (detectedProfile === "audio") {
              const tocLinks = manifestObj.toc?.items && manifestObj.toc.items.length > 0
                ? manifestObj.toc.items
                : manifestObj.readingOrder?.items || [];
              const publicationTitle = manifestObj.metadata.title.getTranslation("en");
              let idCounter = 0;
              const idGenerator = () => `toc-${ ++idCounter }`;
              const readingOrderHrefs = new Set(manifestObj.readingOrder?.items.map((item) => item.href) || []);
              dispatch(setTocTree(buildTocTree(tocLinks, idGenerator, undefined, publicationTitle, readingOrderHrefs)));
            }

            setPublication(pub);
            setIsLoading(false);
          }
        } catch (error: unknown) {
          handleManifestError(error, "Error loading manifest");
        }
      });
    } catch (error: unknown) {
      handleManifestError(error, "Error loading manifest");
    }
    }

    return () => {
      cancelled = true;
      offlineCleanupRef.current?.();
      offlineCleanupRef.current = null;
    };
  }, [url, customFetcher, dispatch]);

  // Process publication metadata when publication is ready
  useEffect(() => {
    if (!publication) return;

    // Script mode and RTL detection
    const mode = getScriptMode(publication.metadata);
    dispatch(setScriptMode(mode));
    const rtl = publication.metadata.effectiveReadingProgression === ReadingProgression.rtl;
    setIsRTL(rtl);
    dispatch(setRTL(rtl));

    // FXL detection (only relevant for epub)
    if (profile === "epub") {
      const fxl = publication.metadata.effectiveLayout === Layout.fixed;
      setIsFXL(fxl);
      dispatch(setFXL(fxl));
    }

    // CLAUDE-ADDED: Divina/CBZ is routed through the "epub" profile too (see detectProfile above), so
    // isFXL alone can't distinguish a comic from a real fixed-layout EPUB -- this flag is what the
    // reading-speed sampler/UI actually key off to skip wordCount-based wpm for comics.
    const conformsTo = publication.metadata.conformsTo;
    const isComic = Array.isArray(conformsTo) && conformsTo.includes(Profile.DIVINA);
    dispatch(setComic(isComic));

    // Display transformability
    const displayTransformability = publication.metadata.accessibility?.feature?.some(
      feature => feature && feature.value === Feature.DISPLAY_TRANSFORMABILITY.value
    ) || false;
    setHasDisplayTransformabilityState(displayTransformability);
    dispatch(setHasDisplayTransformability(displayTransformability));

    // Positions list (only for epub)
    if (profile === "epub" && publication) {
      const fetchPositions = async () => {
        try {
          const positionsList = await publication.positionsFromManifest();
          const deserializedPositionsList = deserializePositions(positionsList);
          dispatch(setPositionsList(deserializedPositionsList));
        } catch (error) {
          console.error("Failed to fetch positions:", error);
          dispatch(setPositionsList([]));
        }
      };

      fetchPositions();
    }
  }, [publication, profile, dispatch]);

  // Call onError callback when error changes
  useEffect(() => {
    if (error) {
      onError(error);
    }
  }, [error, onError]);

  return {
    isLoading,
    error,
    isUnavailableOffline,
    publication,
    manifest,
    selfLink,
    localDataKey,
    profile,
    isRTL,
    isFXL,
    hasDisplayTransformability
  };
};
