import { Locator } from "@readium/shared";

import { resolveOfflineHref } from "@/offline/offlineHrefRegistry";
import {
  clearPendingValue,
  getCachedValue,
  getPendingValue,
  queuePendingValue,
  registerKindFlusher,
  setCachedValue,
} from "@/offline/syncOutbox";

// CLAUDE-ADDED: Talks to /api/userdata/position, which resolves the manifest URL to a book identity
// (KOSync content hash of the local file when possible) server-side -- the client never needs to know
// the hash itself, just the manifest URL it already has.
const KIND = "position";

export async function fetchPositionFromServer(manifestUrl: string): Promise<Locator | null> {
  try {
    const res = await fetch(`/api/userdata/position?manifestUrl=${ encodeURIComponent(manifestUrl) }`);
    if (!res.ok) throw new Error(`HTTP ${ res.status }`);

    const { locator } = await res.json();
    if (!locator) return null;

    setCachedValue(KIND, manifestUrl, locator);
    return Locator.deserialize(locator) ?? null;
  } catch (err) {
    console.error("Failed to load reading position from server, falling back to offline cache:", err);

    // CLAUDE-ADDED: A not-yet-synced local write always wins over whatever was last confirmed from
    // the server -- same pending-write-always-wins rule the Android app uses (PositionReconciler.kt),
    // not a timestamp comparison, which Android had to abandon after a clock-skew bug silently
    // dropped pending writes whenever the phone's clock ran slightly behind the server's.
    const pending = getPendingValue<unknown>(KIND, manifestUrl);
    const cached = pending ?? getCachedValue<unknown>(KIND, manifestUrl);
    return cached ? Locator.deserialize(cached) ?? null : null;
  }
}

export function savePositionToServer(manifestUrl: string, locator: Locator): void {
  const serialized = locator.serialize();

  // CLAUDE-ADDED: While playing an offline download, the navigator stamps the blob: URL it was
  // handed onto every locator it builds (AudioNavigator.createLocator uses link.href verbatim).
  // That URL is meaningless outside this page session, and this position is shared server state
  // every client reads -- so it is mapped back to the real href here, before anything is cached
  // or sent. See offlineHrefRegistry.ts. No-op for normal streamed reading.
  if (typeof serialized?.href === "string") {
    serialized.href = resolveOfflineHref(serialized.href);
  }

  setCachedValue(KIND, manifestUrl, serialized);

  fetch("/api/userdata/position", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ manifestUrl, locator: serialized }),
  }).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${ res.status }`);
    clearPendingValue(KIND, manifestUrl);
  }).catch((err) => {
    console.error("Failed to save reading position to server, queued for retry:", err);
    queuePendingValue(KIND, manifestUrl, serialized);
  });
}

// CLAUDE-ADDED: Retries a queued position write once the app is back online -- see syncOutbox.ts's
// initSyncOutbox for when this actually runs.
registerKindFlusher(KIND, async (manifestUrl) => {
  const pending = getPendingValue<unknown>(KIND, manifestUrl);
  if (!pending) return;

  const res = await fetch("/api/userdata/position", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ manifestUrl, locator: pending }),
  });
  if (!res.ok) throw new Error(`HTTP ${ res.status }`);
  clearPendingValue(KIND, manifestUrl);
});
