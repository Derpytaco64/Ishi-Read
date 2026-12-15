"use client";

import { useCallback, useEffect, useState } from "react";

import { detectEvictedAudiobooks, estimateStorageUsage, isStoragePersisted } from "./offlineBookStore";
import { OFFLINE_AUDIOBOOKS_CHANGED_EVENT } from "./useDownloadedAudiobookUrls";

export interface OfflineStorageStatus {
  /** Whether the browser granted persistent storage for this origin (best-effort, see
   *  offlineBookStore). False means downloads can be reclaimed when the device is low on space. */
  persisted: boolean;
  usageBytes: number;
  quotaBytes: number;
  /** manifestUrls this device downloaded whose bytes the browser has since reclaimed. */
  evicted: string[];
}

// CLAUDE-ADDED: Surfaces the two things that were previously invisible about offline storage --
// whether downloads are actually protected from eviction, and whether any have already been
// reclaimed. The whole point is that the user finds out while they still have a connection to
// re-download, rather than discovering it mid-flight. Checked on mount and whenever the app
// becomes visible again (a relaunch after the OS reclaimed space is exactly when this changes).
export function useOfflineStorageStatus(enabled: boolean): OfflineStorageStatus & { refresh: () => void } {
  const [status, setStatus] = useState<OfflineStorageStatus>({
    persisted: false,
    usageBytes: 0,
    quotaBytes: 0,
    evicted: [],
  });

  const refresh = useCallback(() => {
    if (!enabled) return;

    Promise.all([isStoragePersisted(), estimateStorageUsage(), detectEvictedAudiobooks()])
      .then(([persisted, estimate, evicted]) => {
        setStatus({
          persisted,
          usageBytes: estimate?.usage ?? 0,
          quotaBytes: estimate?.quota ?? 0,
          evicted,
        });
      })
      .catch((error) => {
        console.error("Error reading offline storage status:", error);
      });
  }, [enabled]);

  useEffect(() => {
    refresh();
    if (!enabled) return;

    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(OFFLINE_AUDIOBOOKS_CHANGED_EVENT, refresh);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(OFFLINE_AUDIOBOOKS_CHANGED_EVENT, refresh);
    };
  }, [enabled, refresh]);

  return { ...status, refresh };
}
