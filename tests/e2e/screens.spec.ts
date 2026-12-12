/**
 * Review screenshots at desktop width and in dark mode (the phone light set is
 * taken along the full flow in hatian.spec.ts). Saved to test-results/screens,
 * which CI uploads as an artifact. Synthetic pages only; nothing is saved.
 */
import { expect, test, type Browser } from "@playwright/test";
import path from "node:path";
import { mkdirSync } from "node:fs";

const SHOTS = "test-results/screens";
mkdirSync(SHOTS, { recursive: true });

const pages = [
  { name: "home", url: "/", ready: /Split one expense/ },
  { name: "sample-split", url: "/quick-split?demo=1", ready: /sample/i },
  { name: "start", url: "/new", ready: /occasion/i },
  { name: "join", url: "/join", ready: /code/i },
];

const sizes = [
  { tag: "desktop", viewport: { width: 1280, height: 860 }, isMobile: false, deviceScaleFactor: 1 },
  { tag: "phone", viewport: { width: 393, height: 852 }, isMobile: true, deviceScaleFactor: 2 },
] as const;

async function capture(browser: Browser, size: (typeof sizes)[number], scheme: "light" | "dark") {
  const ctx = await browser.newContext({ viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.isMobile, deviceScaleFactor: size.deviceScaleFactor, colorScheme: scheme });
  await ctx.addInitScript(() => { localStorage.setItem("ateanne.tutorial.v1", "asked"); sessionStorage.setItem("ateanne.install.browser.v1", "1"); });
  const page = await ctx.newPage();
  for (const p of pages) {
    await page.goto(p.url);
    await expect(page.locator("body")).toContainText(p.ready);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${p.name} scrolls sideways at ${size.tag}`).toBeLessThanOrEqual(0);
    await page.screenshot({ path: path.join(SHOTS, `${p.name}-${size.tag}-${scheme}.png`), fullPage: true, animations: "disabled" });
  }
  await ctx.close();
}

test("review screenshots: desktop light and dark, phone dark", async ({ browser }) => {
  await capture(browser, sizes[0], "light");
  await capture(browser, sizes[0], "dark");
  await capture(browser, sizes[1], "dark");
});
