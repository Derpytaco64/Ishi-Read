"use client";

import { useCallback, useEffect, useState, useRef } from "react";

import { Locator, LocatorLocations, Publication } from "@readium/shared";
import { AudioNavigatorListeners, IAudioContentProtectionConfig, IKeyboardPeripheralsConfig } from "@readium/navigator";
import { ThAudioPreferences } from "@/preferences/audioPreferences";

import { AudioStatelessCache } from "./useAudioStatelessCache";
import { useAudioPreferencesConfig } from "./useAudioPreferencesConfig";
import { useAudioNavigator, AudioNavigatorLoadProps } from "@/core/Hooks/Audio/useAudioNavigator";

interface UseAudioPlayerInitProps {
  publication: Publication | null;
  initialPosition: Locator | null;
  listeners: AudioNavigatorListeners;
  preferences: ThAudioPreferences;
  cache: React.RefObject<AudioStatelessCache>;
  contentProtectionConfig?: IAudioContentProtectionConfig;
  keyboardPeripherals?: IKeyboardPeripheralsConfig;
  onNavigatorReady?: () => void;
  onNavigatorLoaded?: () => void;
  onCleanup?: () => void;
}

export const useAudioPlayerInit = ({
  publication,
  initialPosition,
  listeners,
  preferences,
  cache,
  contentProtectionConfig,
  keyboardPeripherals,
  onNavigatorReady,
  onNavigatorLoaded,
  onCleanup,
}: UseAudioPlayerInitProps) => {
  const [navigatorReady, setNavigatorReady] = useState(false);

  const { audioPreferences, audioDefaults } = useAudioPreferencesConfig({
    settings: cache.current.settings,
    preferences,
  });

  const handleCleanup = useCallback(() => {
    onCleanup?.();
  }, [onCleanup]);

  const { AudioNavigatorLoad, AudioNavigatorDestroy } = useAudioNavigator();
  const isNavigatorLoadedAudio = useRef(false);

  useEffect(() => {
    // Only initialize once, never re-render
    if (!publication || isNavigatorLoadedAudio.current) return;

    // Initialize navigator for Audio

    const savedPosition = initialPosition ? new Locator({
      ...initialPosition,
      locations: initialPosition.locations ? new LocatorLocations(initialPosition.locations) : undefined
    }) : undefined;

    // CLAUDE-ADDED: AudioNavigator's *constructor* throws synchronously when the initial locator's
    // href isn't in the publication's reading order ("AudioNavigator: initial href ... not found in
    // reading order"), which takes the whole player down -- an uncaught render error, blank player --
    // instead of merely losing the saved spot. Its go()/goLink() already return false for an
    // unresolvable href; only the initial position is fatal, so it has to be validated before the
    // navigator ever sees it. Same reasoning as Epub/WebPub's useReaderInit validation.
    //
    // A saved audio position legitimately outlives the href it was recorded against: for audio the
    // reading-order href is the audio file's own name, and the admin "recover orphaned data" flow
    // (migrateOrphanedBookData -> migrateBookUserData) copies a position file verbatim onto another
    // library entry's hash, so the carried-over href is whatever the *old* file was called (e.g. the
    // ".tmp.m4b" name an upload briefly had) while this publication's reading order has the new one.
    // That's why only accounts with existing progress hit this -- an account with no saved position
    // takes the navigator's own "start at track 0" path and opens fine.
    //
    // A single-item reading order (every .m4b this app scans -- see the matching guard in
    // StatefulPlayer's positionChanged) leaves exactly one track the position could refer to, so
    // re-point the href at *this* publication's own track and keep locations, which is where the
    // elapsed time the navigator actually seeks to lives -- the listener keeps their place, and the
    // next position save rewrites the stored href for good. Multi-track audio has no safe mapping
    // from a stale href (no position/index in an audio locator to resolve against), so fall back to
    // undefined -- the navigator's own normal, error-free "no initial position" path.
    const validatedInitialPosition = (() => {
      if (!savedPosition) return undefined;

      const hashIndex = savedPosition.href.indexOf("#");
      const bareHref = hashIndex === -1 ? savedPosition.href : savedPosition.href.slice(0, hashIndex);
      const fragment = hashIndex === -1 ? "" : savedPosition.href.slice(hashIndex);
      if (publication.readingOrder.findWithHref(bareHref)) return savedPosition;

      const tracks = publication.readingOrder.items;
      if (tracks.length === 1) {
        console.warn("Saved listening position's href is not in this publication's reading order, re-pointing it at this publication's only track:", bareHref, "->", tracks[0].href);
        return new Locator({
          href: `${ tracks[0].href }${ fragment }`,
          type: tracks[0].type || savedPosition.type,
          title: savedPosition.title ?? tracks[0].title,
          text: savedPosition.text,
          locations: savedPosition.locations
        });
      }

      console.warn("Saved listening position's href is not in this publication's reading order and this publication has multiple tracks, starting from the beginning instead:", bareHref);
      return undefined;
    })();

    const config: AudioNavigatorLoadProps = {
      publication,
      listeners,
      initialPosition: validatedInitialPosition,
      preferences: audioPreferences,
      defaults: audioDefaults,
      contentProtection: contentProtectionConfig,
      keyboardPeripherals,
    };

    isNavigatorLoadedAudio.current = true;

    // Call onNavigatorReady outside of navigator load
    onNavigatorReady?.();

    // Pass onNavigatorLoaded as the callback to AudioNavigatorLoad
    AudioNavigatorLoad(config, () => {
      // Set navigatorReady to true only after navigator actually loads
      setNavigatorReady(true);
      onNavigatorLoaded?.();
    });

    return () => {
      if (isNavigatorLoadedAudio.current) {
        setNavigatorReady(false);
        AudioNavigatorDestroy(() => {
          isNavigatorLoadedAudio.current = false;
          handleCleanup();
        });
      }
    };
  }, []);

  return {
    navigatorReady,
  };
};
