import { expect, test, type Page } from "@playwright/test";
import { campaignUrl, choose, db, signIn } from "./helpers";

/** The demo campaign at Copywriter review: two emails, one open comment on the Reminder's header. */
const IN_REVIEW = "Renewal_Upgrade-Complete_LT";

async function openCopy(page: Page, name: string): Promise<void> {
  await page.goto(`${await campaignUrl(page, name)}/copy`);
  await expect(page.getByRole("heading", { name: "What’s left on the copy" })).toBeVisible();
}

const reminderNav = (page: Page) => page.getByRole("complementary").getByRole("button").filter({ hasText: "1 ●" });
const row = (page: Page, label: string) => page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: new RegExp(`^${label}`) }) });

test("v3 #12: the Step 3 disclaimer has Other… pointing to the admin library and keeps the picked value", async ({ page }) => {
  await signIn(page, "copy");
  await openCopy(page, IN_REVIEW);
  const select = page.locator("#copy-disclaimer");
  await expect(select).not.toHaveText("");
  const before = (await select.textContent()) ?? "";

  await choose(page, select, "Other…");
  const note = page.getByRole("status").filter({ hasText: "Legal wording is not typed here." });
  await expect(note).toBeVisible();
  await expect(note.getByRole("link", { name: "Admin → Email output → Disclaimer library" })).toHaveAttribute("href", "/admin#email");
  await expect(note).toContainText("The disclaimer above is unchanged.");
  await expect(select, "the dropdown still shows the earlier pick").toHaveText(before);

  await page.context().clearCookies();
  await signIn(page, "admin");
  await page.goto("/admin#email");
  await expect(page.getByRole("heading", { name: "Disclaimer library" })).toBeVisible();
});

test("v3 #13a: an open comment on an older version still counts in Revise with comments", async ({ page }) => {
  await signIn(page, "copy");
  await openCopy(page, IN_REVIEW);
  const revise = page.getByRole("button", { name: /^Revise with comments \(\d+\)$/ });
  await expect(revise).toHaveText("Revise with comments (1)");

  await reminderNav(page).click();
  await expect(row(page, "Header")).toContainText("Can the header say it ends today");
  const preheader = row(page, "Pre-header");
  await preheader.getByRole("button", { name: "Edit" }).click();
  await preheader.getByRole("textbox").fill("Every new feature, one plan, today only.");
  await preheader.getByRole("button", { name: "Save" }).click();
  await expect(preheader).toContainText("Every new feature, one plan, today only.");
  const openComments = () => {
    const conn = db();
    try {
      return conn
        .prepare(
          `select cv.version_no as commented, (select max(version_no) from content_versions where content_item_id = cv.content_item_id) as latest
           from comments c join content_versions cv on cv.id = c.target_id
           where c.campaign_id = (select id from campaigns where name = ?) and c.resolved_at is null`,
        )
        .all(IN_REVIEW);
    } finally {
      conn.close();
    }
  };
  await expect.poll(openComments, { message: "one open comment, made on an older version than the latest" }).toEqual([{ commented: 1, latest: 2 }]);

  await page.reload();
  await expect(revise, "the comment made on v1 still counts").toHaveText("Revise with comments (1)");
  await reminderNav(page).click();
  await expect(row(page, "Header")).toContainText("Can the header say it ends today");
});

test("v3 #14a: the comments panel says the copywriter sees open comments", async ({ page }) => {
  await signIn(page, "retention");
  await openCopy(page, IN_REVIEW);
  await page.getByRole("button", { name: "Comments", exact: true }).or(page.getByRole("tab", { name: "Comments" })).first().click();
  await expect(page.getByText(/the copywriter\s+sees open comments even if you do not revise/)).toBeVisible();
});

test("v3 #14b: clicking a channel in the left nav scrolls its card into view and rings it", async ({ page }) => {
  await signIn(page, "retention");
  await openCopy(page, "V-Renewal-AllChannels-26Q4-December-2y81.36");
  const card = page.locator("#block-ucp_banner");
  await expect(card).not.toBeInViewport();
  await page.getByRole("complementary").getByRole("button", { name: /^UCP BANNER/ }).first().click();
  await expect(card).toBeInViewport();
  // Every card has a shadow; the ring is the solid 2px edge drawn on top of it.
  const ring = /0px 0px 0px 2px/;
  await expect
    .poll(() => card.evaluate((el) => getComputedStyle(el).boxShadow), { message: "the picked card has a ring" })
    .toMatch(ring);
  const email = page.locator("#block-email");
  expect(await email.evaluate((el) => getComputedStyle(el).boxShadow), "other cards have no ring").not.toMatch(ring);
});

test("v3 #15: a hint above the send checkboxes says what ticking does", async ({ page }) => {
  await signIn(page, "copy");
  await openCopy(page, IN_REVIEW);
  const hint = page.getByText("Tick sends to redo them with Regenerate selected.");
  const box = page.getByRole("checkbox", { name: "Select Main for regenerating" });
  await expect(box).toBeVisible();
  const [h, b] = [await hint.boundingBox(), await box.boundingBox()];
  expect(h!.y, "the hint sits above the checkboxes").toBeLessThan(b!.y);
});

test("v3 #13b: Rewrite with AI shows Rewriting… and the seconds on that line", async ({ page }) => {
  await signIn(page, "copy");
  await openCopy(page, IN_REVIEW);
  const closing = row(page, "Closing");
  await closing.getByRole("button", { name: "Rewrite with AI" }).click();
  await closing.getByRole("textbox").fill("Say it ends in three days");
  await closing.getByRole("button", { name: "Regenerate" }).click();
  const note = closing.getByRole("status").filter({ hasText: "Rewriting…" });
  await expect(note).toBeVisible();
  await expect(note).toHaveText(/Rewriting… [1-9]\d*s/, { timeout: 10_000 });
  await expect(row(page, "Opening").getByText("Rewriting…"), "only that line says so").toHaveCount(0);
});
