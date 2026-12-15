"use client";

import { use, useEffect, useState } from "react";
import { ErrorDisplay, StatefulLoader } from "@/components/Misc";
import { ThI18nProvider } from "@/i18n/ThI18nProvider";
import { usePublication } from "@/hooks/usePublication";
import { useServerPosition } from "@/hooks/useServerPosition";
import { useAppSelector, useAppDispatch } from "@/lib/hooks";
import { loadAnnotations } from "@/lib/annotationsReducer";
import { loadReadingTime } from "@/lib/readingTimeReducer";
import { loadListeningTime } from "@/lib/listeningTimeReducer";
import { verifyManifestUrl } from "@/app/api/verify-manifest/verifyDomain";
import { StatefulReaderWrapper } from "@/components/Reader/StatefulReaderWrapper";
import { ErrorHandler, ProcessedError } from "@/helpers/errorHandler";

type Params = { manifest: string };

type Props = {
  params: Promise<Params>;
};

export default function ManifestPage({ params }: Props) {
  const [domainError, setDomainError] = useState<ProcessedError | null>(null);
  const isLoading = useAppSelector(state => state.reader.isLoading);
  const dispatch = useAppDispatch();
  const manifestUrl = use(params).manifest;

  useEffect(() => {
    if (manifestUrl) {
      verifyManifestUrl(manifestUrl).then(allowed => {
        // CLAUDE-ADDED: Only an explicit false blocks -- see the matching comment in
        // read/[identifier]/page.tsx. This is the route every book in the library actually uses
        // (api/books/route.ts builds each url as /read/manifest/<encoded>), so returning false for
        // an unanswerable check meant no book at all could be opened without a connection.
        if (allowed === false) {
          const processedDomainError = ErrorHandler.process(
            new Error("Domain not allowed"), 
            "Domain Validation"
          );
          setDomainError(processedDomainError);
        }
      });
    }
  }, [manifestUrl]);

  const {
    isLoading: publicationLoading,
    error,
    isUnavailableOffline,
    publication,
    profile,
    localDataKey
  } = usePublication({
    url: manifestUrl,
    onError: (error) => {
      console.error("Manifest loading error:", error);
    }
  });

  // CLAUDE-ADDED: Runs in parallel with the manifest fetch above rather than after it -- resolves
  // to the server-saved reading position (KOSync-hash-identified, survives the underlying file being
  // renamed) instead of the browser's localStorage.
  const { isLoading: positionLoading, positionStorage } = useServerPosition(manifestUrl || null);

  // CLAUDE-ADDED: Loads highlights/bookmarks/notes into Redux (annotationsReducer) -- unlike position,
  // not gated on for mounting since a highlight/note popping in slightly after first paint is fine.
  useEffect(() => {
    if (manifestUrl) {
      dispatch(loadAnnotations(manifestUrl));
    }
  }, [manifestUrl, dispatch]);

  // CLAUDE-ADDED: Loads the book's accumulated reading time -- see read/[identifier]/page.tsx for why
  // this is non-blocking.
  useEffect(() => {
    if (manifestUrl) {
      dispatch(loadReadingTime(manifestUrl));
    }
  }, [manifestUrl, dispatch]);

  // CLAUDE-ADDED: Audiobook counterpart to loadReadingTime above -- see its sibling in
  // read/[identifier]/page.tsx for why this is dispatched unconditionally regardless of format.
  useEffect(() => {
    if (manifestUrl) {
      dispatch(loadListeningTime(manifestUrl));
    }
  }, [manifestUrl, dispatch]);

  if (domainError) {
    return (
      // CLAUDE-ADDED: ThI18nProvider otherwise only mounts inside StatefulReaderWrapper, which never
      // renders on an error path -- without this, useI18n()'s useTranslation() runs against an
      // uninitialized global i18next instance and every t() call falls back to returning the raw
      // key ("reader.app.errors.generic" etc.) instead of real text. Scoped to just the error
      // branches (not the whole page) so the normal loading/reading path isn't stuck waiting on an
      // i18n init + locale fetch it never needed before.
      <ThI18nProvider>
        <ErrorDisplay error={ domainError } />
      </ThI18nProvider>
    );
  }

  return (
    <>
      { error ? (
        <ThI18nProvider>
          { /* CLAUDE-ADDED: Same offline-specific message as read/[identifier]/page.tsx -- see the
               comment there. This is the route the library actually links to, so without it the
               useful wording only ever appeared on a route no book reaches. */ }
          <ErrorDisplay
            error={ error }
            title={ isUnavailableOffline ? "Not downloaded" : undefined }
            message={ isUnavailableOffline
              ? "This book isn't downloaded to this device, and there's no connection to stream it. Open it once you're back online to download it for offline listening."
              : undefined }
          />
        </ThI18nProvider>
      ) : publication && !positionLoading ? (
        // CLAUDE-ADDED: positionLoading gates the mount itself -- see read/[identifier]/page.tsx for why.
        <StatefulReaderWrapper
          profile={ profile }
          publication={ publication }
          localDataKey={ localDataKey }
          // CLAUDE-ADDED: The key offline downloads are stored under. usePublication decodes this
          // same route param before looking a download up, so this has to be decoded to match --
          // it's what drives the player header's download/remove chip. Missing here until now,
          // which meant the chip never appeared for any real book in the library.
          offlineManifestUrl={ manifestUrl ? decodeURIComponent(manifestUrl) : null }
          positionStorage={ positionStorage }
          isLoading={ isLoading || publicationLoading }
        />
      ) : (
        // CLAUDE-ADDED: Show the loader instead of rendering nothing so the wait for the manifest doesn't look like a frozen blank page.
        <StatefulLoader isLoading={ true }>
          <></>
        </StatefulLoader>
      ) }
    </>
  );
}
