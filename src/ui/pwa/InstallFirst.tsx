"use client";

import { Button } from "../components/ui";
import { useInstall } from "./InstallProvider";

/** Confirm where to keep a new mobile identity without interrupting it with installation. */
export function InstallFirst({ children, recovery = false }: { children: React.ReactNode; recovery?: boolean }) {
  const { device, canPrompt, browserMode, continueInBrowser } = useInstall();
  if (device === "loading") return <p className="py-6 text-muted" role="status">Getting your app ready…</p>;
  if (recovery || browserMode || device === "installed" || (device === "other" && !canPrompt)) return children;

  return (
    <div className="mt-2 space-y-4">
      <p className="text-[15px] text-muted">Keep going in this browser, then save your recovery key so you can get back in if you install Hatian later</p>
      <Button full onClick={continueInBrowser}>Continue in this browser</Button>
    </div>
  );
}
