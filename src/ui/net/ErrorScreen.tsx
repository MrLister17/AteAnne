"use client";

import { useEffect, useState } from "react";
import { Icon } from "../components/Icon";
import { isChunkLoadError } from "./chunkError";

/**
 * What a crashed screen shows instead of going blank: plain words, Try again
 * and a way back to the events list. A failed script download (new version,
 * dropped signal) reloads the whole page, since re-rendering can't fix that.
 */
export function ErrorScreen({ error, reset }: { error: Error & { digest?: string }; reset?: () => void }) {
  const chunk = isChunkLoadError(error);
  const [tries, setTries] = useState(0);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only value read after mount
    setOffline(typeof navigator !== "undefined" && navigator.onLine === false);
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  useEffect(() => {
    console.error(error);
  }, [error]);

  const retry = () => {
    // A second failure in a row, or a missing script, needs a fresh page.
    if (chunk || tries > 0 || !reset) window.location.reload();
    else {
      setTries((n) => n + 1);
      reset();
    }
  };

  const title = offline ? "You’re offline" : chunk ? "Hatian needs a quick reload" : "Something went wrong";
  const body = offline
    ? "This screen needs a connection to load, so reconnect and try again"
    : chunk
      ? "A newer version is out or the download was cut off, so reload to continue"
      : "This screen hit a problem, so try again or go back to your events";

  return (
    <main className="safe-top safe-bottom mx-auto w-full max-w-[520px] px-4 pt-16 text-center" role="alert" data-testid="error-screen">
      <Icon name="alert" size={40} className="mx-auto text-muted" />
      <h1 className="mt-4 text-[22px] font-bold">{title}</h1>
      <p className="mt-2 text-muted">{body}</p>
      <div className="mt-6 grid gap-2">
        <button type="button" onClick={retry} className="btn btn-primary w-full">
          <Icon name="refresh" size={20} />
          {chunk ? "Reload" : "Try again"}
        </button>
        {/* A full page load, so a broken screen's state and any stale scripts are left behind */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" className="btn btn-secondary w-full">
          All events
        </a>
      </div>
      {error.digest && <p className="mt-6 text-[12px] text-muted">Error code {error.digest}</p>}
    </main>
  );
}
