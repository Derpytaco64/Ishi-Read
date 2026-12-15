"use client";

import audioLayoutStyles from "./assets/styles/thorium-web.audio.app.module.css";
import readerHeaderStyles from "../assets/styles/thorium-web.reader.header.module.css";
import overflowMenuStyles from "../Actions/assets/styles/thorium-web.overflow.module.css";

import { StatefulBackLink } from "../StatefulBackLink";
import { StatefulCollapsibleActionsBar } from "../Actions/StatefulCollapsibleActionsBar";
import { StatefulOfflinePlayerChip } from "./StatefulOfflinePlayerChip";

import { useReaderHeaderBase } from "../hooks/useReaderHeaderBase";
import { useAudioPreferences } from "@/preferences/hooks/useAudioPreferences";

import classNames from "classnames";

export const StatefulPlayerHeader = ({
  actionKeys,
  actionsOrder,
  offlineManifestUrl,
  offlineTitle = "",
  offlineAuthor = "",
}: {
  actionKeys: string[];
  actionsOrder: string[];
  // CLAUDE-ADDED: Offline download chip, rendered into the header's otherwise-unused centre column
  // (the audio player has no running head) -- see StatefulOfflinePlayerChip, which renders nothing
  // outside the installed app or when there's no manifest URL to key a download by.
  offlineManifestUrl?: string | null;
  offlineTitle?: string;
  offlineAuthor?: string;
}) => {
  const {
    headerRef, listActionItems, t,
  } = useReaderHeaderBase(actionKeys);

  const { preferences } = useAudioPreferences();

  return (
    <>
      <div
        ref={ headerRef }
        className={ classNames(audioLayoutStyles.topBar, readerHeaderStyles.header) }
      >
        { preferences.theming.header?.backLink && <StatefulBackLink className={ readerHeaderStyles.backlinkWrapper } /> }

        <StatefulOfflinePlayerChip
          manifestUrl={ offlineManifestUrl ?? null }
          title={ offlineTitle }
          author={ offlineAuthor }
        />

        <StatefulCollapsibleActionsBar
          id="reader-header-overflowMenu"
          items={ listActionItems() }
          prefs={{ ...preferences.actions.secondary, displayOrder: actionsOrder }}
          className={ readerHeaderStyles.actionsWrapper }
          aria-label={ t("reader.app.header.actions") }
          overflowMenuClassName={ overflowMenuStyles.hint }
        />
      </div>
    </>
  );
};
