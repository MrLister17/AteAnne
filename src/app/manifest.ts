import type { MetadataRoute } from "next";

/** Web app manifest — lets iPhone (Add to Home Screen) and Android (Install app) run Hatian full-screen. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Hatian — split the bill",
    short_name: "Hatian",
    description: "Split shared bills by what each person actually had, and settle with recipient-confirmed payments",
    start_url: "/?source=pwa",
    scope: "/",
    display: "standalone",
    display_override: ["standalone", "minimal-ui"],
    orientation: "portrait",
    background_color: "#fbf7f2",
    theme_color: "#fbf7f2",
    lang: "en-PH",
    categories: ["finance", "utilities", "lifestyle"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    // Long-press the home-screen icon (Android) to jump straight to the two most common starts.
    shortcuts: [
      { name: "Split one expense", short_name: "Split", url: "/quick-split?source=shortcut", icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }] },
      { name: "Join with a code", short_name: "Join", url: "/join?source=shortcut", icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }] },
    ],
  };
}
