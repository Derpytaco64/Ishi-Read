"use client";

import { useCallback, useEffect, useState } from "react";

import { DownloadProgress } from "./downloadAudiobook";
import {
  deleteOfflineAudiobook,
  forgetExpectedOfflineUrl,
  getExpectedOfflineUrls,
  getOfflineAudiobook,
  isOfflineAudiobookIntact,
} from "./offlineBookStore";
import {
  cancelDownload,
  clearDownloadError,
  enqueueDownload,
} from "./offlineDownloadQueue";
import { useOfflineDownloadQueue } from "./useOfflineDownloadQueue";
import { OFFLINE_AUDIOBOOKS_CHANGED_EVENT } from "./useDownloadedAudiobookUrls";

export type OfflineAudiobookState =
  | { status: "unknown" }
  | { status: "not-downloaded" }
  // CLAUDE-ADDED: Waiting its turn behind another download (see offlineDownloadQueue) -- distinct
  // from "downloading" so a bulk download of ten books doesn't claim all ten are transferring at
  // once, which would make a stalled queue impossible to tell apart from a stalled transfer.
  | { status: "queued"; position: number }
  | { status: "downloading"; progress: DownloadProgress }
  | { status: "downloaded"; sizeBytes: number; storagePersisted: boolean }
  // CLAUDE-ADDED: The browser reclaimed a download we made (see offlineBookStore's
  // detectEvictedAudiobooks) -- distinct from "not-downloaded" because the user asked for this
  // book offline and should be told it's gone, not silently shown a Download button as though
  // they never did.
  | { status: "evicted" }
  | { status: "error"; message: string };

// CLAUDE-ADDED: Backs the "Download for offline" control wherever it appears (the book sheet, the
// grid context menu, the player chip) -- one hook per manifestUrl. The transfer itself lives in the
// shared module-level queue, not in this hook, so a download keeps running when the component that
// started it unmounts and so two components pointed at the same book always agree about its state.
// Re-checks IndexedDB whenever manifestUrl changes (e.g. the sheet is reused across books) and
// whenever anything anywhere changes the set of downloads.
export function useOfflineAudiobook(manifestUrl: string | null, title: string, author: string) {
  const [storedState, setStoredState] = useState<OfflineAudiobookState>({ status: "unknown" });
  const queue = useOfflineDownloadQueue();

  const refresh = useCallback(async () => {
    if (!manifestUrl) {
      setStoredState({ status: "unknown" });
      return;
    }
    try {
      const record = await getOfflineAudiobook(manifestUrl);
      if (record && (await isOfflineAudiobookIntact(manifestUrl))) {
        setStoredState({ status: "downloaded", sizeBytes: record.sizeBytes, storagePersisted: !!record.storagePersisted });
        return;
      }
      // No usable record. If this device still expects one, the bytes were reclaimed rather than
      // never downloaded.
      setStoredState(getExpectedOfflineUrls().includes(manifestUrl) ? { status: "evicted" } : { status: "not-downloaded" });
    } catch (error) {
      console.error("Error checking offline download status:", error);
      setStoredState({ status: "not-downloaded" });
    }
  }, [manifestUrl]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Any download/removal, from anywhere in the app, re-checks this book.
  useEffect(() => {
    const onChanged = () => {
      refresh();
    };
    window.addEventListener(OFFLINE_AUDIOBOOKS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(OFFLINE_AUDIOBOOKS_CHANGED_EVENT, onChanged);
  }, [refresh]);

  // CLAUDE-ADDED: Live queue status wins over the stored status: while a book is transferring there
  // is no record for it yet, so storedState would otherwise keep reporting "not-downloaded"
  // underneath an active download.
  let state: OfflineAudiobookState = storedState;
  if (manifestUrl) {
    const queuedIndex = queue.queued.findIndex((item) => item.manifestUrl === manifestUrl);
    if (queue.active?.manifestUrl === manifestUrl) {
      state = { status: "downloading", progress: queue.active.progress };
    } else if (queuedIndex >= 0) {
      // +1 for the book currently transferring ahead of this one.
      state = { status: "queued", position: queuedIndex + (queue.active ? 2 : 1) };
    } else if (queue.errors[manifestUrl] && storedState.status !== "downloaded") {
      state = { status: "error", message: queue.errors[manifestUrl] };
    }
  }

  const download = useCallback(() => {
    if (!manifestUrl) return;
    enqueueDownload({ manifestUrl, title, author });
  }, [manifestUrl, title, author]);

  const cancel = useCallback(() => {
    if (!manifestUrl) return;
    cancelDownload(manifestUrl);
  }, [manifestUrl]);

  const remove = useCallback(async () => {
    if (!manifestUrl) return;
    try {
      await deleteOfflineAudiobook(manifestUrl);
      clearDownloadError(manifestUrl);
      await refresh();
      window.dispatchEvent(new Event(OFFLINE_AUDIOBOOKS_CHANGED_EVENT));
    } catch (error) {
      console.error("Error removing offline download:", error);
    }
  }, [manifestUrl, refresh]);

  // CLAUDE-ADDED: "Yes, I know the browser took it back" -- drops it from the expected-downloads
  // mirror so it stops being reported as evicted, without re-downloading.
  const dismissEvicted = useCallback(async () => {
    if (!manifestUrl) return;
    forgetExpectedOfflineUrl(manifestUrl);
    await refresh();
    window.dispatchEvent(new Event(OFFLINE_AUDIOBOOKS_CHANGED_EVENT));
  }, [manifestUrl, refresh]);

  return { state, download, cancel, remove, dismissEvicted };
}
