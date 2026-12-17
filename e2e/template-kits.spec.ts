import { expect, test } from "@playwright/test";
import { campaignIdOf, choose, db, field, setDetail, signIn } from "./helpers";

test("Admin → Products: each product picks its email template and DP attribute", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto("/admin#products");
  const products = page.locator("section").filter({ has: page.getByRole("heading", { name: "Products" }) });
  await products.getByLabel("New product").fill("E2E Kit Product");
  await products.getByRole("button", { name: "Add a product" }).click();
  await expect(products.getByText("Added.")).toBeVisible();

  const template = products.getByLabel("Email template of E2E Kit Product");
  const dp = products.getByLabel("DP attribute of E2E Kit Product");
  const save = products.locator("li").filter({ has: page.getByLabel("Email template of E2E Kit Product") }).getByRole("button", { name: "Save" });
  await expect(template, "a new product starts on the NordVPN template").toHaveText("NordVPN");
  await expect(dp).toHaveValue("vpn_user");

  await dp.fill("two words");
  await save.click();
  await expect(products.getByRole("alert")).toContainText("one Braze attribute name");

  await dp.fill("e2e_user");
  await save.click();
  await expect(products.getByText("Saved E2E Kit Product's email template.")).toBeVisible();
  await expect(save, "nothing left to save").toBeDisabled();
  await choose(page, template, "NordPass");
  await expect(dp, "the next edit starts from what was saved").toHaveValue("e2e_user");
  await save.click();
  await expect(save, "nothing left to save").toBeDisabled();
  await page.reload();
  await expect(page.getByLabel("DP attribute of E2E Kit Product")).toHaveValue("e2e_user");
  await expect(page.getByLabel("Email template of E2E Kit Product")).toHaveText("NordPass");
});

test("Step 1 offers every layout, and a NordPass campaign cannot pick the spot images NordPass has no example of", async ({ page }) => {
  // Seeds directly: a product on the NordPass template, as Admin → Products saves it.
  const conn = db();
  conn
    .prepare("insert or ignore into workstreams (id, name, slug, template_kit, created_at) values ('e2e-pass-kit', 'E2E Pass Kit', 'e2e-pass-kit', 'nordpass', unixepoch())")
    .run();
  conn.close();

  await signIn(page, "retention");
  await page.goto("/campaigns");
  await page.getByRole("button", { name: "New campaign" }).click();
  await page.fill("#new-name", "E2E-pass-kit-layouts");
  await choose(page, page.locator("#new-ws"), "E2E Pass Kit");
  await page.getByRole("button", { name: "Create and open the details" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/details/);

  await expect(page.getByRole("heading", { name: "Email template · NordPass template" })).toBeVisible();
  const image = field(page, "emailTemplate.image");
  for (const spot of ["Spot image, left", "Spot image, right"]) await expect(image.getByRole("button", { name: spot, exact: true })).toBeDisabled();
  await expect(image.getByRole("button", { name: "Standard image", exact: true })).toBeEnabled();
  await expect(image).toContainText("Spot image, left: Not available for NordPass yet: no NordPass example has it.");
  await expect(field(page, "emailTemplate.text").getByRole("button", { name: "Icons", exact: true })).toBeEnabled();

  // A spot image picked before the product moved to the NordPass template is flagged, not swapped.
  setDetail(campaignIdOf(page.url()), "emailTemplate.image", "spot_left");
  await page.reload();
  await expect(image.getByRole("button", { name: "Spot image, left", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Spot image, left is not available for NordPass yet: no NordPass example has it. Pick another image.").first()).toBeVisible();
  await image.getByRole("button", { name: "Standard image", exact: true }).click();
  await expect(image.getByRole("button", { name: "Spot image, left", exact: true })).toBeDisabled();
});
