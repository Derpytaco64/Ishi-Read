"use client";

import { useCallback, useEffect, useState } from "react";

import { listOfflineAudiobookUrls } from "./offlineBookStore";

// CLAUDE-ADDED: Dispatched by useOfflineAudiobook.ts after a download/remove completes, so every
// grid showing a bulk "is this downloaded" view (StatefulMyLibraryView's grey-out/toggle) refreshes
// without needing a shared state store -- there's only ever one of these bulk listeners active at a
// time in practice (the Audiobooks tab), so a plain DOM event is enough.
export const OFFLINE_AUDIOBOOKS_CHANGED_EVENT = "ishi-offline-audiobooks-changed";

// CLAUDE-ADDED: Bulk counterpart to useOfflineAudiobook.ts -- that hook checks one book at a time
// (IndexedDB get), which doesn't scale to "is each of these 200 books downloaded" for a whole grid.
// This lists all downloaded manifestUrls once and lets callers do an O(1) Set lookup per book.
export function useDownloadedAudiobookUrls(): Set<string> {
  const [urls, setUrls] = useState<Set<string>>(new Set());

  const refresh = useCallback(() => {
    listOfflineAudiobookUrls()
      .then((list) => setUrls(new Set(list)))
      .catch((error) => {
        console.error("Error listing downloaded audiobooks:", error);
      });
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener(OFFLINE_AUDIOBOOKS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(OFFLINE_AUDIOBOOKS_CHANGED_EVENT, refresh);
  }, [refresh]);

  return urls;
}
