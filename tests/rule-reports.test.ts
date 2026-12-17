import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BANNED, campaignAtPreview, goodCopy, loadMods, seedPeople, type Mods, type Role } from "./exception-campaign";

/**
 * The noise report and the review-comment summary, over campaigns driven
 * through the real server actions against a real database. Only Next's
 * request context is mocked; comments with reason codes, which the app no
 * longer asks for, and rows from long ago are written straight to the tables.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-rule-reports-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");

let cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

let m: Mods;
let reports: typeof import("@/server/actions/rule-reports");
let ids: Awaited<ReturnType<typeof seedPeople>>;
let vpnCampaign = "";
let passCampaign = "";

async function actAs(role: Role) {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

const itemOf = async (campaignId: string) => (await m.copy.itemsForCampaign(campaignId))[0];
const DAY = 864e5;
const LONG_AGO = new Date(Date.now() - 400 * DAY);

/** Copy whose closing reads like disclaimer text: one warning, nothing blocking. */
const WARNED = goodCopy({ closing: "You can cancel at any time from your account." });

beforeAll(async () => {
  m = await loadMods();
  reports = await import("@/server/actions/rule-reports");
  ids = await seedPeople(m);

  // NordVPN: a banned claim, overridden, on copy with a warning the copywriter then signs off past.
  vpnCampaign = await campaignAtPreview(m, actAs, "Reports VPN", ids.vpn);
  await actAs("retention");
  const item = await itemOf(vpnCampaign);
  await m.copy.saveCopyVersion({ contentItemId: item.id, payload: { ...WARNED, body: { ...WARNED.body, paragraphs: [goodCopy({ paragraph: BANNED }).body.paragraphs[0], WARNED.body.paragraphs[1]] } } });
  const saved = await itemOf(vpnCampaign);
  await m.exceptions.overrideFinding({
    contentItemId: saved.id,
    versionId: saved.currentVersionId!,
    rule: "banned_phrase",
    fieldPath: "body.paragraphs.0",
    reason: "Legal approved this claim.",
  });
  await m.campaigns.moveCampaign(vpnCampaign, "COPY_REVIEW");
  await actAs("copywriter");
  await m.campaigns.moveCampaign(vpnCampaign, "OUTPUT", "Read the warning; it is fine here.");

  // NordPass: the same banned claim on two saves of one item, and a skip of the spam words.
  passCampaign = await campaignAtPreview(m, actAs, "Reports Pass", ids.pass);
  await actAs("retention");
  const passItem = await itemOf(passCampaign);
  await m.copy.saveCopyVersion({ contentItemId: passItem.id, payload: goodCopy({ paragraph: BANNED }) });
  await m.copy.saveCopyVersion({ contentItemId: passItem.id, payload: goodCopy({ paragraph: BANNED, closing: "Another closing line to round it off." }) });
  await m.exceptions.skipRule({ campaignId: passCampaign, rule: "spam_lexicon", reason: "A partner's product name trips it." });

  // From long ago: a version with a finding, an override, and a copy sign-off past a warning.
  const [old] = await m.db
    .insert(m.schema.contentVersions)
    .values({
      contentItemId: passItem.id,
      versionNo: 99,
      payload: goodCopy() as never,
      lint: [{ rule: "cta_words", level: "warn", detail: "" }],
      createdAt: LONG_AGO,
    })
    .returning();
  await m.db.insert(m.schema.ruleExceptions).values({ campaignId: passCampaign, kind: "override", rule: "cta_words", reason: "Old.", createdBy: ids.admin, createdAt: LONG_AGO });
  await m.db.insert(m.schema.approvals).values({ campaignId: passCampaign, gate: "copy", targetVersionIds: [old.id], approvedBy: ids.admin, createdAt: LONG_AGO });
});

describe("the noise report", () => {
  it("is refused to anyone but an admin", async () => {
    await actAs("copywriter");
    await expect(reports.ruleNoiseReport(90)).rejects.toThrow(/Admin/);
  });

  it("counts per rule and product the items a rule fired on, and how often it was signed off past, overridden or skipped", async () => {
    await actAs("admin");
    const rows = await reports.ruleNoiseReport(90);
    const row = (product: string, rule: string) => rows.find((r) => r.product === product && r.rule === rule);

    expect(row("NordVPN", "banned_phrase")).toEqual({
      rule: "banned_phrase",
      label: "Banned claims",
      productId: ids.vpn,
      product: "NordVPN",
      fired: 1,
      campaigns: 1,
      // Overridden, so it reads as a warning at the sign-off, but it is counted as the override.
      signedOffPast: 0,
      overridden: 1,
      skipped: 0,
    });
    expect(row("NordVPN", "disclaimer_in_body")).toMatchObject({ fired: 1, signedOffPast: 1, overridden: 0 });
    // Two saves of one item are one item it fired on.
    expect(row("NordPass", "banned_phrase")).toMatchObject({ fired: 1, campaigns: 1, overridden: 0 });
    // A skip is counted though the rule never fired on the campaign.
    expect(row("NordPass", "spam_lexicon")).toMatchObject({ fired: 0, skipped: 1 });
    // Grouped by product, NordPass before NordVPN.
    expect(rows.map((r) => r.product)).toEqual([...rows.map((r) => r.product)].sort());
  });

  it("leaves out what happened before the period", async () => {
    await actAs("admin");
    expect((await reports.ruleNoiseReport(90)).some((r) => r.rule === "cta_words")).toBe(false);
    expect((await reports.ruleNoiseReport(800)).find((r) => r.rule === "cta_words")).toMatchObject({
      product: "NordPass",
      fired: 1,
      signedOffPast: 1,
      overridden: 1,
    });
  });

  it("refuses a period that is not a number of days", async () => {
    await actAs("admin");
    await expect(reports.ruleNoiseReport("all")).rejects.toThrow();
    await expect(reports.ruleNoiseReport(0)).rejects.toThrow();
  });
});

describe("the review-comment summary", () => {
  const month = (d: Date) => d.toISOString().slice(0, 7);

  beforeAll(async () => {
    const now = new Date();
    const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
    const target = { targetType: "content_version" as const, targetId: "v", body: "A note.", authorUserId: ids.copywriter };
    await m.db.insert(m.schema.comments).values([
      { ...target, campaignId: vpnCampaign, reasonCode: "tone", createdAt: now },
      { ...target, campaignId: vpnCampaign, reasonCode: "tone", createdAt: now },
      { ...target, campaignId: vpnCampaign, reasonCode: "too_salesy", createdAt: now },
      { ...target, campaignId: vpnCampaign, reasonCode: "length", createdAt: lastMonth },
      { ...target, campaignId: passCampaign, reasonCode: "legal", createdAt: now },
      { ...target, campaignId: passCampaign, reasonCode: "factual", createdAt: LONG_AGO },
    ]);
  });

  it("is refused to anyone but an admin", async () => {
    await actAs("retention");
    await expect(reports.reviewReasonSummary()).rejects.toThrow(/Admin/);
  });

  it("counts each reason code per product per month, newest month first, over the last twelve months", async () => {
    await actAs("admin");
    const now = new Date();
    const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
    const rows = await reports.reviewReasonSummary();
    expect(rows.map((r) => [r.product, r.month, r.total])).toEqual([
      ["NordPass", month(now), 1],
      ["NordVPN", month(now), 3],
      ["NordVPN", month(lastMonth), 1],
    ]);
    expect(rows[1].counts).toEqual({ tone: 2, too_salesy: 1, length: 0, factual: 0, structure: 0, angle: 0, legal: 0, other: 0 });
    expect(rows[0].counts.legal).toBe(1);
  });

  it("goes further back when asked", async () => {
    await actAs("admin");
    const rows = await reports.reviewReasonSummary(24);
    expect(rows.find((r) => r.month === month(LONG_AGO))).toMatchObject({ product: "NordPass", total: 1, counts: { factual: 1 } });
  });

  it("counts a comment written through the app, which carries no reason, as other", async () => {
    await actAs("admin");
    const { addComment } = await import("@/server/actions/comments");
    await addComment({ campaignId: passCampaign, targetType: "content_version", targetId: (await itemOf(passCampaign)).currentVersionId!, body: "Shorter, please." });
    const [pass] = await reports.reviewReasonSummary();
    expect(pass).toMatchObject({ product: "NordPass", total: 2, counts: { legal: 1, other: 1 } });
  });
});
