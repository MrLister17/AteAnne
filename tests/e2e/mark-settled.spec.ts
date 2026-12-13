/**
 * Money with someone deactivated, marked settled outside Hatian by the
 * organizer (D77). Mark organizes and paid Taxi for himself and Ana; Juan paid
 * Snacks for himself and Ben, and Ben already paid him PHP 50.00 in the app.
 * Then Ana and Juan were deactivated: Ana owes Mark PHP 200.00, Ben still owes
 * Juan PHP 150.00, and nobody can pay or confirm either in Hatian anymore.
 * Checked: what Ben and the organizer see, the confirmation sheet (who, the
 * exact amount, settled outside Hatian), each transfer settled with the
 * organizer's note, Ben's payment history, closing the event, the Activity
 * line, 44px controls, and axe (WCAG 2.2 A and AA) in light and dark mode.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function beachTrip(browser: Browser, baseURL: string, options: BrowserContextOptions) {
  const phones = await Promise.all(["Mark", "Juan", "Ana", "Ben"].map(async (name) => {
    const context = await browser.newContext({ ...options, baseURL, reducedMotion: "reduce" });
    await context.addInitScript(() => {
      localStorage.setItem("ateanne.tutorial.v1", "asked");
      sessionStorage.setItem("ateanne.install.browser.v1", "1");
    });
    return { name, context, page: await context.newPage(), memberId: "" };
  }));
  const [mark, juan, ana, ben] = phones;
  const headers = { origin: baseURL };
  const call = async (request: APIRequestContext, method: "post" | "put" | "patch", url: string, data: unknown = {}) => {
    const response = await request[method](url, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const event = await call(mark.context.request, "post", "/api/events", { title: "Beach trip", displayName: "Mark" });
  mark.memberId = event.memberId;
  for (const person of [juan, ana, ben]) person.memberId = (await call(person.context.request, "post", "/api/events/join", { code: event.joinCode, displayName: person.name })).memberId;
  const base = `/api/events/${event.eventId}`;
  const receipt = async (payer: typeof mark, label: string, sharedWith: typeof mark) =>
    (await call(payer.context.request, "post", `${base}/receipts`, {
      label, payerMemberId: payer.memberId, payable: "40000", equalSplit: true, participantMemberIds: [payer.memberId, sharedWith.memberId],
      lines: [{ label, quantity: 1, amount: "40000", mode: "SHARED" }], adjustments: [],
    })).receiptId as string;
  const taxi = await receipt(mark, "Taxi", ana);
  const snacks = await receipt(juan, "Snacks", ben);
  await call(mark.context.request, "post", `${base}/lock`);
  for (const [person, receiptId] of [[mark, taxi], [ana, taxi], [juan, snacks], [ben, snacks]] as const) {
    const view = await (await person.context.request.get(base)).json();
    const version = view.receipts.find((r: { id: string; version: number }) => r.id === receiptId).version;
    await call(person.context.request, "put", `/api/receipts/${receiptId}/claims`, { receiptVersion: version, expectedClaimVersion: view.me.claimVersion, status: "finish", claims: [], acceptEqualSplit: true });
  }
  for (const person of phones) await call(person.context.request, "patch", `${base}/me`, { entryComplete: true });
  // Everyone's done, so the bill froze: Ana owes Mark PHP 200.00 and Ben owes Juan PHP 200.00.
  const frozen = await (await mark.context.request.get(base)).json();
  expect(frozen.event.phase).toBe("SETTLING");
  const benToJuan = frozen.settlement.edges.find((e: { from: string }) => e.from === ben.memberId).id;
  const { reportId } = await call(ben.context.request, "post", `/api/edges/${benToJuan}/reports`, { amount: "5000", method: "CASH", note: "", idempotencyKey: "beach-ben-cash-50" });
  await call(juan.context.request, "post", `/api/payments/${reportId}/verify`, { expectedVersion: 1 });
  for (const person of [ana, juan]) await call(mark.context.request, "post", `${base}/members/${person.memberId}/deactivate`, { confirmed: true });
  return { mark, ben, eventId: event.eventId as string, close: () => Promise.all(phones.map((p) => p.context.close())) };
}

async function tab(page: Page, name: "Home" | "Pay" | "Summary" | "People") {
  await page.getByRole("navigation", { name: "Event sections" }).getByRole("button", { name, exact: true }).click();
}

async function checkMobileControls(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  // DOM geometry can represent a 44px target as 43.999996px on mobile DPR.
  const small = await page.locator("button, a, label").evaluateAll((elements) => elements
    .filter((el) => (el as HTMLElement).offsetParent !== null)
    .map((el) => ({ height: el.getBoundingClientRect().height, text: el.textContent?.trim().slice(0, 50), inline: getComputedStyle(el).display === "inline" }))
    .filter((entry) => entry.height < 43.99 && !entry.inline));
  expect(small).toEqual([]);
}

async function axe(page: Page) {
  // Let the sheet's entrance finish so colours are measured at rest.
  await page.waitForTimeout(400);
  const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(", ")})`)).toEqual([]);
}

test("the organizer marks money with someone deactivated settled, and the event can close", async ({ browser, baseURL }, testInfo) => {
  const trip = await beachTrip(browser, baseURL!, testInfo.project.use);
  const shots = (name: string) => `test-results/screens/mark-settled-${name}-${testInfo.project.name}.png`;
  try {
    // Ben can't pay Juan in Hatian anymore, and he sees who closes it instead.
    const benPage = trip.ben.page;
    await benPage.goto(`/e/${trip.eventId}`);
    const benCard = benPage.getByTestId("next-card");
    await expect(benCard.getByTestId("next-status")).toHaveText("You’re all set");
    await expect(benCard.getByText("Waiting for Mark to mark a payment settled")).toBeVisible();
    await tab(benPage, "Pay");
    await expect(benPage.getByText("Juan was deactivated")).toBeVisible();
    await expect(benPage.getByText("A payment to them can’t be confirmed in Hatian anymore, so once it’s sorted out outside Hatian, the organizer can mark it settled")).toBeVisible();
    await expect(benPage.getByTestId("edge-status").first()).toHaveText("PHP 50.00 received · PHP 150.00 left");
    await expect(benPage.getByRole("button", { name: /Mark as settled/ })).toHaveCount(0);
    await expect(benPage.getByRole("button", { name: /^I sent/ })).toHaveCount(0);

    // The organizer's next step names the money, and leads to it.
    const page = trip.mark.page;
    await page.goto(`/e/${trip.eventId}`);
    const card = page.getByTestId("next-card");
    await expect(card.getByTestId("next-status")).toHaveText("Was PHP 200.00 from Ana to you settled outside Hatian?");
    await expect(card.getByText("Ana was deactivated, so only you can mark it settled")).toBeVisible();
    await card.getByRole("button", { name: "Open payment" }).click();
    await expect(page.getByText("Ana pays you PHP 200.00")).toBeVisible();
    await expect(page.getByText("They can’t record a payment to you in Hatian anymore, so once it’s sorted out outside Hatian, you can mark it settled here")).toBeVisible();
    await checkMobileControls(page);
    await page.screenshot({ path: shots("pay"), animations: "disabled" });

    // The sheet says who, the exact amount and that it was settled outside Hatian; nothing happens until the box is ticked.
    const markAna = page.getByRole("button", { name: "Mark as settled, Ana to Mark", exact: true });
    await markAna.click();
    let sheet = page.getByRole("dialog", { name: "Mark as settled?", exact: true });
    await expect(sheet.getByText("Ana pays Mark")).toBeVisible();
    // Focus moves into the sheet, and comes back to the button when it closes.
    expect(await sheet.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
    await expect(sheet.getByTestId("mark-settled-amount")).toHaveText("PHP 200.00");
    await expect(sheet.getByText("Ana and Mark sorted out PHP 200.00 outside Hatian, for example in cash or by bank transfer")).toBeVisible();
    await expect(sheet.getByText("Ana was deactivated, so nobody can confirm it in Hatian")).toBeVisible();
    await expect(sheet.getByText("This can’t be undone", { exact: true })).toBeVisible();
    let confirm = sheet.getByRole("button", { name: "Mark PHP 200.00 as settled", exact: true });
    await expect(confirm).toBeDisabled();
    await checkMobileControls(page);
    await page.screenshot({ path: shots("sheet"), animations: "disabled" });
    // Closing without confirming changes nothing.
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(markAna).toBeFocused();
    await markAna.click();
    sheet = page.getByRole("dialog", { name: "Mark as settled?", exact: true });
    await sheet.getByLabel("It was settled outside Hatian, and I understand this can’t be undone").check();
    confirm = sheet.getByRole("button", { name: "Mark PHP 200.00 as settled", exact: true });
    await confirm.click();
    await expect(page.getByRole("status").filter({ hasText: "Marked PHP 200.00 from Ana to Mark as settled" })).toBeVisible();
    await expect(sheet).toHaveCount(0);

    // Settled, with the organizer's note; the money Ben owes Juan is next, in Other payments, already unfolded.
    await expect(page.getByText("Settled PHP 200.00 with Ana")).toBeVisible();
    await expect(page.getByTestId("marked-settled-note")).toHaveText("Marked settled outside Hatian by you");
    await expect(page.getByTestId("edge-status").first()).toHaveText("PHP 200.00 marked settled");
    await expect(page.getByText("This can’t be confirmed in Hatian since Juan was deactivated, so once it’s sorted out outside Hatian, you can mark it settled here")).toBeVisible();
    await expect(page.getByTestId("edge-status").nth(1)).toHaveText("PHP 50.00 received · PHP 150.00 left");
    await page.getByRole("button", { name: "Mark as settled, Ben to Juan", exact: true }).click();
    sheet = page.getByRole("dialog", { name: "Mark as settled?", exact: true });
    await expect(sheet.getByText("Ben pays Juan")).toBeVisible();
    await expect(sheet.getByTestId("mark-settled-amount")).toHaveText("PHP 150.00");
    await sheet.getByLabel("It was settled outside Hatian, and I understand this can’t be undone").check();
    await sheet.getByRole("button", { name: "Mark PHP 150.00 as settled", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Marked PHP 150.00 from Ben to Juan as settled" })).toBeVisible();
    await expect(page.getByTestId("edge-status").nth(1)).toHaveText("PHP 50.00 received · PHP 150.00 marked settled");
    await expect(page.getByTestId("marked-settled-note")).toHaveCount(2);
    await expect(page.getByRole("button", { name: /Mark as settled/ })).toHaveCount(0);
    await checkMobileControls(page);
    await page.screenshot({ path: shots("settled"), animations: "disabled" });

    // Ben's side: settled, and his history says who marked it.
    await benPage.reload();
    await tab(benPage, "Pay");
    await expect(benPage.getByText("Settled PHP 200.00 with Juan")).toBeVisible();
    // His own transfer comes first; Ana → Mark, under Other payments, carries the same note.
    await expect(benPage.getByTestId("marked-settled-note")).toHaveText(["Marked settled outside Hatian by Mark, the organizer", "Marked settled outside Hatian by Mark, the organizer"]);
    await benPage.getByText("See payments (2)", { exact: true }).click();
    const marked = benPage.getByRole("listitem").filter({ hasText: "Marked settled outside Hatian by Mark, the organizer" });
    await expect(marked).toContainText("PHP 150.00");
    await expect(marked).toContainText("✓ Settled");
    await expect(benPage.getByRole("listitem").filter({ hasText: "PHP 50.00" })).toContainText("✓ Received");
    await checkMobileControls(benPage);

    // Everyone's paid, so the organizer can close it like any other event.
    await tab(page, "Home");
    await expect(card.getByTestId("next-status")).toHaveText("Everyone’s paid");
    page.once("dialog", (d) => d.accept());
    await card.getByRole("button", { name: "Close it now" }).click();
    await expect(card.getByTestId("next-status")).toHaveText("All paid and closed");
    await expect(card.getByText("Every payment was confirmed by the person who got it or marked settled by the organizer")).toBeVisible();
    await tab(page, "Summary");
    await expect(page.getByText("Every payment was confirmed by the person who got it or marked settled by the organizer, and this record is read-only")).toBeVisible();

    // Activity says who marked what.
    await tab(page, "People");
    await page.getByRole("button", { name: "Activity", exact: true }).click();
    const activity = page.getByRole("dialog", { name: "Activity", exact: true });
    await expect(activity.getByRole("listitem").filter({ hasText: "marked a payment settled outside Hatian" })).toHaveCount(2);
    await expect(activity.getByRole("listitem").filter({ hasText: "marked a payment settled outside Hatian" }).first()).toContainText("Mark marked a payment settled outside Hatian");
  } finally {
    await trip.close();
  }
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`marking money settled passes axe on Pay, in the sheet and once settled in ${colorScheme} mode`, async ({ browser, baseURL }, testInfo) => {
    const trip = await beachTrip(browser, baseURL!, { ...testInfo.project.use, colorScheme });
    try {
      const page = trip.mark.page;
      await page.goto(`/e/${trip.eventId}#money`);
      const markAna = page.getByRole("button", { name: "Mark as settled, Ana to Mark", exact: true });
      await expect(markAna).toBeVisible();
      await axe(page);
      await markAna.click();
      const sheet = page.getByRole("dialog", { name: "Mark as settled?", exact: true });
      await sheet.getByLabel("It was settled outside Hatian, and I understand this can’t be undone").check();
      await expect(sheet.getByRole("button", { name: "Mark PHP 200.00 as settled", exact: true })).toBeEnabled();
      await axe(page);
      await sheet.getByRole("button", { name: "Mark PHP 200.00 as settled", exact: true }).click();
      await expect(page.getByTestId("marked-settled-note")).toHaveText("Marked settled outside Hatian by you");
      await page.getByText("See payments (1)", { exact: true }).click();
      await axe(page);
      await checkMobileControls(page);
    } finally {
      await trip.close();
    }
  });
}
