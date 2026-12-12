"use client";

import { useEffect } from "react";
import { Icon } from "../components/Icon";

/**
 * Try again for the offline screen: an installed iPhone app has no reload
 * button or pull to refresh, so without this people were stuck. It also
 * reloads by itself as soon as the phone is back online.
 */
export function ReloadButton() {
  useEffect(() => {
    const back = () => window.location.reload();
    window.addEventListener("online", back);
    return () => window.removeEventListener("online", back);
  }, []);
  return (
    // A plain link to this same address, so it works even before the page's scripts load
    <a href="" className="btn btn-primary mt-6 w-full" data-testid="offline-retry">
      <Icon name="refresh" size={20} />
      Try again
    </a>
  );
}
