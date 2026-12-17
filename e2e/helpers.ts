import path from "node:path";
import Database from "better-sqlite3";
import { expect, type Locator, type Page } from "@playwright/test";

export type Who = "retention" | "copy" | "design" | "dev" | "admin";

export async function signIn(page: Page, who: Who): Promise<void> {
  await page.goto("/login");
  await page.fill("#email", `${who}@nordsec.com`);
  await page.fill("#password", who === "admin" ? "changeme-now" : "demo1234");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}

/** A seeded campaign's base URL, `/campaigns/<id>`, found by its name on the list. */
export async function campaignUrl(page: Page, name: string): Promise<string> {
  await page.goto("/campaigns");
  const href = await page.getByRole("link", { name: new RegExp(`^${escape(name)}`) }).first().getAttribute("href");
  if (!href) throw new Error(`no campaign named ${name}`);
  return href.replace(/\/details$/, "");
}

export async function newCampaign(page: Page, name: string): Promise<string> {
  await page.goto("/campaigns");
  await page.getByRole("button", { name: "New campaign" }).click();
  await page.fill("#new-name", name);
  await page.getByRole("button", { name: "Create and open the details" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/details/);
  await expect(page.getByText("Still to fill")).toBeVisible();
  return page.url().replace(/\/details.*$/, "");
}

/** A Step 1 field by its storage path, as the form ids it: `contentBlock.footer` is `#spec-contentBlock-footer`. */
export const field = (page: Page, specPath: string) => page.locator(`#spec-${specPath.replaceAll(".", "-")}`);

export const pick = (page: Page, specPath: string, option: string) =>
  field(page, specPath).getByRole("button", { name: option, exact: true }).click();

/** Picks from an Aurora dropdown, which opens its list elsewhere on the page. */
export async function choose(page: Page, dropdown: Locator, option: string): Promise<void> {
  await dropdown.click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** Fills every mandatory Step 1 field, so the details can be signed off. */
export async function fillMandatory(page: Page, campaignName: string): Promise<void> {
  await field(page, "jiraKey").fill("RT-99001");
  await field(page, "campaignName").fill(campaignName);
  await pick(page, "sender", "NordVPN");
  await pick(page, "messageType", "Transactional");
  await field(page, "mainTg").fill("Users whose plan ends this month");
  await field(page, "promotedAction").fill("Renew the plan");
  await field(page, "mainTopic").fill("Renewal reminder");
  await field(page, "otherElements").fill("Nothing else");
  await pick(page, "emailTemplate.text", "Plain text");
  await pick(page, "emailTemplate.image", "No image");
  await field(page, "contentBlock.footer").fill("V-footer-general-without-socials_LOC");
  await page.keyboard.press("Escape");
  await expect(page.getByText("Every mandatory field is filled.")).toBeVisible();
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The suite's throwaway database (.e2e-data, made by e2e/serve.mjs). Tests
 * that would otherwise need a long UI path set state here, and say so.
 */
export function db(): Database.Database {
  return new Database(path.join(import.meta.dirname, "..", ".e2e-data", "app.db"));
}

export function campaignIdOf(url: string): string {
  return url.split("/campaigns/")[1]!.split("/")[0]!;
}

/** Sets one value inside the campaign's current Step 1 details (the current brief version's spec). */
export function setDetail(campaignId: string, jsonPath: string, value: unknown): void {
  const conn = db();
  try {
    const changed = conn
      .prepare(
        `update brief_versions set spec = json_set(spec, ?, json(?))
         where id = (select current_version_id from briefs where campaign_id = ?)`,
      )
      .run(`$.details.${jsonPath}`, JSON.stringify(value), campaignId).changes;
    if (changed !== 1) throw new Error(`no current brief version for ${campaignId}`);
  } finally {
    conn.close();
  }
}
