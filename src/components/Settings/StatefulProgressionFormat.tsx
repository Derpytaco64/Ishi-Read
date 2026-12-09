"use client";

import { useCallback } from "react";

import { ThProgressionFormat } from "@/preferences/models";
import { StatefulSettingsItemProps } from "./models/settings";

import { StatefulRadioGroup } from "./StatefulRadioGroup";

import { useI18n } from "@/i18n/useI18n";

import { useAppDispatch, useAppSelector } from "@/lib/hooks";
import { setProgressionFormatOverride } from "@/lib/themeReducer";

// CLAUDE-ADDED: Lets the user pick whether the footer's page-count progression (when the
// configured format for this breakpoint shows one at all) counts pages across the whole book or
// just within the current chapter -- see chapterPositionsPercentOfTotal in StatefulReaderProgression.
// Reflow-only: chapter-relative page numbers need the real per-resource page map from
// useExactPageCount, which never runs for FXL or scroll (see getSupportedProgressionFormats).
const DEFAULT_VALUE = "book";
const CHAPTER_VALUE = "chapter";

export const StatefulProgressionFormat = ({ standalone = true }: StatefulSettingsItemProps) => {
  const { t } = useI18n();
  const dispatch = useAppDispatch();

  const isFXL = useAppSelector(state => state.publication.isFXL);
  const override = useAppSelector(state => state.theming.progressionFormat.reflow);

  const value = override === ThProgressionFormat.chapterPositionsPercentOfTotal ? CHAPTER_VALUE : DEFAULT_VALUE;

  const updatePreference = useCallback((val: string) => {
    dispatch(setProgressionFormatOverride({
      key: "reflow",
      value: val === CHAPTER_VALUE ? ThProgressionFormat.chapterPositionsPercentOfTotal : undefined
    }));
  }, [dispatch]);

  // Not offered for fixed-layout publications -- there's no real per-resource page count there.
  if (isFXL) return null;

  const items = [
    {
      id: DEFAULT_VALUE,
      value: DEFAULT_VALUE,
      label: t("reader.preferences.progressionFormat.book", { defaultValue: "Book-wide page count" })
    },
    {
      id: CHAPTER_VALUE,
      value: CHAPTER_VALUE,
      label: t("reader.preferences.progressionFormat.chapter", { defaultValue: "Current chapter page count" })
    }
  ];

  return (
    <StatefulRadioGroup
      standalone={ standalone }
      useGraphicalNavigation={ false }
      label={ t("reader.preferences.progressionFormat.title", { defaultValue: "Page Count Display" }) }
      value={ value }
      onChange={ (val: string) => updatePreference(val) }
      items={ items }
    />
  );
};
