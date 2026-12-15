"use client";

import {
  clearPendingValue,
  getCachedValue,
  getPendingValue,
  queuePendingValue,
  registerKindFlusher,
  setCachedValue,
} from "./syncOutbox";

// CLAUDE-ADDED: The collection-shaped half of the offline outbox, for every endpoint that stores a
// list of identified items per book -- highlights, bookmarks, notes, completed read times,
// completed listens. syncOutbox.ts's own coalescing (one latest value per kind+book) is wrong for
// these: two highlights made offline in the same book are two independent writes, not two versions
// of one write, and collapsing them would lose the first.
//
// So the queue here is a list of per-id ops. A later op for the same id replaces the earlier one
// (writing then deleting the same highlight offline should flush as one delete, not a write
// followed by a delete), which is the same per-id outbox shape the Android app's annotation sync
// uses. Ops are applied oldest-first on flush; anything that fails stays queued, along with
// everything behind it, rather than being dropped.
//
// The cache alongside it exists for the read path. Without it, opening a book offline fetches its
// annotations, gets an empty list back from the failed request, and renders as though the book has
// none -- and anything created offline would vanish on the next reload. Reads fall back to
// "last confirmed list, with pending ops replayed on top."

export interface IdentifiedItem {
  id: string;
}

export type ItemOp<T extends IdentifiedItem> =
  | { op: "upsert"; item: T }
  | { op: "delete"; id: string };

function opId<T extends IdentifiedItem>(op: ItemOp<T>): string {
  return op.op === "upsert" ? op.item.id : op.id;
}

function applyOp<T extends IdentifiedItem>(items: T[], op: ItemOp<T>): T[] {
  const without = items.filter((item) => item.id !== opId(op));
  return op.op === "upsert" ? [...without, op.item] : without;
}

export function getCachedItems<T extends IdentifiedItem>(kind: string, manifestUrl: string): T[] | null {
  const cached = getCachedValue<T[]>(kind, manifestUrl);
  return Array.isArray(cached) ? cached : null;
}

export function setCachedItems<T extends IdentifiedItem>(kind: string, manifestUrl: string, items: T[]): void {
  setCachedValue<T[]>(kind, manifestUrl, items);
}

export function getPendingItemOps<T extends IdentifiedItem>(kind: string, manifestUrl: string): ItemOp<T>[] {
  const pending = getPendingValue<ItemOp<T>[]>(kind, manifestUrl);
  return Array.isArray(pending) ? pending : [];
}

/** The best answer available with no connection: the last list the server confirmed, with any
 *  not-yet-flushed local changes replayed on top. Null when this device has never seen this
 *  book's list at all, so callers can tell "empty" from "unknown". */
export function readItemsOffline<T extends IdentifiedItem>(kind: string, manifestUrl: string): T[] | null {
  const cached = getCachedItems<T>(kind, manifestUrl);
  const pending = getPendingItemOps<T>(kind, manifestUrl);
  if (!cached && pending.length === 0) return null;
  return pending.reduce(applyOp, cached ?? []);
}

/** Records a failed write for retry, and folds it into the cache so a reload with no connection
 *  still shows it. */
export function queueItemOp<T extends IdentifiedItem>(kind: string, manifestUrl: string, op: ItemOp<T>): void {
  const pending = getPendingItemOps<T>(kind, manifestUrl);
  queuePendingValue<ItemOp<T>[]>(kind, manifestUrl, [
    ...pending.filter((existing) => opId(existing) !== opId(op)),
    op,
  ]);
  setCachedItems<T>(kind, manifestUrl, applyOp(getCachedItems<T>(kind, manifestUrl) ?? [], op));
}

/** Folds a *successful* write into the cache, so the cached list stays current instead of going
 *  stale from the moment it was fetched. */
export function applyItemOpToCache<T extends IdentifiedItem>(kind: string, manifestUrl: string, op: ItemOp<T>): void {
  const cached = getCachedItems<T>(kind, manifestUrl);
  if (!cached) return;
  setCachedItems<T>(kind, manifestUrl, applyOp(cached, op));
}

export interface ItemTransport<T extends IdentifiedItem> {
  post: (manifestUrl: string, item: T) => Promise<void>;
  remove: (manifestUrl: string, id: string) => Promise<void>;
}

export function registerItemKindFlusher<T extends IdentifiedItem>(kind: string, transport: ItemTransport<T>): void {
  registerKindFlusher(kind, async (manifestUrl) => {
    const pending = getPendingItemOps<T>(kind, manifestUrl);
    if (pending.length === 0) {
      clearPendingValue(kind, manifestUrl);
      return;
    }

    const remaining = [...pending];
    while (remaining.length > 0) {
      const op = remaining[0];
      if (op.op === "upsert") {
        await transport.post(manifestUrl, op.item);
      } else {
        await transport.remove(manifestUrl, op.id);
      }
      remaining.shift();
      queuePendingValue<ItemOp<T>[]>(kind, manifestUrl, remaining);
    }

    clearPendingValue(kind, manifestUrl);
  });
}
