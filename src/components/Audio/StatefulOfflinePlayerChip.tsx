"use client";

import { useOfflineAudiobook } from "@/offline/useOfflineAudiobook";
import { useIsStandalonePwa } from "@/offline/useIsStandalonePwa";
import { formatBytes } from "@/helpers/formatBytes";

import styles from "./assets/styles/thorium-web.offlineChip.module.css";

export interface StatefulOfflinePlayerChipProps {
  /** The book's manifest URL -- the key offline downloads are stored under. Null for anything that
   *  can't be downloaded (the demo /manifest route, an ebook), which renders nothing. */
  manifestUrl: string | null;
  title: string;
  author: string;
}

// CLAUDE-ADDED: Download/remove from inside the player itself. The gap this closes: the moment you
// actually decide you want a book offline is usually while you're listening to it, and until now
// the only way to act on that was to back out to the library and find the book's sheet again.
// It also answers the opposite question -- "am I listening to the downloaded copy or streaming it?"
// -- which the player otherwise gives no indication of at all.
//
// Installed-PWA-only like the rest of the offline UI, and it renders nothing at all for a book
// with no download state to report, so the header is unchanged everywhere it doesn't apply.
export const StatefulOfflinePlayerChip = ({ manifestUrl, title, author }: StatefulOfflinePlayerChipProps) => {
  const isStandalone = useIsStandalonePwa();
  const { state, download, cancel, remove } = useOfflineAudiobook(
    isStandalone ? manifestUrl : null,
    title,
    author
  );

  if (!isStandalone || !manifestUrl || state.status === "unknown") return null;

  return (
    <div className={ styles.chip }>
      { state.status === "not-downloaded" && (
        <button type="button" className={ styles.button } onClick={ download }>
          Download for offline
        </button>
      ) }

      { state.status === "queued" && (
        <span className={ styles.label }>Queued for download</span>
      ) }

      { state.status === "downloading" && (
        <>
          <span className={ styles.label }>
            Downloading
            { state.progress.total > 0
              ? ` ${ Math.round((state.progress.loaded / state.progress.total) * 100) }%`
              : ` ${ formatBytes(state.progress.loaded) }` }
          </span>
          <button type="button" className={ styles.button } onClick={ cancel }>
            Cancel
          </button>
        </>
      ) }

      { state.status === "downloaded" && (
        <>
          <span className={ styles.label }>Saved offline</span>
          { /* Safe to do mid-listen: the blob: URL the audio element is already playing from stays
               valid until this page revokes it (see buildOfflinePublication's cleanup), so removing
               the stored copy doesn't interrupt the current session -- it just won't be there next
               time. */ }
          <button type="button" className={ styles.button } onClick={ remove }>
            Remove
          </button>
        </>
      ) }

      { state.status === "evicted" && (
        <>
          <span className={ styles.label }>Offline copy removed by the browser</span>
          <button type="button" className={ styles.button } onClick={ download }>
            Download again
          </button>
        </>
      ) }

      { state.status === "error" && (
        <>
          <span className={ styles.label }>Download failed</span>
          <button type="button" className={ styles.button } onClick={ download }>
            Retry
          </button>
        </>
      ) }
    </div>
  );
};
