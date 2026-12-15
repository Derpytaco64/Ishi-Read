import { StoredCompletedListen } from "./listeningTimeTypes";
import { fetchItemsFromServer, saveItemToServer, deleteItemFromServer } from "./annotationsApiCore";

const ENDPOINT = "completedListens";

// CLAUDE-ADDED: A completed listen is recorded exactly once, at the moment a book finishes -- which
// for an offline download is very likely to happen with no connection at all. That used to make
// this the one endpoint worth hand-rolling an outbox for; the retry/caching now lives in
// annotationsApiCore for every item endpoint (see its ITEM_ENDPOINTS), so this is back to being a
// thin typed wrapper like highlightsApi/bookmarksApi/notesApi. The queued-op format is unchanged,
// so anything queued by the earlier hand-rolled version still flushes.
export function fetchCompletedListensFromServer(manifestUrl: string): Promise<StoredCompletedListen[]> {
  return fetchItemsFromServer<StoredCompletedListen>(ENDPOINT, manifestUrl);
}

export function saveCompletedListenToServer(manifestUrl: string, item: StoredCompletedListen): void {
  saveItemToServer(ENDPOINT, manifestUrl, item);
}

export function deleteCompletedListenFromServer(manifestUrl: string, id: string): void {
  deleteItemFromServer(ENDPOINT, manifestUrl, id);
}
