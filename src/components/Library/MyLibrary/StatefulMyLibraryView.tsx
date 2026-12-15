"use client";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";

import { GridSelectionControls, Publication, PublicationGrid } from "@/components/Misc/PublicationGrid";
import { ThDropdown } from "@/core/Components/Settings/ThDropdown/ThDropdown";

import { SORT_OPTIONS, SortMode, sortEntries } from "@/components/Library/sortPublications";
import { useOfflineStorageStatus } from "@/offline/useOfflineStorageStatus";
import { useOfflineAudiobookList } from "@/offline/useOfflineAudiobookList";
import { formatBytes } from "@/offline/formatBytes";

import styles from "./assets/styles/thorium-web.myLibraryView.module.css";

// CLAUDE-ADDED: Audiobooks-tab-only, installed-PWA-only (see page.tsx and useIsStandalonePwa) --
// backs the "Only show downloaded" toggle, mirroring the Android app's own offline-only filter.
// Left undefined everywhere else so a regular browser-tab visitor sees no trace of it.
//
// The grey-out of non-downloaded books is deliberately NOT part of this: it applies to every grid
// in the library, not just this one tab, so it arrives as its own isUnavailableOffline prop below
// (computed once in page.tsx) rather than being re-derived here.
export interface OfflineAudiobookControls {
  downloadedUrls: Set<string>;
  getManifestUrl: (bookUrl: string) => string | null;
}

const ONLY_DOWNLOADED_STORAGE_KEY = "th-library-only-downloaded";

export interface StatefulMyLibraryViewProps {
  books: Publication[];
  coverSize: number;
  progressByUrl: Record<string, number>;
  onSelectBook: (publication: Publication) => void;
  onContextMenu?: (e: React.MouseEvent, publication: Publication) => void;
  // CLAUDE-ADDED: Reused for both the Books and Audiobooks tabs (page.tsx), which are the same
  // flat sorted-grid view over two different filtered slices of the library -- only the heading and
  // empty-state copy differ between them.
  title?: string;
  emptyMessage?: string;
  offlineControls?: OfflineAudiobookControls;
  isUnavailableOffline?: (publication: Publication) => boolean;
  // CLAUDE-ADDED: Multiselect, forwarded to PublicationGrid -- see GridSelectionControls and the
  // identical prop on StatefulSeriesView.
  selection?: GridSelectionControls;
}

const renderBookCover = (publication: Publication) => (
  <Image
    src={ publication.cover }
    alt=""
    loading="lazy"
    width={ 240 }
    height={ 360 }
    unoptimized
  />
);

export const StatefulMyLibraryView = ({
  books,
  coverSize,
  progressByUrl,
  onSelectBook,
  onContextMenu,
  title = "My Library",
  emptyMessage = "Your library is empty.",
  offlineControls,
  isUnavailableOffline,
  selection
}: StatefulMyLibraryViewProps) => {
  // CLAUDE-ADDED: Books/Audiobooks default to Alphabetical (A-Z), unlike DEFAULT_SORT_MODE
  // ("Date Added (Newest)") used elsewhere (e.g. custom shelves) -- deliberately not sharing that
  // constant since changing it would also change every custom shelf's default.
  const [sortMode, setSortMode] = useState<SortMode>("titleAsc");

  // CLAUDE-ADDED: Persisted the same localStorage-first-then-reconciled-later pattern this app uses
  // elsewhere for small view prefs (e.g. page.tsx's shelfPrefs) -- except there's no server copy to
  // reconcile against here, this is purely a this-device display preference.
  const [onlyShowDownloaded, setOnlyShowDownloaded] = useState(false);

  // CLAUDE-ADDED: Only meaningful where the offline controls are shown at all (the Audiobooks tab
  // of the installed app) -- passing enabled=false keeps it from touching storage APIs anywhere
  // else, while still being an unconditional hook call.
  const storageStatus = useOfflineStorageStatus(!!offlineControls);

  // CLAUDE-ADDED: The number shown below is the sum of the downloaded audiobooks' own recorded
  // sizes, NOT navigator.storage.estimate()'s usage, which is what this used to print. That
  // estimate covers everything this origin stores -- the page and static caches, localStorage, and
  // now every prefetched cover and manifest -- so labelling it as what is "stored" next to a line
  // about downloads being protected from cleanup read as though it were the downloads themselves.
  // It also can't be acted on: there is no button that frees Cache Storage. This total matches the
  // one in the settings drawer's Offline Downloads section exactly, because both come from the same
  // per-record sizes, so the two can never disagree.
  const { totalBytes: downloadedBytes } = useOfflineAudiobookList(!!offlineControls);

  useEffect(() => {
    if (!offlineControls) return;
    try {
      setOnlyShowDownloaded(localStorage.getItem(ONLY_DOWNLOADED_STORAGE_KEY) === "true");
    } catch (error) {
      console.error("Error reading 'only show downloaded' preference:", error);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!offlineControls]);

  const isDownloaded = (publication: Publication): boolean => {
    if (!offlineControls) return true;
    const manifestUrl = offlineControls.getManifestUrl(publication.url);
    return !!manifestUrl && offlineControls.downloadedUrls.has(manifestUrl);
  };

  const visibleBooks = offlineControls && onlyShowDownloaded
    ? books.filter(isDownloaded)
    : books;

  // CLAUDE-ADDED: Unlike StatefulShelfView, "added" here is Publication.addedAt itself (added to
  // the library) -- there's no shelf-specific timestamp since this is the whole library, not a
  // curated subset.
  const entries = useMemo(
    () => visibleBooks.map((publication) => ({ publication, addedAt: publication.addedAt ?? 0 })),
    [visibleBooks]
  );

  const sortedPublications = useMemo(
    () => sortEntries(entries, sortMode).map((entry) => entry.publication),
    [entries, sortMode]
  );

  const isFilteredEmpty = books.length > 0 && visibleBooks.length === 0;

  return (
    <>
      <header className="header">
        <h1>{ title }</h1>

        { books.length === 0 && (
          <p className="subtitle">{ emptyMessage }</p>
        ) }
        { isFilteredEmpty && (
          <p className="subtitle">No downloaded audiobooks yet.</p>
        ) }
      </header>

      { books.length > 0 && (
        <>
          <div className={ styles.sortPicker }>
            <ThDropdown
              aria-label="Sort library"
              items={ SORT_OPTIONS.map((option) => ({ id: option.id, label: option.label, value: option.label })) }
              selectedKey={ sortMode }
              onSelectionChange={ (key) => setSortMode(key as SortMode) }
              compounds={{
                button: { className: styles.sortPickerButton },
                popover: { className: styles.sortPickerPopover },
                listbox: { className: styles.sortPickerListbox },
                listboxItem: { className: styles.sortPickerListboxItem }
              }}
            />
          </div>

          { offlineControls && (
            <label className={ styles.offlineToggle }>
              <input
                type="checkbox"
                checked={ onlyShowDownloaded }
                onChange={ (e) => {
                  setOnlyShowDownloaded(e.target.checked);
                  try {
                    localStorage.setItem(ONLY_DOWNLOADED_STORAGE_KEY, String(e.target.checked));
                  } catch (error) {
                    console.error("Error saving 'only show downloaded' preference:", error);
                  }
                } }
              />
              Only show downloaded
            </label>
          ) }

          { /* CLAUDE-ADDED: Makes the two previously-invisible facts about offline storage
               visible: whether the browser actually promised to keep these downloads, and whether
               it has already taken any back. Both are only actionable while there is still a
               connection, which is exactly why they are surfaced in the library rather than
               discovered in the player mid-flight. */ }
          { offlineControls && downloadedBytes > 0 && (
            <p className={ styles.offlineStorageNote }>
              { formatBytes(downloadedBytes) } downloaded
              { storageStatus.persisted
                ? " · protected from automatic cleanup"
                : " · not protected — the browser may remove downloads when storage runs low" }
            </p>
          ) }

          { offlineControls && storageStatus.evicted.length > 0 && (
            <p className={ styles.offlineStorageWarning }>
              { storageStatus.evicted.length } download
              { storageStatus.evicted.length === 1 ? " was" : "s were" } removed by the browser.
              Open the book and download again while you have a connection.
            </p>
          ) }

          { !isFilteredEmpty && (
            <PublicationGrid
              publications={ sortedPublications }
              renderCover={ renderBookCover }
              progressByUrl={ progressByUrl }
              columnWidth={ coverSize }
              onSelect={ onSelectBook }
              onContextMenu={ onContextMenu }
              isUnavailableOffline={ isUnavailableOffline }
              selectionMode={ selection?.selectionMode }
              isSelected={ selection?.isSelected }
              onToggleSelect={ selection?.onToggleSelect }
            />
          ) }
        </>
      ) }
    </>
  );
};
