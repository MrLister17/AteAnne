/**
 * Deactivating someone who already has money in the event (D76), from People.
 * Mark organizes; Juan uses his own phone and paid for Pizza; Ana is an admin;
 * Lola has no phone. Everyone's here, so nobody can simply be removed.
 * Checked: who sees the action, what has to happen first, the confirmation,
 * the Inactive label, Juan's phone losing the event at once, the Activity
 * line, 44px controls, and axe (WCAG 2.2 A and AA) on both states of the sheet.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function lunch(browser: Browser, baseURL: string, options: BrowserContextOptions) {
  const phones = await Promise.all(["Mark", "Juan", "Ana"].map(async (name) => {
    const context = await browser.newContext({ ...options, baseURL, reducedMotion: "reduce" });
    await context.addInitScript(() => {
      localStorage.setItem("ateanne.tutorial.v1", "asked");
      sessionStorage.setItem("ateanne.install.browser.v1", "1");
    });
    return { name, context, page: await context.newPage(), memberId: "" };
  }));
  const [mark, juan, ana] = phones;
  const headers = { origin: baseURL };
  const post = async (request: APIRequestContext, url: string, data?: unknown) => {
    const response = await request.post(url, { headers, ...(data === undefined ? {} : { data }) });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const event = await post(mark.context.request, "/api/events", { title: "Team lunch", displayName: "Mark" });
  mark.memberId = event.memberId;
  for (const person of [juan, ana]) person.memberId = (await post(person.context.request, "/api/events/join", { code: event.joinCode, displayName: person.name })).memberId;
  await post(mark.context.request, `/api/events/${event.eventId}/members/${ana.memberId}/admin`, { isAdmin: true });
  await post(mark.context.request, `/api/events/${event.eventId}/guests`, { displayName: "Lola" });
  const { receiptId } = await post(juan.context.request, `/api/events/${event.eventId}/receipts`, {
    label: "Pizza", payerMemberId: juan.memberId, payable: "60000",
    lines: [{ label: "Pizza", quantity: 1, amount: "60000", mode: "SHARED" }], adjustments: [],
  });
  // Everyone's here: from now on people are deactivated, never removed.
  await post(mark.context.request, `/api/events/${event.eventId}/lock`);

  /** Juan picks the pizza: "draft" saves it without finishing, "finish" says he's done. */
  const juanClaims = async (status: "draft" | "finish") => {
    const view = await (await juan.context.request.get(`/api/events/${event.eventId}`)).json();
    const receipt = view.receipts[0];
    const saved = await juan.context.request.put(`/api/receipts/${receiptId}/claims`, {
      headers,
      data: { receiptVersion: receipt.version, expectedClaimVersion: view.me.claimVersion, status, claims: [{ lineId: receipt.lines[0].id, units: 1 }] },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
  };
  const open = async (page: Page) => {
    await page.goto(`/e/${event.eventId}`);
    await page.getByRole("navigation", { name: "Event sections" }).getByRole("button", { name: "People", exact: true }).click({ timeout: 10_000 });
    await expect(page.getByRole("heading", { name: "People", exact: true })).toBeVisible();
  };
  return { mark, juan, ana, eventId: event.eventId as string, juanClaims, open, close: () => Promise.all(phones.map((p) => p.context.close())) };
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

/** Opens Juan's Deactivate sheet from People. */
async function openDeactivate(page: Page) {
  await page.getByRole("button", { name: /^View Juan\b/ }).click();
  const person = page.getByRole("dialog", { name: "Juan", exact: true });
  await person.getByRole("button", { name: "Deactivate Juan", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Deactivate Juan", exact: true });
  await expect(sheet.getByRole("heading", { name: "Deactivate Juan", exact: true })).toBeFocused();
  await expect(sheet.getByText("Juan loses access to this event")).toBeVisible();
  return sheet;
}

test("the organizer deactivates someone with money in the event, and their phone loses it at once", async ({ browser, baseURL }, testInfo) => {
  const group = await lunch(browser, baseURL!, testInfo.project.use);
  try {
    await group.juanClaims("draft");
    // Juan has the event open on his phone the whole time.
    const juanPage = group.juan.page;
    await juanPage.goto(`/e/${group.eventId}`);
    await expect(juanPage.getByRole("navigation", { name: "Event sections" })).toBeVisible();

    // An admin may deactivate someone without a phone, never someone with their own.
    const admin = group.ana.page;
    await group.open(admin);
    await admin.getByRole("button", { name: /^View Juan\b/ }).click();
    const adminJuan = admin.getByRole("dialog", { name: "Juan", exact: true });
    await expect(adminJuan.getByRole("heading", { name: "Juan", exact: true }).first()).toBeVisible();
    await expect(adminJuan.getByRole("button", { name: /Deactivate/ })).toHaveCount(0);
    await adminJuan.getByRole("button", { name: "Close", exact: true }).click();
    await admin.getByRole("button", { name: /^View Lola\b/ }).click();
    const adminLola = admin.getByRole("dialog", { name: "Lola", exact: true });
    await expect(adminLola.getByRole("button", { name: "Deactivate Lola", exact: true })).toBeVisible();
    await expect(adminLola.getByRole("button", { name: /Remove/ })).toHaveCount(0);
    await adminLola.getByRole("button", { name: "Close", exact: true }).click();

    // While Juan still has something to finish, the sheet says what, and offers nothing to press.
    const page = group.mark.page;
    await group.open(page);
    const memberRow = page.getByRole("button", { name: /^View Juan\b/ });
    await memberRow.click();
    const person = page.getByRole("dialog", { name: "Juan", exact: true });
    await expect(person.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
    await expect(person.getByText("Ends their access to this event and keeps their money on the bill")).toBeVisible();
    await checkMobileControls(page);
    await person.getByRole("button", { name: "Deactivate Juan", exact: true }).click();
    let sheet = page.getByRole("dialog", { name: "Deactivate Juan", exact: true });
    await expect(sheet.getByText("Before you can deactivate Juan")).toBeVisible();
    await expect(sheet.getByRole("listitem").filter({ hasText: "Juan hasn’t finished claiming from “Pizza” yet" })).toBeVisible();
    await expect(sheet.getByRole("checkbox")).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Deactivate Juan", exact: true })).toHaveCount(0);
    await checkMobileControls(page);
    await page.screenshot({ path: `test-results/screens/people-deactivate-blocked-${testInfo.project.name}.png`, animations: "disabled" });
    await sheet.getByRole("button", { name: "Back", exact: true }).click();
    await expect(person.getByRole("heading", { name: "Juan", exact: true }).first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(memberRow).toBeFocused();

    // Once Juan finishes, the organizer confirms on purpose: nothing happens until the box is ticked.
    await group.juanClaims("finish");
    await page.reload();
    await expect(page.getByRole("heading", { name: "People", exact: true })).toBeVisible();
    sheet = await openDeactivate(page);
    await expect(sheet.getByText("Their receipts, items and payments stay, and deactivating doesn’t change any amount")).toBeVisible();
    await expect(sheet.getByText("This can’t be undone", { exact: true })).toBeVisible();
    const confirm = sheet.getByRole("button", { name: "Deactivate Juan", exact: true });
    await expect(confirm).toBeDisabled();
    await checkMobileControls(page);
    await page.screenshot({ path: `test-results/screens/people-deactivate-confirm-${testInfo.project.name}.png`, animations: "disabled" });
    await sheet.getByLabel("I understand this can’t be undone").check();
    await confirm.click();
    await expect(page.getByRole("status").filter({ hasText: "Juan was deactivated" })).toBeVisible();

    // Back on Juan's sheet: Inactive, with nothing left to do for him.
    await expect(person.getByText("Inactive", { exact: true })).toBeVisible();
    await expect(person.getByText("Juan was deactivated")).toBeVisible();
    await expect(person.getByRole("button", { name: /Deactivate|Reissue access|admin/ })).toHaveCount(0);
    await person.getByRole("button", { name: "Close", exact: true }).click();
    await expect(memberRow).toContainText("Inactive");
    await expect(page.getByText("3 people · joining closed")).toBeVisible();

    // Juan's open screen gives way to "can't open" on its next refresh, and stays that way.
    await juanPage.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(juanPage.getByRole("heading", { name: "You can’t open this event here" })).toBeVisible();
    await juanPage.reload();
    await expect(juanPage.getByRole("heading", { name: "You can’t open this event here" })).toBeVisible();
    expect((await group.juan.context.request.get(`/api/events/${group.eventId}`)).status()).toBe(404);

    // His receipt stays, by name, and can't be changed anymore.
    await page.getByRole("navigation", { name: "Event sections" }).getByRole("button", { name: "Receipts", exact: true }).click();
    await page.getByRole("button", { name: /Pizza/ }).click();
    const receipt = page.getByRole("dialog", { name: "Pizza", exact: true });
    await expect(receipt.getByText("Paid by")).toContainText("Juan");
    await expect(receipt.getByText("This receipt can’t be changed")).toBeVisible();
    await expect(receipt.getByText("Juan was deactivated and has money on it, so it stays as it is")).toBeVisible();
    await expect(receipt.getByRole("button", { name: /^(Edit|Correct|Delete)/ })).toHaveCount(0);
    await receipt.getByRole("button", { name: "Close", exact: true }).click();

    // Activity says who did it, and for whom.
    await page.getByRole("navigation", { name: "Event sections" }).getByRole("button", { name: "People", exact: true }).click();
    await page.getByRole("button", { name: "Activity", exact: true }).click();
    const activity = page.getByRole("dialog", { name: "Activity", exact: true });
    await expect(activity.getByRole("listitem").filter({ hasText: "deactivated access" })).toContainText("Mark deactivated access for Juan");
  } finally {
    await group.close();
  }
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the Deactivate sheet passes axe while waiting and when ready in ${colorScheme} mode`, async ({ browser, baseURL }, testInfo) => {
    const group = await lunch(browser, baseURL!, { ...testInfo.project.use, colorScheme });
    try {
      await group.juanClaims("draft");
      const page = group.mark.page;
      await group.open(page);
      let sheet = await openDeactivate(page);
      await expect(sheet.getByText("Before you can deactivate Juan")).toBeVisible();
      await axe(page);
      await page.keyboard.press("Escape");

      await group.juanClaims("finish");
      await page.reload();
      await expect(page.getByRole("heading", { name: "People", exact: true })).toBeVisible();
      sheet = await openDeactivate(page);
      await sheet.getByLabel("I understand this can’t be undone").check();
      await expect(sheet.getByRole("button", { name: "Deactivate Juan", exact: true })).toBeEnabled();
      await axe(page);
      await checkMobileControls(page);
    } finally {
      await group.close();
    }
  });
}
