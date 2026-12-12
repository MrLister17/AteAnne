"use client";

import { ErrorScreen } from "@/ui/net/ErrorScreen";

/** Any screen that throws while rendering shows this inside the normal layout, never a blank page. */
export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorScreen error={error} reset={reset} />;
}
