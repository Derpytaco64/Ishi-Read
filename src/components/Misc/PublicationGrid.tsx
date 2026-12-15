"use client";

import React, { cloneElement, isValidElement, useEffect, useRef, useState } from "react";

import publicationGridStyles from "./assets/styles/thorium-web.publicationGrid.module.css";

import { ThGrid } from "@/core/Components";
// CLAUDE-ADDED: Swapped react-aria-components' Link (an unwired plain <a>, causing a full page reload per click) for next/link so opening a book is a client-side navigation.
import Link from "next/link";
import type { Route } from "next";
// CLAUDE-ADDED: Reads each book's last-saved reading position so the grid can render a progress ring on its cover.
import { getBookProgressPercent } from "@/helpers/getBookProgress";

import classNames from "classnames";

import ChevronLeft from "./assets/icons/chevron_left.svg";
import ChevronRight from "./assets/icons/chevron_right.svg";

// CLAUDE-ADDED: Geometry for the corner progress ring at the reference cover width (160, the
// original hardcoded columnWidth default before cover size became a slider) -- circumference
// drives the stroke-dasharray/offset fill technique. Sized up slightly from the original 40/15 to
// fit one-decimal values like "100.0%". Every ProgressRing instance now scales all of this against
// its own coverWidth prop (see RADIUS_RATIO/STROKE_RATIO/TEXT_RATIO below) instead of using these
// as fixed pixel constants, so the ring stays proportional to the cover as that slider moves.
const PROGRESS_RING_REFERENCE_WIDTH = 160;
const PROGRESS_RING_SIZE = 46;
const PROGRESS_RING_RADIUS = 17;
// CLAUDE-ADDED: Widened from 3 to 5 per user feedback that the fill was hard to see.
const PROGRESS_RING_STROKE = 5;
const PROGRESS_RING_TEXT_SIZE = 9;

const PROGRESS_RING_SIZE_RATIO = PROGRESS_RING_SIZE / PROGRESS_RING_REFERENCE_WIDTH;
const PROGRESS_RING_RADIUS_RATIO = PROGRESS_RING_RADIUS / PROGRESS_RING_SIZE;
const PROGRESS_RING_STROKE_RATIO = PROGRESS_RING_STROKE / PROGRESS_RING_SIZE;
const PROGRESS_RING_TEXT_RATIO = PROGRESS_RING_TEXT_SIZE / PROGRESS_RING_SIZE;

// CLAUDE-ADDED: Circular reading-progress indicator. The two ring circles sit in a <g> rotated -90deg so the fill starts at 12 o'clock and sweeps clockwise; the percentage text lives outside that group so it stays upright.
// coverWidth is the same columnWidth PublicationGrid renders the card at (see the call site below)
// -- the ring's own size/stroke/font-size all scale proportionally from it, via the *_RATIO
// constants above, rather than being fixed regardless of how big the cover itself is.
const ProgressRing = ({ percent, coverWidth }: { percent: number; coverWidth: number }) => {
  const clamped = Math.min(100, Math.max(0, percent));
  const size = coverWidth * PROGRESS_RING_SIZE_RATIO;
  const radius = size * PROGRESS_RING_RADIUS_RATIO;
  const stroke = size * PROGRESS_RING_STROKE_RATIO;
  const circumference = 2 * Math.PI * radius;
  const center = size / 2;
  const dashOffset = circumference * (1 - clamped / 100);

  return (
    <svg
      className={ publicationGridStyles.progressRing }
      width={ size }
      height={ size }
      viewBox={ `0 0 ${ size } ${ size }` }
      aria-hidden="true"
    >
      <circle
        className={ publicationGridStyles.progressRingBackdrop }
        cx={ center }
        cy={ center }
        r={ radius + stroke / 2 }
      />
      <g transform={ `rotate(-90 ${ center } ${ center })` }>
        <circle
          className={ publicationGridStyles.progressRingTrack }
          cx={ center }
          cy={ center }
          r={ radius }
          strokeWidth={ stroke }
        />
        <circle
          className={ publicationGridStyles.progressRingFill }
          cx={ center }
          cy={ center }
          r={ radius }
          strokeWidth={ stroke }
          strokeDasharray={ circumference }
          strokeDashoffset={ dashOffset }
          strokeLinecap="round"
        />
      </g>
      <text
        className={ publicationGridStyles.progressRingText }
        style={{ fontSize: size * PROGRESS_RING_TEXT_RATIO }}
        x="50%"
        y="50%"
        textAnchor="middle"
        dominantBaseline="central"
      >
        { /* CLAUDE-ADDED: toFixed(1) so whole numbers still display a decimal place, e.g. "50.0%" rather than "50%". */ }
        { clamped.toFixed(1) }%
      </text>
    </svg>
  );
};

export const DefaultImage = ({
  src,
  alt = ""
}: {
  src: string;
  alt?: string;
}) => (
  <img
    src={ src }
    alt={ alt }
    className={ publicationGridStyles.image }
    loading="lazy"
  />
);

export interface Publication {
  title: string;
  author: string;
  cover: string;
  url: string;
  rendition?: string;
  isAudiobook?: boolean;
  addedAt?: number;
  lastReadAt?: number | null;
  series?: { name: string; position?: number } | null;
  // CLAUDE-ADDED: Extra manifest.metadata fields surfaced for the book-detail sheet's calibre-style
  // metadata panel (see StatefulBookSheet) -- optional since only the dynamic /api/books-sourced
  // shelves populate them, not the (currently unused) hardcoded book lists.
  subtitle?: string | null;
  narrators?: string[];
  description?: string | null;
  publisher?: string | null;
  published?: string | null;
  modified?: string | null;
  language?: string | null;
  tags?: string[];
  isbn?: string | null;
  asin?: string | null;
  calibreId?: string | null;
  uuid?: string | null;
  fileSize?: string | null;
  // CLAUDE-ADDED: RWPM metadata.duration (seconds) -- only ever populated for audiobooks, since
  // that's the one field the bundled Readium server's M4B support actually surfaces.
  duration?: number | null;
}

// CLAUDE-ADDED: The three selection props below, bundled so the library's wrapper views
// (StatefulMyLibraryView/StatefulSeriesView/StatefulShelfView) can forward multiselect as one prop
// instead of three -- same shape they already use for isUnavailableOffline. Multiselect used to
// reach only the home page's own shelves, which meant entering it from, say, the Audiobooks tab
// showed the bulk-action bar over a grid that couldn't actually select anything.
export interface GridSelectionControls {
  selectionMode: boolean;
  isSelected: (publication: Publication) => boolean;
  onToggleSelect: (publication: Publication) => void;
}

export interface PublicationGridProps {
  publications: Publication[];
  columnWidth?: number;
  gap?: string;
  renderCover?: (publication: Publication) => React.ReactElement<React.ImgHTMLAttributes<HTMLImageElement>>;
  // CLAUDE-ADDED: Lets a caller that already fetched progress (e.g. a page rendering several
  // shelves from the same book list) hand it down instead of every grid instance re-fetching the
  // same books' positions independently. Falls back to fetching internally when omitted, so
  // standalone usage still works unchanged.
  progressByUrl?: Record<string, number>;
  // CLAUDE-ADDED: When provided, a plain click/tap on a card opens the book-detail sheet instead
  // of navigating straight to the reader -- modifier-clicks (ctrl/cmd/shift/alt) and middle-clicks
  // still fall through to the normal link navigation so "open in new tab" keeps working.
  onSelect?: (publication: Publication) => void;
  // CLAUDE-ADDED: Right-clicking a card opens the caller's context menu (e.g. "Add to shelf")
  // instead of the browser's native one -- only suppressed when a handler is actually provided, so
  // callers that don't pass this prop keep the native menu.
  onContextMenu?: (e: React.MouseEvent, publication: Publication) => void;
  // CLAUDE-ADDED: Renders as a single row that scrolls horizontally (with prev/next arrow buttons)
  // instead of a multi-row wrapping grid -- for shelves like "Last Series Read"/"Recently Added"
  // where the point is a short, scannable strip rather than a full library browse.
  carousel?: boolean;
  // CLAUDE-ADDED: Carousel-only. When set, the strip auto-scrolls once (on mount, or whenever this
  // itself changes to a different url) to center the matching publication instead of always opening
  // scrolled to the start -- used by the "Last Series Read" shelf so it opens already positioned on
  // the volume you were actually last reading rather than volume 1.
  focusUrl?: string;
  // CLAUDE-ADDED: Multiselect for bulk Export (see the library's "Select" context-menu action,
  // StatefulBookContextMenu). While true, a plain click toggles selection via onToggleSelect
  // instead of the normal onSelect/navigation behavior above -- modifier-clicks and right-click
  // still work as before so "open in new tab"/context menu aren't blocked by selection mode.
  selectionMode?: boolean;
  isSelected?: (publication: Publication) => boolean;
  onToggleSelect?: (publication: Publication) => void;
  // CLAUDE-ADDED: Offline-download grey-out (see StatefulMyLibraryView's offlineControls) -- kept
  // as a caller-supplied predicate rather than this component knowing anything about IndexedDB/
  // offline state itself, same reasoning as onSelect/onContextMenu above. A true card is rendered
  // inert (no href, no click/keyboard activation) instead of just dimmed, since it genuinely can't
  // be opened right now.
  isUnavailableOffline?: (publication: Publication) => boolean;
}

export const PublicationGrid = ({
  publications,
  // CLAUDE-ADDED: Lowered from 400 — cards are now cover-only (see .card in the module css), so a 400px-wide column left most of each tile blank.
  columnWidth = 160,
  gap = "1.5rem",
  renderCover = (publication) => (
    <DefaultImage
      src={ publication.cover }
      alt=""
    />
  ),
  progressByUrl: providedProgressByUrl,
  onSelect,
  onContextMenu,
  carousel = false,
  focusUrl,
  selectionMode = false,
  isSelected,
  onToggleSelect,
  isUnavailableOffline,
}: PublicationGridProps) => {
  // CLAUDE-ADDED: Progress now comes from the server (see getBookProgress.ts). Only fetched here
  // when the caller hasn't already provided it via the progressByUrl prop.
  const [fetchedProgressByUrl, setFetchedProgressByUrl] = useState<Record<string, number>>({});
  const progressByUrl = providedProgressByUrl ?? fetchedProgressByUrl;

  // CLAUDE-ADDED: Carousel-only scroll state -- tracks whether there's more content to either side
  // so the arrow buttons can disable themselves at the ends instead of scrolling into nothing.
  // hasOverflow additionally hides both arrows entirely when every card already fits without any
  // scrolling at all, rather than showing a pair of permanently-disabled buttons.
  const trackRef = useRef<HTMLUListElement>(null);
  const [canScrollPrev, setCanScrollPrev] = useState(false);
  const [canScrollNext, setCanScrollNext] = useState(false);
  const [hasOverflow, setHasOverflow] = useState(false);

  // CLAUDE-ADDED: ThGrid's own `repeat(auto-fill, minmax(columnWidth, 1fr))` stretches each card
  // to fill any leftover row width, so a normal grid's cards usually render *wider* than the bare
  // columnWidth. A carousel card fixed at exactly columnWidth therefore looked visibly smaller --
  // this mirrors that same stretch math against the track's actual measured width so carousel
  // cards match a real grid's rendered size instead of a magic/guessed constant.
  const [carouselCardWidth, setCarouselCardWidth] = useState(columnWidth);

  const updateScrollState = () => {
    const el = trackRef.current;
    if (!el) return;
    setCanScrollPrev(el.scrollLeft > 1);
    setCanScrollNext(el.scrollLeft < el.scrollWidth - el.clientWidth - 1);
    setHasOverflow(el.scrollWidth > el.clientWidth + 1);
  };

  const updateCarouselCardWidth = () => {
    const el = trackRef.current;
    if (!el) return;

    const gapPx = parseFloat(getComputedStyle(el).columnGap) || 0;
    const availableWidth = el.clientWidth;
    if (availableWidth <= 0) return;

    const columns = Math.max(1, Math.floor((availableWidth + gapPx) / (columnWidth + gapPx)));
    setCarouselCardWidth((availableWidth - (columns - 1) * gapPx) / columns);
  };

  useEffect(() => {
    if (!carousel) return;
    updateScrollState();
    updateCarouselCardWidth();

    const el = trackRef.current;
    if (!el) return;

    const observer = new ResizeObserver(() => {
      updateScrollState();
      updateCarouselCardWidth();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [carousel, publications, columnWidth]);

  const scrollByPage = (direction: 1 | -1) => {
    const el = trackRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * el.clientWidth * 0.9, behavior: "smooth" });
  };

  // CLAUDE-ADDED: Guards against re-centering on every unrelated re-render (e.g. a window resize
  // recomputing carouselCardWidth) once the user has already scrolled the strip themselves -- only a
  // genuine change of *which* url to focus (a different "last read" volume) schedules another
  // auto-scroll. The scroll itself is deferred a frame so it reads the track's real, settled layout
  // (ResizeObserver's own initial measurement above lands asynchronously too) rather than the
  // default columnWidth guess still in place on the very first paint.
  const autoScrolledFocusUrlRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!carousel || !focusUrl || autoScrolledFocusUrlRef.current === focusUrl) return;

    const el = trackRef.current;
    if (!el) return;
    const index = publications.findIndex((publication) => publication.url === focusUrl);
    if (index === -1) return;

    autoScrolledFocusUrlRef.current = focusUrl;

    const frame = requestAnimationFrame(() => {
      const item = el.children[index] as HTMLElement | undefined;
      if (!item) return;
      const target = item.offsetLeft - (el.clientWidth - item.clientWidth) / 2;
      el.scrollLeft = Math.max(0, Math.min(target, el.scrollWidth - el.clientWidth));
    });
    return () => cancelAnimationFrame(frame);
  }, [carousel, focusUrl, publications]);

  useEffect(() => {
    if (providedProgressByUrl) return;

    let cancelled = false;

    Promise.all(
      publications.map(async (publication) => {
        const percent = await getBookProgressPercent(publication.url);
        return [publication.url, percent] as const;
      })
    ).then((results) => {
      if (cancelled) return;

      const progress: Record<string, number> = {};
      for (const [url, percent] of results) {
        // CLAUDE-ADDED: Only keep it if there's actual progress — a book that's never been opened (or was opened but never advanced past the very start) shouldn't get a ring at all.
        if (percent !== null && percent > 0) progress[url] = percent;
      }
      setFetchedProgressByUrl(progress);
    });

    return () => {
      cancelled = true;
    };
  }, [publications, providedProgressByUrl]);

  const renderCoverWithClass = (publication: Publication) => {
    const cover = renderCover(publication);
    
    if (!isValidElement<React.ImgHTMLAttributes<HTMLImageElement>>(cover)) {
      return (
        <DefaultImage
          src={ publication.cover }
          alt=""
        />
      );
    }

    return cloneElement(cover, {
      className: classNames(
        publicationGridStyles.image,
        cover.props.className
      )
    });
  };

  // CLAUDE-ADDED: Shared between the wrapping-grid path (ThGrid's renderItem) and the carousel
  // path below -- the card itself is identical either way, only the surrounding layout differs.
  // cardWidth defaults to columnWidth (the grid path's own sizing) but the carousel path passes its
  // measured carouselCardWidth instead, so the progress ring scales against the size the cover
  // actually renders at rather than the un-stretched columnWidth.
  const renderCard = (publication: Publication, index: number, cardWidth: number = columnWidth) => {
    const unavailable = isUnavailableOffline?.(publication) ?? false;

    const cardClassName = classNames(
      publicationGridStyles.card,
      publication.isAudiobook && publicationGridStyles.cardAudiobook,
      unavailable && publicationGridStyles.cardUnavailable
    );

    const cardBody = (
      <>
        <figure className={ publicationGridStyles.cover }>
          { renderCoverWithClass(publication) }
        </figure>
        { /* CLAUDE-ADDED: Sits in the bottom-right corner, same corner .info slides up to cover on hover -- .progressRing has a higher z-index so the ring stays visible on top of it instead of being hidden. Only shown once the book has actual saved progress; suppressed for an unavailable card since its progress isn't reachable right now anyway. */ }
        { !unavailable && progressByUrl[publication.url] !== undefined && (
          <ProgressRing percent={ progressByUrl[publication.url] } coverWidth={ cardWidth } />
        ) }
        { /* CLAUDE-ADDED: Multiselect's per-cover indicator, same top-end badge convention as the
             Android app's own BookCoverCard. */ }
        { selectionMode && isSelected?.(publication) && (
          <span
            aria-hidden="true"
            style={{
              position: "absolute",
              top: 6,
              right: 6,
              width: 22,
              height: 22,
              borderRadius: "50%",
              background: "var(--color-primary, #3366ff)",
              color: "#fff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 14,
              lineHeight: 1,
              zIndex: 2
            }}
          >
            ✓
          </span>
        ) }
        <div className={ publicationGridStyles.info }>
          <h2 className={ publicationGridStyles.title }>
            { publication.title }
          </h2>
          <p className={ publicationGridStyles.author }>
            { publication.author }
          </p>
          { publication.rendition && (
            <p className={ publicationGridStyles.rendition }>
              { publication.rendition }
            </p>
          ) }
          { /* CLAUDE-ADDED: The only indication (besides the dimming itself) of *why* this card is
               inert -- grey-out alone could otherwise read as a loading/broken state. */ }
          { unavailable && (
            <p className={ publicationGridStyles.rendition }>Not downloaded</p>
          ) }
        </div>
      </>
    );

    if (unavailable) {
      return (
        <div
          key={ index }
          className={ cardClassName }
          aria-disabled="true"
          aria-label={ `${ publication.title } -- not downloaded, unavailable offline` }
        >
          { cardBody }
        </div>
      );
    }

    return (
      <Link
        // CLAUDE-ADDED: Cast to Route since publication.url is a dynamically-built manifest path that next.config.mjs's typedRoutes can't statically verify.
        href={ publication.url as Route }
        key={ index }
        className={ cardClassName }
        onClick={ (e) => {
          if (selectionMode) {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            onToggleSelect?.(publication);
            return;
          }
          if (!onSelect || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          onSelect(publication);
        } }
        onContextMenu={ onContextMenu ? (e) => {
          e.preventDefault();
          onContextMenu(e, publication);
        } : undefined }
      >
        { cardBody }
      </Link>
    );
  };

  if (carousel) {
    return (
      <div className={ classNames(publicationGridStyles.wrapper, publicationGridStyles.carouselWrapper) }>
        { hasOverflow && (
          <button
            type="button"
            className={ classNames(publicationGridStyles.carouselArrow, publicationGridStyles.carouselArrowLeft) }
            onClick={ () => scrollByPage(-1) }
            disabled={ !canScrollPrev }
            aria-label="Scroll left"
          >
            <ChevronLeft aria-hidden="true" focusable="false" />
          </button>
        ) }

        <ul
          ref={ trackRef }
          className={ publicationGridStyles.carouselTrack }
          onScroll={ updateScrollState }
        >
          { publications.map((publication, index) => (
            <li
              key={ index }
              className={ publicationGridStyles.carouselItem }
              style={{ width: carouselCardWidth }}
            >
              { renderCard(publication, index, carouselCardWidth) }
            </li>
          )) }
        </ul>

        { hasOverflow && (
          <button
            type="button"
            className={ classNames(publicationGridStyles.carouselArrow, publicationGridStyles.carouselArrowRight) }
            onClick={ () => scrollByPage(1) }
            disabled={ !canScrollNext }
            aria-label="Scroll right"
          >
            <ChevronRight aria-hidden="true" focusable="false" />
          </button>
        ) }
      </div>
    );
  }

  return (
    <ThGrid
      className={ publicationGridStyles.wrapper }
      items={ publications }
      columnWidth={ columnWidth }
      gap={ gap }
      renderItem={ renderCard }
    />
  );
};