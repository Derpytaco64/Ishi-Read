"use client";

import { useCallback, useEffect, useState } from "react";

import { OfflineAudiobookSummary, listOfflineAudiobooks } from "./offlineBookStore";
import { OFFLINE_AUDIOBOOKS_CHANGED_EVENT } from "./useDownloadedAudiobookUrls";

// CLAUDE-ADDED: The per-book listing behind the downloads-management section -- what is actually on
// this device, newest first, with the sizes needed to answer "what is taking up the space". Sibling
// of useDownloadedAudiobookUrls, which answers the much cheaper "is this one book downloaded" for
// every tile in a grid; this one is only ever mounted by the management UI, since it reads a record
// per download rather than just the key list.
export function useOfflineAudiobookList(enabled: boolean): {
  items: OfflineAudiobookSummary[];
  totalBytes: number;
  refresh: () => void;
} {
  const [items, setItems] = useState<OfflineAudiobookSummary[]>([]);

  const refresh = useCallback(() => {
    if (!enabled) return;
    listOfflineAudiobooks()
      .then(setItems)
      .catch((error) => {
        console.error("Error listing offline downloads:", error);
      });
  }, [enabled]);

  useEffect(() => {
    refresh();
    if (!enabled) return;
    window.addEventListener(OFFLINE_AUDIOBOOKS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(OFFLINE_AUDIOBOOKS_CHANGED_EVENT, refresh);
  }, [enabled, refresh]);

  return {
    items,
    totalBytes: items.reduce((sum, item) => sum + item.sizeBytes, 0),
    refresh,
  };
}
