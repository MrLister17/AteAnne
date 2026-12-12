import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import sharp from "sharp";
import type { EventView } from "@/server/readmodels/EventViewBuilder";

const origin = "http://localhost:3100";
async function post<T = { ok: boolean }>(ctx: BrowserContext, url: string, data: unknown): Promise<T> {
  const response = await ctx.request.post(url, { headers: { origin }, data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}
async function tab(page: Page, name: string) {
  await page.getByRole("navigation", { name: "Event sections" }).getByRole("button", { name: new RegExp(`^${name}(?: needs your attention)?$`) }).click();
}

test("corrects a reported bill and shows a return transfer with original payment history", async ({ browser }, testInfo) => {
  const mark = await browser.newContext({ ...(testInfo.project.use as object) });
  const juan = await browser.newContext({ ...(testInfo.project.use as object) });
  for (const ctx of [mark, juan]) await ctx.addInitScript(() => { localStorage.setItem("ateanne.tutorial.v1", "asked"); sessionStorage.setItem("ateanne.install.browser.v1", "1"); });
  const created = await post<{ eventId: string; memberId: string; joinCode: string }>(mark, "/api/events", { title: "Correction dinner", displayName: "Mark" });
  const joined = await post<{ memberId: string }>(juan, "/api/events/join", { code: created.joinCode, displayName: "Juan" });
  const eventPath = `/api/events/${created.eventId}`;
  const view = async (ctx = mark): Promise<EventView> => (await ctx.request.get(eventPath)).json();
  const receipt = await post<{ receiptId: string }>(mark, `${eventPath}/receipts`, { label: "Dinner", payerMemberId: created.memberId, payable: "10000", lines: [{ label: "Shared meal", quantity: 1, amount: "10000", mode: "SHARED" }], adjustments: [] });
  void receipt; // Mark saved it as the payer: that already counts as "I paid"
  for (const ctx of [mark, juan]) {
    const response = await ctx.request.patch(`${eventPath}/me`, { headers: { origin }, data: { entryComplete: true } });
    expect(response.ok()).toBe(true);
  }
  await post(mark, `${eventPath}/lock`, {}); // "Everyone's here"
  const claims = async (ctx: BrowserContext, none = false) => {
    const v = await view(ctx);
    const r = v.receipts[0];
    const response = await ctx.request.put(`/api/receipts/${r.id}/claims`, { headers: { origin }, data: { receiptVersion: r.version, expectedClaimVersion: v.me.claimVersion, status: none ? "none" : "finish", claims: none ? [] : r.lines.map((l) => ({ lineId: l.id, units: 1 })) } });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await claims(mark);
  await claims(juan); // the last answer freezes the bill by itself
  expect((await view()).event.phase).toBe("SETTLING");
  const initial = (await view()).settlement!;
  const report = await post<{ reportId: string }>(juan, `/api/edges/${initial.edges[0].id}/reports`, { amount: "5000", method: "CASH", idempotencyKey: "e2e-correction-paid" });
  await post(mark, `/api/payments/${report.reportId}/verify`, {});

  const qr = await sharp({ create: { width: 200, height: 200, channels: 3, background: "#000" } }).png().toBuffer();
  const upload = await juan.request.post(`${eventPath}/assets`, {
    headers: { origin },
    multipart: { kind: "QR", file: { name: "sample.png", mimeType: "image/png", buffer: qr }, acceptsCash: "true" },
  });
  expect(upload.ok(), await upload.text()).toBe(true);
  const markPage = await mark.newPage();
  await markPage.goto(`/e/${created.eventId}`);
  // Rarely needed: one tap behind a plainly worded row on Home (D48).
  await expect(markPage.getByRole("button", { name: "Correct the bill" })).toBeHidden();
  await markPage.getByText("Something wrong with the bill?", { exact: true }).click();
  await expect(markPage.getByRole("button", { name: "Correct the bill" })).toBeVisible();
  const correct = markPage.getByRole("button", { name: "Correct the bill", exact: true });
  const sheet = markPage.getByRole("dialog", { name: "Correct the bill" });
  const reason = sheet.getByLabel("Reason", { exact: true });
  const reopen = sheet.getByRole("button", { name: "Reopen the bill" });
  let attempts = 0;
  markPage.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith(`${eventPath}/phase`)) attempts++;
  });
  await correct.focus();
  await correct.press("Enter");
  await expect(reopen).toBeDisabled();
  await expect(reason).toHaveAttribute("maxlength", "300");
  await reason.fill("  ab ");
  await expect(reopen).toBeDisabled();
  await markPage.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(correct).toBeFocused();
  expect(attempts).toBe(0);
  await correct.click();
  await expect(reason).toHaveValue("");
  await reason.fill("Juan did not eat this meal");
  await markPage.route(`**${eventPath}/phase`, (route) => route.fulfill({
    status: 409, json: { error: { code: "busy", message: "Try again in a moment" } },
  }), { times: 1 });
  await reopen.click();
  await expect(sheet.getByRole("alert")).toContainText("Try again in a moment");
  await expect(reason).toHaveValue("Juan did not eat this meal");
  await reopen.click();
  await expect(sheet).toBeHidden();
  expect(attempts).toBe(2);
  // Back to "Add & claim"; a corrected bill waits for the organizer instead of re-freezing by itself.
  await expect(markPage.getByText("Step 1 of 3 · Add & claim")).toBeVisible();
  await expect(markPage.getByText("Fix the bill, then freeze it again")).toBeVisible();
  await claims(juan, true);
  await markPage.reload();
  await expect(markPage.getByText("Step 1 of 3 · Add & claim")).toBeVisible();
  await expect(markPage.getByTestId("next-status")).toHaveText("Bill fixed?");
  await markPage.getByRole("button", { name: "Freeze the corrected bill", exact: true }).click();
  await expect(markPage.getByText("Step 2 of 3 · Pay")).toBeVisible();
  const corrected = (await view()).settlement!;
  expect(corrected.edges).toHaveLength(1);
  expect(corrected.edges[0]).toMatchObject({ from: created.memberId, to: joined.memberId, amount: "5000" });
  await expect(markPage.getByTestId("next-status")).toHaveText("Give back PHP 50.00 to Juan");
  await markPage.getByRole("button", { name: "Give money back", exact: true }).click();
  await expect(markPage.getByText("Earlier payments are included")).toBeVisible();
  await markPage.locator("summary").getByText("Earlier payments (1)", { exact: true }).click();
  await expect(markPage.getByText("Confirmed received — included in this bill", { exact: false })).toBeVisible();
  await expect(markPage.getByText("Give back PHP 50.00 to Juan", { exact: true })).toBeVisible();
  await expect(markPage.getByRole("button", { name: "I sent PHP 50.00", exact: true })).toBeVisible();
  const payByQr = markPage.getByRole("button", { name: "Pay by QR", exact: true });
  await expect(payByQr).toBeVisible();
  // A pending return should not ask for the same amount twice. A partial
  // confirmation keeps the return wording and asks only for the remainder.
  const partial = await post<{ reportId: string }>(mark, `/api/edges/${corrected.edges[0].id}/reports`, { amount: "1000", method: "CASH", idempotencyKey: "e2e-partial-return" });
  await markPage.reload();
  await tab(markPage, "Pay");
  await expect(markPage.getByText("Money back to Juan", { exact: true })).toBeVisible();
  await expect(markPage.getByText("Give back PHP 50.00 to Juan", { exact: true })).toBeHidden();
  await expect(payByQr).toBeHidden();
  await tab(markPage, "People");
  await markPage.getByRole("button", { name: "Your profile & access", exact: true }).click();
  await markPage.getByRole("button", { name: "Show my amount in big text" }).click();
  await expect(markPage.getByTestId("person-screen")).toContainText("Sent back to Juan");
  await expect(markPage.getByTestId("person-amount")).toHaveText("PHP 10.00");
  await post(juan, `/api/payments/${partial.reportId}/verify`, {});
  await markPage.reload();
  await tab(markPage, "Pay");
  await expect(markPage.getByText("Give back PHP 40.00 to Juan", { exact: true })).toBeVisible();
  await expect(payByQr).toBeVisible();
  // Only the recipient can undo a confirmation, and the original report is still visible.
  await markPage.locator("summary").filter({ hasText: "See payments" }).first().click();
  await expect(markPage.getByRole("button", { name: "I confirmed this by mistake" })).toHaveCount(0);
  const juanPage = await juan.newPage();
  await juanPage.goto(`/e/${created.eventId}`);
  await tab(juanPage, "Pay");
  await juanPage.locator("summary").filter({ hasText: "See payments" }).first().click();
  await juanPage.getByRole("button", { name: "I confirmed this by mistake" }).click();
  const undo = juanPage.getByRole("dialog", { name: "Undo confirmation" });
  await expect(undo).toContainText("does not refund money");
  await expect(undo.getByLabel("Reason")).toHaveAttribute("maxlength", "200");
  await undo.getByLabel("Reason").fill("  Wrong confirmation  ");
  await undo.getByRole("button", { name: "Undo confirmation" }).click();
  await expect(undo).toBeHidden();
  await expect(juanPage.getByText("Undone by Juan: Wrong confirmation")).toBeVisible();
  expect((await view()).settlement!.edges[0]).toMatchObject({ outstanding: "5000", verified: "0" });
  await mark.close();
  await juan.close();
});
