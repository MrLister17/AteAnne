import { expect, test } from "@playwright/test";
import { THEME_SCRIPT } from "../../src/ui/theme/theme";

test("every document has its own policy matching the rendered scripts", async ({ request }) => {
  const nonces = new Set<string>();
  for (const path of ["/", "/", "/offline", "/quick-split?demo=1", "/e/example", "/old-link.html"]) {
    const response = await request.get(path);
    expect(response.status()).toBe(path === "/old-link.html" ? 404 : 200);
    expect(response.headers()["cache-control"]).toContain("no-store");
    const policies = response.headersArray().filter(({ name }) => name.toLowerCase() === "content-security-policy");
    expect(policies).toHaveLength(1);
    const scripts = policies[0].value.split(";").find((d) => d.trim().startsWith("script-src "))!;
    expect(scripts).not.toContain("unsafe-");
    const nonce = scripts.match(/'nonce-([^']+)'/)?.[1];
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(nonces.has(nonce!)).toBe(false);
    nonces.add(nonce!);

    const html = await response.text();
    expect(html.split("</head>")[0]).toContain(THEME_SCRIPT);
    const inline = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].filter(([, , body]) => body && body !== THEME_SCRIPT);
    expect(inline.length).toBeGreaterThan(0);
    for (const [, attributes] of inline) expect(attributes).toContain(`nonce="${nonce}"`);
  }

  const me = await request.get("/api/me");
  expect(me.headers()["cache-control"]).toContain("private, no-store");
  for (const response of [me, await request.get("/sw.js"), await request.get("/icons/icon-192.png")]) {
    expect(response.headers()["content-security-policy"]).toMatch(/script-src 'self';/);
  }
});

test("saved Dark, client navigation and the cached offline page work under CSP", async ({ page, context }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (/Content Security Policy|hydration/i.test(m.text())) errors.push(m.text());
  });
  await page.addInitScript(() => localStorage.setItem("ateanne.tutorial.v1", "asked"));
  // The analytics script is served by Vercel, so stand in for it locally without sending any data.
  await context.route("**/_vercel/insights/script.js", (route) =>
    route.fulfill({ contentType: "application/javascript", body: "document.currentScript.dataset.loaded = 'yes'" }),
  );
  await page.goto("/?source=pwa");
  await expect(page.locator('script[data-loaded="yes"]')).toHaveCount(1);
  await page.getByRole("radio", { name: "Dark" }).check();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const cachedPolicy = await page.evaluate(async () => (await caches.match("/offline"))?.headers.get("content-security-policy"));
  expect(cachedPolicy).toContain("'nonce-");

  await page.getByRole("link", { name: "Try a sample split" }).click();
  await page.getByLabel("Dinner total (PHP)").fill("90");
  await expect(page.getByText("₱30.00", { exact: true })).toHaveCount(3);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await context.setOffline(true);
  const offline = await page.goto("/join");
  expect(offline?.fromServiceWorker()).toBe(true);
  expect(offline?.headers()["content-security-policy"]).toBe(cachedPolicy);
  await expect(page.getByTestId("offline-retry")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // Wait for the client effects, including ReloadButton's online listener.
  await expect(page.locator('script[data-sdkn="@vercel/analytics/next"]')).toHaveCount(1);
  await context.setOffline(false);
  await expect(page.getByRole("heading", { name: "Join with a code" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(errors).toEqual([]);
});
