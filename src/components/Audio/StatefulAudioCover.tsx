import { Ref } from "react";

import styles from "./assets/styles/thorium-web.audioCover.module.css";

import MusicNoteIcon from "./assets/icons/music_note.svg";
import SyncIcon from "./assets/icons/sync.svg";

import { useI18n } from "@/i18n/useI18n";

import { useAppSelector } from "@/lib/hooks";

import { proxyUrl } from "@/helpers/proxyUrl";

interface StatefulAudioCoverProps {
  ref?: Ref<HTMLElement>;
  coverUrl?: string;
  title?: string;
}

// CLAUDE-ADDED: The cover <img> below deliberately carries no crossOrigin attribute. Nothing reads
// pixels out of this element -- the theme generator loads its own Image for that (themeGeneration.ts
// sets crossOrigin on its own copy) -- so all the attribute did was force a CORS-mode request for a
// plain display image. That has a specific cost offline: a cover fetched cross-origin without CORS
// headers is stored as an opaque response, and an opaque response cannot satisfy a CORS-mode
// request, so the service worker would hand back a perfectly good cached cover and the browser would
// reject it. Without the attribute the same cached response renders. Images aren't CORS-gated
// unless you inspect them.
export function StatefulAudioCover({ ref, coverUrl, title }: StatefulAudioCoverProps) {
  const { t } = useI18n();
  const isTrackReady = useAppSelector(state => state.player.isTrackReady);
  const isStalled = useAppSelector(state => state.player.isStalled);

  const showSyncOverlay = !isTrackReady || isStalled;

  return (
    <figure ref={ ref } className={ styles.audioCoverSection }>
      { coverUrl ? (
        <img
          src={ proxyUrl(coverUrl) }
          alt={ title || t("audio.player.coverAlt") }
          className={ styles.audioCoverImage }
        />
      ) : (
        <div className={ styles.audioCoverPlaceholder }>
          { showSyncOverlay ? (
            <SyncIcon className={ styles.audioCoverSyncIcon } aria-hidden="true" />
          ) : (
            <MusicNoteIcon />
          ) }
        </div>
      ) }
      { coverUrl && showSyncOverlay && (
        <div className={ styles.audioCoverSyncOverlay } aria-hidden="true">
          <SyncIcon className={ styles.audioCoverSyncIcon } />
        </div>
      ) }
    </figure>
  );
}
