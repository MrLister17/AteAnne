"use client";

import "./globals.css";
import { ErrorScreen } from "@/ui/net/ErrorScreen";
import { ThemeSync } from "@/ui/theme/Appearance";

/** Last line of defence when the root layout itself fails: it replaces the whole document. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en-PH">
      <body className="antialiased">
        {/* Replacing the document drops the chosen theme from <html>, so put it back (D75). */}
        <ThemeSync />
        <ErrorScreen error={error} reset={reset} />
      </body>
    </html>
  );
}
