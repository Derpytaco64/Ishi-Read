"use client";

import { useEffect, useState } from "react";

// CLAUDE-ADDED: Gates every offline-download UI element (download button, grey-out, "only show
// downloaded" toggle) -- per explicit user request, none of this should show up for a regular
// browser-tab visitor, since the web app isn't really doing any offline-capable reading there (no
// install, weaker storage persistence guarantees -- see the earlier Safari-eviction discussion).
// Only the installed/"Add to Home Screen" PWA gets it, same reasoning as why Android gets away with
// having this UI at all: it's a dedicated app, not a mode bolted onto a browser tab.
//
// `display-mode: standalone` covers Android/desktop Chrome installs; `navigator.standalone` is
// iOS Safari's own (non-standard, pre-media-query) flag for a home-screen web app -- this is
// specifically the platform the whole offline feature was built for, so both are checked.
export function useIsStandalonePwa(): boolean {
  const [isStandalone, setIsStandalone] = useState(false);

  useEffect(() => {
    const mql = window.matchMedia("(display-mode: standalone)");

    const update = () => setIsStandalone(isStandaloneDisplayMode());
    update();

    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, []);

  return isStandalone;
}

// CLAUDE-ADDED: The same check as a plain function, for the non-React callers that need it inside
// an effect body rather than as rendered state (see usePublication, which decides there whether an
// offline miss is worth explaining as "not downloaded" or should just fail the way it always has).
// Shared with the hook above so there's one definition of what "installed" means.
export function isStandaloneDisplayMode(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(display-mode: standalone)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
