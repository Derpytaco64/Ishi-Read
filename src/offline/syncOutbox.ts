"use client";

// Small localStorage-backed outbox for user-data writes that need to survive going offline.
// Mirrors the two load-bearing lessons from the Android app's own Room-outbox sync layer
// (PositionReconciler.kt, ListeningTimerReconciler.kt) rather than reinventing this from scratch:
//
// 1. Cache the last known-good value, so a failed GET seeds state from "whatever we last
//    confirmed" instead of silently defaulting to zero/null -- the exact bug Android's reconciler
//    comments describe: a failed GET seeded a counter at 0, and a later flush overwrote the
//    server's real total with that wrong baseline.
// 2. Queue a failed POST for retry instead of the previous behavior here (a bare .catch(console.
//    error) that just logged and dropped the write) -- so an audiobook listened to on a flight
//    actually saves its position/listening-time once the device is back online, rather than losing
//    that session's progress the moment the one POST attempt fails.
//
// See positionApi.ts and listeningTimeApi.ts for the two call sites that use this.

import { LIBRARY_CACHE_STORAGE_KEY } from "@/app/libraryCache";

type PendingIndexEntry = { kind: string; manifestUrl: string };

const CACHE_PREFIX = "th-offline-cache:";
const PENDING_PREFIX = "th-offline-pending:";
const PENDING_INDEX_KEY = "th-offline-pending-index";

function cacheKey(kind: string, manifestUrl: string): string {
  return `${ CACHE_PREFIX }${ kind }:${ manifestUrl }`;
}

function pendingKey(kind: string, manifestUrl: string): string {
  return `${ PENDING_PREFIX }${ kind }:${ manifestUrl }`;
}

export function getCachedValue<T>(kind: string, manifestUrl: string): T | null {
  try {
    const raw = localStorage.getItem(cacheKey(kind, manifestUrl));
    return raw ? (JSON.parse(raw) as T) : null;
  } catch (error) {
    console.error(`Error reading offline cache (${ kind }):`, error);
    return null;
  }
}

export function setCachedValue<T>(kind: string, manifestUrl: string, value: T): void {
  try {
    localStorage.setItem(cacheKey(kind, manifestUrl), JSON.stringify(value));
  } catch (error) {
    console.error(`Error writing offline cache (${ kind }):`, error);
  }
}

function getPendingIndex(): PendingIndexEntry[] {
  try {
    const raw = localStorage.getItem(PENDING_INDEX_KEY);
    return raw ? (JSON.parse(raw) as PendingIndexEntry[]) : [];
  } catch (error) {
    console.error("Error reading pending-sync index:", error);
    return [];
  }
}

function setPendingIndex(entries: PendingIndexEntry[]): void {
  try {
    localStorage.setItem(PENDING_INDEX_KEY, JSON.stringify(entries));
  } catch (error) {
    console.error("Error writing pending-sync index:", error);
  }
}

export function getPendingValue<T>(kind: string, manifestUrl: string): T | null {
  try {
    const raw = localStorage.getItem(pendingKey(kind, manifestUrl));
    return raw ? (JSON.parse(raw) as T) : null;
  } catch (error) {
    console.error(`Error reading pending write (${ kind }):`, error);
    return null;
  }
}

// CLAUDE-ADDED: Coalesces to the latest value per (kind, manifestUrl) -- same "unique work, KEEP
// policy" idea as Android's WorkManager queueing (see SyncScheduler.kt), so repeated offline writes
// collapse into one pending request instead of piling up.
export function queuePendingValue<T>(kind: string, manifestUrl: string, value: T): void {
  try {
    localStorage.setItem(pendingKey(kind, manifestUrl), JSON.stringify(value));
    const index = getPendingIndex();
    if (!index.some((entry) => entry.kind === kind && entry.manifestUrl === manifestUrl)) {
      setPendingIndex([...index, { kind, manifestUrl }]);
    }
  } catch (error) {
    console.error(`Error queueing pending write (${ kind }):`, error);
  }
}

export function clearPendingValue(kind: string, manifestUrl: string): void {
  try {
    localStorage.removeItem(pendingKey(kind, manifestUrl));
    setPendingIndex(getPendingIndex().filter((entry) => !(entry.kind === kind && entry.manifestUrl === manifestUrl)));
  } catch (error) {
    console.error(`Error clearing pending write (${ kind }):`, error);
  }
}

type Flusher = (manifestUrl: string) => Promise<void>;
const flushers = new Map<string, Flusher>();

// CLAUDE-ADDED: Each kind (position/listeningTime/dailyListeningHistory) registers how to retry
// itself as a module-load side effect in its own api module -- flushAllPending below just drives
// whichever flushers are registered without needing to import each kind's retry logic directly.
export function registerKindFlusher(kind: string, flush: Flusher): void {
  flushers.set(kind, flush);
}

export async function flushAllPending(): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;

  for (const { kind, manifestUrl } of getPendingIndex()) {
    const flush = flushers.get(kind);
    if (!flush) continue;
    try {
      await flush(manifestUrl);
    } catch (error) {
      console.error(`Error flushing pending ${ kind } write for ${ manifestUrl }:`, error);
    }
  }
}

// CLAUDE-ADDED: Called on sign-out. Cache and outbox keys are per-origin, not per-account, so
// leaving them behind would mean the next person to sign in on this browser seeing the previous
// account's cached positions/annotations whenever a request fails. Flush first (see the call site
// in StatefulUserMenu, which only allows signing out while there is a connection) so pending
// offline writes land on the right account before being discarded rather than after.
export async function clearOfflineSyncData(): Promise<void> {
  try {
    await flushAllPending();
  } catch (error) {
    console.error("Error flushing pending writes before clearing offline data:", error);
  }

  try {
    const doomed = Object.keys(localStorage).filter(
      (key) => key.startsWith(CACHE_PREFIX) || key.startsWith(PENDING_PREFIX)
    );
    for (const key of doomed) localStorage.removeItem(key);
    localStorage.removeItem(PENDING_INDEX_KEY);

    // CLAUDE-ADDED: The cached library listing is the one piece of account-scoped offline state
    // that doesn't carry the prefixes above -- it's the last successful /api/books response, and
    // which books that contains depends on the signed-in user's visibility tags. Leaving it behind
    // meant the next account to sign in on this browser could see the previous account's book list
    // for as long as their own first fetch kept failing. The prefetched covers and manifests in
    // Cache Storage are deliberately NOT cleared here: those are per-book assets, identical for
    // every account, and only ever requested for a book the signed-in user can already see.
    localStorage.removeItem(LIBRARY_CACHE_STORAGE_KEY);
  } catch (error) {
    console.error("Error clearing offline sync data:", error);
  }
}

let initialized = false;

// CLAUDE-ADDED: No reliable background-sync guarantee on the web (Background Sync API is
// Chromium-only, no Safari/iOS support), so this is opportunistic: retried on reconnect, on the app
// becoming visible again (covers relaunching the installed PWA after a flight), and once up front
// for anything already queued before this load. Safe to call more than once.
export function initSyncOutbox(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  window.addEventListener("online", () => {
    flushAllPending();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") flushAllPending();
  });
  flushAllPending();
}
