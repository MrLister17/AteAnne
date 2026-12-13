import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import "./globals.css";
import { ServiceWorkerRegistrar } from "@/ui/pwa/ServiceWorkerRegistrar";
import { TutorialProvider } from "@/ui/tutorial/TutorialProvider";
import { SetupBanner } from "@/ui/pwa/SetupBanner";
import { InstallProvider } from "@/ui/pwa/InstallProvider";
import { startupImages } from "@/ui/pwa/startupImages";
import { WebAnalytics } from "@/ui/analytics/WebAnalytics";
import { ThemeSync } from "@/ui/theme/Appearance";
import { THEME_COLOR, THEME_SCRIPT } from "@/ui/theme/theme";

export const metadata: Metadata = {
  title: { default: "Hatian", template: "%s · Hatian" },
  description: "Split shared bills by what each person actually had, then settle with recipient-confirmed payments",
  applicationName: "Hatian",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Hatian", statusBarStyle: "default" },
  formatDetection: { telephone: false, email: false, address: false },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
  // Next already emits mobile-web-app-capable for appleWebApp.capable.
  other: { "apple-mobile-web-app-capable": "yes" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // The browser bar follows the phone; a chosen Light or Dark adds its own meta in front of these (D75).
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: THEME_COLOR.light },
    { media: "(prefers-color-scheme: dark)", color: THEME_COLOR.dark },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // A prerendered document cannot carry the script nonce issued for this request.
  await connection();
  return (
    // The theme script sets data-theme on <html> before React hydrates, hence suppressHydrationWarning (D75).
    <html lang="en-PH" suppressHydrationWarning>
      <head>
        {/* Runs while the page is parsed, so a chosen Light or Dark is on screen from the first paint. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        {/* Keep these links in the shared layout so page prefetches don't repeat the whole list. */}
        {startupImages.map(({ file, media }) => (
          <link key={file} rel="apple-touch-startup-image" href={`/icons/startup/${file}`} media={media} />
        ))}
      </head>
      <body className="antialiased">
        <ThemeSync />
        <SetupBanner />
        <InstallProvider><TutorialProvider>{children}</TutorialProvider></InstallProvider>
        <ServiceWorkerRegistrar />
        <WebAnalytics />
      </body>
    </html>
  );
}
