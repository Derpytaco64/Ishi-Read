"use client";

import { useEffect } from "react";

import { initSyncOutbox } from "@/offline/syncOutbox";

// Registers the offline-support service worker (public/sw.js) and starts the offline user-data
// sync outbox (src/offline/syncOutbox.ts). Both are root-level, run-once-per-session setup, so they
// live together here rather than each getting their own no-op component.
export default function ServiceWorkerRegistration() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    navigator.serviceWorker.register("/sw.js").catch((error) => {
      console.error("Service worker registration failed:", error);
    });
  }, []);

  useEffect(() => {
    initSyncOutbox();
  }, []);

  return null;
}
