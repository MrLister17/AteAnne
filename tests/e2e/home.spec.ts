/**
 * The simpler Home screens (D48, D53): one "Next for you" action first, the
 * group card, organizer tools below, rarely needed controls one tap away behind
 * a plainly worded row. Checked at iPhone 15 and 360px widths. Synthetic data.
 */
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";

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

async function top(l: Locator) {
  return (await l.boundingBox())!.y;
}

async function expectPhoneFriendly(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  // Touch targets: visible buttons, links and disclosure rows at least 44px tall.
  const small = await page.evaluate(() =>
    [...document.querySelectorAll("button, a, summary")]
      .filter((el) => (el as HTMLElement).offsetParent !== null)
      .map((el) => ({ h: el.getBoundingClientRect().height, t: (el.textContent ?? "").trim().slice(0, 40), inline: getComputedStyle(el).display === "inline" }))
      .filter((x) => x.h < 44 && !x.inline),
  );
  expect(small).toEqual([]);
}

test("event Home: one next action first, invite + “Everyone’s here”, the group, only this step’s tabs", async ({ browser }, testInfo) => {
  const use = testInfo.project.use as object;
  const mark = await phone(browser, use);
  const juan = await phone(browser, use);
  const created = await post<{ eventId: string; memberId: string; joinCode: string }>(mark, "/api/events", { title: "Calm dinner", displayName: "Mark" });
  await post(juan, "/api/events/join", { code: created.joinCode, displayName: "Juan" });
  const { receiptId } = await post<{ receiptId: string }>(mark, `/api/events/${created.eventId}/receipts`, { label: "Kusina", payerMemberId: created.memberId, payable: "60000", lines: [{ label: "Sisig", quantity: 1, amount: "60000", mode: "SHARED" }], adjustments: [] });
  // Mark claims first; Juan hasn't answered yet.
  const markView = await (await mark.request.get(`/api/events/${created.eventId}`)).json();
  const claim = await mark.request.put(`/api/receipts/${receiptId}/claims`, { headers: { origin }, data: { receiptVersion: 1, expectedClaimVersion: markView.me.claimVersion, status: "finish", claims: [{ lineId: markView.receipts[0].lines[0].id, units: 1 }] } });
  expect(claim.ok(), await claim.text()).toBe(true);

  // ---------------------------------------------------------------- organizer
  const page = await mark.newPage();
  await page.goto(`/e/${created.eventId}`);
  await expect(page.getByText("Step 1 of 3 · Add & claim")).toBeVisible();
  const nextHeading = page.getByRole("heading", { name: "Next for you" });
  const invite = page.getByRole("heading", { name: "Invite people" });
  const group = page.getByRole("heading", { name: "The group" });
  await expect(invite).toBeVisible();
  expect(await top(nextHeading)).toBeLessThan(await top(invite));
  expect(await top(invite)).toBeLessThan(await top(group));

  // Only this step's tabs: Receipts and Claim, no Money/Pay yet.
  const nav = page.getByRole("navigation", { name: "Event sections" });
  await expect(nav.getByRole("button")).toHaveText([/^Home/, /^Receipts/, /^Claim/, /^People/]);

  // One next action, visible without scrolling: Mark already claimed, so it's "done adding receipts" (D53).
  const card = page.getByTestId("next-card");
  await expect(card.getByTestId("next-status")).toHaveText("Did you pay for anything else?");
  await expect(card.getByRole("button", { name: "I’m done adding receipts" })).toBeInViewport();
  await expect(card.getByRole("button")).toHaveCount(2); // the action + "Add a receipt"
  // A direct link opens the remaining tasks and focuses the event's next steps.
  const queue = page.getByTestId("attention-queue");
  await expect(queue).toBeHidden();
  await page.goto(`/e/${created.eventId}?focus=attention`);
  await expect(page.getByTestId("event-attention")).toBeFocused();
  await expect(queue).toBeVisible();
  const review = queue.getByRole("button", { name: "Review task, Tap Everyone’s here" });
  await review.click();
  const task = page.getByRole("dialog", { name: "Review task" });
  await expect(task.getByRole("button", { name: "Everyone’s here", exact: true })).toBeVisible();
  await task.getByRole("button", { name: "Close", exact: true }).click();
  await expect(review).toBeFocused();
  // No estimate while someone hasn't answered: Mark would look like he paid for himself only.
  await expect(page.getByRole("status").filter({ hasText: /Net to (pay|receive)/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Everyone’s here", exact: true })).toHaveCount(1);
  await expect(page.getByText("Waiting on", { exact: true })).toBeVisible();
  await expect(page.getByText("The bill freezes by itself once everyone is done", { exact: false })).toBeVisible();

  // Rarely used join controls: one tap behind "More join options".
  await expect(page.getByTestId("join-code")).toHaveText(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  await expect(page.getByRole("button", { name: "New code" })).toBeHidden();
  await page.getByText("More join options", { exact: true }).click();
  await expect(page.getByRole("button", { name: "New code" })).toBeVisible();

  // The auto-delete date is fine print at the bottom, not a box at the top.
  await expect(page.getByText(/^Auto-deletes /)).toBeVisible();
  expect(await top(page.getByText(/^Auto-deletes /))).toBeGreaterThan(await top(group));
  await expectPhoneFriendly(page);
  await page.screenshot({ path: "test-results/screens/30-home-organizer.png", fullPage: true, animations: "disabled" });

  // Saying you're done moves Mark's card on to "Is everyone here?" and offers Undo.
  await card.getByRole("button", { name: "I’m done adding receipts" }).click();
  await expect(card.getByTestId("next-status")).toHaveText("Is everyone here?");
  await expect(page.getByRole("button", { name: "Everyone’s here", exact: true })).toHaveCount(1); // only in the card now
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();

  // ---------------------------------------------------------------- member
  const juanPage = await juan.newPage();
  await juanPage.goto(`/e/${created.eventId}`);
  const juanCard = juanPage.getByTestId("next-card");
  await expect(juanCard.getByTestId("next-status")).toHaveText("Next: Kusina");
  await expect(juanCard.getByRole("button", { name: "Claim from Kusina" })).toBeInViewport();
  await expect(juanPage.getByRole("heading", { name: "The group" })).toBeVisible();
  await expect(juanPage.getByText("The bill freezes by itself once everyone is done, then you’ll see exactly who to pay")).toBeVisible();
  await expect(juanPage.getByText("Waiting on", { exact: true })).toBeVisible();
  await expect(juanPage.getByRole("button", { name: /Everyone’s here/ })).toHaveCount(0);
  await expect(juanPage.getByRole("heading", { name: "Invite people" })).toHaveCount(0);
  // The one attention dot is on Claim, where the card leads.
  await expect(juanPage.getByRole("navigation", { name: "Event sections" }).getByRole("button", { name: /^Claim/ }).getByLabel("needs your attention")).toHaveCount(1);
  await expectPhoneFriendly(juanPage);
  await juanPage.screenshot({ path: "test-results/screens/31-home-member.png", fullPage: true, animations: "disabled" });
  await juanCard.getByRole("button", { name: "Claim from Kusina" }).click();
  await expect(juanPage.getByRole("switch", { name: "I had some Sisig" })).toBeVisible();

  await mark.close();
  await juan.close();
});

test("start screen: newcomers see how it works, returning people see their events first", async ({ browser }, testInfo) => {
  const ctx = await phone(browser, testInfo.project.use as object);
  const page = await ctx.newPage();

  // First visit: the steps are open; the walkthrough lives with them; the recovery key is on screen once.
  await page.goto("/");
  await expect(page.getByRole("link", { name: /^Split an itemized receipt/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your events on this phone" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Watch the full walkthrough/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "I have a recovery key" })).toHaveCount(1);
  await expect(page.getByRole("link", { name: "I have a recovery key" })).toBeInViewport();
  await expectPhoneFriendly(page);

  // Returning: events come before the big buttons; "How it works" folds away but stays one tap away.
  await post(ctx, "/api/events", { title: "Barkada lunch", displayName: "Ana" });
  await page.reload();
  const events = page.getByRole("heading", { name: "Your events on this phone" });
  await expect(events).toBeVisible();
  await expect(page.getByRole("link", { name: /^Barkada lunch as Ana/ })).toBeInViewport();
  expect(await top(events)).toBeLessThan(await top(page.getByRole("link", { name: /^Split an itemized receipt/ })));
  await expect(page.getByRole("button", { name: /Watch the full walkthrough/ })).toBeHidden();
  await page.getByRole("heading", { name: "How it works" }).click();
  await expect(page.getByRole("button", { name: /Watch the full walkthrough/ })).toBeVisible();
  await expectPhoneFriendly(page);
  await page.screenshot({ path: "test-results/screens/32-start-returning.png", fullPage: true, animations: "disabled" });
  await ctx.close();
});

test("Start a split asks one question at a time, keeps answers on Back, and keeps the same text box for the keyboard", async ({ browser }, testInfo) => {
  const ctx = await phone(browser, testInfo.project.use as object);
  const page = await ctx.newPage();
  await page.goto("/new");
  const progress = page.getByRole("progressbar", { name: "Progress" });
  const next = page.getByRole("button", { name: "Next", exact: true });

  // Question 1 only
  const occasion = page.getByLabel("What’s the occasion?");
  await expect(occasion).toBeFocused();
  await expect(progress).toHaveAttribute("aria-valuetext", "Step 1 of 3");
  await expect(page.getByLabel("Your name in this group")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create event" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/");
  await expectPhoneFriendly(page);

  // An empty answer is caught before moving on
  await next.click();
  await expect(page.getByRole("alert").filter({ hasText: "Give the occasion a name" })).toBeVisible();
  await occasion.fill("Friday dinner");
  await expect(page.getByText("Give the occasion a name")).toHaveCount(0);

  // Enter moves on, and the same focused box carries over so the iPhone keyboard stays up
  await occasion.evaluate((el) => { el.dataset.sameBox = "yes"; });
  await occasion.press("Enter");
  const name = page.getByLabel("Your name in this group");
  await expect(name).toHaveAttribute("data-same-box", "yes");
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("");
  await expect(progress).toHaveAttribute("aria-valuetext", "Step 2 of 3");
  await name.fill("Mark");
  await next.click();

  // Question 3: who paid, then create
  await expect(page.getByRole("group", { name: "Who paid the bill?" })).toBeVisible();
  await expect(progress).toHaveAttribute("aria-valuetext", "Step 3 of 3");
  await expect(page.getByRole("button", { name: "Create event" })).toBeVisible();
  await expect(page.getByLabel("Your name in this group")).toHaveCount(0);
  await expectPhoneFriendly(page);

  // Back returns to each earlier question with its answer kept
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByLabel("Your name in this group")).toHaveValue("Mark");
  await expect(page.getByLabel("Your name in this group")).toBeFocused();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByLabel("What’s the occasion?")).toHaveValue("Friday dinner");
  await expect(page.getByLabel("What’s the occasion?")).toBeFocused();

  // Forward again by tapping Next: the cursor stays in the box, so the keyboard would too
  await next.click();
  await expect(page.getByLabel("Your name in this group")).toBeFocused();
  await next.click();
  await page.getByText("Someone else paid").click();
  await page.getByRole("button", { name: "Create event" }).click();
  await expect(page.getByRole("heading", { name: "Event created" })).toBeVisible();
  await ctx.close();
});

test("Join asks one question at a time, catches a bad code early, and a shared link starts at the name", async ({ browser }, testInfo) => {
  const use = testInfo.project.use as object;
  const organizer = await phone(browser, use);
  const created = await post<{ eventId: string; joinCode: string }>(organizer, "/api/events", { title: "Step join", displayName: "Mark" });
  const ctx = await phone(browser, use);
  const page = await ctx.newPage();
  const progress = page.getByRole("progressbar", { name: "Progress" });
  const next = page.getByRole("button", { name: "Next", exact: true });

  // Question 1: the code only, with the way back in for people who joined before
  await page.goto("/join");
  const codeBox = page.getByLabel("Join code", { exact: true });
  await expect(codeBox).toBeFocused();
  await expect(progress).toHaveAttribute("aria-valuetext", "Step 1 of 3");
  await expect(page.getByLabel("Your name in this group")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Use your recovery key" })).toBeVisible();
  await expectPhoneFriendly(page);

  // Empty and too-short codes are caught before moving on
  await next.click();
  await expect(page.getByRole("alert").filter({ hasText: "Paste or type the code from the organizer" })).toBeVisible();
  await codeBox.fill("ABC");
  await next.click();
  await expect(page.getByRole("alert").filter({ hasText: "A join code has 10 letters and numbers, like K7MPQ-2XRTA" })).toBeVisible();

  // A code the server doesn't know comes back to question 1 with its message and the code kept
  await codeBox.fill("ZZZZZ-ZZZZZ");
  await codeBox.evaluate((el) => { el.dataset.sameBox = "yes"; });
  await next.click();
  const nameBox = page.getByLabel("Your name in this group");
  await expect(nameBox).toHaveAttribute("data-same-box", "yes");
  await expect(nameBox).toBeFocused();
  await nameBox.fill("Juan");
  await next.click();
  await expect(page.getByRole("group", { name: "Who paid the bill?" })).toBeVisible();
  await expect(progress).toHaveAttribute("aria-valuetext", "Step 3 of 3");
  await expectPhoneFriendly(page);
  await page.getByRole("button", { name: "Join event" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "That code does not match an open event, so check it with the organizer" })).toBeVisible();
  await expect(codeBox).toHaveValue("ZZZZZ-ZZZZZ");
  await expect(progress).toHaveAttribute("aria-valuetext", "Step 1 of 3");

  // A shared link answers question 1, so it opens at the name; Back shows the code
  await page.goto("/"); // a fresh load, as when the link is tapped in a chat (a hash-only change wouldn't reload /join)
  await page.goto(`/join#code=${created.joinCode}`);
  await expect(progress).toHaveAttribute("aria-valuetext", "Step 2 of 3");
  await expect(nameBox).toBeFocused();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(codeBox).toHaveValue(created.joinCode);
  await expect(codeBox).toBeFocused();
  await next.click();
  await nameBox.fill("Ana");
  await next.click();
  await page.getByRole("button", { name: "Join event" }).click();
  await expect(page.getByRole("heading", { name: "You’re in" })).toBeVisible();
  await ctx.close();
  await organizer.close();
});

test("site Home opens payment confirmation and the refreshed reminder preview", async ({ browser }, testInfo) => {
  const use = testInfo.project.use as object;
  const owner = await phone(browser, use);
  const payer = await phone(browser, use);
  const outsider = await phone(browser, use);
  const { eventId, memberId, joinCode } = await post<{ eventId: string; memberId: string; joinCode: string }>(
    owner, "/api/events", { title: "Dashboard dinner", displayName: "Mark" },
  );
  const eventURL = `/api/events/${eventId}`;
  await post(payer, "/api/events/join", { code: joinCode, displayName: "Anne" });
  await post(owner, `${eventURL}/receipts`, {
    label: "Dinner",
    payerMemberId: memberId,
    payable: "20000",
    equalSplit: true,
    lines: [{ label: "Dinner", quantity: 1, amount: "20000", mode: "SHARED" }],
  });
  const before = await (await owner.request.get(eventURL)).json();
  await post(owner, `${eventURL}/confirm-split`, { expectedFinancialVersion: before.event.financialVersion });
  await post(owner, `${eventURL}/lock`, {});
  await post(owner, `${eventURL}/instructions`, { acceptsCash: true });
  const frozen = await (await owner.request.get(eventURL)).json();
  await post(payer, `/api/edges/${frozen.settlement.edges[0].id}/reports`, { amount: "4000", method: "CASH", idempotencyKey: "dashboard-4000" });

  const anonymous = await outsider.request.get("/api/me/summary");
  expect(await anonymous.json()).toEqual({ balances: [], actions: [] });
  expect(anonymous.headers()["cache-control"]).toContain("no-store");
  const page = await owner.newPage();
  await page.goto("/");
  const balances = page.getByRole("region", { name: "Your balances" });
  await expect(balances.getByText("₱100.00", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /Copy reminder/ })).toHaveCount(0);
  await expectPhoneFriendly(page);
  const confirmation = page.getByRole("link", { name: "Confirm receipt in Dashboard dinner" });
  await expect(confirmation).toHaveAttribute("href", `/e/${eventId}?focus=attention`);
  await confirmation.click();
  await expect(page.getByTestId("event-attention")).toBeFocused();
  await page.getByTestId("next-card").getByRole("button", { name: "Yes, I got it" }).click();
  await expect(page.getByTestId("next-card")).toHaveAttribute("data-next", "waiting");

  await page.goto("/");
  await expect(balances.getByText("₱60.00", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Copy reminder in Dashboard dinner" }).click();
  await expect(page.getByRole("dialog", { name: "Copy reminder for Messenger" })).toBeVisible();
  await expect(page.getByTestId("reminder-preview")).toContainText("PHP 60.00");
  await Promise.all([owner.close(), payer.close(), outsider.close()]);
});
