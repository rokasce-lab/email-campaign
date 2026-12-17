import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { campaignUrl, choose, signIn } from "./helpers";

/**
 * The inbox test from start to end, against the fake workspace in
 * e2e/fake-braze.mjs: no request leaves the machine. One inbox is refused by
 * Braze and one gets no answer; the rest are accepted.
 */
const EMAIL_ONLY = "Renewal_EarlyRenewal-26Q4_LT";
const SHOTS = "/tmp/claude-501/s/327950923390/scratchpad/inbox-test";
const INBOXES = [
  { label: "Gmail", externalId: "e2e-gmail" },
  { label: "Outlook", externalId: "e2e-outlook" },
  { label: "Refused", externalId: "e2e-refused" },
  { label: "Broken", externalId: "e2e-broken" },
];

test("an admin adds test inboxes, then a test is sent, recorded, counted and its subject used", async ({ page }) => {
  fs.mkdirSync(SHOTS, { recursive: true });
  await signIn(page, "admin");
  await page.goto("/admin#braze");
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Test inboxes" }) });
  for (const [i, inbox] of INBOXES.entries()) {
    await card.getByRole("button", { name: "Add a test inbox" }).click();
    await card.getByRole("textbox", { name: "Inbox name" }).nth(i).fill(inbox.label);
    await card.getByRole("textbox", { name: "Braze external ID" }).nth(i).fill(inbox.externalId);
    await card.getByRole("textbox", { name: "Inbox email" }).nth(i).fill(`${inbox.externalId}@example.com`);
  }
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card.getByText("Saved.")).toBeVisible();

  const base = await campaignUrl(page, EMAIL_ONLY);
  await page.goto(`${base}/assemble`);
  const panel = page.getByRole("region", { name: "Inbox test" });
  await expect(panel.getByText("Optional. It never blocks the upload or the export.")).toBeVisible();
  await choose(page, panel.locator("#inbox-test-email"), "Main");
  const send = panel.getByRole("button", { name: "Send test" });
  await expect(send).toBeDisabled();
  await expect(panel.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expect(panel.getByText("0 subjects × 0 preheaders × 0 inboxes = 0 emails")).toBeVisible();
  await panel.screenshot({ path: `${SHOTS}/before.png` });

  const subjects = panel.getByRole("group", { name: "Subjects" }).getByRole("checkbox");
  await subjects.nth(0).click();
  await subjects.nth(1).click();
  await panel.getByRole("group", { name: "Preheaders" }).getByRole("checkbox").first().click();
  for (const inbox of INBOXES) await panel.getByRole("checkbox", { name: new RegExp(`^${inbox.label} `) }).click();
  await expect(panel.getByText("2 subjects × 1 preheader × 4 inboxes = 8 emails")).toBeVisible();
  await expect(panel.getByText("from E2E fake Braze")).toBeVisible();

  await send.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("2 subjects × 1 preheader × 4 inboxes = 8 emails, from E2E fake Braze as E2E <e2e@example.com>.");
  await dialog.getByRole("button", { name: "Send 8 emails" }).click();
  await expect(panel.getByRole("status").filter({ hasText: "4 accepted by Braze, 2 failed, 2 unknown" })).toBeVisible({ timeout: 60_000 });

  const run = panel.getByRole("group", { name: "Inbox test of Main" });
  const rows = run.getByRole("table", { name: "Test emails" }).getByRole("row");
  await expect(rows.filter({ hasText: "Accepted by Braze" })).toHaveCount(4);
  await expect(rows.filter({ hasText: "The user is unsubscribed" })).toHaveCount(2);
  await expect(rows.filter({ hasText: "It may have been sent." })).toHaveCount(2);
  await expect(panel).not.toContainText(/deliver/i);

  const gmail = rows.filter({ hasText: "Gmail" }).first();
  await choose(page, gmail.getByRole("combobox"), "Promotions");
  await expect(gmail.getByText("Saved")).toBeVisible();
  const note = gmail.getByRole("textbox", { name: "Note for Gmail" });
  await note.fill("Under the Deals tab");
  await note.press("Enter");
  await expect(gmail.getByText("Saved")).toBeVisible();

  await page.reload();
  const again = page.getByRole("region", { name: "Inbox test" }).getByRole("group", { name: "Inbox test of Main" });
  const kept = again.getByRole("table", { name: "Test emails" }).getByRole("row").filter({ hasText: "Gmail" }).first();
  await expect(kept.getByRole("textbox", { name: "Note for Gmail" })).toHaveValue("Under the Deals tab");
  await expect(kept.getByText("Recorded by")).toBeVisible();
  const bySubject = again.getByRole("table", { name: "By subject", exact: true });
  const first = bySubject.getByRole("row").nth(1);
  // Primary, Promotions, Spam, Not received, Not checked, Failed.
  await expect(first.getByRole("cell").nth(2)).toHaveText("1");
  await expect(first.getByRole("cell").nth(6)).toHaveText("1");
  await expect(again.getByRole("table", { name: "By subject and preheader" })).toBeVisible();
  await page.getByRole("region", { name: "Inbox test" }).screenshot({ path: `${SHOTS}/after.png` });

  // The second subject is not the one in use: using it reopens the copy and, for an admin, picks it.
  const second = bySubject.getByRole("row").nth(2);
  await expect(bySubject.getByRole("row").nth(1).getByText("In use")).toBeVisible();
  await second.getByRole("button", { name: "Use this subject" }).click();
  await expect(page.getByRole("dialog")).toContainText("This reopens the copy and voids the copy sign-off.");
  await page.getByRole("dialog").getByRole("button", { name: "Reopen the copy and use it" }).click();
  await expect(second.getByRole("status")).toContainText("is now the subject");
  await page.reload();
  const after = page.getByRole("region", { name: "Inbox test" });
  await expect(after.getByText(/A test can be sent at the Output step/)).toBeVisible();
  await expect(after.getByRole("table", { name: "By subject", exact: true }).getByRole("row").nth(2).getByText("In use")).toBeVisible();
  await expect(page.getByText("out of date").first()).toBeVisible();

  // Back as the other specs expect it: signed off, at Output and assembled.
  await page.getByRole("button", { name: "Sign off the copy" }).click();
  const confirmSignOff = page.getByRole("dialog").getByRole("button", { name: /sign off/i });
  if (await confirmSignOff.isVisible().catch(() => false)) await confirmSignOff.click();
  await page.waitForURL(/\/assemble/);
  await page.goto(`${base}/assemble`);
  const assembled = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/assemble"));
  await page.getByRole("button", { name: "Assemble HTML" }).click();
  await assembled;
  await page.reload();
  await expect(page.getByText("out of date")).toHaveCount(0);
});
