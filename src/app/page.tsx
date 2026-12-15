"use client";

import { Fragment, useEffect, useState } from "react";
import type { MouseEvent } from "react";
import { Publication, PublicationGrid } from "@/components/Misc/PublicationGrid";
import { StatefulLibraryMenu } from "@/components/Library/LibraryMenu/StatefulLibraryMenu";
import { StatefulBookSheet } from "@/components/Library/BookSheet/StatefulBookSheet";
import { StatefulSeriesView, seriesKey } from "@/components/Library/SeriesView/StatefulSeriesView";
import { StatefulMyLibraryView } from "@/components/Library/MyLibrary/StatefulMyLibraryView";
import { StatefulShelfView } from "@/components/Library/CustomShelves/StatefulShelfView";
import { StatefulShelfFormModal } from "@/components/Library/CustomShelves/StatefulShelfFormModal";
import { StatefulBookContextMenu, BookContextMenuState } from "@/components/Library/BookContextMenu/StatefulBookContextMenu";
import { StatefulUserMenu } from "@/components/Library/UserMenu/StatefulUserMenu";
import { StatefulLibrarySearch } from "@/components/Library/LibrarySearch/StatefulLibrarySearch";
import Image from "next/image";

import { isManifestRouteEnabled } from "./ManifestRouteEnabled";
import { getBookProgressPercent, getManifestUrlFromBookUrl } from "@/helpers/getBookProgress";
import { buildAnnotationsMarkdown, saveTextFile, annotationsExportFilename } from "@/helpers/exportNotes";
import { useCoverSize } from "./useCoverSize";
import { useCustomShelves } from "./useCustomShelves";
import { fetchLibraryPrefsFromServer, saveLibraryPrefsToServer } from "@/lib/userData/libraryPrefsApi";
import { fetchNotesFromServer } from "@/lib/userData/notesApi";
import { fetchHighlightsFromServer } from "@/lib/userData/highlightsApi";
import { fetchBookmarksFromServer } from "@/lib/userData/bookmarksApi";
import { DEFAULT_LIBRARY_VIEW, LIBRARY_VIEW_STORAGE_KEY, LibraryView } from "./libraryView";
import { LIBRARY_CACHE_STORAGE_KEY } from "./libraryCache";
import { useIsStandalonePwa } from "@/offline/useIsStandalonePwa";
import { useIsOnline } from "@/offline/useIsOnline";
import { OFFLINE_AUDIOBOOKS_CHANGED_EVENT, useDownloadedAudiobookUrls } from "@/offline/useDownloadedAudiobookUrls";
import { useOfflineDownloadQueue } from "@/offline/useOfflineDownloadQueue";
import { cancelAllDownloads, enqueueDownloads, isQueuedOrActive } from "@/offline/offlineDownloadQueue";
import { deleteOfflineAudiobook } from "@/offline/offlineBookStore";
import { formatBytes } from "@/helpers/formatBytes";
import { prefetchAppShell, prefetchLibraryForOffline, prefetchReaderRoutes } from "@/offline/libraryPrefetch";
import { ACTIVE_SHELF_ID_STORAGE_KEY, ShelfModalState } from "./customShelves";
import {
  DEFAULT_SHELF_ORDER,
  DEFAULT_SHELF_PREFS,
  mergeShelfOrder,
  SHELF_LABELS,
  SHELF_ORDER_STORAGE_KEY,
  SHELF_PREFS_STORAGE_KEY,
  ShelfKey,
  ShelfPrefs
} from "./shelfPrefs";

import "./reset.css";
import "./home.css";

// const books = [
//   {
//     title: "Moby Dick",
//     author: "Herman Melville",
//     cover: "/images/MobyDick.jpg",
//     url: "/read/moby-dick",
//   }
// ];

// const epub3samples = [
//   {

//   }
// ];

// const onlineBooks = [

// ];

// const webPublications = [
//   {
//     title: "Readium CSS Implementers’ Documentation",
//     author: "Jiminy Panoz",
//     cover: "/images/readium-css.jpg",
//     url: "/read/readium-css",
//   }
// ];

// const audiobooks = [
//   {
//     title: "Flatland",
//     author: "Edwin Abbott Abbott",
//     cover: "https://www.archive.org/download/LibrivoxCdCoverArt12/Flatland_1109.jpg",
//     url: "/read/flatland",
//     rendition: "Audiobook"
//   }
// ]

// CLAUDE-ADDED: Was a standalone duplicate of Publication's shape -- now that Publication also
// carries the calibre-style metadata fields for the book-detail sheet, aliasing it here keeps the
// two from drifting out of sync again.
type DynamicBook = Publication;

// CLAUDE-ADDED: Shared cover renderer for every shelf below.
const renderBookCover = (publication: DynamicBook) => (
  <Image
    src={ publication.cover }
    alt=""
    loading="lazy"
    width={ 240 }
    height={ 360 }
    unoptimized
  />
);

export default function Home() {
  const [isManifestEnabled, setIsManifestEnabled] = useState<boolean>(true);

  const [myLibraryBooks, setMyLibraryBooks] = useState<DynamicBook[]>([]);
  const [progressByUrl, setProgressByUrl] = useState<Record<string, number>>({});
  const [searchQuery, setSearchQuery] = useState("");

  // CLAUDE-ADDED: Book-context-menu "Remove from Continue Reading" -- maps a dismissed book's url to
  // the lastReadAt it had at the moment of dismissal. There's no separate "clear" step anywhere: a
  // book's lastReadAt is just its position file's mtime (see api/books/route.ts's getLastReadAt), so
  // reopening it in the reader always bumps lastReadAt past the stored value, which is exactly what
  // isContinueReadingDismissed below checks. Persisted via the same shallow-merged libraryPrefs
  // endpoint as shelfPrefs/shelfOrder (hydrated in the fetchLibraryPrefsFromServer effect below).
  const [continueReadingDismissed, setContinueReadingDismissed] = useState<Record<string, number>>({});

  const isContinueReadingDismissed = (book: DynamicBook) => {
    const dismissedAt = continueReadingDismissed[book.url];
    return dismissedAt !== undefined && typeof book.lastReadAt === "number" && dismissedAt >= book.lastReadAt;
  };

  const removeFromContinueReading = (publication: Publication) => {
    if (typeof publication.lastReadAt !== "number") return;
    setContinueReadingDismissed((prev) => {
      const next = { ...prev, [publication.url]: publication.lastReadAt as number };
      saveLibraryPrefsToServer({ continueReadingDismissed: next });
      return next;
    });
  };

  // CLAUDE-ADDED: Book-detail bottom sheet, opened by clicking a cover in any shelf below.
  const [selectedBook, setSelectedBook] = useState<Publication | null>(null);
  const [isBookSheetOpen, setIsBookSheetOpen] = useState(false);

  // CLAUDE-ADDED: Which top-level library view is showing -- Home (the shelves below) or Series
  // (StatefulSeriesView). Persisted the same way as the other library-page prefs so it survives a
  // reload, hydrated from localStorage first (mount effect below) then reconciled against the
  // server copy in the shared hydrate effect further down.
  const [activeView, setActiveView] = useState<LibraryView>(DEFAULT_LIBRARY_VIEW);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(LIBRARY_VIEW_STORAGE_KEY);
      if (stored === "home" || stored === "library" || stored === "audiobooks" || stored === "series" || stored === "shelf") {
        setActiveView(stored);
      }
    } catch (error) {
      console.error("Error reading library view:", error);
    }
  }, []);

  const navigateTo = (view: LibraryView) => {
    setActiveView(view);
    localStorage.setItem(LIBRARY_VIEW_STORAGE_KEY, view);
    saveLibraryPrefsToServer({ activeView: view });
  };

  // CLAUDE-ADDED: Which custom shelf is showing when activeView === "shelf" -- persisted the same
  // way as activeView itself, hydrated alongside it below.
  const [activeShelfId, setActiveShelfId] = useState<string | null>(null);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(ACTIVE_SHELF_ID_STORAGE_KEY);
      if (stored) setActiveShelfId(stored);
    } catch (error) {
      console.error("Error reading active shelf id:", error);
    }
  }, []);

  const navigateToShelf = (shelfId: string) => {
    setActiveView("shelf");
    setActiveShelfId(shelfId);
    localStorage.setItem(LIBRARY_VIEW_STORAGE_KEY, "shelf");
    localStorage.setItem(ACTIVE_SHELF_ID_STORAGE_KEY, shelfId);
    saveLibraryPrefsToServer({ activeView: "shelf", activeShelfId: shelfId });
  };

  // CLAUDE-ADDED: One-shot navigation intent for the book context menu's "Go to Series" -- not
  // persisted (unlike activeView/activeShelfId) since it's just "land on this series once", not a
  // preference. StatefulSeriesView only reads it as its initial selectedSeries state, which works
  // because it's conditionally rendered on activeView -- switching into "series" always mounts it
  // fresh, so a plain initial value (no effect needed) is enough to land on the right series. Holds
  // a seriesKey() (name+format), not a bare name -- see StatefulSeriesView's comment on why.
  const [seriesToOpen, setSeriesToOpen] = useState<string | null>(null);

  const navigateToSeries = (seriesKeyValue: string) => {
    setSeriesToOpen(seriesKeyValue);
    navigateTo("series");
  };

  // CLAUDE-ADDED: Custom (user-created) shelves -- owned here so both the menu (lists/creates/
  // edits/deletes them) and the book context menu (adds/removes a book) share the same live list,
  // same reasoning as coverSize/shelfPrefs above.
  const {
    shelves,
    createShelf,
    addBookToShelf,
    removeBookFromShelf,
    updateShelf,
    deleteShelf,
    reorderShelves: reorderCustomShelves
  } = useCustomShelves();

  // CLAUDE-ADDED: If the shelf currently being viewed is the one deleted, bounce back to Home
  // instead of leaving the shelf view showing its "this shelf no longer exists" fallback.
  const deleteShelfAndNavigateHome = (shelfId: string) => {
    deleteShelf(shelfId);
    if (activeView === "shelf" && activeShelfId === shelfId) {
      navigateTo("home");
    }
  };

  // CLAUDE-ADDED: Owned here (not inside StatefulLibraryMenu) since both the menu's own "Create a
  // new shelf"/"Edit" actions and the book context menu's "Create new shelf" need to open the same
  // StatefulShelfFormModal instance -- see ShelfModalState's own doc comment in customShelves.ts.
  const [shelfModalState, setShelfModalState] = useState<ShelfModalState>(null);

  // CLAUDE-ADDED: Right-click-on-a-book-cover context menu ("Add to shelf"). Null when closed; set
  // to the clicked book + cursor position by any PublicationGrid's onContextMenu below.
  const [contextMenuState, setContextMenuState] = useState<BookContextMenuState | null>(null);

  const openContextMenu = (e: MouseEvent, publication: Publication) => {
    setContextMenuState({ publication, x: e.clientX, y: e.clientY });
  };

  // CLAUDE-ADDED: Multiselect for bulk Export, entered via the book context menu's "Select" row
  // rather than replacing right-click outright -- a normal right-click still opens that same menu.
  // Keyed by publication.url; selectionMode is just "is this non-empty" so there's only one source
  // of truth instead of a separate boolean that could desync from it.
  const [selectedForExport, setSelectedForExport] = useState<Map<string, Publication>>(new Map());
  const selectionMode = selectedForExport.size > 0;

  // CLAUDE-ADDED: Handed to every library grid (previously only the home page's shelves got it),
  // so multiselect works wherever you entered it from -- which is what makes the bulk-action bar's
  // "Download N for offline" usable on a series or a shelf rather than only on the home shelves.
  const gridSelection = {
    selectionMode,
    isSelected: (publication: Publication) => selectedForExport.has(publication.url),
    onToggleSelect: (publication: Publication) => toggleSelected(publication)
  };

  const toggleSelected = (publication: Publication) => {
    setSelectedForExport((prev) => {
      const next = new Map(prev);
      if (next.has(publication.url)) next.delete(publication.url);
      else next.set(publication.url, publication);
      return next;
    });
  };

  const exportSelected = () => {
    const publications = Array.from(selectedForExport.values());

    Promise.all(
      publications.map(async (publication) => {
        const manifestUrl = getManifestUrlFromBookUrl(publication.url);
        if (!manifestUrl) return "";

        const [notes, highlights, bookmarks] = await Promise.all([
          fetchNotesFromServer(manifestUrl),
          fetchHighlightsFromServer(manifestUrl),
          fetchBookmarksFromServer(manifestUrl)
        ]);

        return buildAnnotationsMarkdown(publication.title, publication.author, notes, highlights, bookmarks);
      })
    ).then((sections) => {
      const filename = publications.length === 1
        ? annotationsExportFilename(publications[0]!.title)
        : `Annotations - ${ publications.length } books.md`;

      saveTextFile(filename, sections.filter(Boolean).join("\n\n---\n\n"));
      setSelectedForExport(new Map());
    });
  };

  // CLAUDE-ADDED: Defaults to all shelves visible on the server render; the mount effect below
  // reads back the persisted choice, mirroring the theme state's hydration pattern above.
  const [shelfPrefs, setShelfPrefs] = useState<ShelfPrefs>(DEFAULT_SHELF_PREFS);

  // CLAUDE-ADDED: Owned here (not called independently inside StatefulLibraryMenu too, unlike
  // useAccentColor) and passed down as a prop -- accentColor's live update works across components
  // without prop-drilling because setAccentColor's side effect is a global CSS custom property the
  // browser repaints from directly, but coverSize only ever reaches PublicationGrid through this
  // component's own React state (its columnWidth prop), so two independent hook instances here and
  // in StatefulLibraryMenu would silently desync -- the menu's own change wouldn't re-render this
  // component's grid until a full reload. Same reasoning shelfPrefs below is already prop-drilled
  // instead of independently re-derived in each place that needs it.
  const { coverSize, setCoverSize } = useCoverSize();

  // CLAUDE-ADDED: Audiobooks-tab-only offline controls (grey-out + "only show downloaded" toggle,
  // see StatefulMyLibraryView's offlineControls prop) -- installed-PWA-only per useIsStandalonePwa's
  // own comment, so a regular browser-tab visitor never sees any of this.
  const isStandalone = useIsStandalonePwa();
  const isOnline = useIsOnline();
  const downloadedAudiobookUrls = useDownloadedAudiobookUrls();
  const audiobookOfflineControls = isStandalone
    ? { downloadedUrls: downloadedAudiobookUrls, getManifestUrl: getManifestUrlFromBookUrl }
    : undefined;

  // CLAUDE-ADDED: Greys out (and makes inert) any audiobook that genuinely can't be opened right
  // now -- we're offline and it isn't downloaded. Computed once here and handed to every grid in
  // the library (the shelves below, the Books/Audiobooks/Manga tabs, search results, Series and
  // custom shelves) so the same book looks the same wherever it shows up, rather than only being
  // dimmed on the one tab that happens to know about downloads.
  //
  // Ebooks and comics are never greyed out: they have no offline download support yet (see
  // src/offline), so dimming them would claim a capability that doesn't exist rather than flag a
  // missing download.
  const isAudiobookUnavailableOffline = (publication: Publication): boolean => {
    if (!isStandalone || isOnline || !publication.isAudiobook) return false;
    const manifestUrl = getManifestUrlFromBookUrl(publication.url);
    return !manifestUrl || !downloadedAudiobookUrls.has(manifestUrl);
  };

  // CLAUDE-ADDED: Offline download/remove from the grid itself -- the right-click menu for one
  // book, and the multiselect bar for a whole series/shelf at once (the Android app's own batch
  // download). Both funnel into the same shared serial queue (offlineDownloadQueue), so a bulk
  // download started here is the same queue the book sheet and the player chip report on.
  //
  // Audiobook-only, same as everything else in src/offline: getOfflineManifestUrl returns null for
  // an ebook/comic, which is what makes the menu rows disappear for them rather than offering a
  // download that can't happen.
  const downloadQueue = useOfflineDownloadQueue();

  const getOfflineManifestUrl = (publication: Publication): string | null =>
    publication.isAudiobook ? getManifestUrlFromBookUrl(publication.url) : null;

  const downloadForOffline = (publications: Publication[]) => {
    const items = publications
      .map((publication) => ({ publication, manifestUrl: getOfflineManifestUrl(publication) }))
      .filter((entry): entry is { publication: Publication; manifestUrl: string } => !!entry.manifestUrl)
      .map(({ publication, manifestUrl }) => ({
        manifestUrl,
        title: publication.title,
        author: publication.author
      }));

    if (items.length > 0) enqueueDownloads(items);
  };

  const removeOfflineDownload = async (publication: Publication) => {
    const manifestUrl = getOfflineManifestUrl(publication);
    if (!manifestUrl) return;
    try {
      await deleteOfflineAudiobook(manifestUrl);
    } catch (error) {
      console.error("Error removing offline download:", error);
    }
    window.dispatchEvent(new Event(OFFLINE_AUDIOBOOKS_CHANGED_EVENT));
  };

  const offlineDownloadControls = isStandalone
    ? {
        getManifestUrl: getOfflineManifestUrl,
        downloadedUrls: downloadedAudiobookUrls,
        isQueued: isQueuedOrActive,
        onDownload: (publication: Publication) => downloadForOffline([publication]),
        onRemove: removeOfflineDownload
      }
    : undefined;

  // How many of the currently-selected books could actually be downloaded -- drives the bulk bar's
  // Download button, which is hidden entirely when the selection has no downloadable audiobook in
  // it (the previous behaviour for every selection).
  const selectedDownloadableCount = isStandalone
    ? Array.from(selectedForExport.values()).filter((publication) => !!getOfflineManifestUrl(publication)).length
    : 0;

  useEffect(() => {
    try {
      const stored = localStorage.getItem(SHELF_PREFS_STORAGE_KEY);
      if (stored) {
        setShelfPrefs({ ...DEFAULT_SHELF_PREFS, ...JSON.parse(stored) });
      }
    } catch (error) {
      console.error("Error reading shelf preferences:", error);
    }
  }, []);

  const toggleShelf = (key: ShelfKey) => {
    setShelfPrefs((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      localStorage.setItem(SHELF_PREFS_STORAGE_KEY, JSON.stringify(next));
      saveLibraryPrefsToServer({ shelfPrefs: next });
      return next;
    });
  };

  // CLAUDE-ADDED: Same hydration pattern as shelfPrefs above -- defaults to the built-in order on
  // the server render, then the mount effect reads back whatever the user last dragged it to.
  const [shelfOrder, setShelfOrder] = useState<ShelfKey[]>(DEFAULT_SHELF_ORDER);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(SHELF_ORDER_STORAGE_KEY);
      if (stored) {
        setShelfOrder(mergeShelfOrder(JSON.parse(stored)));
      }
    } catch (error) {
      console.error("Error reading shelf order:", error);
    }
  }, []);

  const reorderShelves = (nextOrder: ShelfKey[]) => {
    setShelfOrder(nextOrder);
    localStorage.setItem(SHELF_ORDER_STORAGE_KEY, JSON.stringify(nextOrder));
    saveLibraryPrefsToServer({ shelfOrder: nextOrder });
  };

  // CLAUDE-ADDED: Same hydrateFromServer pattern the reader settings use -- one fetch after mount,
  // reconciling both shelf preferences at once since they're both owned here. The server copy wins
  // over whatever the localStorage-seeded effects above already set, same as Redux's own merge.
  useEffect(() => {
    fetchLibraryPrefsFromServer().then((server) => {
      if (server?.activeView === "home" || server?.activeView === "library" || server?.activeView === "audiobooks" || server?.activeView === "series" || server?.activeView === "shelf") {
        setActiveView(server.activeView);
        localStorage.setItem(LIBRARY_VIEW_STORAGE_KEY, server.activeView);
      }

      if (typeof server?.activeShelfId === "string") {
        setActiveShelfId(server.activeShelfId);
        localStorage.setItem(ACTIVE_SHELF_ID_STORAGE_KEY, server.activeShelfId);
      }

      if (server?.shelfPrefs && typeof server.shelfPrefs === "object") {
        const next = { ...DEFAULT_SHELF_PREFS, ...(server.shelfPrefs as ShelfPrefs) };
        setShelfPrefs(next);
        localStorage.setItem(SHELF_PREFS_STORAGE_KEY, JSON.stringify(next));
      } else {
        // CLAUDE-ADDED: The server has never been told this value -- e.g. it was set back when this
        // was localStorage-only, before library-prefs synced to the server at all. Seed it now so a
        // later cleared-storage load has something real to restore instead of falling back to
        // DEFAULT_SHELF_PREFS.
        const stored = localStorage.getItem(SHELF_PREFS_STORAGE_KEY);
        if (stored) {
          try {
            saveLibraryPrefsToServer({ shelfPrefs: { ...DEFAULT_SHELF_PREFS, ...JSON.parse(stored) } });
          } catch (error) {
            console.error("Error parsing cached shelf preferences:", error);
          }
        }
      }

      if (server?.continueReadingDismissed && typeof server.continueReadingDismissed === "object") {
        setContinueReadingDismissed(server.continueReadingDismissed as Record<string, number>);
      }

      if (server?.shelfOrder) {
        const next = mergeShelfOrder(server.shelfOrder);
        setShelfOrder(next);
        localStorage.setItem(SHELF_ORDER_STORAGE_KEY, JSON.stringify(next));
      } else {
        const stored = localStorage.getItem(SHELF_ORDER_STORAGE_KEY);
        if (stored) {
          try {
            saveLibraryPrefsToServer({ shelfOrder: mergeShelfOrder(JSON.parse(stored)) });
          } catch (error) {
            console.error("Error parsing cached shelf order:", error);
          }
        }
      }
    });
  }, []);

  useEffect(() => {
    const checkManifestRoute = async () => {
      try {
        const enabled = await isManifestRouteEnabled();
        setIsManifestEnabled(enabled);
      } catch (error) {
        console.error("Error checking manifest route:", error);
        setIsManifestEnabled(false);
      }
    };

    checkManifestRoute();
  }, []);

  const fetchMyLibrary = async () => {
    try {
      const res = await fetch("/api/books", { cache: "no-store" });
      const data = await res.json();
      const books: DynamicBook[] = data.books || [];
      // CLAUDE-ADDED: Keep the previous array's identity when the payload is byte-for-byte the same
      // as what's already rendered. Every shelf's progress fetch, and PublicationGrid's carousel
      // focus/scroll effects, key off this array's identity -- handing them a fresh-but-identical
      // array on each refresh below would re-fetch progress for the whole library and re-run those
      // effects for nothing. Comparing the serialized payload is cheap next to the request itself.
      setMyLibraryBooks((prev) => JSON.stringify(prev) === JSON.stringify(books) ? prev : books);

      try {
        localStorage.setItem(LIBRARY_CACHE_STORAGE_KEY, JSON.stringify(books));
      } catch (storageError) {
        console.error("Error caching library books:", storageError);
      }
    } catch (error) {
      console.error("Error fetching library books:", error);

      // CLAUDE-ADDED: Cold offline launch (service worker serves the cached page shell, but this
      // fetch has no cache of its own to fall back to) -- show the last successful library fetch
      // instead of an empty library, so a downloaded book is still reachable with zero connection.
      try {
        const cached = localStorage.getItem(LIBRARY_CACHE_STORAGE_KEY);
        if (cached) {
          const books: DynamicBook[] = JSON.parse(cached);
          setMyLibraryBooks((prev) => JSON.stringify(prev) === JSON.stringify(books) ? prev : books);
        }
      } catch (parseError) {
        console.error("Error reading cached library books:", parseError);
      }
    }
  };

  useEffect(() => {
    fetchMyLibrary();
  }, []);

  // CLAUDE-ADDED: Warms the offline copy of every book's cover and manifest once the library list
  // is in hand (see src/offline/libraryPrefetch.ts). Installed-PWA-only and online-only: a browser
  // tab never reads any of this back, and running it offline would just be a few hundred failed
  // fetches. Deliberately fire-and-forget -- nothing on screen waits for it, and a library that
  // has only partly finished prefetching is strictly better off than one that hasn't started.
  //
  // myLibraryBooks keeps its array identity when a refresh returns an identical payload (see
  // fetchMyLibrary), so this re-runs on a real library change rather than on every poll.
  // CLAUDE-ADDED: Re-warms the cached shell and its scripts on each online launch. Chunk filenames
  // are content-hashed, so every deploy invalidates the whole previously-cached set at once --
  // without this the installed app can be left holding a cached document whose scripts no longer
  // exist on the server, which fails offline in the least diagnosable way possible (blank page, or
  // a client-side exception during hydration, with the page itself apparently cached fine).
  useEffect(() => {
    if (!isStandalone || !isOnline) return;

    const controller = new AbortController();
    prefetchAppShell(controller.signal);
    return () => controller.abort();
  }, [isStandalone, isOnline]);

  useEffect(() => {
    if (!isStandalone || !isOnline || myLibraryBooks.length === 0) return;

    const controller = new AbortController();

    prefetchLibraryForOffline(myLibraryBooks, controller.signal)
      .then((result) => {
        if (result.stored > 0 || result.pruned > 0) {
          console.info(
            `Offline library prefetch: stored ${ result.stored }, pruned ${ result.pruned }, failed ${ result.failed }`
          );
        }
      })
      .catch((error) => {
        console.error("Error prefetching library for offline use:", error);
      });

    return () => controller.abort();
  }, [myLibraryBooks, isStandalone, isOnline]);

  // CLAUDE-ADDED: Separate from the prefetch above because it keys off which books are downloaded,
  // which changes every time one finishes -- folding it into that effect would re-walk the whole
  // library's covers on each completed download. Warms only the reader routes of books whose audio
  // is actually on the device, so tapping one offline opens the player instead of bouncing back to
  // the library (see prefetchReaderRoutes for why that bounce happens).
  useEffect(() => {
    if (!isStandalone || !isOnline || downloadedAudiobookUrls.size === 0) return;

    const routes = myLibraryBooks
      .filter((book) => {
        const manifestUrl = getManifestUrlFromBookUrl(book.url);
        return !!manifestUrl && downloadedAudiobookUrls.has(manifestUrl);
      })
      .map((book) => book.url);

    if (routes.length === 0) return;

    const controller = new AbortController();

    prefetchReaderRoutes(routes, controller.signal).catch((error) => {
      console.error("Error prefetching reader routes for offline use:", error);
    });

    return () => controller.abort();
  }, [myLibraryBooks, downloadedAudiobookUrls, isStandalone, isOnline]);

  // CLAUDE-ADDED: The two "last read"-derived shelves (Continue Reading, Last Series Read) are only
  // ever as fresh as the fetch above, and lastReadAt isn't a stored field -- it's the position
  // file's mtime (see api/books/route.ts's getLastReadAt), so it moves every time *anything* reads
  // a book: this tab, a second tab, another device, the Android app. Fetching once on mount meant a
  // home page that stayed open across a reading session kept deriving its shelves from the snapshot
  // it took when it mounted, so "Last Series Read" went on showing whatever series was most recent
  // back then -- the most visible symptom, since that shelf swaps its entire contents when the
  // winning series changes, while Continue Reading often just reorders books already on it.
  //
  // visibilitychange covers coming back to this tab; pageshow with persisted set covers the browser
  // restoring the page from the back/forward cache, which skips mount effects entirely (the reader
  // has no in-app "back to library" control, so browser Back is the normal way out of a book).
  useEffect(() => {
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") fetchMyLibrary();
    };

    const refreshOnRestore = (event: PageTransitionEvent) => {
      if (event.persisted) fetchMyLibrary();
    };

    document.addEventListener("visibilitychange", refreshIfVisible);
    window.addEventListener("pageshow", refreshOnRestore);

    return () => {
      document.removeEventListener("visibilitychange", refreshIfVisible);
      window.removeEventListener("pageshow", refreshOnRestore);
    };
  }, []);

  // CLAUDE-ADDED: Reading progress, fetched once here and handed down to every shelf's
  // PublicationGrid via its progressByUrl prop -- previously each grid re-fetched the same books'
  // positions independently (up to once per shelf a book appears in), and page.tsx fetched it
  // again on top of that just to filter "Continue Reading". This is now the single fetch.
  useEffect(() => {
    if (myLibraryBooks.length === 0) return;

    let cancelled = false;

    Promise.all(
      myLibraryBooks.map(async (book) => {
        const percent = await getBookProgressPercent(book.url);
        return [book.url, percent] as const;
      })
    ).then((results) => {
      if (cancelled) return;

      const progress: Record<string, number> = {};
      for (const [url, percent] of results) {
        // CLAUDE-ADDED: Only keep it if there's actual progress — a book that's never been opened
        // (or was opened but never advanced past the very start) shouldn't get a ring at all.
        // Matches the filtering PublicationGrid used to do internally.
        if (percent !== null && percent > 0) progress[url] = percent;
      }
      setProgressByUrl(progress);
    });

    return () => {
      cancelled = true;
    };
  }, [myLibraryBooks]);

  // CLAUDE-ADDED: Automatic shelves derived from the same fetched list -- recently read, last
  // series read, and recently added are convenience shortcuts, the alphabetical list is the full
  // library (books can appear in more than one shelf; nothing is excluded to keep it "the full
  // library").
  const recentlyRead = [...myLibraryBooks]
    .filter((book): book is DynamicBook & { lastReadAt: number } => typeof book.lastReadAt === "number")
    .filter((book) => progressByUrl[book.url] !== 100)
    .filter((book) => !isContinueReadingDismissed(book))
    .sort((a, b) => b.lastReadAt - a.lastReadAt)
    .slice(0, 5);

  // CLAUDE-ADDED: Groups books by series name AND format (seriesKey -- same composite key the
  // Series page itself groups by, see StatefulSeriesView's own comment on why) so an audiobook
  // series never gets merged with an identically-named ebook series here either, then picks
  // whichever group has the most recent lastReadAt among its own books (not just the single
  // most-recently-read book overall) -- so reading a standalone book after volume 1 of a series
  // doesn't bump the series shelf away in favor of nothing. Shows every book in that group, in
  // series order, whether started or not.
  const seriesGroups = new Map<string, DynamicBook[]>();
  for (const book of myLibraryBooks) {
    if (!book.series?.name) continue;
    const key = seriesKey(book.series.name, !!book.isAudiobook);
    const group = seriesGroups.get(key);
    if (group) {
      group.push(book);
    } else {
      seriesGroups.set(key, [book]);
    }
  }

  let lastSeriesGroupKey: string | null = null;
  let lastSeriesReadAt = -Infinity;
  for (const [key, books] of seriesGroups) {
    const mostRecent = Math.max(...books.map((book) => book.lastReadAt ?? -Infinity));
    if (mostRecent > lastSeriesReadAt) {
      lastSeriesReadAt = mostRecent;
      lastSeriesGroupKey = key;
    }
  }

  const lastSeriesReadBooks = lastSeriesGroupKey ? seriesGroups.get(lastSeriesGroupKey) ?? [] : [];

  const lastSeriesRead = lastSeriesReadBooks
    .slice()
    .sort((a, b) => (a.series?.position ?? 0) - (b.series?.position ?? 0));

  // CLAUDE-ADDED: The specific book within the winning series that actually holds
  // lastSeriesReadAt -- passed to the shelf below as focusUrl so it opens scrolled to the volume
  // you were last reading rather than always at the start of the series.
  const lastSeriesReadFocusUrl = lastSeriesReadBooks.length > 0
    ? lastSeriesReadBooks.reduce((latest, book) => (book.lastReadAt ?? -Infinity) > (latest.lastReadAt ?? -Infinity) ? book : latest).url
    : undefined;

  const recentlyAdded = [...myLibraryBooks]
    .sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0))
    .slice(0, 20);

  const alphabetical = [...myLibraryBooks]
    .sort((a, b) => a.title.localeCompare(b.title));

  const shelvesByKey: Record<ShelfKey, DynamicBook[]> = {
    continueReading: recentlyRead,
    lastSeriesRead,
    recentlyAdded,
    myLibrary: alphabetical
  };

  // CLAUDE-ADDED: Backs the Books/Audiobooks/Manga tab split -- same full fetched list, split by
  // the isAudiobook flag route.ts derives from file extension (only .m4b today) and rendition
  // === "Comic" (set for CBZ, see route.ts's isCBZ branch). Manga is carved out of Books the same
  // way Audiobooks already is, so a CBZ never shows up in both tabs at once.
  const ebookBooks = myLibraryBooks.filter((book) => !book.isAudiobook && book.rendition !== "Comic");
  const audiobookBooks = myLibraryBooks.filter((book) => book.isAudiobook);
  const mangaBooks = myLibraryBooks.filter((book) => book.rendition === "Comic");

  // CLAUDE-ADDED: StatefulLibrarySearch's query, matched against title/author/tags(genre)/series
  // across the whole library (both ebooks and audiobooks) rather than just whichever tab is active
  // -- see the search-results render branch below, which takes over the main content area while
  // this is non-empty regardless of activeView.
  const trimmedSearchQuery = searchQuery.trim().toLowerCase();
  const searchResults = trimmedSearchQuery
    ? myLibraryBooks.filter((book) => {
        if (book.title.toLowerCase().includes(trimmedSearchQuery)) return true;
        if (book.author.toLowerCase().includes(trimmedSearchQuery)) return true;
        if (book.series?.name.toLowerCase().includes(trimmedSearchQuery)) return true;
        return book.tags?.some((tag) => tag.toLowerCase().includes(trimmedSearchQuery)) ?? false;
      })
    : [];

  return (
    <main id="home">
      { /* Logo doubles as the trigger for the left-docked library menu (settings, etc.). */ }
      <StatefulLibraryMenu
        activeView={ activeView }
        onNavigate={ navigateTo }
        shelves={ shelves }
        onDeleteShelf={ deleteShelfAndNavigateHome }
        onReorderCustomShelves={ reorderCustomShelves }
        onShelfModalStateChange={ setShelfModalState }
        activeShelfId={ activeShelfId }
        onSelectShelf={ navigateToShelf }
        shelfPrefs={ shelfPrefs }
        onToggleShelf={ toggleShelf }
        shelfOrder={ shelfOrder }
        onReorderShelves={ reorderShelves }
        coverSize={ coverSize }
        onChangeCoverSize={ setCoverSize }
      />

      <StatefulLibrarySearch value={ searchQuery } onChange={ setSearchQuery } />

      <StatefulUserMenu />

      { trimmedSearchQuery && (
        <StatefulMyLibraryView
          books={ searchResults }
          coverSize={ coverSize }
          progressByUrl={ progressByUrl }
          onSelectBook={ (publication) => {
            setSelectedBook(publication);
            setIsBookSheetOpen(true);
          } }
          onContextMenu={ openContextMenu }
          isUnavailableOffline={ isAudiobookUnavailableOffline }
          selection={ gridSelection }
          title="Search Results"
          emptyMessage={ `No books match "${ searchQuery.trim() }".` }
        />
      ) }

      { !trimmedSearchQuery && activeView === "library" && (
        <StatefulMyLibraryView
          books={ ebookBooks }
          coverSize={ coverSize }
          progressByUrl={ progressByUrl }
          onSelectBook={ (publication) => {
            setSelectedBook(publication);
            setIsBookSheetOpen(true);
          } }
          onContextMenu={ openContextMenu }
          isUnavailableOffline={ isAudiobookUnavailableOffline }
          selection={ gridSelection }
          title="Books"
          emptyMessage="Your library has no books yet."
        />
      ) }

      { !trimmedSearchQuery && activeView === "audiobooks" && (
        <StatefulMyLibraryView
          books={ audiobookBooks }
          coverSize={ coverSize }
          progressByUrl={ progressByUrl }
          onSelectBook={ (publication) => {
            setSelectedBook(publication);
            setIsBookSheetOpen(true);
          } }
          onContextMenu={ openContextMenu }
          isUnavailableOffline={ isAudiobookUnavailableOffline }
          selection={ gridSelection }
          title="Audiobooks"
          emptyMessage="Your library has no audiobooks yet."
          offlineControls={ audiobookOfflineControls }
        />
      ) }

      { !trimmedSearchQuery && activeView === "manga" && (
        <StatefulMyLibraryView
          books={ mangaBooks }
          coverSize={ coverSize }
          progressByUrl={ progressByUrl }
          onSelectBook={ (publication) => {
            setSelectedBook(publication);
            setIsBookSheetOpen(true);
          } }
          onContextMenu={ openContextMenu }
          isUnavailableOffline={ isAudiobookUnavailableOffline }
          selection={ gridSelection }
          title="Manga"
          emptyMessage="Your library has no manga yet."
        />
      ) }

      { !trimmedSearchQuery && activeView === "series" && (
        <StatefulSeriesView
          books={ myLibraryBooks }
          coverSize={ coverSize }
          progressByUrl={ progressByUrl }
          onSelectBook={ (publication) => {
            setSelectedBook(publication);
            setIsBookSheetOpen(true);
          } }
          onContextMenu={ openContextMenu }
          isUnavailableOffline={ isAudiobookUnavailableOffline }
          selection={ gridSelection }
          initialSelectedSeriesKey={ seriesToOpen }
        />
      ) }

      { !trimmedSearchQuery && activeView === "shelf" && (
        <StatefulShelfView
          shelf={ shelves.find((shelf) => shelf.id === activeShelfId) }
          books={ myLibraryBooks }
          coverSize={ coverSize }
          progressByUrl={ progressByUrl }
          onSelectBook={ (publication) => {
            setSelectedBook(publication);
            setIsBookSheetOpen(true);
          } }
          onContextMenu={ openContextMenu }
          isUnavailableOffline={ isAudiobookUnavailableOffline }
          selection={ gridSelection }
        />
      ) }

      { !trimmedSearchQuery && activeView === "home" && (
      <>
      <header className="header">
        <h1>Library Home Page</h1>

        <p className="subtitle">Vibe coding html to a proper web reader for media servers...</p>
      </header>

      { /* CLAUDE-ADDED: Multiselect's bulk-action bar. Download joins Export here now that the
           installed app does keep local files -- same bulk action the Android app's own selection
           bar has, which is what makes "download this whole series before a flight" one gesture
           instead of one-book-at-a-time through each book's sheet. Shown only when the selection
           actually contains downloadable audiobooks. */ }
      { selectionMode && (
        <div style={{ display: "flex", alignItems: "center", gap: "1rem", padding: "0.5rem 0", flexWrap: "wrap" }}>
          <span>{ selectedForExport.size } selected</span>
          { selectedDownloadableCount > 0 && (
            <button
              type="button"
              onClick={ () => {
                downloadForOffline(Array.from(selectedForExport.values()));
                setSelectedForExport(new Map());
              } }
            >
              Download { selectedDownloadableCount } for offline
            </button>
          ) }
          <button type="button" onClick={ exportSelected }>Export</button>
          <button type="button" onClick={ () => setSelectedForExport(new Map()) }>Cancel</button>
        </div>
      ) }

      { /* CLAUDE-ADDED: Live status for the shared download queue, shown wherever in the library you
           happen to be. Without it a bulk download started from the bar above would immediately
           clear the selection and then run completely invisibly -- the per-book chips are inside
           each book's own sheet, and nobody watches a 600 MB transfer from inside a bottom sheet.
           The detailed per-book list lives in the settings drawer's Offline Downloads section. */ }
      { isStandalone && downloadQueue.active && (
        <div style={{ display: "flex", alignItems: "center", gap: "1rem", padding: "0.5rem 0", flexWrap: "wrap" }}>
          <span>
            Downloading { downloadQueue.active.title }
            { downloadQueue.active.progress.total > 0
              ? ` — ${ Math.round((downloadQueue.active.progress.loaded / downloadQueue.active.progress.total) * 100) }%`
              : ` — ${ formatBytes(downloadQueue.active.progress.loaded) }` }
            { downloadQueue.queued.length > 0 && ` (${ downloadQueue.queued.length } waiting)` }
          </span>
          <button type="button" onClick={ cancelAllDownloads }>
            { downloadQueue.queued.length > 0 ? "Cancel all" : "Cancel" }
          </button>
        </div>
      ) }

      {/* <h2>Our selection</h2>

      <PublicationGrid
        publications={ [...books, ...webPublications] }
        renderCover={ (publication) => (
          <Image
            src={ publication.cover }
            alt=""
            loading="lazy"
            width={ 240 }
            height={ 360 }
          />
        ) }
      /> */}

      { shelfOrder.map((key) => {
        const publications = shelvesByKey[key];
        if (!shelfPrefs[key] || publications.length === 0) return null;

        return (
          <Fragment key={ key }>
            <h2>{ SHELF_LABELS[key] }</h2>

            <PublicationGrid
              publications={ publications }
              renderCover={ renderBookCover }
              progressByUrl={ progressByUrl }
              columnWidth={ coverSize }
              onSelect={ (publication) => {
                setSelectedBook(publication);
                setIsBookSheetOpen(true);
              } }
              onContextMenu={ openContextMenu }
              isUnavailableOffline={ isAudiobookUnavailableOffline }
              carousel={ key === "lastSeriesRead" || key === "recentlyAdded" }
              focusUrl={ key === "lastSeriesRead" ? lastSeriesReadFocusUrl : undefined }
              selectionMode={ selectionMode }
              isSelected={ (publication) => selectedForExport.has(publication.url) }
              onToggleSelect={ toggleSelected }
            />
          </Fragment>
        );
      }) }
      {/* <h2>EPUB3 Samples</h2>

      <PublicationGrid
        publications={ epub3samples }
        renderCover={ (publication) => (
          <Image
            src={ publication.cover }
            alt=""
            loading="lazy"
            width={ 240 }
            height={ 360 }
          />
        ) }
      /> */}

      {/* { isManifestEnabled && (
        <>
        <div className="dev-books">
          <p>In dev you can also use the <code>/manifest/</code> route to load any publication. For instance:</p>
          
          <PublicationGrid
            publications={ onlineBooks }
            renderCover={ (publication) => (
              <Image
                src={ publication.cover }
                alt=""
                loading="lazy"
                width={ 120 }
                height={ 180 }
              />
            ) }
          />
        </div>
        </>
      ) } */}
      </>
      ) }

      <StatefulBookSheet
        publication={ selectedBook }
        isOpen={ isBookSheetOpen }
        onOpenChange={ setIsBookSheetOpen }
      />

      { /* CLAUDE-ADDED: key forces a fresh mount per right-click so the popover repositions against
           the new cursor coordinates instead of trying to animate/reflow an already-open instance. */ }
      <StatefulBookContextMenu
        key={ contextMenuState ? `${ contextMenuState.publication.url }-${ contextMenuState.x }-${ contextMenuState.y }` : "closed" }
        state={ contextMenuState }
        shelves={ shelves }
        onAddToShelf={ (shelfId, bookUrl) => {
          addBookToShelf(shelfId, bookUrl);
          setContextMenuState(null);
        } }
        onRemoveFromShelf={ (shelfId, bookUrl) => {
          removeBookFromShelf(shelfId, bookUrl);
          setContextMenuState(null);
        } }
        onGoToSeries={ (publication) => {
          if (publication.series?.name) {
            navigateToSeries(seriesKey(publication.series.name, !!publication.isAudiobook));
          }
          setContextMenuState(null);
        } }
        onCreateShelf={ (bookUrl) => {
          setShelfModalState({ mode: "create", addBookUrl: bookUrl });
          setContextMenuState(null);
        } }
        onExportAnnotations={ (publication) => {
          setContextMenuState(null);

          const manifestUrl = getManifestUrlFromBookUrl(publication.url);
          if (!manifestUrl) return;

          Promise.all([
            fetchNotesFromServer(manifestUrl),
            fetchHighlightsFromServer(manifestUrl),
            fetchBookmarksFromServer(manifestUrl)
          ]).then(([notes, highlights, bookmarks]) => {
            saveTextFile(
              annotationsExportFilename(publication.title),
              buildAnnotationsMarkdown(publication.title, publication.author, notes, highlights, bookmarks)
            );
          });
        } }
        onEnterSelectionMode={ (publication) => {
          setContextMenuState(null);
          setSelectedForExport(new Map([[publication.url, publication]]));
        } }
        canRemoveFromContinueReading={
          !!contextMenuState &&
          typeof contextMenuState.publication.lastReadAt === "number" &&
          progressByUrl[contextMenuState.publication.url] !== 100 &&
          !isContinueReadingDismissed(contextMenuState.publication)
        }
        onRemoveFromContinueReading={ (publication) => {
          removeFromContinueReading(publication);
          setContextMenuState(null);
        } }
        onOpenChange={ (open) => {
          if (!open) setContextMenuState(null);
        } }
        offlineDownloads={ offlineDownloadControls }
      />

      <StatefulShelfFormModal
        isOpen={ shelfModalState !== null }
        shelf={ shelfModalState?.mode === "edit" ? shelves.find((shelf) => shelf.id === shelfModalState.shelfId) : null }
        onOpenChange={ (open) => {
          if (!open) setShelfModalState(null);
        } }
        onSubmit={ (name, icon) => {
          if (shelfModalState?.mode === "edit") {
            updateShelf(shelfModalState.shelfId, { name, icon });
          } else {
            const newShelfId = createShelf(name, icon);
            if (shelfModalState?.mode === "create" && shelfModalState.addBookUrl) {
              addBookToShelf(newShelfId, shelfModalState.addBookUrl);
            }
          }
          setShelfModalState(null);
        } }
      />
    </main>
  );
}
