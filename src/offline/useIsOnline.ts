"use client";

import { useEffect, useState } from "react";

// CLAUDE-ADDED: Drives the audiobook grid's grey-out of non-downloaded books -- a book that isn't
// downloaded is perfectly readable while online (it streams), so greying it out is conditioned on
// actual live connectivity, not just "is this the installed app". Defaults to true so SSR/first
// paint never shows a false grey-out flash; corrected immediately on mount.
export function useIsOnline(): boolean {
  const [isOnline, setIsOnline] = useState(true);

  useEffect(() => {
    setIsOnline(navigator.onLine);

    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);

    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  return isOnline;
}
