"use client";

import { downloadAudiobookForOffline, DownloadProgress } from "./downloadAudiobook";
import { OFFLINE_AUDIOBOOKS_CHANGED_EVENT } from "./useDownloadedAudiobookUrls";

// CLAUDE-ADDED: One serial download pipeline shared by every place that can start a download --
// the book sheet's offline chip, the library grid's context menu, the multiselect bulk-download
// bar, and the player's own chip. Module-level (not React state) for two reasons:
//
// 1. Bulk download has to be serial. Firing fifteen multi-hundred-MB fetches at once on a phone
//    saturates the connection, makes every individual download slower and more likely to fail, and
//    on Safari risks the whole set being killed together. The Android app's batch download works
//    the same way (one at a time, with a progress counter), so this matches it.
// 2. A download must outlive the component that started it. Selecting ten books, hitting Download,
//    then navigating into a book would otherwise abort the queue on unmount -- which is exactly
//    what the per-component AbortController in useOfflineAudiobook used to do.
//
// Nothing here is persisted: a queue that survived a reload would mean a page load silently
// starting hundreds of megabytes of transfers, which is not a thing to do to someone's data plan.

export interface QueuedDownload {
  manifestUrl: string;
  title: string;
  author: string;
}

export interface ActiveDownload extends QueuedDownload {
  progress: DownloadProgress;
}

export interface DownloadQueueState {
  active: ActiveDownload | null;
  queued: QueuedDownload[];
  /** manifestUrl -> failure message, for books whose last attempt failed. Cleared on re-enqueue. */
  errors: Record<string, string>;
}

const EMPTY_STATE: DownloadQueueState = { active: null, queued: [], errors: {} };

// CLAUDE-ADDED: A fetch stream hands back a chunk every few hundred KB, so a 600 MB audiobook would
// otherwise push thousands of state updates -- each one re-rendering every subscriber (the bulk
// bar, each open book sheet, the downloads list). Progress is only published on a real change the
// user could see, and at most this often.
const PROGRESS_THROTTLE_MS = 250;

let state: DownloadQueueState = EMPTY_STATE;
let controller: AbortController | null = null;
let pumping = false;

const listeners = new Set<() => void>();

function setState(next: DownloadQueueState): void {
  state = next;
  for (const listener of listeners) listener();
}

export function getDownloadQueueState(): DownloadQueueState {
  return state;
}

export function subscribeDownloadQueue(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isQueuedOrActive(manifestUrl: string): boolean {
  return state.active?.manifestUrl === manifestUrl
    || state.queued.some((item) => item.manifestUrl === manifestUrl);
}

export function getDownloadError(manifestUrl: string): string | null {
  return state.errors[manifestUrl] ?? null;
}

export function clearDownloadError(manifestUrl: string): void {
  if (!(manifestUrl in state.errors)) return;
  const errors = { ...state.errors };
  delete errors[manifestUrl];
  setState({ ...state, errors });
}

// CLAUDE-ADDED: Running out of storage is the likeliest real failure for a multi-hundred-MB
// download, and the browser reports it as a bare QuotaExceededError whose own message says nothing
// actionable (Safari's is empty). Name it, since the fix -- free some space, or remove another
// download -- is something the user can actually act on, unlike a generic "Download failed".
function describeDownloadFailure(error: unknown): string {
  const name = (error as Error)?.name;
  if (name === "QuotaExceededError" || name === "NotEnoughSpace") {
    return "Not enough storage space on this device. Remove another download and try again.";
  }
  if (error instanceof TypeError) {
    // A thrown fetch -- no response at all, i.e. the connection dropped mid-transfer.
    return "Lost connection during the download.";
  }
  return error instanceof Error && error.message ? error.message : "Download failed";
}

function notifyChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(OFFLINE_AUDIOBOOKS_CHANGED_EVENT));
}

async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;

  try {
    while (state.queued.length > 0) {
      const [next, ...rest] = state.queued;
      controller = new AbortController();
      setState({
        ...state,
        active: { ...next, progress: { loaded: 0, total: 0 } },
        queued: rest,
      });

      let lastPublishedAt = 0;

      try {
        await downloadAudiobookForOffline(
          next.manifestUrl,
          next.title,
          next.author,
          (progress) => {
            // Guard against a late progress callback from a download that was just cancelled.
            if (state.active?.manifestUrl !== next.manifestUrl) return;
            const now = Date.now();
            // Always publish the final chunk, so progress doesn't visibly stop short of the end.
            const isComplete = progress.total > 0 && progress.loaded >= progress.total;
            if (!isComplete && now - lastPublishedAt < PROGRESS_THROTTLE_MS) return;
            lastPublishedAt = now;
            setState({ ...state, active: { ...next, progress } });
          },
          controller.signal
        );
        notifyChanged();
      } catch (error) {
        if ((error as Error)?.name === "AbortError") {
          // Cancelled: nothing was stored, and it's not an error worth reporting back.
          notifyChanged();
        } else {
          console.error(`Error downloading "${ next.title }" for offline use:`, error);
          setState({
            ...state,
            errors: { ...state.errors, [next.manifestUrl]: describeDownloadFailure(error) },
          });
        }
      } finally {
        controller = null;
        setState({ ...state, active: null });
      }
    }
  } finally {
    pumping = false;
  }
}

/** Adds books to the queue, skipping any already queued or in flight, and starts the pump. */
export function enqueueDownloads(items: QueuedDownload[]): void {
  const additions = items.filter((item) => item.manifestUrl && !isQueuedOrActive(item.manifestUrl));
  if (additions.length === 0) return;

  const errors = { ...state.errors };
  for (const item of additions) delete errors[item.manifestUrl];

  setState({ ...state, queued: [...state.queued, ...additions], errors });
  pump();
}

export function enqueueDownload(item: QueuedDownload): void {
  enqueueDownloads([item]);
}

/** Cancels one book -- aborts it if it's the one currently transferring, otherwise just drops it
 *  from the queue. */
export function cancelDownload(manifestUrl: string): void {
  if (state.active?.manifestUrl === manifestUrl) {
    controller?.abort();
    return;
  }
  const queued = state.queued.filter((item) => item.manifestUrl !== manifestUrl);
  if (queued.length !== state.queued.length) setState({ ...state, queued });
}

export function cancelAllDownloads(): void {
  setState({ ...state, queued: [] });
  controller?.abort();
}
