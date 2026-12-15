import { DailyListeningBucket } from "./listeningTimeTypes";
import {
  clearPendingValue,
  getCachedValue,
  getPendingValue,
  queuePendingValue,
  registerKindFlusher,
  setCachedValue,
} from "@/offline/syncOutbox";

// CLAUDE-ADDED: Talks to /api/userdata/dailyListeningHistory -- audiobook counterpart of
// dailyReadingHistoryApi.ts, same whole-array-overwrite pattern. This is the *currently open*
// period's buckets only (see DailyListeningBucket); completeListen archives them onto a
// StoredCompletedListen and then persists an empty array here to start the next period.
const KIND = "dailyListeningHistory";

export async function fetchDailyListeningHistoryFromServer(manifestUrl: string): Promise<DailyListeningBucket[]> {
  try {
    const res = await fetch(`/api/userdata/dailyListeningHistory?manifestUrl=${ encodeURIComponent(manifestUrl) }`);
    if (!res.ok) throw new Error(`HTTP ${ res.status }`);

    const { buckets } = await res.json();
    const result = Array.isArray(buckets) ? buckets : [];
    setCachedValue<DailyListeningBucket[]>(KIND, manifestUrl, result);
    return result;
  } catch (err) {
    console.error("Failed to load daily listening history from server, falling back to offline cache:", err);
    // CLAUDE-ADDED: Only feeds the weekly-by-type stats graph (see useListeningTimer.ts's own
    // comment), lower stakes than listeningTime's lifetime total -- cache+retry is enough here,
    // no GET-merge-delta needed since this app never reads it back mid-session to compute anything
    // off of it the way accumulatedSeconds does.
    const pending = getPendingValue<DailyListeningBucket[]>(KIND, manifestUrl);
    return pending ?? getCachedValue<DailyListeningBucket[]>(KIND, manifestUrl) ?? [];
  }
}

export function saveDailyListeningHistoryToServer(manifestUrl: string, buckets: DailyListeningBucket[]): void {
  fetch("/api/userdata/dailyListeningHistory", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ manifestUrl, buckets }),
    keepalive: true
  }).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${ res.status }`);
    setCachedValue<DailyListeningBucket[]>(KIND, manifestUrl, buckets);
    clearPendingValue(KIND, manifestUrl);
  }).catch(err => {
    console.error("Failed to save daily listening history to server, queued for retry:", err);
    queuePendingValue<DailyListeningBucket[]>(KIND, manifestUrl, buckets);
  });
}

registerKindFlusher(KIND, async (manifestUrl) => {
  const pending = getPendingValue<DailyListeningBucket[]>(KIND, manifestUrl);
  if (!pending) return;

  const res = await fetch("/api/userdata/dailyListeningHistory", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ manifestUrl, buckets: pending }),
  });
  if (!res.ok) throw new Error(`HTTP ${ res.status }`);

  setCachedValue<DailyListeningBucket[]>(KIND, manifestUrl, pending);
  clearPendingValue(KIND, manifestUrl);
});
