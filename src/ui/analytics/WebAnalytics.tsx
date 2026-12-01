"use client";
import { Analytics } from "@vercel/analytics/next";
import { redactAnalyticsUrl } from "./redactAnalyticsUrl";

/** Vercel Web Analytics page views, with codes and event ids stripped from the URL (D70). */
export function WebAnalytics() {
  return <Analytics beforeSend={(event) => ({ ...event, url: redactAnalyticsUrl(event.url) })} />;
}
