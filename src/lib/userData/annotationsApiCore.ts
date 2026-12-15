// CLAUDE-ADDED: Generic fetch/upsert/delete used by highlightsApi.ts/bookmarksApi.ts/notesApi.ts --
// same request/response contract for all three (see the matching route.ts files), only the endpoint
// differs, so the actual HTTP logic lives here once.

import {
  IdentifiedItem,
  applyItemOpToCache,
  queueItemOp,
  readItemsOffline,
  registerItemKindFlusher,
  setCachedItems,
} from "@/offline/itemOutbox";

// CLAUDE-ADDED: Every endpoint that goes through this core, listed so their retry handlers can all
// be registered at module load below. Registering lazily (on first save) wouldn't be enough: a
// relaunch after a flight flushes the outbox during startup, before anything has necessarily
// touched the highlights or notes API, and a pending op whose kind has no registered flusher is
// skipped. The outbox uses the endpoint name as its kind, so these double as the kind keys.
export const ITEM_ENDPOINTS = [
  "highlights",
  "bookmarks",
  "notes",
  "completedReadTimes",
  "completedListens",
] as const;

async function postItem<T>(endpoint: string, manifestUrl: string, item: T): Promise<void> {
  const res = await fetch(`/api/userdata/${ endpoint }`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ manifestUrl, item }),
  });
  if (!res.ok) throw new Error(`HTTP ${ res.status }`);
}

async function removeItem(endpoint: string, manifestUrl: string, id: string): Promise<void> {
  const res = await fetch(
    `/api/userdata/${ endpoint }?manifestUrl=${ encodeURIComponent(manifestUrl) }&id=${ encodeURIComponent(id) }`,
    { method: "DELETE" }
  );
  if (!res.ok) throw new Error(`HTTP ${ res.status }`);
}

for (const endpoint of ITEM_ENDPOINTS) {
  registerItemKindFlusher<IdentifiedItem>(endpoint, {
    post: (manifestUrl, item) => postItem(endpoint, manifestUrl, item),
    remove: (manifestUrl, id) => removeItem(endpoint, manifestUrl, id),
  });
}

// CLAUDE-ADDED: A failed fetch used to resolve to [] -- indistinguishable from "this book genuinely
// has no highlights". Offline that meant a downloaded audiobook/book opened with its annotations
// apparently wiped, and anything created in that session was then written on top of an empty list.
// Falls back to the last list the server confirmed, with any pending offline writes replayed over
// it (see itemOutbox); still [] when this device has never successfully fetched this book's list.
//
// Only a *thrown* fetch (no response at all) takes that fallback. An HTTP error status means the
// server answered, so it isn't an offline condition -- and for 401 in particular, answering from
// the cache would mean showing one account's annotations to whoever is signed in now, since
// localStorage is per-origin and not per-user. Those keep the original "resolve to []" behaviour.
export async function fetchItemsFromServer<T>(endpoint: string, manifestUrl: string): Promise<T[]> {
  try {
    const res = await fetch(`/api/userdata/${ endpoint }?manifestUrl=${ encodeURIComponent(manifestUrl) }`);
    if (!res.ok) return [];

    const { items } = await res.json();
    const list = Array.isArray(items) ? items : [];
    // Anything queued locally hasn't reached the server yet, so it isn't in `list` -- replay it on
    // top rather than letting a fetch that raced ahead of the flush look like a rollback.
    setCachedItems<IdentifiedItem>(endpoint, manifestUrl, list);
    return (readItemsOffline<IdentifiedItem>(endpoint, manifestUrl) ?? list) as T[];
  } catch (err) {
    console.error(`Failed to load ${ endpoint } from server:`, err);
    return (readItemsOffline<IdentifiedItem>(endpoint, manifestUrl) ?? []) as T[];
  }
}

export function saveItemToServer<T extends IdentifiedItem>(endpoint: string, manifestUrl: string, item: T): void {
  postItem(endpoint, manifestUrl, item)
    .then(() => applyItemOpToCache<IdentifiedItem>(endpoint, manifestUrl, { op: "upsert", item }))
    .catch((err) => {
      console.error(`Failed to save ${ endpoint } item to server, queued for retry:`, err);
      queueItemOp<IdentifiedItem>(endpoint, manifestUrl, { op: "upsert", item });
    });
}

export function deleteItemFromServer(endpoint: string, manifestUrl: string, id: string): void {
  removeItem(endpoint, manifestUrl, id)
    .then(() => applyItemOpToCache<IdentifiedItem>(endpoint, manifestUrl, { op: "delete", id }))
    .catch((err) => {
      console.error(`Failed to delete ${ endpoint } item on server, queued for retry:`, err);
      queueItemOp<IdentifiedItem>(endpoint, manifestUrl, { op: "delete", id });
    });
}
