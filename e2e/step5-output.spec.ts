import fs from "node:fs";
import JSZip from "jszip";
import sharp from "sharp";
import { expect, test, type Page } from "@playwright/test";
import { campaignIdOf, campaignUrl, db, setDetail, signIn } from "./helpers";

const ALL_CHANNELS = "V-Renewal-AllChannels-26Q4-December-2y81.36";
const EMAIL_ONLY = "Renewal_EarlyRenewal-26Q4_LT";
const TERMS = { label: "Terms and Conditions", url: "https://nordvpn.com/terms-of-service/" };
const TOKEN = `[REDACTED]`;

const imageCard = (page: Page, heading: string) =>
  page.locator(".card").filter({ has: page.getByRole("heading", { name: heading, level: 3, exact: true }) });

/** Assembles the emails again and reloads, so the page shows the new bytes. */
async function assemble(page: Page): Promise<void> {
  const done = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/assemble"));
  await page.getByRole("button", { name: "Assemble HTML" }).click();
  await done;
  await expect(page.getByRole("button", { name: "Assemble HTML" })).toBeEnabled();
  await page.reload();
}

test("v3 #11 (copy): a link token renders as a link in the Step 5 email and as words in the push", async ({ page }) => {
  await signIn(page, "retention");
  const base = await campaignUrl(page, ALL_CHANNELS);
  const id = campaignIdOf(base);

  // Seeds directly: the campaign is past Step 1 and its copy is signed off, so the
  // link goes into its details and brief fact sheet (as saving Step 1 would put it), and the
  // token into the Main send's email and push, in the database.
  setDetail(id, "links", [TERMS]);
  const conn = db();
  conn
    .prepare(
      `update brief_versions set payload = json_insert(payload, '$.facts.urls[#]', json(?))
       where id = (select current_version_id from briefs where campaign_id = ?)`,
    )
    .run(JSON.stringify({ key: "terms_and_conditions_url", url: TERMS.url, label: TERMS.label }), id);
  conn
    .prepare(
      `update content_versions set payload = json_set(payload, '$.body.closing.text', json_extract(payload, '$.body.closing.text') || ?)
       where id in (select current_version_id from content_items where campaign_id = ? and touchpoint_key = 'main' and channel = 'email')`,
    )
    .run(` See the ${TOKEN}.`, id);
  conn
    .prepare(
      `update content_versions set payload = json_set(payload, '$.body.text', json_extract(payload, '$.body.text') || ?)
       where id in (select current_version_id from content_items where campaign_id = ? and touchpoint_key = 'main' and channel = 'push')`,
    )
    .run(` See the ${TOKEN}.`, id);
  conn.close();

  await page.goto(`${base}/assemble`);
  await assemble(page);
  await page.getByRole("complementary", { name: "Assembled emails" }).getByRole("button", { name: /^Main/ }).click();
  const email = page.frameLocator('iframe[title="Email preview"]');
  await expect(email.getByRole("link", { name: TERMS.label })).toHaveAttribute("href", TERMS.url);
  await expect(email.locator("body")).not.toContainText("terms_and_conditions_url");

  await page.goto(`${base}/copy`);
  await page.getByRole("button", { name: "Preview this send" }).first().click();
  const apps = page.getByRole("region", { name: "App messages" });
  const push = apps.getByRole("listitem").filter({ hasText: /^Push/i }).first();
  await expect(push).toContainText(`See the ${TERMS.label}.`);
  await expect(push).not.toContainText("terms_and_conditions_url");
  await expect(push).not.toContainText("](");
});

test("v3 #18: an image card shows an open Braze URL box with no public asset host, and a saved URL with Edit", async ({ page }) => {
  await signIn(page, "design");
  await page.goto(`${await campaignUrl(page, ALL_CHANNELS)}/visuals`);
  await expect(page.getByText(/No public asset host is configured/)).toBeVisible();
  const hero = imageCard(page, "Hero image");
  const box = hero.getByRole("textbox", { name: "Braze URL" });
  await expect(box, "the box is open without a click").toBeVisible();
  const url = "https://braze-images.example/e2e-hero-1200x675.png";
  await box.fill(url);
  await hero.getByRole("button", { name: "Save URL" }).click();
  await expect(hero.getByText("Braze URL:")).toBeVisible();
  await expect(hero.getByRole("link", { name: url })).toHaveAttribute("href", url);
  await expect(hero.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
  await expect(box).toHaveCount(0);
});

test("v3 #19: a modal with a Standard visual gets a 1200×900 image slot; the approved image downloads and is exported", async ({ page }, info) => {
  await signIn(page, "retention");
  const base = await campaignUrl(page, ALL_CHANNELS);
  await page.goto(`${base}/visuals`);
  await expect(page.getByRole("heading", { name: "Modal/Fullscreen" })).toBeVisible();
  await expect(page.getByText("The modal visual needs an image (1200×900).")).toBeVisible();
  await page
    .getByRole("status")
    .filter({ hasText: "The modal visual needs an image (1200×900)." })
    .getByRole("button", { name: "Create the slot" })
    .click();
  const card = imageCard(page, "Modal visual");
  await expect(card.getByText("Modal visual · 1200×900")).toBeVisible();

  const png = info.outputPath("modal-1200x900.png");
  await sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 40, g: 90, b: 200 } } }).png().toFile(png);
  await card.locator("input[type=file]").setInputFiles(png);
  await card.getByRole("textbox", { name: "Alt text (required)" }).fill("A blue modal visual");
  await card.getByRole("button", { name: "Upload" }).click();
  await expect(card.getByText(/v1 · 1200×900/)).toBeVisible();
  await card.getByRole("button", { name: "Approve this image" }).click();
  await expect(card.getByText("Approved", { exact: true }).first()).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent("download"), card.getByRole("link", { name: "Download" }).first().click()]);
  const meta = await sharp(fs.readFileSync(await download.path())).metadata();
  expect([meta.width, meta.height], "the downloaded file is the approved 1200×900 image").toEqual([1200, 900]);

  await page.goto(`${base}/assemble`);
  await assemble(page);
  const [zipped] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download all (.zip)" }).click()]);
  const zip = await JSZip.loadAsync(fs.readFileSync(await zipped.path()));
  const images = Object.keys(zip.files).filter((f) => f.startsWith("images/"));
  const modal = images.filter((f) => /modal/i.test(f));
  expect(modal, `images/ holds the modal visual (images/: ${images.join(", ")})`).toHaveLength(1);
  const exported = await sharp(await zip.file(modal[0]!)!.async("nodebuffer")).metadata();
  expect([exported.width, exported.height]).toEqual([1200, 900]);
});

test("v3 #17: Step 5 findings link to the step that fixes them; the CTA URL one opens details?focus=ctaUrl", async ({ page }) => {
  await signIn(page, "retention");
  const base = await campaignUrl(page, EMAIL_ONLY);
  await page.goto(`${base}/assemble`);
  await expect(page.getByRole("heading", { name: "Validation report" })).toBeVisible();
  const fixes = page.getByRole("link", { name: /^Fix in Step \d · / });
  await expect(fixes.first()).toBeVisible();
  const cta = page.getByRole("link", { name: "Fix in Step 1 · CTA URL" }).first();
  await expect(cta).toHaveAttribute("href", `${base}/details?focus=ctaUrl`);
  await cta.click();
  await page.waitForURL(`**${base}/details?focus=ctaUrl`);
  await expect(page.locator("#spec-ctaUrl")).toBeVisible();
});

test("v3 #16: each email uploaded to Braze gets an Open in Braze link to the list filtered to its template", async ({ page }) => {
  // Braze here is the fake workspace in e2e/fake-braze.mjs; no request leaves the machine.
  await signIn(page, "retention");
  await page.goto(`${await campaignUrl(page, EMAIL_ONLY)}/assemble`);
  const braze = page.getByRole("region", { name: "Braze and reporting" });
  await expect(braze.getByRole("heading", { name: "E2E fake Braze" })).toBeVisible();
  await braze.getByRole("button", { name: "Upload emails" }).click();
  const open = braze.getByRole("link", { name: "Open in Braze" });
  await expect(open.first()).toBeVisible({ timeout: 60_000 });
  const hrefs = await open.evaluateAll((links) => links.map((a) => a.getAttribute("href")));
  expect(hrefs.length).toBeGreaterThan(0);
  for (const href of hrefs)
    expect(href).toMatch(/^https:\/\/dashboard-e2e\.braze\.com\/engagement\/templates_and_media\/email_templates\?.*globalFilter=/);
});
