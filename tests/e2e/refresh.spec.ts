/**
 * The event screen's refresh is conditional (D73): when nothing changed, the
 * browser sends back the view's ETag, gets a bodiless 304 and keeps showing
 * the event; after someone else's change the next refresh brings the full
 * view. Checks the real browser path (fetch with no-store, the service
 * worker leaving /api alone). Synthetic data.
 */
import { expect, test, type Browser, type BrowserContext, type Page, type Response } from "@playwright/test";

const origin = "http://localhost:3100";

async function phone(browser: Browser, use: object): Promise<BrowserContext> {
  const ctx = await browser.newContext({ ...use });
  await ctx.addInitScript(() => { localStorage.setItem("ateanne.tutorial.v1", "asked"); sessionStorage.setItem("ateanne.install.browser.v1", "1"); });
  return ctx;
}

async function post<T>(ctx: BrowserContext, url: string, data: unknown): Promise<T> {
  const response = await ctx.request.post(url, { headers: { origin }, data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

/**
 * Coming back to the app refreshes right away. Repeats within 1.5 s are ignored, so the page clock moves on
 * first; it stays far below the 15 s poll, so every request here is one this test asked for.
 */
async function comeBack(page: Page, viewPath: string): Promise<Response> {
  await page.clock.fastForward(1_600);
  const answered = page.waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname === viewPath);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  return answered;
}

test("a refresh that brings nothing new is a 304, and the next change comes through in full", async ({ browser }, testInfo) => {
  const use = testInfo.project.use as object;
  const mark = await phone(browser, use);
  const juan = await phone(browser, use);
  const created = await post<{ eventId: string; joinCode: string }>(mark, "/api/events", { title: "Quiet dinner", displayName: "Mark" });
  const joined = await post<{ memberId: string }>(juan, "/api/events/join", { code: created.joinCode, displayName: "Juan" });
  const viewPath = `/api/events/${created.eventId}`;

  const page = await mark.newPage();
  await page.clock.install();
  const firstLoad = page.waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname === viewPath);
  await page.goto(`/e/${created.eventId}`);
  const first = await firstLoad;
  expect(first.status()).toBe(200);
  expect(first.request().headers()["if-none-match"]).toBeUndefined();
  const tag = first.headers()["etag"];
  expect(tag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
  expect(first.headers()["cache-control"]).toBe("private, no-store, max-age=0");
  await expect(page.getByText("Step 1 of 3 · Add & claim")).toBeVisible();

  // Nothing changed: the browser sends the tag back and gets a bodiless 304.
  const unchanged = await comeBack(page, viewPath);
  expect(unchanged.status()).toBe(304);
  expect(unchanged.request().headers()["if-none-match"]).toBe(tag);
  await expect(page.getByRole("heading", { name: "Quiet dinner" })).toBeVisible();
  await expect(page.getByText("Step 1 of 3 · Add & claim")).toBeVisible();
  await expect(page.getByTestId("stale-banner")).toHaveCount(0);

  // A manual refresh with nothing new is a success too, not "Couldn’t refresh".
  const manual = page.waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname === viewPath);
  await page.getByRole("button", { name: "Refresh" }).click();
  expect((await manual).status()).toBe(304);
  await expect(page.getByText("Couldn’t refresh, check your connection")).toHaveCount(0);

  // Juan adds a receipt: Mark's next refresh brings the whole new view and shows it.
  await post(juan, `/api/events/${created.eventId}/receipts`, { label: "Halo-halo stand", payerMemberId: joined.memberId, payable: "24000", lines: [{ label: "Halo-halo", quantity: 2, amount: "24000", mode: "UNITS" }], adjustments: [] });
  const changed = await comeBack(page, viewPath);
  expect(changed.status()).toBe(200);
  expect(changed.request().headers()["if-none-match"]).toBe(tag);
  const newTag = changed.headers()["etag"];
  expect(newTag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
  expect(newTag).not.toBe(tag);
  await page.getByRole("navigation", { name: "Event sections" }).getByRole("button", { name: "Receipts" }).click();
  await expect(page.getByText("Halo-halo stand").first()).toBeVisible();

  // And the refresh after that is a 304 again, against the new tag.
  const again = await comeBack(page, viewPath);
  expect(again.status()).toBe(304);
  expect(again.request().headers()["if-none-match"]).toBe(newTag);
  await expect(page.getByText("Halo-halo stand").first()).toBeVisible();

  await mark.close();
  await juan.close();
});
