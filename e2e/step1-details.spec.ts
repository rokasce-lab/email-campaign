import { expect, test } from "@playwright/test";
import { campaignIdOf, campaignUrl, choose, db, field, fillMandatory, newCampaign, pick, setDetail, signIn } from "./helpers";

test.beforeEach(async ({ page }) => {
  await signIn(page, "retention");
});

test("v3 #1: the offer-duration block has its hint and sits at the end of the body, before the CTA", async ({ page }) => {
  await newCampaign(page, "E2E-1-offer-duration");
  const block = field(page, "contentBlock.offerDuration").locator("xpath=ancestor::div[contains(@class,'space-y-1')][1]");
  await expect(block).toContainText("The email places it at the end of the message, before the button.");

  // Seeds directly: the content block is set on an assembled demo campaign's details in the database.
  const base = await campaignUrl(page, "V-Upgrade-Complete-26Q4-December-2y98.16");
  const id = campaignIdOf(base);
  setDetail(id, "contentBlock.offerDuration", "LOC_expiresInX_days");
  const conn = db();
  const emailItem = conn
    .prepare("select id from content_items where campaign_id = ? and channel = 'email' order by rowid limit 1")
    .get(id) as { id: string };
  conn.close();

  const html = await (await page.request.get(`${base}/preview/${emailItem.id}`)).text();
  const blockAt = html.indexOf("Content block: LOC_expiresInX_days");
  const closingAt = html.indexOf("The deal ends in");
  const ctaAt = html.indexOf(">Get the deal<");
  expect(blockAt, "the offer-duration block is in the email").toBeGreaterThan(-1);
  expect(closingAt, "the body's closing line is in the email").toBeGreaterThan(-1);
  expect(ctaAt, "the CTA is in the email").toBeGreaterThan(-1);
  expect(blockAt, "the block comes after the last body line").toBeGreaterThan(closingAt);
  expect(blockAt, "the block comes before the CTA").toBeLessThan(ctaAt);
});

test("v3 #2: the plan picker lists the pricing block's plans by displayTitle", async ({ page }) => {
  await newCampaign(page, "E2E-2-plan-picker");
  await field(page, "deal.contentBlockName").fill("Catalog_retention_p24");
  await page.keyboard.press("Escape");
  const plans = page.getByLabel("Plan", { exact: true });
  await expect(plans).toBeVisible();
  await plans.click();
  const labels = await page.getByRole("option").allTextContents();
  expect(labels).toEqual(expect.arrayContaining(["Basic · 2 years", "Complete · 2 years", "Complete Max · 2 years"]));
});

test("v3 #3: a new badge is described under Other, with no Bynder URL field", async ({ page }) => {
  await newCampaign(page, "E2E-3-badge");
  await pick(page, "emailTemplate.badge", "Other");
  await expect(page.getByLabel("Describe the new badge")).toBeVisible();
  await page.getByLabel("Describe the new badge").fill("Cyber Monday ribbon, top left");
  await expect(page.getByText(/bynder/i)).toHaveCount(0);
});

test("v3 #4: a block dropdown shows every option when clicked, replaces a pick without clearing, and has Clear", async ({ page }) => {
  await newCampaign(page, "E2E-4-combobox");
  const box = field(page, "contentBlock.footer");
  const list = page.getByRole("listbox");

  await box.click();
  const all = await list.getByRole("option").count();
  expect(all, "every block is offered on click").toBeGreaterThan(3);
  await list.getByRole("option", { name: /V-footer-general-without-socials_LOC/ }).click();
  await expect(box).toHaveValue("V-footer-general-without-socials_LOC");

  await box.click();
  await expect(list.getByRole("option"), "a filled field still offers every block").toHaveCount(all);
  await list.getByRole("option", { name: /LOC_expiresInX_days/ }).click();
  await expect(box, "the new pick replaced the old one").toHaveValue("LOC_expiresInX_days");

  await field(page, "contentBlock.footer").locator("..").getByRole("button", { name: "Clear" }).click();
  await expect(box).toHaveValue("");
});

test("v3 #5: each Still to fill line names its field and focuses it on click", async ({ page }) => {
  await newCampaign(page, "E2E-5-gaps");
  const jira = page.getByRole("button", { name: "Jira ticket is required." });
  await expect(jira).toBeVisible();
  await expect(page.getByRole("button", { name: "Footer is required." })).toBeVisible();
  await jira.click();
  await expect(field(page, "jiraKey")).toBeFocused();
  await page.getByRole("button", { name: "Main TG is required." }).click();
  await expect(field(page, "mainTg")).toBeFocused();
});

test.describe("with the team's naming rules imported", () => {
  // Seeds directly: the naming rules are written to the settings table, as Admin → Rules would after a PDF import.
  test.beforeAll(() => {
    const conn = db();
    const admin = conn.prepare("select id from users where email = 'admin@nordsec.com'").get() as { id: string };
    const rules = {
      naming: {
        parts: [
          { label: "Product name", kind: "oneOf", values: ["V", "P"], optional: false, scope: "campaign", note: "" },
          { label: "Campaign type", kind: "words", values: [], optional: false, scope: "campaign", note: "" },
          { label: "Deal", kind: "deal", values: [], optional: false, scope: "campaign", note: "" },
        ],
        examples: ["V-Retention-2y64"],
      },
      footerBlocks: [],
      buttonColours: null,
      sources: [],
    };
    conn
      .prepare("insert or replace into settings (key, value, version_no, updated_by, updated_at) values ('teamRules', ?, 1, ?, unixepoch())")
      .run(JSON.stringify(rules), admin.id);
    conn.close();
  });
  test.afterAll(() => {
    const conn = db();
    conn.prepare("delete from settings where key = 'teamRules'").run();
    conn.close();
  });

  test("v3 #6: the campaign-name rule warns without blocking sign-off, and takes a hyphen or an underscore", async ({ page }) => {
    await newCampaign(page, "E2E-6-naming");
    await fillMandatory(page, "Retention2y64");
    const warning = page.getByText(/Doesn't follow the naming rules: .* This is a warning; the details can still be signed off\./);
    const matches = page.getByText("Matches the naming rules.");
    await expect(warning).toBeVisible();

    await field(page, "campaignName").fill("V-Retention-2y64");
    await expect(matches, "hyphens between parts").toBeVisible();
    await field(page, "campaignName").fill("V_Retention_2y64");
    await expect(matches, "underscores between parts").toBeVisible();

    await field(page, "campaignName").fill("Retention2y64");
    await expect(warning).toBeVisible();
    await page.getByRole("button", { name: "Save details" }).click();
    await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Continue to visuals" }).first().click();
    await page.waitForURL(/\/visuals$/);
  });
});

test("v3 #7: signing off the details opens Step 2", async ({ page }) => {
  await newCampaign(page, "E2E-7-signoff");
  await fillMandatory(page, "V-Retention-2y64");
  await page.getByRole("button", { name: "Continue to visuals" }).first().click();
  await page.waitForURL(/\/visuals$/);
  await expect(page.getByText("Step 2, current:")).toBeVisible();
  await expect(page.getByText(/Step 1, done/)).toBeVisible();
});

test("v3 #8: the email template has Other with a description, built plain with no image", async ({ page }) => {
  await newCampaign(page, "E2E-8-template-other");
  await expect(field(page, "emailTemplate.text")).toBeVisible();
  await pick(page, "emailTemplate.otherTemplate", "Other");
  await page.getByLabel("Describe the template").fill("Two-column layout from the Black Friday send");
  await expect(page.getByText("The email is built on plain text with no image. The email developer gets your description.")).toBeVisible();
  await expect(field(page, "emailTemplate.text"), "text style is not asked").toHaveCount(0);
  await expect(field(page, "emailTemplate.image"), "image is not asked").toHaveCount(0);
});

test("v3 #9: the disclaimer chip reads Incogni x-sell campaign note", async ({ page }) => {
  await newCampaign(page, "E2E-9-disclaimer");
  await expect(field(page, "disclaimer").getByRole("button", { name: "Incogni x-sell campaign note", exact: true })).toBeVisible();
});

test("v3 #10: there is no Smaller image option (1200×340 retired)", async ({ page }) => {
  await newCampaign(page, "E2E-10-no-smaller");
  const image = field(page, "emailTemplate.image");
  await expect(image.getByRole("button")).toHaveText(["No image", "Standard image", "Spot image, left", "Spot image, right"]);
  await expect(page.getByText(/smaller image|1200×340|1200x340/i)).toHaveCount(0);

  const base = await campaignUrl(page, "V-Renewal-AllChannels-26Q4-December-2y81.36");
  await page.goto(`${base}/visuals`);
  await expect(page.getByText("Step 2", { exact: false }).first()).toBeVisible();
  await expect(page.getByText(/smaller image|1200×340|1200x340/i)).toHaveCount(0);
});

test("v3 #11 (Step 1): a Links row shows the token the copy uses", async ({ page }) => {
  await newCampaign(page, "E2E-11-links");
  await page.getByRole("button", { name: "Add link" }).click();
  await page.getByLabel("Link 1 words").fill("Terms and Conditions");
  await page.getByLabel("Link 1 address").fill("https://nordvpn.com/terms-of-service/");
  await expect(page.getByText("[Terms and Conditions](terms_and_conditions_url)")).toBeVisible();
});

test("ticking DP over written copy lists the copy it removes, keeps it on Cancel, and removes it on Remove and save", async ({ page }) => {
  // At Output with both sends' emails written; v3 #1 above is the only other test that reads it.
  const base = await campaignUrl(page, "V-Upgrade-Complete-26Q4-December-2y98.16");
  const id = campaignIdOf(base);
  const writtenEmails = () => {
    const conn = db();
    try {
      return conn
        .prepare("select count(*) as n from content_items where campaign_id = ? and channel = 'email' and current_version_id is not null")
        .get(id) as { n: number };
    } finally {
      conn.close();
    }
  };
  expect(writtenEmails().n).toBe(2);
  await page.goto(`${base}/copy`);
  const subject = page.getByText("The best VPN service just got better", { exact: false }).first();
  await expect(subject, "the copy is on Step 3 before the change").toBeVisible();

  await page.goto(`${base}/details`);
  await page.getByRole("button", { name: "Edit details" }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Edit details" }).click();
  await expect(field(page, "deal.dpText")).toBeEditable();

  await field(page, "deal.dpText").fill("the 2-year Complete plan at a special price");
  await page.getByRole("button", { name: "Save details" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Remove written copy?" })).toBeVisible();
  await expect(dialog).toContainText("Saving removes the copy written for:");
  await expect(dialog.getByRole("listitem")).toHaveText(["Main · EMAIL · A · Main", "Reminder · EMAIL · A · Main"]);
  await expect(dialog).toContainText("This cannot be undone.");

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Unsaved changes")).toBeVisible();
  await expect(field(page, "deal.dpText")).toHaveValue("the 2-year Complete plan at a special price");
  expect(writtenEmails().n, "Cancel removes nothing").toBe(2);

  await page.getByRole("button", { name: "Save details" }).click();
  await dialog.getByRole("button", { name: "Remove and save" }).click();
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
  expect(writtenEmails().n).toBe(0);

  await page.goto(`${base}/copy`);
  await expect(page.getByText("The best VPN service just got better", { exact: false })).toHaveCount(0);
  await expect(page.getByText("No copy items yet.")).toBeVisible();

  await page.goto(`${base}/activity`);
  await expect(
    page.getByText("removed the copy written for Main · EMAIL · A · Main, Reminder · EMAIL · A · Main", { exact: false }),
  ).toBeVisible();
});

test.describe("with rules imported per product", () => {
  // Seeds directly: a NordPass product, and rules for all products and for NordPass, as Admin → Rules saves them from the knowledge-base pages.
  const naming = (product: string) => ({
    parts: [
      { label: "Product name", kind: "literal", values: [product], optional: false, scope: "campaign", note: "" },
      { label: "Campaign type", kind: "words", values: [], optional: false, scope: "campaign", note: "" },
    ],
    examples: [`${product}-Retention`],
  });
  let pass = "";
  test.beforeAll(() => {
    const conn = db();
    const admin = conn.prepare("select id from users where email = 'admin@nordsec.com'").get() as { id: string };
    conn.prepare("insert or ignore into workstreams (id, name, slug, created_at) values ('e2e-nordpass', 'NordPass', 'nordpass', unixepoch())").run();
    pass = (conn.prepare("select id from workstreams where slug = 'nordpass'").get() as { id: string }).id;
    const rules = {
      all: { naming: naming("V"), footerBlocks: null, buttonColours: { transactional: "#3E5FFF", marketing: "#E02F1F" } },
      products: { [pass]: { naming: naming("P"), footerBlocks: null, buttonColours: { transactional: null, marketing: "#00CFB6" } } },
      sources: [],
    };
    conn
      .prepare("insert or replace into settings (key, value, version_no, updated_by, updated_at) values ('teamRules', ?, 1, ?, unixepoch())")
      .run(JSON.stringify(rules), admin.id);
    conn.close();
  });
  test.afterAll(() => {
    const conn = db();
    conn.prepare("delete from settings where key = 'teamRules'").run();
    conn.prepare("delete from team_rules_versions").run();
    conn.close();
  });

  test("Admin → Rules lists every product campaigns are created under, with what each has of its own", async ({ page }) => {
    await page.context().clearCookies();
    await signIn(page, "admin");
    await page.goto("/admin#rules");
    const rules = page.locator("section").filter({ has: page.getByRole("heading", { name: "Team rules" }) });
    await expect(rules.getByRole("heading", { name: "All products" })).toBeVisible();
    await expect(rules.getByRole("heading", { name: "NordPass", exact: true })).toBeVisible();
    await expect(rules.getByRole("heading", { name: "NordVPN retention", exact: true })).toBeVisible();
    await expect(rules.getByText("Nothing of its own: NordVPN retention campaigns use the rules for all products.")).toBeVisible();
  });

  test("a campaign's name is checked against the rules of the product it was created under", async ({ page }) => {
    await page.goto("/campaigns");
    await page.getByRole("button", { name: "New campaign" }).click();
    await page.fill("#new-name", "E2E-rules-per-product");
    await choose(page, page.locator("#new-ws"), "NordPass");
    await page.getByRole("button", { name: "Create and open the details" }).click();
    await page.waitForURL(/\/campaigns\/[^/]+\/details/);

    await field(page, "campaignName").fill("V-Retention");
    await expect(page.getByText(/Doesn't follow the naming rules/), "NordPass names start with P").toBeVisible();
    await field(page, "campaignName").fill("P-Retention");
    await expect(page.getByText("Matches the naming rules.")).toBeVisible();
  });

  test("the email's button takes its product's colour, or the colour for all products", async ({ page }) => {
    const base = await campaignUrl(page, "V-Renewal-AllChannels-26Q4-December-2y81.36");
    const id = campaignIdOf(base);
    const conn = db();
    const item = conn.prepare("select id from content_items where campaign_id = ? and channel = 'email' order by rowid limit 1").get(id) as { id: string };
    const own = (conn.prepare("select workstream_id as w from campaigns where id = ?").get(id) as { w: string }).w;
    const moveTo = (w: string) => conn.prepare("update campaigns set workstream_id = ? where id = ?").run(w, id);
    const html = async () => (await (await page.request.get(`${base}/preview/${item.id}`)).text()).toUpperCase();
    setDetail(id, "messageType", "marketing");
    try {
      moveTo(pass);
      expect(await html(), "NordPass's own marketing colour").toContain("#00CFB6");
      moveTo(own);
      const vpn = await html();
      expect(vpn, "NordVPN has no colours of its own, so the colour for all products").toContain("#E02F1F");
      expect(vpn).not.toContain("#00CFB6");
    } finally {
      moveTo(own);
      conn.close();
    }
  });

  test("Admin → Rules keeps a history of the rules, and restores an earlier version as a new one", async ({ page }) => {
    // Seeds directly: two versions, the older with one footer block, as two imports would have left them.
    const conn = db();
    const current = JSON.parse((conn.prepare("select value from settings where key = 'teamRules'").get() as { value: string }).value);
    const older = { ...current, all: { ...current.all, footerBlocks: ["E2E_older_footer_LOC"] } };
    const add = conn.prepare("insert into team_rules_versions (version_no, rules, summary, created_by, created_at) values (?, ?, ?, null, unixepoch())");
    add.run(1, JSON.stringify(older), "The older rules.");
    add.run(2, JSON.stringify(current), "The rules in use.");
    conn.close();

    await page.context().clearCookies();
    await signIn(page, "admin");
    await page.goto("/admin#rules");
    await page.getByText("History of changes").click();
    const history = page.locator("details").filter({ hasText: "History of changes" });
    await expect(history.getByText("(in use)")).toBeVisible();
    await history.locator("li").filter({ hasText: "Version 1" }).getByRole("button", { name: "Restore" }).click();
    await expect(history.locator("li").filter({ hasText: "Version 3" })).toContainText("Restored version 1.");
    const rules = page.locator("section").filter({ has: page.getByRole("heading", { name: "Team rules" }) });
    await expect(rules.getByText("E2E_older_footer_LOC").first(), "the restored footer is in use").toBeVisible();
  });

  test("Admin → Rules removes every rule to start again, and the history brings them back", async ({ page }) => {
    await page.context().clearCookies();
    await signIn(page, "admin");
    await page.goto("/admin#rules");
    const rules = page.locator("section").filter({ has: page.getByRole("heading", { name: "Team rules" }) });
    await expect(rules.getByText("#3E5FFF").first()).toBeVisible();
    await rules.getByRole("button", { name: "Remove all rules" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Remove all team rules?");
    await dialog.getByRole("button", { name: "Remove all rules" }).click();
    await expect(rules.getByText("#3E5FFF"), "no colour is left").toHaveCount(0);
    await expect(rules.getByRole("button", { name: "Remove all rules" }), "nothing left to remove").toHaveCount(0);

    await page.getByText("History of changes").click();
    const history = page.locator("details").filter({ hasText: "History of changes" });
    const removed = history.locator("li").filter({ hasText: "Removed all rules." });
    await expect(removed).toContainText("(in use)");
    await history.locator("li").filter({ hasNotText: "(in use)" }).first().getByRole("button", { name: "Restore" }).click();
    await expect(rules.getByText("#3E5FFF").first(), "the rules are back").toBeVisible();
  });
});
