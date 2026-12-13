import { devices, expect, test } from "@playwright/test";
import sharp from "sharp";

const selector = 'head link[rel="apple-touch-startup-image"]';

test("the installed entry advertises working PNGs without fetching the whole set", async ({ page, request, context }) => {
  const requested: string[] = [];
  context.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/icons/startup/")) requested.push(r.url());
  });
  const manifest = await (await request.get("/manifest.webmanifest")).json();
  expect(manifest.start_url).toBe("/?source=pwa");
  const response = await page.goto(manifest.start_url);
  const head = (await response!.text()).split("</head>")[0];
  const files = await page.locator(selector).evaluateAll((links) => links.map((link) => link.getAttribute("href")!));
  expect(files.length).toBeGreaterThan(0);
  expect(head.match(/rel="apple-touch-startup-image"/g)).toHaveLength(files.length);
  expect(new Set(files).size).toBe(files.length);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  expect(requested).toEqual([]);

  for (const file of files) {
    const png = await request.get(file);
    expect(png.status(), file).toBe(200);
    expect(png.headers()["content-type"]).toBe("image/png");
    const { width, height, format, hasAlpha } = await sharp(await png.body()).metadata();
    expect(format).toBe("png");
    expect(hasAlpha).toBe(false);
    expect(file).toMatch(new RegExp(`^/icons/startup/${width}x${height}-(light|dark)\\.png$`));
  }
  expect((await request.get("/icons/startup/unknown.png")).status()).toBe(404);
});

test("one image matches the screen, scale, orientation and system appearance", async ({ browser }) => {
  for (const [device, pixels] of [
    ["iPhone 15", "1179x2556"],
    ["iPhone 15 landscape", "2556x1179"],
    ["iPhone 11", "828x1792"],
    ["iPhone 11 Pro Max", "1242x2688"],
    ["iPad Pro 11 landscape", "2388x1668"],
  ]) {
    const page = await browser.newPage(devices[device]);
    try {
      await page.goto("/?source=pwa");
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        const matching = await page.locator(selector).evaluateAll((links: HTMLLinkElement[]) =>
          links.filter((link) => matchMedia(link.media).matches).map((link) => link.getAttribute("href")),
        );
        expect(matching, device).toEqual([`/icons/startup/${pixels}-${colorScheme}.png`]);
      }
    } finally {
      await page.close();
    }
  }
});
