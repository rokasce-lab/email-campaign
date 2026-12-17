import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

test("retention opens the page guide from the header and sees how to write each rule, even with Confluence off", async ({ page }) => {
  await signIn(page, "retention");
  await page.getByRole("link", { name: "Page guide" }).click();
  await expect(page.getByRole("heading", { name: "Page guide" })).toBeVisible();
  await expect(page.getByText("Pages can't be checked right now.")).toBeVisible();
  await page.getByText("Footer content blocks", { exact: true }).click();
  await expect(page.getByText("{{content_blocks.${V-footer-transactional_LOC}}}")).toBeVisible();
});

test("a designer has no page guide", async ({ page }) => {
  await signIn(page, "design");
  await expect(page.getByRole("link", { name: "Page guide" })).toHaveCount(0);
  await page.goto("/page-guide");
  await expect(page.getByText("The page guide is for the people who write the knowledge base.")).toBeVisible();
});
