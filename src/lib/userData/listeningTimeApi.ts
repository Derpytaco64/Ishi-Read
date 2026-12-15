// CLAUDE-ADDED: Talks to /api/userdata/listeningTime -- same manifestUrl-keyed server-file pattern as
// readingTimeApi.ts, but a small {accumulatedSeconds, startedAt} object instead of a bare number,
// since audiobooks need both.

import { StoredListeningTime } from "./listeningTimeTypes";
import {
  clearPendingValue,
  getCachedValue,
  getPendingValue,
  queuePendingValue,
  registerKindFlusher,
  setCachedValue,
} from "@/offline/syncOutbox";

const KIND = "listeningTime";

export async function fetchListeningTimeFromServer(manifestUrl: string): Promise<StoredListeningTime | null> {
  try {
    const res = await fetch(`/api/userdata/listeningTime?manifestUrl=${ encodeURIComponent(manifestUrl) }`);
    if (!res.ok) throw new Error(`HTTP ${ res.status }`);

    const { data } = await res.json();
    if (data) setCachedValue<StoredListeningTime>(KIND, manifestUrl, data);
    return data ?? null;
  } catch (err) {
    console.error("Failed to load listening time from server, falling back to offline cache:", err);

    // CLAUDE-ADDED: Falling back to null here (the old behavior) is exactly the bug Android's own
    // ListeningTimerReconciler.kt comment describes: a failed GET seeded the in-session counter at
    // 0, and a later flush then overwrote the server's real total with that wrong baseline. A
    // pending (not-yet-synced) local write is the truest value available; the last successfully
    // fetched/saved value is the next best thing.
    const pending = getPendingValue<StoredListeningTime>(KIND, manifestUrl);
    return pending ?? getCachedValue<StoredListeningTime>(KIND, manifestUrl);
  }
}

// CLAUDE-ADDED: keepalive lets this survive a tab close/navigation -- called from the flush-on-hide
// and flush-on-unmount paths in useListeningTimer, exactly when the page may be disappearing mid-request.
export function saveListeningTimeToServer(manifestUrl: string, data: StoredListeningTime): void {
  fetch("/api/userdata/listeningTime", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ manifestUrl, ...data }),
    keepalive: true
  }).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${ res.status }`);
    // CLAUDE-ADDED: Updates the sync baseline to what the server now has, so a later failed write
    // computes its delta against this (not a stale load-time value) -- see the flusher below.
    setCachedValue<StoredListeningTime>(KIND, manifestUrl, data);
    clearPendingValue(KIND, manifestUrl);
  }).catch(err => {
    console.error("Failed to save listening time to server, queued for retry:", err);
    queuePendingValue<StoredListeningTime>(KIND, manifestUrl, data);
  });
}

// CLAUDE-ADDED: GET-merge-delta on retry, not a blind overwrite -- mirrors Android's
// ListeningTimerReconciler fix for the same class of bug: accumulatedSeconds is a lifetime counter
// (see listeningTimeReducer.ts) that only ever grows locally, so `pending.accumulatedSeconds -
// (last-confirmed-baseline).accumulatedSeconds` is exactly how much *this* client added since its
// last successful sync. Folding only that delta onto the server's current total (rather than
// overwriting with the local total outright) survives another client -- the Android app, or this
// same account on another device -- having added listening time of its own in the meantime.
registerKindFlusher(KIND, async (manifestUrl) => {
  const pending = getPendingValue<StoredListeningTime>(KIND, manifestUrl);
  if (!pending) return;

  const baseline = getCachedValue<StoredListeningTime>(KIND, manifestUrl);
  const delta = Math.max(0, pending.accumulatedSeconds - (baseline?.accumulatedSeconds ?? 0));

  const serverRes = await fetch(`/api/userdata/listeningTime?manifestUrl=${ encodeURIComponent(manifestUrl) }`);
  const serverData: StoredListeningTime | null = serverRes.ok ? (await serverRes.json()).data ?? null : null;

  const merged: StoredListeningTime = {
    accumulatedSeconds: (serverData?.accumulatedSeconds ?? 0) + delta,
    startedAt: pending.startedAt,
  };

  const postRes = await fetch("/api/userdata/listeningTime", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ manifestUrl, ...merged }),
  });
  if (!postRes.ok) throw new Error(`HTTP ${ postRes.status }`);

  setCachedValue<StoredListeningTime>(KIND, manifestUrl, merged);
  clearPendingValue(KIND, manifestUrl);
});
