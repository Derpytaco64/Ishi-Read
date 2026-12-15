"use client";

import { useSyncExternalStore } from "react";

import {
  DownloadQueueState,
  getDownloadQueueState,
  subscribeDownloadQueue,
} from "./offlineDownloadQueue";

// CLAUDE-ADDED: Thin React view over the module-level download queue (offlineDownloadQueue.ts).
// useSyncExternalStore rather than a useState+useEffect mirror so every component watching the
// queue -- the bulk-download bar, each book sheet, the downloads-management section -- renders from
// exactly the same snapshot, and so a download started in one of them is immediately visible in the
// others. The snapshot object is replaced wholesale on every change, so identity comparison is
// enough and no selector/equality function is needed.
export function useOfflineDownloadQueue(): DownloadQueueState {
  return useSyncExternalStore(
    subscribeDownloadQueue,
    getDownloadQueueState,
    // Server snapshot: the queue is always empty before hydration, and getDownloadQueueState
    // returns the very same initial object there, so this is referentially stable.
    getDownloadQueueState
  );
}
