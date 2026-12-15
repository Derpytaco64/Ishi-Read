"use client";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import type { CSSProperties } from "react";

import classNames from "classnames";

import { ThGrid } from "@/core/Components";
import { ThDropdown } from "@/core/Components/Settings/ThDropdown/ThDropdown";
import { GridSelectionControls, Publication, PublicationGrid } from "@/components/Misc/PublicationGrid";

import BackIcon from "./assets/icons/back.svg";

import styles from "./assets/styles/thorium-web.seriesView.module.css";

export interface StatefulSeriesViewProps {
  books: Publication[];
  coverSize: number;
  progressByUrl: Record<string, number>;
  onSelectBook: (publication: Publication) => void;
  onContextMenu?: (e: React.MouseEvent, publication: Publication) => void;
  // CLAUDE-ADDED: Lets a caller (the book context menu's "Go to Series") jump straight to a
  // series' detail page -- read once as this component's initial state rather than a fully
  // controlled prop, since page.tsx only ever mounts this component fresh when navigating into
  // the Series tab (it's conditionally rendered on activeView), so a plain initial value is enough
  // to land on the right series without needing an effect to react to later prop changes. Must be
  // built with seriesKey() below, not a bare series name -- see that function's comment.
  initialSelectedSeriesKey?: string | null;
  // CLAUDE-ADDED: Offline grey-out, forwarded to PublicationGrid -- see page.tsx's
  // isAudiobookUnavailableOffline, which every library grid shares.
  isUnavailableOffline?: (publication: Publication) => boolean;
  // CLAUDE-ADDED: Multiselect, forwarded to PublicationGrid -- see GridSelectionControls. Without
  // it, entering selection mode from a book in this view showed the bulk-action bar but left this
  // grid unable to select anything, which is what made "download a whole series" impossible.
  selection?: GridSelectionControls;
}

// CLAUDE-ADDED: The same series name can legitimately exist twice -- once as an ebook series, once
// as an audiobook series (e.g. bought the audiobook of a series you already have in EPUB) -- so
// grouping/selection is keyed on name+format, not name alone, or the two would merge into one card
// mixing formats. Exported so page.tsx's "Go to Series" can build the same key from a Publication.
export function seriesKey(name: string, isAudiobook: boolean): string {
  return `${ name }::${ isAudiobook ? "audiobook" : "ebook" }`;
}

interface SeriesSlot {
  key: string;
  name: string;
  isAudiobook: boolean;
  books: Publication[];
  center: Publication;
  left: Publication | null;
  right: Publication | null;
}

type SeriesSortDirection = "firstToLast" | "lastToFirst";

const DEFAULT_SERIES_SORT_DIRECTION: SeriesSortDirection = "firstToLast";

const SERIES_SORT_OPTIONS: { id: SeriesSortDirection; label: string }[] = [
  { id: "firstToLast", label: "Series Order (First → Last)" },
  { id: "lastToFirst", label: "Series Order (Last → First)" }
];

// CLAUDE-ADDED: Mirrors the Library tab split (Books/Audiobooks/Manga) plus an "all" option, since
// unlike the Library grid a mixed-format series overview is still meaningful. Filters which books
// feed the seriesSlots grouping below, not the slots themselves, so it composes for free with the
// existing seriesKey grouping.
type SeriesFormatFilter = "all" | "book" | "audiobook" | "manga";

const DEFAULT_SERIES_FORMAT_FILTER: SeriesFormatFilter = "all";

const SERIES_FORMAT_FILTER_OPTIONS: { id: SeriesFormatFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "book", label: "Books" },
  { id: "audiobook", label: "Audiobooks" },
  { id: "manga", label: "Manga" }
];

function getBookFormat(book: Publication): Exclude<SeriesFormatFilter, "all"> {
  if (book.isAudiobook) return "audiobook";
  if (book.rendition === "Comic") return "manga";
  return "book";
}

// CLAUDE-ADDED: The fan's dimensions were originally hand-tuned at a 110px center-cover width --
// these ratios let the whole stack (cover width, stage height, left/right offset, grid column)
// scale together with the cover-size slider (coverSize) instead of staying fixed regardless of it,
// the same technique PublicationGrid's own progress ring uses (PROGRESS_RING_*_RATIO).
const FAN_REFERENCE_COVER_WIDTH = 110;
const FAN_HEIGHT_RATIO = 210 / FAN_REFERENCE_COVER_WIDTH;
const FAN_OFFSET_RATIO = 40 / FAN_REFERENCE_COVER_WIDTH;
const FAN_GRID_COLUMN_RATIO = 200 / FAN_REFERENCE_COVER_WIDTH;

// CLAUDE-ADDED: Picks up to 2 of a series' other books to flank the center cover -- order doesn't
// matter for how they're used (left vs right is just whichever comes out of the shuffle first).
function pickFlankingCovers<T>(items: T[]): [T | null, T | null] {
  if (items.length === 0) return [null, null];
  if (items.length === 1) return [items[0], null];

  const shuffled = [...items].sort(() => Math.random() - 0.5);
  return [shuffled[0], shuffled[1]];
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

export const StatefulSeriesView = ({
  books,
  coverSize,
  progressByUrl,
  onSelectBook,
  onContextMenu,
  initialSelectedSeriesKey,
  isUnavailableOffline,
  selection
}: StatefulSeriesViewProps) => {
  const [selectedSeries, setSelectedSeries] = useState<string | null>(initialSelectedSeriesKey ?? null);
  const [sortDirection, setSortDirection] = useState<SeriesSortDirection>(DEFAULT_SERIES_SORT_DIRECTION);
  const [formatFilter, setFormatFilter] = useState<SeriesFormatFilter>(DEFAULT_SERIES_FORMAT_FILTER);

  const filteredBooks = useMemo(
    () => formatFilter === "all" ? books : books.filter((book) => getBookFormat(book) === formatFilter),
    [books, formatFilter]
  );

  // CLAUDE-ADDED: One slot per (series name, format) pair, sorted alphabetically by series name --
  // grouped by seriesKey() rather than name alone so an audiobook series never merges with an
  // ebook series of the same name. Each slot's "center" cover is that series' own first book by
  // series.position (same ordering as the drill-down list below), falling back to title when
  // position is missing or tied.
  // Recomputed only when the (format-filtered) book list changes, so the two random flanking
  // covers don't reshuffle on every unrelated re-render (e.g. reading progress ticking in
  // elsewhere) but do reshuffle when the filter itself changes the candidate pool.
  const seriesSlots = useMemo<SeriesSlot[]>(() => {
    const groups = new Map<string, Publication[]>();
    for (const book of filteredBooks) {
      if (!book.series?.name) continue;
      const key = seriesKey(book.series.name, !!book.isAudiobook);
      const group = groups.get(key);
      if (group) {
        group.push(book);
      } else {
        groups.set(key, [book]);
      }
    }

    return Array.from(groups.entries())
      .map(([key, seriesBooks]) => {
        const sortedByPosition = [...seriesBooks].sort((a, b) => {
          const posDiff = (a.series?.position ?? Number.MAX_SAFE_INTEGER) - (b.series?.position ?? Number.MAX_SAFE_INTEGER);
          return posDiff !== 0 ? posDiff : a.title.localeCompare(b.title);
        });
        const [center, ...rest] = sortedByPosition;
        const [left, right] = pickFlankingCovers(rest);
        return { key, name: center.series!.name, isAudiobook: !!center.isAudiobook, books: seriesBooks, center, left, right };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [filteredBooks]);

  // CLAUDE-ADDED: Falls back out of a selection whose series disappeared (e.g. its last book was
  // removed) rather than leaving the drill-down section showing stale/empty content.
  useEffect(() => {
    if (selectedSeries && !seriesSlots.some((slot) => slot.key === selectedSeries)) {
      setSelectedSeries(null);
    }
  }, [selectedSeries, seriesSlots]);

  const selectedSlot = useMemo(
    () => seriesSlots.find((s) => s.key === selectedSeries) ?? null,
    [seriesSlots, selectedSeries]
  );

  const selectedBooks = useMemo(() => {
    if (!selectedSlot) return [];

    const sorted = [...selectedSlot.books].sort((a, b) => (a.series?.position ?? 0) - (b.series?.position ?? 0));
    return sortDirection === "lastToFirst" ? sorted.reverse() : sorted;
  }, [selectedSlot, sortDirection]);

  if (seriesSlots.length === 0) {
    return (
      <>
        <header className="header">
          <h1>Series</h1>
          <p className="subtitle">
            { formatFilter === "all"
              ? "None of your books have series information yet."
              : `None of your ${ SERIES_FORMAT_FILTER_OPTIONS.find((o) => o.id === formatFilter)!.label.toLowerCase() } have series information yet.` }
          </p>
        </header>

        <div className={ styles.sortPicker }>
          <ThDropdown
            aria-label="Filter series by format"
            items={ SERIES_FORMAT_FILTER_OPTIONS.map((option) => ({ id: option.id, label: option.label, value: option.label })) }
            selectedKey={ formatFilter }
            onSelectionChange={ (key) => setFormatFilter(key as SeriesFormatFilter) }
            compounds={{
              button: { className: styles.sortPickerButton },
              popover: { className: styles.sortPickerPopover },
              listbox: { className: styles.sortPickerListbox },
              listboxItem: { className: styles.sortPickerListboxItem }
            }}
          />
        </div>
      </>
    );
  }

  // CLAUDE-ADDED: coverSize is the same "cover size" slider value PublicationGrid uses as its own
  // columnWidth elsewhere -- treating it as the fan's center-cover width keeps this grid in step
  // with that setting. Exposed as CSS custom properties (set once here, read by every slot's CSS)
  // rather than computed per-slot, since they're identical for every slot in the grid.
  const fanCoverWidth = coverSize;
  const fanHeight = fanCoverWidth * FAN_HEIGHT_RATIO;
  const fanOffset = fanCoverWidth * FAN_OFFSET_RATIO;
  const gridColumnWidth = fanCoverWidth * FAN_GRID_COLUMN_RATIO;

  // CLAUDE-ADDED: Clicking a slot now navigates to a dedicated per-series page (title + sort
  // options + back button) rather than expanding inline below the grid, so the two views are
  // mutually exclusive instead of stacking.
  if (selectedSeries) {
    return (
      <>
        <header className={ classNames("header", styles.seriesDetailHeader) }>
          <button
            type="button"
            className={ styles.backButton }
            onClick={ () => setSelectedSeries(null) }
          >
            <BackIcon aria-hidden="true" focusable="false" className={ styles.backIcon } />
            Back
          </button>
          <h1>{ selectedSlot?.name }{ selectedSlot?.isAudiobook && " (Audiobook)" }</h1>
        </header>

        <div className={ styles.sortPicker }>
          <ThDropdown
            aria-label="Sort series order"
            items={ SERIES_SORT_OPTIONS.map((option) => ({ id: option.id, label: option.label, value: option.label })) }
            selectedKey={ sortDirection }
            onSelectionChange={ (key) => setSortDirection(key as SeriesSortDirection) }
            compounds={{
              button: { className: styles.sortPickerButton },
              popover: { className: styles.sortPickerPopover },
              listbox: { className: styles.sortPickerListbox },
              listboxItem: { className: styles.sortPickerListboxItem }
            }}
          />
        </div>

        <PublicationGrid
          publications={ selectedBooks }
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
      </>
    );
  }

  return (
    <>
      <header className="header">
        <h1>Series</h1>
      </header>

      <div className={ styles.sortPicker }>
        <ThDropdown
          aria-label="Filter series by format"
          items={ SERIES_FORMAT_FILTER_OPTIONS.map((option) => ({ id: option.id, label: option.label, value: option.label })) }
          selectedKey={ formatFilter }
          onSelectionChange={ (key) => setFormatFilter(key as SeriesFormatFilter) }
          compounds={{
            button: { className: styles.sortPickerButton },
            popover: { className: styles.sortPickerPopover },
            listbox: { className: styles.sortPickerListbox },
            listboxItem: { className: styles.sortPickerListboxItem }
          }}
        />
      </div>

      <ThGrid
        className={ styles.wrapper }
        items={ seriesSlots }
        columnWidth={ gridColumnWidth }
        gap="2rem"
        style={ {
          "--fan-cover-width": `${ fanCoverWidth }px`,
          "--fan-height": `${ fanHeight }px`,
          "--fan-offset": `${ fanOffset }px`
        } as CSSProperties }
        renderItem={ (slot) => (
          <button
            type="button"
            className={ styles.slot }
            onClick={ () => setSelectedSeries(slot.key) }
          >
            <span className={ styles.fan }>
              { slot.left && (
                <img
                  src={ slot.left.cover }
                  alt=""
                  className={ classNames(styles.fanCoverSide, styles.fanCoverLeft, slot.isAudiobook && styles.fanCoverAudiobook) }
                />
              ) }
              { slot.right && (
                <img
                  src={ slot.right.cover }
                  alt=""
                  className={ classNames(styles.fanCoverSide, styles.fanCoverRight, slot.isAudiobook && styles.fanCoverAudiobook) }
                />
              ) }
              { /* CLAUDE-ADDED: Same sliding-title-over-the-cover behavior as PublicationGrid's own
                   cards (.card/.cover/.info there) -- the series name is hidden below the frame
                   (translateY(100%)) until this cover is hovered/focused, then it slides up over it. */ }
              <span className={ classNames(styles.fanCoverCenterWrap, slot.isAudiobook && styles.fanCoverAudiobook) }>
                <img src={ slot.center.cover } alt="" className={ styles.fanCoverCenterImage } />
                <span className={ styles.fanTitle }>{ slot.name }{ slot.isAudiobook && " (Audiobook)" }</span>
              </span>
            </span>
          </button>
        ) }
      />
    </>
  );
};
