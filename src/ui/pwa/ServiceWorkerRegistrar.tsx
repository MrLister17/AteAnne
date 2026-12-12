"use client";
import { useEffect } from "react";
import { isChunkLoadError, reloadOnceForNewVersion } from "../net/chunkError";

/** An installed app can stay open for days, so look for a new version when it comes back (at most hourly). */
const UPDATE_CHECK_MS = 60 * 60 * 1000;

export function ServiceWorkerRegistrar() {
  useEffect(() => {
    // A script for this screen failed to download after a new version went live: reload once to get it.
    const onRejection = (e: PromiseRejectionEvent) => {
      if (isChunkLoadError(e.reason)) reloadOnceForNewVersion();
    };
    window.addEventListener("unhandledrejection", onRejection);

    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) {
      return () => window.removeEventListener("unhandledrejection", onRejection);
    }
    let reg: ServiceWorkerRegistration | undefined;
    let lastCheck = Date.now();
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((r) => {
        reg = r;
      })
      .catch(() => undefined);
    const onVisible = () => {
      if (document.visibilityState !== "visible" || !reg || Date.now() - lastCheck < UPDATE_CHECK_MS) return;
      lastCheck = Date.now();
      reg.update().catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("unhandledrejection", onRejection);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return null;
}
