"use client";

import "./globals.css";
import { ErrorScreen } from "@/ui/net/ErrorScreen";

/** Last line of defence when the root layout itself fails: it replaces the whole document. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en-PH">
      <body className="antialiased">
        <ErrorScreen error={error} reset={reset} />
      </body>
    </html>
  );
}
