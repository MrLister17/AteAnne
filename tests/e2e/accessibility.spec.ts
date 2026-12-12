/**
 * Automated accessibility check (axe-core, WCAG 2.2 A and AA rules) on every
 * main screen, in light and dark mode: the public pages, an event during Add &
 * claim (Home, Receipts, Claim, People) and during Pay (Home, Pay). Synthetic
 * data only. A violation fails the test with the rule, the element and why.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

const origin = "http://localhost:3100";
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function context(browser: Browser, use: object, scheme: "light" | "dark"): Promise<BrowserContext> {
  const ctx = await browser.newContext({ ...use, colorScheme: scheme, reducedMotion: "reduce" });
  await ctx.addInitScript(() => { localStorage.setItem("ateanne.tutorial.v1", "asked"); sessionStorage.setItem("ateanne.install.browser.v1", "1"); });
  return ctx;
}

async function post<T>(ctx: BrowserContext, url: string, data: unknown): Promise<T> {
  const response = await ctx.request.post(url, { headers: { origin }, data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

type Found = { screen: string; rule: string; impact: string | null | undefined; help: string; targets: string[] };

async function audit(page: Page, screen: string, found: Found[]) {
  // Let entrance transitions finish so colours are measured at rest, instead of guessing a fixed delay.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
  const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  for (const v of result.violations) {
    found.push({ screen, rule: v.id, impact: v.impact, help: v.help, targets: v.nodes.slice(0, 5).map((n) => `${n.target.join(" ")} :: ${n.failureSummary?.split("\n").slice(1, 2).join("").trim()}`) });
  }
}

async function openTab(page: Page, name: RegExp, heading: string) {
  const tab = page.getByRole("navigation").getByRole("button", { name });
  await tab.click();
  // Scan only once this tab is the one showing, so a slow switch can't audit the previous screen.
  await expect(tab).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 2, name: heading, exact: true })).toBeVisible();
}

for (const scheme of ["light", "dark"] as const) {
  test(`accessibility: public pages (${scheme})`, async ({ browser }, testInfo) => {
    const ctx = await context(browser, testInfo.project.use as object, scheme);
    const page = await ctx.newPage();
    const found: Found[] = [];
    for (const [screen, url, ready] of [
      ["home", "/", /Split one expense/],
      ["sample split", "/quick-split?demo=1", /sample/i],
      ["quick split", "/quick-split", /What did you split/],
      ["start", "/new", /occasion/i],
      ["join", "/join", /code/i],
      ["recover", "/recover", /recovery key/i],
      ["offline", "/offline", /offline|connection/i],
      ["not found", "/this-page-does-not-exist", /find|exist/i],
    ] as const) {
      await page.goto(url);
      await expect(page.locator("body")).toContainText(ready);
      await audit(page, screen, found);
    }
    await ctx.close();
    expect(found, JSON.stringify(found, null, 2)).toEqual([]);
  });

  test(`accessibility: an event during Add & claim and Pay (${scheme})`, async ({ browser }, testInfo) => {
    const use = testInfo.project.use as object;
    const owner = await context(browser, use, scheme);
    const friend = await context(browser, use, scheme);
    const { eventId, memberId, joinCode } = await post<{ eventId: string; memberId: string; joinCode: string }>(owner, "/api/events", { title: "Beach day", displayName: "Mark" });
    const eventURL = `/api/events/${eventId}`;
    await post(friend, "/api/events/join", { code: joinCode, displayName: "Anne" });
    await post(owner, `${eventURL}/receipts`, {
      label: "Lunch",
      payerMemberId: memberId,
      payable: "120000",
      lines: [
        { label: "Sinigang", quantity: 1, amount: "60000", mode: "SHARED" },
        { label: "Halo-halo", quantity: 2, amount: "60000", mode: "UNITS" },
      ],
      adjustments: [],
    });

    const found: Found[] = [];
    const page = await owner.newPage();
    await page.goto(`/e/${eventId}`);
    await expect(page.getByRole("heading", { name: "Next for you" })).toBeVisible();
    await audit(page, "event home (add & claim)", found);
    await openTab(page, /Receipts/, "Receipts");
    await audit(page, "receipts", found);
    await openTab(page, /Claim/, "What did you have?");
    await audit(page, "claim", found);
    await openTab(page, /People/, "People");
    await audit(page, "people", found);

    // Move to Pay: share the whole receipt equally so nothing is left to claim, then freeze.
    const view = await (await owner.request.get(eventURL)).json();
    const receipt = view.receipts[0];
    const put = await owner.request.put(`/api/receipts/${receipt.id}`, {
      headers: { origin },
      data: { expectedVersion: receipt.version, label: "Lunch", payerMemberId: memberId, payable: "120000", equalSplit: true, lines: [{ label: "Lunch", quantity: 1, amount: "120000", mode: "SHARED" }], adjustments: [] },
    });
    if (put.ok()) {
      const before = await (await owner.request.get(eventURL)).json();
      await post(owner, `${eventURL}/confirm-split`, { expectedFinancialVersion: before.event.financialVersion });
      await post(owner, `${eventURL}/lock`, {});
      await post(owner, `${eventURL}/instructions`, { acceptsCash: true });
      // Same document with a new hash doesn't reload, so reload to show the frozen bill now.
      await page.goto(`/e/${eventId}#overview`);
      await page.reload();
      await expect(page.getByText(/Step 2 of 3/)).toBeVisible();
      await audit(page, "event home (pay)", found);
      await openTab(page, /Pay/, "Pay");
      await audit(page, "pay", found);
      const anne = await friend.newPage();
      await anne.goto(`/e/${eventId}#money`);
      await expect(anne.getByText(/Step 2 of 3/)).toBeVisible();
      await audit(anne, "pay (person who owes)", found);
    } else {
      found.push({ screen: "setup", rule: "could not switch receipt to equal split", impact: null, help: await put.text(), targets: [] });
    }
    await Promise.all([owner.close(), friend.close()]);
    expect(found, JSON.stringify(found, null, 2)).toEqual([]);
  });
}
