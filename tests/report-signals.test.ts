import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { describeEvent } from "@/lib/event-labels";
import { campaignAtPreview, goodCopy, loadMods, seedPeople, type Mods, type Role } from "./exception-campaign";

/**
 * The two signals the reports read: the reason a reviewer picks on a comment,
 * and a recorded dismissal of a warning. Driven through the real server
 * actions against a real database; only Next's request context is mocked.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-report-signals-"));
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
let comments: typeof import("@/server/actions/comments");
let reports: typeof import("@/server/actions/rule-reports");
let ids: Awaited<ReturnType<typeof seedPeople>>;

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
const eventsOf = async (campaignId: string, type: string) =>
  m.db.query.events.findMany({ where: and(eq(m.schema.events.campaignId, campaignId), eq(m.schema.events.type, type)) });

/** A closing that reads like disclaimer text: one warning, nothing blocking. */
const WARNED_CLOSING = "You can cancel at any time from your account.";

beforeAll(async () => {
  m = await loadMods();
  comments = await import("@/server/actions/comments");
  reports = await import("@/server/actions/rule-reports");
  ids = await seedPeople(m);
});

describe("the reason on a review comment", () => {
  let campaignId = "";

  it("is stored as the reviewer picked it, and shown back with the comment", async () => {
    campaignId = await campaignAtPreview(m, actAs, "Reasons", ids.vpn);
    await actAs("admin");
    const item = await itemOf(campaignId);
    await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy() });
    const versionId = (await itemOf(campaignId)).currentVersionId!;

    const { id } = await comments.addComment({
      campaignId,
      targetType: "content_version",
      targetId: versionId,
      fieldPath: "header",
      body: "Reads like an advert.",
      reasonCode: "too_salesy",
    });
    const listed = (await comments.commentsForCampaign(campaignId)).find((c) => c.id === id);
    expect(listed).toMatchObject({ reasonCode: "too_salesy", fieldPath: "header", body: "Reads like an advert." });
    const [event] = await eventsOf(campaignId, "comment.created");
    expect(event.payload).toMatchObject({ commentId: id, reasonCode: "too_salesy" });
  });

  it("is other when the reviewer picks none", async () => {
    await actAs("admin");
    const versionId = (await itemOf(campaignId)).currentVersionId!;
    const { id } = await comments.addComment({ campaignId, targetType: "content_version", targetId: versionId, body: "Shorter, please." });
    expect((await comments.commentsForCampaign(campaignId)).find((c) => c.id === id)?.reasonCode).toBe("other");
  });

  it("refuses a code the app does not have", async () => {
    await actAs("admin");
    const versionId = (await itemOf(campaignId)).currentVersionId!;
    await expect(
      comments.addComment({ campaignId, targetType: "content_version", targetId: versionId, body: "Hm.", reasonCode: "vibes" as never }),
    ).rejects.toThrow();
  });

  it("is kept on the comment a change request writes", async () => {
    await actAs("admin");
    const item = await itemOf(campaignId);
    await m.copy.setItemStatus(item.id, "changes_requested", {
      body: "The offer line must name the renewal price.",
      fieldPath: "body.offerLine",
      versionId: item.currentVersionId!,
      reasonCode: "factual",
    });
    const request = (await comments.commentsForCampaign(campaignId)).find((c) => c.body.startsWith("The offer line"));
    expect(request).toMatchObject({ reasonCode: "factual", fieldPath: "body.offerLine" });
  });

  it("is what the review-comment summary counts", async () => {
    await actAs("admin");
    const [vpn] = await reports.reviewReasonSummary();
    expect(vpn).toMatchObject({ product: "NordVPN", total: 3, counts: { too_salesy: 1, factual: 1, other: 1, tone: 0 } });
  });
});

describe("dismissing a warning", () => {
  let campaignId = "";
  let ask: { contentItemId: string; versionId: string; rule: string; fieldPath: string | null };

  it("is refused on a finding that is not a warning, on stale copy, with more than one line, or to someone who cannot move the campaign on", async () => {
    campaignId = await campaignAtPreview(m, actAs, "Dismiss", ids.pass);
    await actAs("retention");
    const item = await itemOf(campaignId);
    const saved = await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ closing: WARNED_CLOSING }) });
    const warning = saved.findings.find((f) => f.rule === "disclaimer_in_body")!;
    expect(warning).toMatchObject({ level: "warn" });
    ask = { contentItemId: item.id, versionId: (await itemOf(campaignId)).currentVersionId!, rule: warning.rule, fieldPath: warning.fieldPath ?? null };

    await expect(m.exceptions.dismissFinding({ ...ask, rule: "banned_phrase" })).rejects.toThrow(/no longer on this copy/);
    await expect(m.exceptions.dismissFinding({ ...ask, versionId: "old" })).rejects.toThrow(/changed since you opened it/);
    await expect(m.exceptions.dismissFinding({ ...ask, reason: "One.\nTwo." })).rejects.toThrow(/one line/);
    for (const role of ["copywriter", "designer"] as const) {
      await actAs(role);
      await expect(m.exceptions.dismissFinding(ask)).rejects.toThrow(/only someone who can move the campaign on/);
    }
    expect(await eventsOf(campaignId, "rule.dismissed")).toEqual([]);
  });

  it("is recorded without a reason, keeps the warning listed as dismissed, and is in the audit trail", async () => {
    await actAs("retention");
    const { findings } = await m.exceptions.dismissFinding(ask);
    const dismissed = findings.find((f) => f.rule === "disclaimer_in_body");
    expect(dismissed).toMatchObject({ level: "warn", dismissed: { by: "The retention", reason: "" } });
    // Stored with the version, so the page and the reports read the same thing.
    expect((await itemOf(campaignId)).version?.lint).toEqual(findings);

    const [row] = await m.db.query.ruleExceptions.findMany({ where: eq(m.schema.ruleExceptions.campaignId, campaignId) });
    expect(row).toMatchObject({ kind: "dismiss", rule: "disclaimer_in_body", contentItemId: ask.contentItemId, fieldPath: ask.fieldPath, reason: "", createdBy: ids.retention });

    const events = await eventsOf(campaignId, "rule.dismissed");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorId: ids.retention, payload: { exceptionId: row.id, rule: "disclaimer_in_body", fieldPath: ask.fieldPath, reason: "" } });
    expect(describeEvent(events[0].type, events[0].payload, "Rita")).toMatch(/^Rita dismissed the warning “No legal wording typed into the body”/);

    expect(await m.exceptions.ruleExceptionsFor(campaignId)).toEqual([
      expect.objectContaining({ kind: "dismiss", rule: "disclaimer_in_body", reason: "", byName: "The retention", lapsed: false }),
    ]);
    await expect(m.exceptions.dismissFinding(ask)).rejects.toThrow(/already dismissed/);
  });

  it("survives an edit to another field", async () => {
    await actAs("retention");
    const item = await itemOf(campaignId);
    const result = await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ closing: WARNED_CLOSING, header: "Family safety for just $0.99/month" }) });
    expect(result.findings.find((f) => f.rule === "disclaimer_in_body")?.dismissed).toMatchObject({ by: "The retention" });
  });

  it("lapses when the field's text changes: the warning shows again, undismissed", async () => {
    await actAs("retention");
    const item = await itemOf(campaignId);
    const result = await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ closing: `${WARNED_CLOSING} Really.` }) });
    const warning = result.findings.find((f) => f.rule === "disclaimer_in_body");
    expect(warning).toMatchObject({ level: "warn" });
    expect(warning?.dismissed).toBeUndefined();
    expect((await m.exceptions.ruleExceptionsFor(campaignId))[0]).toMatchObject({ kind: "dismiss", lapsed: true });
  });

  it("can be given again with a reason, and withdrawn", async () => {
    await actAs("admin");
    const item = await itemOf(campaignId);
    const { findings } = await m.exceptions.dismissFinding({ ...ask, versionId: item.currentVersionId!, reason: "  The partner's terms say it this way.  " });
    expect(findings.find((f) => f.rule === "disclaimer_in_body")?.dismissed).toMatchObject({ by: "The admin", reason: "The partner's terms say it this way." });

    const current = (await m.exceptions.ruleExceptionsFor(campaignId)).find((e) => !e.lapsed)!;
    const after = await m.exceptions.withdrawRuleException(current.id);
    expect(after.findings[item.id].find((f) => f.rule === "disclaimer_in_body")?.dismissed).toBeUndefined();
    const [withdrawn] = await eventsOf(campaignId, "rule.exception_withdrawn");
    expect(describeEvent(withdrawn.type, withdrawn.payload, "Rita")).toBe("Rita withdrew the dismissal of “No legal wording typed into the body”");
  });
});

describe("the noise report", () => {
  it("counts real dismissals, and leaves a dismissed warning out of the still-showing-at-sign-off figure", async () => {
    const campaignId = await campaignAtPreview(m, actAs, "Signed off", ids.vpn);
    await actAs("retention");
    const item = await itemOf(campaignId);
    const saved = await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ closing: WARNED_CLOSING }) });
    const warning = saved.findings.find((f) => f.rule === "disclaimer_in_body")!;
    await m.exceptions.dismissFinding({
      contentItemId: item.id,
      versionId: (await itemOf(campaignId)).currentVersionId!,
      rule: warning.rule,
      fieldPath: warning.fieldPath ?? null,
      reason: "Fine here.",
    });
    await m.campaigns.moveCampaign(campaignId, "COPY_REVIEW");
    await actAs("copywriter");
    await m.campaigns.moveCampaign(campaignId, "OUTPUT", "Read the warning; it was dismissed.");

    await actAs("admin");
    const rows = await reports.ruleNoiseReport(90);
    // NordVPN: dismissed once and signed off with the dismissal on it, so not counted as still showing.
    expect(rows.find((r) => r.product === "NordVPN" && r.rule === "disclaimer_in_body")).toMatchObject({
      fired: 1,
      dismissed: 1,
      signedOffPast: 0,
    });
    // NordPass: two dismissals given (the lapsed one and the withdrawn one), on one item.
    expect(rows.find((r) => r.product === "NordPass" && r.rule === "disclaimer_in_body")).toMatchObject({ fired: 1, dismissed: 2, overridden: 0 });
  });
});
