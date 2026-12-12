import { expect, test } from "@playwright/test";

test("only the open Activity sheet requests history, and a failed read can be retried", async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    localStorage.setItem("ateanne.tutorial.v1", "asked");
    sessionStorage.setItem("ateanne.install.browser.v1", "1");
  });
  const headers = { origin: baseURL! };
  const created = await page.request.post("/api/events", { headers, data: { title: "Activity dinner", displayName: "Ana" } });
  expect(created.ok()).toBe(true);
  const { eventId } = await created.json();
  const path = `/api/events/${eventId}/activity`;
  let reads = 0;
  let failing = true;
  await page.route(`**${path}`, async (route) => {
    reads++;
    if (failing) return route.fulfill({ status: 500, json: { error: { code: "failed", message: "Try again" } } });
    return route.continue();
  });
  await page.goto(`/e/${eventId}`);
  await page.getByRole("navigation", { name: "Event sections" }).getByRole("button", { name: "People", exact: true }).click();
  const row = page.getByRole("button", { name: "Activity", exact: true });
  await expect(row).toBeVisible();
  expect(reads).toBe(0);
  await row.click();
  const sheet = page.getByRole("dialog", { name: "Activity", exact: true });
  await expect(sheet.getByRole("alert")).toHaveText("Couldn’t load activity");
  const initialAttempts = reads;
  failing = false;
  await sheet.getByRole("button", { name: "Try again" }).click();
  await expect(sheet.getByText(/created the event/)).toBeVisible();
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(row).toBeFocused();
  expect((await page.request.post(`/api/events/${eventId}/guests`, { headers, data: { displayName: "Mia" } })).ok()).toBe(true);
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("button", { name: /^View Mia\b/ })).toBeVisible();
  expect(reads).toBe(initialAttempts + 1);
  await row.click();
  await expect(sheet.getByText(/added someone without a phone/)).toBeVisible();
  expect(reads).toBe(initialAttempts + 2);
});
