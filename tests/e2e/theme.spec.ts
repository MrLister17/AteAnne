/**
 * Appearance (D75): Match my phone, Light or Dark at the bottom of site Home,
 * kept on this phone only. A choice holds across reloads from the first paint,
 * the browser bar colour and color-scheme follow it, and Match my phone hands
 * back to the phone's own setting. Checked with the phone in light and in dark mode.
 */
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

const LIGHT = "rgb(251, 247, 242)";
const DARK = "rgb(21, 18, 27)";

async function phone(browser: Browser, use: object, colorScheme: "light" | "dark"): Promise<BrowserContext> {
  const ctx = await browser.newContext({ ...use, colorScheme });
  await ctx.addInitScript(() => {
    localStorage.setItem("ateanne.tutorial.v1", "asked");
    sessionStorage.setItem("ateanne.install.browser.v1", "1");
    // Note when data-theme lands on <html> compared with when <body> starts, to prove there is no flash.
    const order: string[] = [];
    (window as unknown as { __themeOrder: string[] }).__themeOrder = order;
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes" && record.target === document.documentElement) order.push("theme");
        if (record.type === "childList") record.addedNodes.forEach((node) => node.nodeName === "BODY" && order.push("body"));
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-theme"] });
  });
  return ctx;
}

/** What the person sees: the page background, the browser bar colour (by the browser's own rule) and the color-scheme. */
async function looks(page: Page) {
  return page.evaluate(() => {
    const asRgb = (colour: string) => {
      const probe = document.createElement("span");
      probe.style.color = colour;
      document.body.append(probe);
      const rgb = getComputedStyle(probe).color;
      probe.remove();
      return rgb;
    };
    // The first theme-color meta whose media applies wins (HTML spec).
    const bar = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].find((m) => !m.media || matchMedia(m.media).matches);
    return {
      background: getComputedStyle(document.body).backgroundColor,
      bar: bar ? asRgb(bar.content) : null,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
    };
  });
}

const saved = (page: Page) => page.evaluate(() => localStorage.getItem("ateanne:theme"));
const themeBeforeBody = (page: Page) =>
  page.evaluate(() => {
    const order = (window as unknown as { __themeOrder: string[] }).__themeOrder;
    return order.includes("theme") && order.indexOf("theme") < order.indexOf("body");
  });

function appearance(page: Page) {
  const group = page.getByRole("radiogroup", { name: "Appearance" });
  return {
    group,
    phone: group.getByRole("radio", { name: "Match my phone" }),
    light: group.getByRole("radio", { name: "Light" }),
    dark: group.getByRole("radio", { name: "Dark" }),
  };
}

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && /hydrat|react|theme/i.test(message.text()) && errors.push(message.text()));
  return errors;
}

test("Appearance: Dark holds after a reload on a light phone, then Match my phone follows the phone again", async ({ browser }, testInfo) => {
  const ctx = await phone(browser, testInfo.project.use as object, "light");
  const page = await ctx.newPage();
  const errors = watchErrors(page);
  await page.goto("/");
  const choice = appearance(page);
  await expect(choice.group.getByRole("radio")).toHaveCount(3);
  await expect(choice.phone).toBeChecked();
  expect(await looks(page)).toEqual({ background: LIGHT, bar: LIGHT, colorScheme: "light" });

  // Dark now, against the light phone.
  await choice.dark.check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await looks(page)).toEqual({ background: DARK, bar: DARK, colorScheme: "dark" });
  expect(await saved(page)).toBe("dark");

  // After a reload it's dark from the first paint, not after the page has loaded.
  await page.reload();
  await expect(choice.dark).toBeChecked();
  expect(await themeBeforeBody(page)).toBe(true);
  expect(await looks(page)).toEqual({ background: DARK, bar: DARK, colorScheme: "dark" });
  await page.screenshot({ path: `test-results/screens/theme-dark-${testInfo.project.name}.png`, fullPage: true, animations: "disabled" });

  // Match my phone: the light phone wins again, and nothing is kept.
  await choice.phone.check();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./);
  expect(await looks(page)).toEqual({ background: LIGHT, bar: LIGHT, colorScheme: "light" });
  expect(await saved(page)).toBeNull();
  await page.reload();
  await expect(choice.phone).toBeChecked();
  expect(await looks(page)).toEqual({ background: LIGHT, bar: LIGHT, colorScheme: "light" });
  expect(errors).toEqual([]);
  await ctx.close();
});

test("Appearance: a dark phone shows dark by default, and Light wins over it from the first paint", async ({ browser }, testInfo) => {
  const ctx = await phone(browser, testInfo.project.use as object, "dark");
  const page = await ctx.newPage();
  const errors = watchErrors(page);
  await page.goto("/");
  const choice = appearance(page);
  await expect(choice.phone).toBeChecked();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./);
  expect(await looks(page)).toEqual({ background: DARK, bar: DARK, colorScheme: "dark" });

  await choice.light.check();
  expect(await looks(page)).toEqual({ background: LIGHT, bar: LIGHT, colorScheme: "light" });
  await page.reload();
  await expect(choice.light).toBeChecked();
  expect(await themeBeforeBody(page)).toBe(true);
  expect(await looks(page)).toEqual({ background: LIGHT, bar: LIGHT, colorScheme: "light" });

  // The choice holds on every screen, not just Home.
  await page.goto("/join");
  expect(await looks(page)).toEqual({ background: LIGHT, bar: LIGHT, colorScheme: "light" });
  expect(errors).toEqual([]);
  await ctx.close();
});

test("Appearance: a radio group for screen readers and the keyboard that fits a 360px phone", async ({ browser }, testInfo) => {
  const ctx = await phone(browser, { ...(testInfo.project.use as object), viewport: { width: 360, height: 740 } }, "light");
  const page = await ctx.newPage();
  await page.goto("/");
  const choice = appearance(page);

  // Arrow keys move the choice, as in any radio group, and each one applies at once.
  await choice.phone.focus();
  await page.keyboard.press("ArrowRight");
  await expect(choice.light).toBeChecked();
  await expect(choice.light).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(choice.dark).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await choice.dark.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");

  // One row of three, each at least 44px tall, and nothing wider than the screen.
  const boxes = await Promise.all([choice.phone, choice.light, choice.dark].map(async (radio) => (await radio.locator("xpath=..").boundingBox())!));
  for (const box of boxes) expect(box.height).toBeGreaterThanOrEqual(44);
  expect(new Set(boxes.map((b) => Math.round(b.y))).size).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await choice.group.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/screens/theme-picker-360-${testInfo.project.name}.png`, animations: "disabled" });
  await ctx.close();
});
