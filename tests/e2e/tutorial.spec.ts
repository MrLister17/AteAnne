/** The optional walkthrough never gates a first visit. */
import { expect, test } from "@playwright/test";
import { TUTORIAL_STEPS } from "../../src/ui/tutorial/steps";

test("Home offers the walkthrough without blocking the first action and the help button reopens it", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("dialog", { name: "First time here?" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Split one expense/ })).toBeVisible();
  await page.getByRole("button", { name: /Tutorial: how to use Hatian/ }).first().click();

  const tour = page.getByRole("dialog", { name: "How to use Hatian" });
  for (const [n, step] of TUTORIAL_STEPS.entries()) {
    await expect(tour.getByText(`Step ${n + 1} of ${TUTORIAL_STEPS.length}`)).toBeVisible();
    await expect(tour.getByRole("heading", { name: step.title })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    if (["start", "receipts", "claim", "confirm"].includes(step.id)) await page.screenshot({ path: `test-results/screens/12-tutorial-${step.id}.png`, animations: "disabled" });
    if (n < TUTORIAL_STEPS.length - 1) await tour.getByRole("button", { name: "Next" }).click();
  }
  await expect(tour.getByRole("link", { name: /^Split an itemized receipt/ })).toBeVisible();
  await tour.getByRole("button", { name: "Got it" }).click();
  await expect(tour).toBeHidden();

  // Not asked again on the next visit.
  await page.reload();
  await expect(page.getByRole("link", { name: /^Split an itemized receipt/ })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "First time here?" })).toHaveCount(0);

  // Tutorial button reopens it from step 1; Back works; Escape closes.
  await page.getByRole("button", { name: /Tutorial: how to use Hatian/ }).first().click();
  await expect(tour.getByText(`Step 1 of ${TUTORIAL_STEPS.length}`)).toBeVisible();
  await tour.getByRole("button", { name: "Next" }).click();
  await tour.getByRole("button", { name: "Back" }).click();
  await expect(tour.getByText(`Step 1 of ${TUTORIAL_STEPS.length}`)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tour).toBeHidden();
});

test("a fresh invite opens without an onboarding modal", async ({ page }) => {
  await page.goto("/join");
  await expect(page.getByRole("heading", { name: "Join with a code" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goto("/new");
  await expect(page.getByRole("heading", { name: "Split an itemized receipt" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
