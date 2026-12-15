// Vanilla IndexedDB wrapper for offline-downloaded audiobooks. No added dependency -- this is a
// thin promise wrapper around the native API, scoped to exactly what the download/playback code
// below needs.
//
// Keyed by manifestUrl (the same identifier positionApi.ts/getBookProgress.ts already use to talk
// to the server), NOT by content hash -- so it stays correct if the Android-side migration tooling
// ever needs to re-point a hash, and so lookups from the reader (which already has the manifestUrl
// on hand) don't need a second resolution step.
const DB_NAME = "ishi-read-offline";
const DB_VERSION = 1;
const STORE_NAME = "audiobooks";

// CLAUDE-ADDED: A localStorage mirror of "what this device believes it has downloaded", kept
// alongside the real IndexedDB records purely so eviction is *detectable*. Safari can reclaim
// IndexedDB under storage pressure without telling the page, and once a record is gone there's
// nothing left in IndexedDB to say it ever existed -- so without a second, independently-stored
// list, a download that vanished is indistinguishable from one that was never made. localStorage
// is a different bucket with different eviction behaviour, which is the point; it is not a
// guarantee (clearing site data takes both), so this is best-effort detection.
const EXPECTED_URLS_STORAGE_KEY = "th-offline-expected-audiobooks";

export interface OfflineAudiobookRecord {
  manifestUrl: string;
  /** The original manifest JSON exactly as served -- hrefs untouched, never a blob: URL. */
  manifestJson: unknown;
  audioBlob: Blob;
  coverBlob: Blob | null;
  title: string;
  author: string;
  downloadedAt: number;
  sizeBytes: number;
  /** Whether navigator.storage.persist() had been granted at download time (best-effort). */
  storagePersisted?: boolean;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "manifestUrl" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const store = tx.objectStore(STORE_NAME);
    const request = run(store);

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);

    tx.oncomplete = () => db.close();
    tx.onerror = () => db.close();
  });
}

function readExpectedUrls(): string[] {
  try {
    const raw = localStorage.getItem(EXPECTED_URLS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((url): url is string => typeof url === "string") : [];
  } catch (error) {
    console.error("Error reading expected offline downloads:", error);
    return [];
  }
}

function writeExpectedUrls(urls: string[]): void {
  try {
    localStorage.setItem(EXPECTED_URLS_STORAGE_KEY, JSON.stringify(urls));
  } catch (error) {
    console.error("Error writing expected offline downloads:", error);
  }
}

export function getExpectedOfflineUrls(): string[] {
  return readExpectedUrls();
}

/** Drops a url from the expected-downloads mirror -- used when the user acknowledges an evicted
 *  download rather than re-downloading it, so it stops being reported as missing. */
export function forgetExpectedOfflineUrl(manifestUrl: string): void {
  writeExpectedUrls(readExpectedUrls().filter((url) => url !== manifestUrl));
}

export async function saveOfflineAudiobook(record: OfflineAudiobookRecord): Promise<void> {
  await withStore("readwrite", (store) => store.put(record));

  const expected = readExpectedUrls();
  if (!expected.includes(record.manifestUrl)) {
    writeExpectedUrls([...expected, record.manifestUrl]);
  }
}

export async function getOfflineAudiobook(manifestUrl: string): Promise<OfflineAudiobookRecord | null> {
  const record = await withStore<OfflineAudiobookRecord | undefined>("readonly", (store) => store.get(manifestUrl));
  return record ?? null;
}

export async function deleteOfflineAudiobook(manifestUrl: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(manifestUrl));
  forgetExpectedOfflineUrl(manifestUrl);
}

export async function listOfflineAudiobookUrls(): Promise<string[]> {
  const keys = await withStore<IDBValidKey[]>("readonly", (store) => store.getAllKeys());
  return keys.map((key) => String(key));
}

/** Everything the downloads-management UI needs about a stored book, with the blobs left behind --
 *  see listOfflineAudiobooks. */
export interface OfflineAudiobookSummary {
  manifestUrl: string;
  title: string;
  author: string;
  sizeBytes: number;
  downloadedAt: number;
  storagePersisted: boolean;
}

// CLAUDE-ADDED: Metadata-only listing for the "Offline Downloads" management section. Walks a
// cursor and copies just the scalar fields off each record rather than getAll()-ing whole records
// into an array, so a dozen multi-hundred-MB audiobooks never end up referenced all at once by a
// list that only wants to print their titles and sizes.
export async function listOfflineAudiobooks(): Promise<OfflineAudiobookSummary[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const summaries: OfflineAudiobookSummary[] = [];
    const tx = db.transaction(STORE_NAME, "readonly");
    const request = tx.objectStore(STORE_NAME).openCursor();

    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const record = cursor.value as OfflineAudiobookRecord;
      summaries.push({
        manifestUrl: record.manifestUrl,
        title: record.title,
        author: record.author,
        sizeBytes: record.sizeBytes,
        downloadedAt: record.downloadedAt,
        storagePersisted: !!record.storagePersisted,
      });
      cursor.continue();
    };
    request.onerror = () => reject(request.error);

    tx.oncomplete = () => {
      db.close();
      // Newest download first -- the one most likely to be the mistake you want to undo.
      resolve(summaries.sort((a, b) => b.downloadedAt - a.downloadedAt));
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

// CLAUDE-ADDED: The Android app's own BookDownloadRepository.deleteAll ("frees all local storage in
// one shot -- every downloaded book is re-downloaded on next read"). Clears the expected-downloads
// mirror too, so a deliberate wipe isn't then reported back to the user as browser eviction.
// Returns how many records were removed so the caller can say so.
export async function deleteAllOfflineAudiobooks(): Promise<number> {
  const urls = await listOfflineAudiobookUrls();
  await withStore("readwrite", (store) => store.clear());
  writeExpectedUrls([]);
  return urls.length;
}

// CLAUDE-ADDED: Reads one byte of the stored blob to prove the bytes are actually still there.
// A Blob handle read back from IndexedDB can survive as an object while the data behind it has
// been reclaimed -- size keeps reporting the original number, and the failure only surfaces when
// something tries to read it (i.e. mid-flight, when the audio element gets the blob: URL and
// there's no connection left to recover from). Touching a single byte settles it cheaply.
async function isBlobReadable(blob: Blob): Promise<boolean> {
  try {
    if (blob.size === 0) return false;
    await blob.slice(0, 1).arrayBuffer();
    return true;
  } catch (error) {
    console.error("Stored audiobook blob is no longer readable:", error);
    return false;
  }
}

export async function isOfflineAudiobookIntact(manifestUrl: string): Promise<boolean> {
  try {
    const record = await getOfflineAudiobook(manifestUrl);
    if (!record) return false;
    return await isBlobReadable(record.audioBlob);
  } catch (error) {
    console.error("Error verifying offline audiobook:", error);
    return false;
  }
}

/** Every book this device expected to have downloaded whose bytes are gone or unreadable --
 *  i.e. the browser reclaimed the download without telling us. */
export async function detectEvictedAudiobooks(): Promise<string[]> {
  const expected = readExpectedUrls();
  if (expected.length === 0) return [];

  const evicted: string[] = [];
  for (const manifestUrl of expected) {
    if (!(await isOfflineAudiobookIntact(manifestUrl))) evicted.push(manifestUrl);
  }
  return evicted;
}

// CLAUDE-ADDED: Best-effort only -- Safari's grant heuristics for this are opaque, and even a
// granted persist() doesn't make eviction literally impossible under severe device storage
// pressure. This just gives offline downloads the best odds the platform allows;
// detectEvictedAudiobooks above is what catches the case where it wasn't enough.
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    return await navigator.storage.persist();
  } catch (error) {
    console.error("Error requesting persistent storage:", error);
    return false;
  }
}

export async function isStoragePersisted(): Promise<boolean> {
  try {
    if (!navigator.storage?.persisted) return false;
    return await navigator.storage.persisted();
  } catch (error) {
    console.error("Error checking persistent storage:", error);
    return false;
  }
}

export async function estimateStorageUsage(): Promise<{ usage: number; quota: number } | null> {
  try {
    if (!navigator.storage?.estimate) return null;
    const { usage, quota } = await navigator.storage.estimate();
    return { usage: usage ?? 0, quota: quota ?? 0 };
  } catch (error) {
    console.error("Error estimating storage usage:", error);
    return null;
  }
}
