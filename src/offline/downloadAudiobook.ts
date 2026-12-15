import { Manifest } from "@readium/shared";

import { saveOfflineAudiobook, requestPersistentStorage } from "./offlineBookStore";

export interface DownloadProgress {
  loaded: number;
  total: number;
}

// CLAUDE-ADDED: The blob handed to the <audio> element has to carry a real audio MIME type or
// Safari won't decode it. That type is deliberately derived from the publication's own manifest
// (the reading-order track's `type`, which the Readium server already reports) rather than from
// the /api/books/download response header -- that route is shared with the Android client, and
// taking a dependency on its headers would mean the web's playback quietly relies on a detail the
// Android app also consumes. Nothing server-side has to change for offline audio to work.
const FALLBACK_AUDIO_TYPE = "audio/mp4";

// CLAUDE-ADDED: Reads a fetch Response's body manually (instead of response.blob()) so download
// progress is actually observable -- there's no progress event on the one-shot blob() read, and a
// multi-hundred-MB audiobook downloaded on a flaky connection with no feedback is a bad UX. The
// same loop is what makes cancellation responsive: an aborted signal surfaces on the next read().
async function readBlobWithProgress(
  response: Response,
  mimeType: string,
  onProgress?: (progress: DownloadProgress) => void
): Promise<Blob> {
  const total = Number(response.headers.get("content-length")) || 0;
  const reader = response.body?.getReader();
  if (!reader) return new Blob([await response.arrayBuffer()], { type: mimeType });

  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.({ loaded, total });
  }

  return new Blob(chunks as BlobPart[], { type: mimeType });
}

// CLAUDE-ADDED: Downloads everything needed to play this audiobook with zero network -- the
// manifest JSON (untouched, no blob: URLs baked in -- those are only valid for the page that
// created them, see buildOfflinePublication.ts) and the actual file bytes via the same
// /api/books/download route the Android app already relies on for this. Fetches the manifest's own
// cover art too, best-effort, so the library/player still show a real cover offline.
export async function downloadAudiobookForOffline(
  manifestUrl: string,
  title: string,
  author: string,
  onProgress?: (progress: DownloadProgress) => void,
  signal?: AbortSignal
): Promise<void> {
  const manifestRes = await fetch(manifestUrl, { signal });
  if (!manifestRes.ok) {
    throw new Error(`Failed to fetch manifest (HTTP ${ manifestRes.status })`);
  }
  const manifestJson = await manifestRes.json();

  const manifestObj = Manifest.deserialize(manifestJson);
  if (!manifestObj) throw new Error("Failed to parse manifest");
  manifestObj.setSelfLink(manifestUrl);

  const track = manifestObj.readingOrder.items[0];
  if (!track) {
    throw new Error("Publication has no audio track to download");
  }

  const audioRes = await fetch(`/api/books/download?manifestUrl=${ encodeURIComponent(manifestUrl) }`, { signal });
  if (!audioRes.ok) {
    throw new Error(`Failed to download audiobook file (HTTP ${ audioRes.status })`);
  }
  const audioBlob = await readBlobWithProgress(audioRes, track.type || FALLBACK_AUDIO_TYPE, onProgress);

  let coverBlob: Blob | null = null;
  const coverLink = manifestObj.linkWithRel("cover");
  const coverUrl = coverLink?.toURL(manifestUrl);
  if (coverUrl) {
    try {
      const coverRes = await fetch(coverUrl, { signal });
      if (coverRes.ok) coverBlob = await coverRes.blob();
    } catch (error) {
      if ((error as Error)?.name === "AbortError") throw error;
      console.error("Error downloading cover art for offline use:", error);
    }
  }

  // Best-effort -- see offlineBookStore.ts's comment on why this can't be a hard guarantee.
  // Recorded on the record so the UI can be honest about whether this download is actually
  // protected from storage-pressure eviction or merely hoping.
  const storagePersisted = await requestPersistentStorage();

  await saveOfflineAudiobook({
    manifestUrl,
    manifestJson,
    audioBlob,
    coverBlob,
    title,
    author,
    downloadedAt: Date.now(),
    sizeBytes: audioBlob.size,
    storagePersisted,
  });
}
