// CLAUDE-ADDED: Last-known-good /api/books response, used only as a fallback when that fetch
// fails outright (offline cold launch -- see page.tsx's fetchMyLibrary). Never read in preference
// to a live fetch, only after one fails, so it's never shown instead of real data while online.
export const LIBRARY_CACHE_STORAGE_KEY = "th-library-cache";
