"use client";

import {
  Button,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  SubmenuTrigger
} from "react-aria-components";

import { Publication } from "@/components/Misc/PublicationGrid";
import { CustomShelf } from "@/app/customShelves";

import CheckIcon from "./assets/icons/check.svg";

import styles from "./assets/styles/thorium-web.bookContextMenu.module.css";

export interface BookContextMenuState {
  publication: Publication;
  x: number;
  y: number;
}

export interface StatefulBookContextMenuProps {
  state: BookContextMenuState | null;
  shelves: CustomShelf[];
  onAddToShelf: (shelfId: string, bookUrl: string) => void;
  onRemoveFromShelf: (shelfId: string, bookUrl: string) => void;
  onGoToSeries: (publication: Publication) => void;
  onCreateShelf: (bookUrl: string) => void;
  onExportAnnotations: (publication: Publication) => void;
  // CLAUDE-ADDED: Entry point into multiselect (see PublicationGrid's selectionMode) -- seeds
  // selection with just this book rather than replacing right-click outright, so a normal
  // right-click still opens this same per-book menu.
  onEnterSelectionMode: (publication: Publication) => void;
  // CLAUDE-ADDED: Whether the right-clicked book is currently showing in the Continue Reading shelf
  // -- computed in page.tsx (it has progressByUrl and the dismissed-books map, neither of which this
  // component otherwise receives) rather than re-derived here, so there's exactly one place that
  // logic lives.
  canRemoveFromContinueReading: boolean;
  onRemoveFromContinueReading: (publication: Publication) => void;
  onOpenChange: (open: boolean) => void;
  // CLAUDE-ADDED: Offline download/remove straight from the grid, so managing a download doesn't
  // require opening the book sheet first -- the same reason the Android app puts Download on its
  // own long-press/selection actions rather than only inside book detail. Left undefined outside
  // the installed PWA (page.tsx gates it), which is also how a non-audiobook ends up with no rows
  // here: getManifestUrl returns null for anything the offline store can't hold.
  offlineDownloads?: OfflineDownloadMenuControls;
}

export interface OfflineDownloadMenuControls {
  getManifestUrl: (publication: Publication) => string | null;
  downloadedUrls: Set<string>;
  isQueued: (manifestUrl: string) => boolean;
  onDownload: (publication: Publication) => void;
  onRemove: (publication: Publication) => void;
}

// CLAUDE-ADDED: There's no native "open at cursor position" trigger in react-aria-components --
// the standard recipe is a MenuTrigger whose Button is an invisible, zero-size anchor positioned
// at the click coordinates (fixed positioning), with the actual Popover reading its anchor rect
// from that Button via context rather than from any visible element.
export const StatefulBookContextMenu = ({
  state,
  shelves,
  onAddToShelf,
  onRemoveFromShelf,
  onGoToSeries,
  onCreateShelf,
  onExportAnnotations,
  onEnterSelectionMode,
  canRemoveFromContinueReading,
  onRemoveFromContinueReading,
  onOpenChange,
  offlineDownloads
}: StatefulBookContextMenuProps) => {
  if (!state) return null;

  const offlineManifestUrl = offlineDownloads?.getManifestUrl(state.publication) ?? null;
  const isDownloaded = !!offlineManifestUrl && offlineDownloads!.downloadedUrls.has(offlineManifestUrl);
  const isQueued = !!offlineManifestUrl && offlineDownloads!.isQueued(offlineManifestUrl);

  return (
    <MenuTrigger isOpen onOpenChange={ onOpenChange }>
      <Button
        className={ styles.anchor }
        style={{ left: state.x, top: state.y }}
      />

      <Popover placement="bottom start" className={ styles.popover }>
        <Menu className={ styles.menu }>
          { state.publication.series?.name && (
            <MenuItem
              className={ styles.menuItem }
              onAction={ () => onGoToSeries(state.publication) }
            >
              Go to Series
            </MenuItem>
          ) }

          { /* CLAUDE-ADDED: Offline download controls -- see the offlineDownloads prop. Placed
               above Export/Select because it's the one action here that's time-sensitive (it only
               works while there's a connection) rather than always available. */ }
          { offlineManifestUrl && (
            isDownloaded ? (
              <MenuItem
                className={ styles.menuItem }
                onAction={ () => offlineDownloads!.onRemove(state.publication) }
              >
                Remove Download
              </MenuItem>
            ) : (
              <MenuItem
                className={ styles.menuItem }
                onAction={ () => offlineDownloads!.onDownload(state.publication) }
                isDisabled={ isQueued }
                textValue="Download for Offline"
              >
                { isQueued ? "Downloading…" : "Download for Offline" }
              </MenuItem>
            )
          ) }

          <MenuItem
            className={ styles.menuItem }
            onAction={ () => onExportAnnotations(state.publication) }
          >
            Export Annotations
          </MenuItem>

          <MenuItem
            className={ styles.menuItem }
            onAction={ () => onEnterSelectionMode(state.publication) }
          >
            Select
          </MenuItem>

          <SubmenuTrigger>
            <MenuItem className={ styles.menuItem }>+/- Shelf</MenuItem>

            <Popover placement="end top" className={ styles.popover }>
              <Menu className={ styles.menu }>
                { shelves.map((shelf) => {
                  const isOnShelf = shelf.books.some((book) => book.url === state.publication.url);

                  return (
                    <MenuItem
                      key={ shelf.id }
                      id={ shelf.id }
                      className={ styles.menuItem }
                      onAction={ () => {
                        if (isOnShelf) {
                          onRemoveFromShelf(shelf.id, state.publication.url);
                        } else {
                          onAddToShelf(shelf.id, state.publication.url);
                        }
                      } }
                    >
                      <span className={ styles.menuItemEmoji } aria-hidden="true">{ shelf.icon }</span>
                      <span className={ styles.menuItemLabel }>{ shelf.name }</span>
                      { isOnShelf && (
                        <CheckIcon aria-hidden="true" focusable="false" className={ styles.menuItemCheck } />
                      ) }
                    </MenuItem>
                  );
                }) }

                <MenuItem
                  id="__create_shelf__"
                  className={ styles.menuItem }
                  onAction={ () => onCreateShelf(state.publication.url) }
                >
                  <span className={ styles.menuItemLabel }>+ Create new shelf</span>
                </MenuItem>
              </Menu>
            </Popover>
          </SubmenuTrigger>

          { canRemoveFromContinueReading && (
            <MenuItem
              className={ styles.menuItem }
              onAction={ () => onRemoveFromContinueReading(state.publication) }
            >
              Remove from Continue Reading
            </MenuItem>
          ) }
        </Menu>
      </Popover>
    </MenuTrigger>
  );
};
