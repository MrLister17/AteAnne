import { expect, test } from "@playwright/test";
import type { EventView } from "@/server/readmodels/EventViewBuilder";

const iphoneUa = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";

test("preview, recover, retry a selected split, and confirm a payment", async ({ page, browser, baseURL }, testInfo) => {
  await page.addInitScript((userAgent) => {
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
  }, iphoneUa);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.startsWith("/api/events")) writes.push(request.url());
  });
  const coldStart = performance.now();
  await page.goto("/");
  await page.getByRole("link", { name: /^Split one expense/ }).click();
  await expect(page.getByRole("button", { name: "Continue in this browser" })).toHaveCount(0);
  await page.getByLabel("What did you split?").fill("Dinner ₱100.01 with Anne and Mark");
  await page.getByRole("button", { name: "Review split", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Split preview" })).toBeVisible();
  await expect(page.getByText("₱100.01", { exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^Anne\b/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /^Mark\b/ })).toBeChecked();
  await expect(page.getByText("PHP 33.34", { exact: true })).toHaveCount(2);
  await expect(page.getByText("PHP 33.33", { exact: true })).toHaveCount(1);
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

  await page.getByRole("button", { name: "Continue in this browser" }).click();
  await expect(page.getByLabel("Amount", { exact: true })).toHaveValue("100.01");
  await page.getByLabel("Your name", { exact: true }).fill("Dina");
  const firstSave = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/events/quick-split");
  await page.getByRole("button", { name: "Save split", exact: true }).click();
  const saveResponse = await firstSave;
  expect(saveResponse.ok()).toBe(true);
  console.info(`[${testInfo.project.name}] Automated cold first save took ${Math.round(performance.now() - coldStart)} ms`);
  const { eventId, memberId } = await saveResponse.json();
  await expect(page.getByText("Your split is saved", { exact: true })).toBeVisible();
  const key = (await page.getByTestId("recovery-key").textContent())!.trim();
  expect(key).toMatch(/^AA-/);
  await expect(page.getByRole("button", { name: "Open my event" })).toBeDisabled();
  await page.getByLabel("I saved my recovery key somewhere safe").check();
  await page.getByRole("button", { name: "Open my event" }).click();
  await expect(page.getByRole("heading", { name: "Dinner", exact: true })).toBeVisible();

  const installed = await browser.newContext({ ...testInfo.project.use, baseURL });
  const guestPhone = await browser.newContext({ ...testInfo.project.use, baseURL });
  try {
    await installed.addInitScript(() => {
      localStorage.setItem("ateanne.tutorial.v1", "asked");
      Object.defineProperty(navigator, "standalone", { configurable: true, value: true });
    });
    const newPage = await installed.newPage();
    await newPage.goto("/recover");
    await newPage.getByLabel("Personal recovery key").fill(key);
    await newPage.getByRole("button", { name: "Get back into my event" }).click();
    await expect(newPage.getByRole("heading", { name: "Access recovered" })).toBeVisible();
    await newPage.getByLabel("I saved my recovery key somewhere safe").check();
    await newPage.getByRole("button", { name: "Open the event" }).click();
    await expect(newPage.getByRole("heading", { name: "Dinner", exact: true })).toBeVisible();

    const eventApi = `/api/events/${eventId}`;
    const headers = { origin: baseURL! };
    const recovered: EventView = await (await installed.request.get(eventApi)).json();
    expect(recovered.me.memberId).toBe(memberId);
    expect(recovered.receipts).toHaveLength(1);
    const anne = recovered.members.find((member) => member.displayName === "Anne")!;
    const mark = recovered.members.find((member) => member.displayName === "Mark")!;
    const quickSplitPath = new RegExp(`/api/events/${eventId}/quick-split$`);
    let acceptedAt: number | null = null;
    // The write reaches the server, but the first browser response is lost.
    await newPage.route(quickSplitPath, async (route) => {
      try {
        if ((await route.fetch()).ok()) acceptedAt = performance.now();
      } finally {
        await route.abort();
      }
    }, { times: 1 });
    const warmStart = performance.now();
    await newPage.getByRole("link", { name: "Quick split", exact: true }).click();
    await newPage.getByLabel("What did you split?").fill("Tea 10.01 between Anne and Mark");
    await newPage.getByRole("button", { name: "Review split", exact: true }).click();
    await expect(newPage.getByRole("checkbox", { name: /^You\b/ })).not.toBeChecked();
    await expect(newPage.getByRole("checkbox", { name: /^Anne\b/ })).toBeChecked();
    await expect(newPage.getByRole("checkbox", { name: /^Mark\b/ })).toBeChecked();
    let quickPosts = 0;
    newPage.on("request", (request) => { if (request.method() === "POST" && quickSplitPath.test(new URL(request.url()).pathname)) quickPosts++; });
    await newPage.getByRole("button", { name: "Save split", exact: true }).click();
    // The keyed save retries by itself after the lost reply and the server replays it (D72), so nobody has to tap Save again.
    await expect(newPage.getByRole("heading", { name: "Dinner", exact: true })).toBeVisible();
    expect(acceptedAt).not.toBeNull();
    expect(quickPosts).toBe(2);
    console.info(`[${testInfo.project.name}] Automated existing-event save for two took ${Math.round(acceptedAt! - warmStart)} ms`);

    const withTea: EventView = await (await installed.request.get(eventApi)).json();
    expect(withTea.receipts).toHaveLength(2);
    expect(withTea.receipts.find((receipt) => receipt.label === "Tea")?.participantMemberIds).toEqual([anne.id, mark.id]);

    const keyResponse = await installed.request.post(`${eventApi}/members/${anne.id}/access-key`, { headers });
    expect(keyResponse.ok()).toBe(true);
    const { recoveryKey } = await keyResponse.json();
    expect((await guestPhone.request.post("/api/recover", { headers, data: { key: recoveryKey } })).ok()).toBe(true);
    expect((await installed.request.post(`${eventApi}/lock`, { headers })).ok()).toBe(true);
    const locked: EventView = await (await installed.request.get(eventApi)).json();
    expect((await installed.request.post(`${eventApi}/confirm-split`, {
      headers, data: { expectedFinancialVersion: locked.event.financialVersion },
    })).ok()).toBe(true);

    const frozen: EventView = await (await installed.request.get(eventApi)).json();
    expect(frozen.event.phase).toBe("SETTLING");
    expect(Object.fromEntries(frozen.settlement!.positions.map(({ memberId: id, cost }) => [id, cost]))).toEqual({
      [memberId]: "3334", [anne.id]: "3835", [mark.id]: "3833",
    });
    const edge = frozen.settlement!.edges.find(({ from }) => from === anne.id)!;
    const report = await guestPhone.request.post(`/api/edges/${edge.id}/reports`, {
      headers, data: { amount: edge.amount, method: "CASH", idempotencyKey: "quick-split-payment" },
    });
    expect(report.ok()).toBe(true);
    await newPage.reload();
    await newPage.getByTestId("next-card").getByRole("button", { name: "Yes, I got it" }).click();
    await expect.poll(async () => {
      const view: EventView = await (await installed.request.get(eventApi)).json();
      return view.settlement!.edges.find(({ id }) => id === edge.id)?.verified;
    }).toBe("3835");
  } finally {
    await installed.close();
    await guestPhone.close();
  }
});


test("a lost first save never silently changes the key and offers recovery in place", async ({ page, browser, baseURL }, testInfo) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { configurable: true, value: true }));
  const savePath = "/api/events/quick-split";
  let saves = 0;
  let replacements = 0;
  let original!: { eventId: string; memberId: string; recoveryKey: string };
  page.on("request", (req) => {
    if (req.method() !== "POST") return;
    const path = new URL(req.url()).pathname;
    if (path === savePath) saves++;
    if (path.endsWith("/recovery-key")) replacements++;
  });
  await page.route(`**${savePath}`, async (route) => {
    const result = await route.fetch();
    expect(result.ok()).toBe(true);
    original = await result.json();
    await route.abort();
  }, { times: 1 });
  await page.goto("/quick-split");
  await page.getByLabel("What did you split?").fill("Lunch ₱120 with Anne");
  await page.getByRole("button", { name: "Review split", exact: true }).click();
  await page.getByLabel("Your name", { exact: true }).fill("Sam");
  await page.getByRole("button", { name: "Save split", exact: true }).click();
  const replace = page.getByRole("button", { name: "Make a replacement key" });
  await expect(replace).toBeVisible();
  await expect(page.getByTestId("recovery-key")).toHaveCount(0);
  expect(saves).toBe(2);
  expect(replacements).toBe(0);
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("stop working");
    await dialog.dismiss();
  });
  await replace.click();
  expect(replacements).toBe(0);
  await expect(page.getByRole("button", { name: "Open my event" })).toBeEnabled();
  await page.route("**/recovery-key", async (route) => {
    const result = await route.fetch();
    expect(result.ok()).toBe(true);
    await route.abort();
  }, { times: 1 });
  page.once("dialog", (dialog) => dialog.accept());
  await replace.click();
  await expect(page.getByText(/Your key may have changed/)).toBeVisible();
  await expect(page.getByText(/If you already saved a key/)).toHaveCount(0);
  await expect(page.getByTestId("recovery-key")).toHaveCount(0);
  expect(replacements).toBe(1);
  page.once("dialog", (dialog) => dialog.accept());
  await replace.click();
  await expect(page.getByText(/Your key already changed/)).toBeVisible();
  await expect(page.getByText(/If you already saved a key/)).toHaveCount(0);
  expect(replacements).toBe(2);
  await expect(page.getByTestId("recovery-key")).toHaveCount(0);
  page.once("dialog", (dialog) => dialog.accept());
  await replace.click();
  const key = page.getByTestId("recovery-key");
  await expect(key).toHaveText(/^AA-/);
  const fresh = (await key.textContent())!.trim();
  expect(fresh).not.toBe(original.recoveryKey);
  expect(replacements).toBe(3);
  await expect(page.getByRole("button", { name: "Open my event" })).toBeDisabled();
  const phone = await browser.newContext({ ...testInfo.project.use, baseURL });
  try {
    const recover = (value: string) => phone.request.post("/api/recover", { headers: { origin: baseURL! }, data: { key: value } });
    expect((await recover(original.recoveryKey)).ok()).toBe(false);
    const success = await recover(fresh);
    expect(success.ok()).toBe(true);
    const view: EventView = await (await phone.request.get(`/api/events/${original.eventId}`)).json();
    expect(view.me.memberId).toBe(original.memberId);
    expect(view.receipts).toHaveLength(1);
  } finally {
    await phone.close();
  }
});

test("the sample split can be edited without accessing or saving an event", async ({ page }) => {
  const eventRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/events")) eventRequests.push(request.url());
  });
  await page.goto("/quick-split?demo=1");
  await expect(page.getByRole("heading", { name: "Try a sample split" })).toBeVisible();
  await expect(page.getByText("₱800.00", { exact: true })).toHaveCount(3);
  await page.getByRole("checkbox", { name: /^Anne/ }).uncheck();
  await expect(page.getByText("₱1,200.00", { exact: true })).toHaveCount(2);
  await page.getByLabel("Dinner total (PHP)").fill("100.01");
  await expect(page.getByText("₱50.01", { exact: true })).toBeVisible();
  await expect(page.getByText("₱50.00", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save split" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Start my own split" })).toHaveAttribute("href", "/quick-split");
  expect(eventRequests).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});
