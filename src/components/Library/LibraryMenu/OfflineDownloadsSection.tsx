"use client";

import { useState } from "react";

import { Button, Disclosure, DisclosurePanel, Heading } from "react-aria-components";

import { deleteAllOfflineAudiobooks, deleteOfflineAudiobook } from "@/offline/offlineBookStore";
import { cancelAllDownloads, cancelDownload } from "@/offline/offlineDownloadQueue";
import { formatBytes } from "@/helpers/formatBytes";
import { useOfflineAudiobookList } from "@/offline/useOfflineAudiobookList";
import { useOfflineDownloadQueue } from "@/offline/useOfflineDownloadQueue";
import { useOfflineStorageStatus } from "@/offline/useOfflineStorageStatus";
import { OFFLINE_AUDIOBOOKS_CHANGED_EVENT } from "@/offline/useDownloadedAudiobookUrls";

import ChevronDown from "./assets/icons/chevron_down.svg";

import menuStyles from "./assets/styles/thorium-web.libraryMenu.module.css";
import styles from "./assets/styles/thorium-web.offlineDownloads.module.css";

// CLAUDE-ADDED: The web counterpart of the Android app's "Downloaded files" settings section (see
// SettingsDrawerContent.DownloadedFilesSection) -- which until now the website had no equivalent of
// because it never stored book files locally. Same three jobs: say how much space downloads are
// using, let individual ones go, and offer the one-shot bulk delete.
//
// It lives in the library settings drawer for the same reason Android's does: it's a
// device-specific storage control, not a library-contents control, so it belongs with cover size
// and shelf visibility rather than in the per-book sheet. The per-book sheet still has its own
// Download/Remove chip -- this is the "what is on this device" overview, which the sheet can't be.
//
// Rendered only in the installed PWA (the caller gates it) since a browser tab never downloads
// anything, and shows nothing but the empty-state line until there's something to manage.
export const OfflineDownloadsSection = () => {
  const { items, totalBytes, refresh } = useOfflineAudiobookList(true);
  const storageStatus = useOfflineStorageStatus(true);
  const queue = useOfflineDownloadQueue();

  const [isConfirmingDeleteAll, setIsConfirmingDeleteAll] = useState(false);
  const [isDeletingAll, setIsDeletingAll] = useState(false);

  const notifyChanged = () => {
    refresh();
    window.dispatchEvent(new Event(OFFLINE_AUDIOBOOKS_CHANGED_EVENT));
  };

  const removeOne = async (manifestUrl: string) => {
    try {
      await deleteOfflineAudiobook(manifestUrl);
    } catch (error) {
      console.error("Error removing offline download:", error);
    }
    notifyChanged();
  };

  const removeAll = async () => {
    setIsDeletingAll(true);
    try {
      // Anything still transferring would otherwise finish and write itself back in right after the
      // wipe, leaving a "deleted everything" that didn't.
      cancelAllDownloads();
      await deleteAllOfflineAudiobooks();
    } catch (error) {
      console.error("Error removing all offline downloads:", error);
    } finally {
      setIsDeletingAll(false);
      setIsConfirmingDeleteAll(false);
      notifyChanged();
    }
  };

  const queueCount = queue.queued.length + (queue.active ? 1 : 0);

  return (
    <Disclosure className={ menuStyles.nestedDisclosure }>
      <Heading className={ menuStyles.disclosureHeading }>
        <Button slot="trigger" className={ menuStyles.disclosureTrigger }>
          <span className={ menuStyles.disclosureLabel }>Offline Downloads</span>
          <ChevronDown aria-hidden="true" focusable="false" className={ menuStyles.disclosureChevron } />
        </Button>
      </Heading>

      <DisclosurePanel className={ menuStyles.disclosurePanel }>
        <p className={ styles.summary }>
          { items.length === 0
            ? "No audiobooks downloaded to this device."
            : `${ items.length } audiobook${ items.length === 1 ? "" : "s" } (${ formatBytes(totalBytes) }) on this device` }
          { items.length > 0 && (storageStatus.persisted
            ? " · protected from automatic cleanup"
            : " · not protected — the browser may remove downloads when storage runs low") }
        </p>

        { storageStatus.evicted.length > 0 && (
          <p className={ styles.warning }>
            { storageStatus.evicted.length } download
            { storageStatus.evicted.length === 1 ? " was" : "s were" } removed by the browser.
            Open those books and download again while you have a connection.
          </p>
        ) }

        { /* CLAUDE-ADDED: The only place the shared download queue is visible as a queue -- the
             per-book chips each only know about their own book, so a bulk download of ten books is
             otherwise ten separate "queued" labels with no overall progress. */ }
        { queueCount > 0 && (
          <div className={ styles.queue }>
            { queue.active && (
              <div className={ styles.row }>
                <span className={ styles.rowText }>
                  <span className={ styles.rowTitle }>Downloading { queue.active.title }</span>
                  <span className={ styles.rowMeta }>
                    { queue.active.progress.total > 0
                      ? `${ Math.round((queue.active.progress.loaded / queue.active.progress.total) * 100) }% of ${ formatBytes(queue.active.progress.total) }`
                      : formatBytes(queue.active.progress.loaded) }
                    { queue.queued.length > 0 && ` · ${ queue.queued.length } waiting` }
                  </span>
                </span>
                <button
                  type="button"
                  className={ styles.button }
                  onClick={ () => queue.active && cancelDownload(queue.active.manifestUrl) }
                >
                  Cancel
                </button>
              </div>
            ) }
            { queue.queued.length > 0 && (
              <div className={ styles.confirmRow }>
                <button type="button" className={ styles.button } onClick={ cancelAllDownloads }>
                  Cancel all { queueCount } downloads
                </button>
              </div>
            ) }
          </div>
        ) }

        { items.length > 0 && (
          <ul className={ styles.list }>
            { items.map((item) => (
              <li key={ item.manifestUrl } className={ styles.row }>
                <span className={ styles.rowText }>
                  <span className={ styles.rowTitle }>{ item.title || "Untitled" }</span>
                  <span className={ styles.rowMeta }>
                    { item.author ? `${ item.author } · ` : "" }{ formatBytes(item.sizeBytes) }
                  </span>
                </span>
                <button
                  type="button"
                  className={ styles.button }
                  onClick={ () => removeOne(item.manifestUrl) }
                >
                  Remove
                </button>
              </li>
            )) }
          </ul>
        ) }

        { items.length > 0 && (isConfirmingDeleteAll ? (
          <>
            { /* CLAUDE-ADDED: Inline two-step confirm rather than the ThModal the shelf-delete
                 confirm uses -- this section already lives inside the drawer's own modal, and
                 stacking a second dialog on top of it is both fussy to dismiss and worse for focus
                 management than simply swapping this row. */ }
            <p className={ styles.confirmText }>
              Remove all { items.length } downloaded audiobook{ items.length === 1 ? "" : "s" } from this
              device? Your library is unaffected — they can be downloaded again any time.
            </p>
            <div className={ styles.confirmRow }>
              <button
                type="button"
                className={ styles.dangerButton }
                onClick={ removeAll }
                disabled={ isDeletingAll }
              >
                { isDeletingAll ? "Removing…" : "Remove all" }
              </button>
              <button
                type="button"
                className={ styles.button }
                onClick={ () => setIsConfirmingDeleteAll(false) }
                disabled={ isDeletingAll }
              >
                Cancel
              </button>
            </div>
          </>
        ) : (
          <div className={ styles.confirmRow }>
            <button
              type="button"
              className={ styles.dangerButton }
              onClick={ () => setIsConfirmingDeleteAll(true) }
            >
              Remove All Downloads
            </button>
          </div>
        )) }
      </DisclosurePanel>
    </Disclosure>
  );
};
