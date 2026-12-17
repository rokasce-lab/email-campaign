import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { describeEvent } from "@/lib/event-labels";
import { BANNED, campaignAtPreview, goodCopy, loadMods, seedPeople, status, type Mods, type Role } from "./exception-campaign";

/**
 * Rule states, overrides and skips through the real server actions against a
 * real database. Only Next's request context is mocked.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-exceptions-"));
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

beforeAll(async () => {
  m = await loadMods();
  ids = await seedPeople(m);
});

const itemOf = async (campaignId: string) => (await m.copy.itemsForCampaign(campaignId))[0];
const eventsOf = async (campaignId: string, type: string) =>
  m.db.query.events.findMany({ where: and(eq(m.schema.events.campaignId, campaignId), eq(m.schema.events.type, type)) });

describe("rule states set in admin", () => {
  let campaignId = "";

  it("are refused to anyone but an admin", async () => {
    await actAs("retention");
    await expect(m.rules.saveRuleStates({ scope: "all", states: { banned_phrase: "advise" } })).rejects.toThrow(/Admin/);
  });

  it("refuse a rule the app does not have, a state it does not know and a product not in the list", async () => {
    await actAs("admin");
    expect(await m.rules.saveRuleStates({ scope: "all", states: { made_up: "off" } })).toMatchObject({ ok: false, error: expect.stringMatching(/no rule made_up/) });
    expect(await m.rules.saveRuleStates({ scope: "all", states: { banned_phrase: "loud" } })).toMatchObject({ ok: false });
    expect(await m.rules.saveRuleStates({ scope: "nope", states: {} })).toMatchObject({ ok: false, error: expect.stringMatching(/no longer in the list/) });
  });

  it("turn a banned claim into advice for one product only, as a version, with an event", async () => {
    campaignId = await campaignAtPreview(m, actAs, "States VPN", ids.vpn);
    await actAs("admin");
    const saved = await m.rules.saveRuleStates({ scope: ids.vpn, states: { banned_phrase: "advise" } });
    expect(saved).toMatchObject({ ok: true, version: expect.any(Number) });
    const [latest] = await m.rules.listTeamRulesVersions();
    expect(latest.summary).toBe("Rule states for NordVPN: Banned claims advise.");

    const event = (await m.db.query.events.findMany({ where: eq(m.schema.events.type, "settings.updated") })).at(-1);
    expect(event?.payload).toMatchObject({ key: "teamRules", scope: ids.vpn, ruleStates: [{ rule: "banned_phrase", from: null, to: "advise" }] });

    // Saving the same states again changes nothing and keeps no version.
    expect(await m.rules.saveRuleStates({ scope: ids.vpn, states: { banned_phrase: "advise" } })).toEqual({ ok: true, version: null });

    const item = await itemOf(campaignId);
    const result = await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ paragraph: BANNED }) });
    expect(result.blocking).toBe(0);
    expect(result.findings).toContainEqual(expect.objectContaining({ rule: "banned_phrase", level: "warn" }));

    // The same copy on another product's campaign is still blocked.
    const other = await campaignAtPreview(m, actAs, "States Pass", ids.pass);
    await actAs("admin");
    const blocked = await m.copy.saveCopyVersion({ contentItemId: (await itemOf(other)).id, payload: goodCopy({ paragraph: BANNED }) });
    expect(blocked.findings).toContainEqual(expect.objectContaining({ rule: "banned_phrase", level: "fail" }));
  });

  it("let all products fill what a product leaves unset, and a product's own state win", async () => {
    await actAs("admin");
    await m.rules.saveRuleStates({ scope: "all", states: { banned_phrase: "off", spam_lexicon: "block" } });
    const item = await itemOf(campaignId);
    const result = await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ paragraph: `${BANNED} Act now.` }) });
    expect(result.findings).toContainEqual(expect.objectContaining({ rule: "banned_phrase", level: "warn" }));
    expect(result.findings).toContainEqual(expect.objectContaining({ rule: "spam_lexicon", level: "fail" }));
  });

  it("go back with Restore, as the other team rules do", async () => {
    await actAs("admin");
    const history = await m.rules.listTeamRulesVersions();
    const before = history.find((v) => v.summary.startsWith("Rule states for NordVPN"))!.versionNo;
    expect(await m.rules.restoreTeamRules(before)).toMatchObject({ ok: true });
    const rules = await m.rules.readTeamRules();
    expect(rules.ruleStates).toEqual({ all: {}, products: { [ids.vpn]: { banned_phrase: "advise" } } });

    // A product's states set back to nothing leaves it to all products.
    await m.rules.saveRuleStates({ scope: ids.vpn, states: {} });
    expect((await m.rules.readTeamRules()).ruleStates.products).toEqual({});
  });
});

describe("overriding a blocking finding", () => {
  let campaignId = "";

  it("is refused without a reason, with more than one line, or to someone who cannot move the campaign on", async () => {
    campaignId = await campaignAtPreview(m, actAs, "Override", ids.vpn);
    await actAs("admin");
    const item = await itemOf(campaignId);
    await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ paragraph: BANNED }) });
    const { currentVersionId } = await itemOf(campaignId);
    const ask = { contentItemId: item.id, versionId: currentVersionId!, rule: "banned_phrase", fieldPath: "body.paragraphs.0" };

    await actAs("retention");
    await expect(m.exceptions.overrideFinding({ ...ask, reason: "  " })).rejects.toThrow(/Say why/);
    await expect(m.exceptions.overrideFinding({ ...ask, reason: "One.\nTwo." })).rejects.toThrow(/one line/);
    await expect(m.exceptions.overrideFinding({ ...ask, rule: "spam_lexicon", reason: "Fine." })).rejects.toThrow(/no longer blocks/);
    await expect(m.exceptions.overrideFinding({ ...ask, versionId: "old", reason: "Fine." })).rejects.toThrow(/changed since you opened it/);
    for (const role of ["copywriter", "designer"] as const) {
      await actAs(role);
      await expect(m.exceptions.overrideFinding({ ...ask, reason: "Fine." })).rejects.toThrow(/only someone who can move the campaign on/);
    }
  });

  it("lets the requester through with a reason, records it, and opens the gate", async () => {
    await actAs("retention");
    await expect(m.campaigns.moveCampaign(campaignId, "COPY_REVIEW")).rejects.toThrow(/Fix these first/);
    const item = await itemOf(campaignId);
    const { findings } = await m.exceptions.overrideFinding({
      contentItemId: item.id,
      versionId: item.currentVersionId!,
      rule: "banned_phrase",
      fieldPath: "body.paragraphs.0",
      reason: "Legal approved this claim for the renewal campaign.",
    });
    expect(findings.filter((f) => f.level === "fail")).toEqual([]);
    expect(findings).toContainEqual(
      expect.objectContaining({ rule: "banned_phrase", level: "warn", override: expect.objectContaining({ by: "The retention", reason: "Legal approved this claim for the renewal campaign." }) }),
    );
    // Stored with the version, so the page and the gate read the same thing.
    expect((await itemOf(campaignId)).version?.lint).toEqual(findings);

    const [event] = await eventsOf(campaignId, "rule.overridden");
    expect(event).toMatchObject({ actorId: ids.retention, payload: { rule: "banned_phrase", contentItemId: item.id, fieldPath: "body.paragraphs.0", reason: "Legal approved this claim for the renewal campaign." } });

    const listed = await m.exceptions.ruleExceptionsFor(campaignId);
    expect(listed).toEqual([
      expect.objectContaining({ kind: "override", rule: "banned_phrase", ruleLabel: "Banned claims", fieldPath: "body.paragraphs.0", byName: "The retention", lapsed: false }),
    ]);
  });

  it("survives an edit to another field", async () => {
    await actAs("retention");
    const item = await itemOf(campaignId);
    const result = await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ paragraph: BANNED, closing: "A different closing line to end on." }) });
    expect(result.blocking).toBe(0);
  });

  it("lapses when the overridden field's text changes, and the finding blocks again", async () => {
    await actAs("retention");
    const item = await itemOf(campaignId);
    const result = await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ paragraph: `${BANNED} Truly.` }) });
    expect(result.findings).toContainEqual(expect.objectContaining({ rule: "banned_phrase", level: "fail" }));
    expect(result.findings.some((f) => f.override)).toBe(false);
    await expect(m.campaigns.moveCampaign(campaignId, "COPY_REVIEW")).rejects.toThrow(/Fix these first/);
    expect((await m.exceptions.ruleExceptionsFor(campaignId))[0].lapsed).toBe(true);
  });

  it("can be withdrawn, which is recorded", async () => {
    await actAs("retention");
    const [override] = await m.exceptions.ruleExceptionsFor(campaignId);
    await m.exceptions.withdrawRuleException(override.id);
    expect(await m.exceptions.ruleExceptionsFor(campaignId)).toEqual([]);
    expect(await eventsOf(campaignId, "rule.exception_withdrawn")).toHaveLength(1);
    await expect(m.exceptions.withdrawRuleException(override.id)).rejects.toThrow(/already withdrawn/);
    expect(await status(m, campaignId)).toBe("PREVIEW");
  });
});

describe("saying a rule does not apply to a campaign", () => {
  let campaignId = "";

  it("silences the rule on that campaign only, with a recorded reason", async () => {
    campaignId = await campaignAtPreview(m, actAs, "Skip", ids.vpn);
    const elsewhere = await campaignAtPreview(m, actAs, "Skip elsewhere", ids.vpn);
    await actAs("admin");
    const item = await itemOf(campaignId);
    // $0.89 is on no fact sheet: numeric grounding blocks it.
    const offer = "Use the code NORDVIP at checkout and get it for just $0.99/month ($11.88 in total, VAT may apply, $0.89 after).";
    expect((await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ offerLine: offer }) })).blocking).toBe(1);
    const other = await itemOf(elsewhere);
    await m.copy.saveCopyVersion({ contentItemId: other.id, payload: goodCopy({ offerLine: offer }) });

    await actAs("retention");
    await expect(m.exceptions.skipRule({ campaignId, rule: "numeric_grounding", reason: "" })).rejects.toThrow(/Say why/);
    await expect(m.exceptions.skipRule({ campaignId, rule: "not_a_rule", reason: "Fine." })).rejects.toThrow(/no such rule/);
    const { findings } = await m.exceptions.skipRule({ campaignId, rule: "numeric_grounding", reason: "The after-price is set by the partner, not us." });
    expect(findings[item.id].some((f) => f.rule === "numeric_grounding")).toBe(false);
    await expect(m.exceptions.skipRule({ campaignId, rule: "numeric_grounding", reason: "Again." })).rejects.toThrow(/already set as not applying/);

    expect((await eventsOf(campaignId, "rule.skipped"))[0]?.payload).toMatchObject({ rule: "numeric_grounding", reason: "The after-price is set by the partner, not us." });
    expect(await m.exceptions.ruleExceptionsFor(campaignId)).toEqual([expect.objectContaining({ kind: "skip", rule: "numeric_grounding", itemLabel: null })]);
    expect((await itemOf(elsewhere)).version?.lint).toContainEqual(expect.objectContaining({ rule: "numeric_grounding", level: "fail" }));

    // Later saves stay silenced, and the gate opens.
    await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ offerLine: `${offer} ` }) });
    await m.campaigns.moveCampaign(campaignId, "COPY_REVIEW");
    expect(await status(m, campaignId)).toBe("COPY_REVIEW");
  });

  it("brings the findings back when withdrawn", async () => {
    await actAs("copywriter");
    const [skip] = await m.exceptions.ruleExceptionsFor(campaignId);
    const { findings } = await m.exceptions.withdrawRuleException(skip.id);
    const item = await itemOf(campaignId);
    expect(findings[item.id]).toContainEqual(expect.objectContaining({ rule: "numeric_grounding", level: "fail" }));

    const said = async (type: string) => (await eventsOf(campaignId, type)).map((e) => describeEvent(e.type, e.payload, "Rita"));
    expect(await said("rule.skipped")).toEqual([
      "Rita set “Prices and numbers come from the fact sheet” as not applying to this campaign: The after-price is set by the partner, not us.",
    ]);
    expect(await said("rule.exception_withdrawn")).toEqual(["Rita withdrew the skip of “Prices and numbers come from the fact sheet”"]);
  });

  it("is refused once the campaign is paused", async () => {
    await actAs("retention");
    await m.campaigns.moveCampaign(campaignId, "pause");
    await expect(m.exceptions.skipRule({ campaignId, rule: "numeric_grounding", reason: "Fine." })).rejects.toThrow(/paused/);
  });
});

/** $0.89 is on no fact sheet. */
const WRONG_PRICE = "Use the code NORDVIP at checkout and get it for just $0.99/month ($11.88 in total, VAT may apply, $0.89 after).";

describe("an override and the finding it was given for", () => {
  it("does not let through a price the fact sheet makes wrong after it was given", async () => {
    const campaignId = await campaignAtPreview(m, actAs, "Override Facts", ids.vpn);
    await actAs("retention");
    const item = await itemOf(campaignId);
    await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ offerLine: WRONG_PRICE, header: "Family safety without surveillance" }) });
    const withFinding = await itemOf(campaignId);
    await m.exceptions.overrideFinding({
      contentItemId: item.id,
      versionId: withFinding.currentVersionId!,
      rule: "numeric_grounding",
      fieldPath: "body.offerLine",
      reason: "The partner sets the after-price.",
    });

    // The total price on the fact sheet changes, so $11.88 in the offer line is now wrong too.
    const { briefPayload } = await import("@/lib/schemas/brief");
    const row = await m.db
      .select({ id: m.schema.briefVersions.id, payload: m.schema.briefVersions.payload })
      .from(m.schema.briefs)
      .innerJoin(m.schema.briefVersions, eq(m.schema.briefVersions.id, m.schema.briefs.currentVersionId))
      .where(eq(m.schema.briefs.campaignId, campaignId))
      .get();
    const payload = briefPayload.parse(row!.payload);
    // Stands in for the requester editing the details: the same re-check runs on every brief save (server/brief/write-version.ts).
    await m.db.update(m.schema.briefVersions).set({ payload: { ...payload, facts: { ...payload.facts, priceTotal: "$15.48" } } as never }).where(eq(m.schema.briefVersions.id, row!.id));
    const { relintCurrentVersion } = await import("@/server/copy/write-version");
    const lint = await relintCurrentVersion((await m.db.query.contentItems.findFirst({ where: eq(m.schema.contentItems.id, item.id) }))!);

    const offer = lint.filter((f) => f.rule === "numeric_grounding" && f.fieldPath === "body.offerLine");
    expect(offer.find((f) => f.span === "$0.89")).toMatchObject({ level: "warn", override: { reason: "The partner sets the after-price." } });
    expect(offer.find((f) => f.span === "$11.88")).toMatchObject({ level: "fail" });
    expect(offer.find((f) => f.span === "$11.88")?.override).toBeUndefined();
    await expect(m.campaigns.moveCampaign(campaignId, "COPY_REVIEW")).rejects.toThrow(/Fix these first/);
    expect(await status(m, campaignId)).toBe("PREVIEW");
  });

  it("covers only the one of two findings in a field it was given for, and says which", async () => {
    const campaignId = await campaignAtPreview(m, actAs, "Override Two Prices", ids.vpn);
    await actAs("retention");
    const item = await itemOf(campaignId);
    const twoWrong = "Use the code NORDVIP at checkout and get it for just $0.99/month ($11.88 in total, VAT may apply, $0.89 after, $0.79 later).";
    const saved = await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ offerLine: twoWrong }) });
    expect(saved.findings.filter((f) => f.rule === "numeric_grounding").map((f) => f.span)).toEqual(["$0.89", "$0.79"]);

    const { findings } = await m.exceptions.overrideFinding({
      contentItemId: item.id,
      versionId: (await itemOf(campaignId)).currentVersionId!,
      rule: "numeric_grounding",
      fieldPath: "body.offerLine",
      findingKey: "$0.79",
      reason: "The later price is the partner's.",
    });
    expect(findings.find((f) => f.span === "$0.79")).toMatchObject({ level: "warn", override: expect.anything() });
    expect(findings.find((f) => f.span === "$0.89")).toMatchObject({ level: "fail" });
    await expect(
      m.exceptions.overrideFinding({
        contentItemId: item.id,
        versionId: (await itemOf(campaignId)).currentVersionId!,
        rule: "numeric_grounding",
        fieldPath: "body.offerLine",
        findingKey: "$9.99",
        reason: "Fine.",
      }),
    ).rejects.toThrow(/no longer blocks/);

    const stored = await m.db.query.ruleExceptions.findMany({ where: eq(m.schema.ruleExceptions.campaignId, campaignId) });
    expect(stored).toEqual([expect.objectContaining({ kind: "override", findingKey: "$0.79", step: "PREVIEW" })]);
    expect((await m.exceptions.ruleExceptionsFor(campaignId))[0].lapsed).toBe(false);
  });
});

describe("exceptions and the campaign's step", () => {
  it("lapse when given at Copywriter review and the campaign goes back to Preview", async () => {
    const comments = await import("@/server/actions/comments");
    const campaignId = await campaignAtPreview(m, actAs, "Skip Lapses", ids.vpn);
    await actAs("retention");
    const item = await itemOf(campaignId);
    await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ paragraph: BANNED }) });
    await m.exceptions.overrideFinding({
      contentItemId: item.id,
      versionId: (await itemOf(campaignId)).currentVersionId!,
      rule: "banned_phrase",
      fieldPath: "body.paragraphs.0",
      reason: "Legal approved this claim.",
    });
    await m.campaigns.moveCampaign(campaignId, "COPY_REVIEW");

    // At Preview the copywriter could not do this: they cannot move a campaign on from Preview.
    await actAs("copywriter");
    await m.exceptions.skipRule({ campaignId, rule: "numeric_grounding", reason: "Prices are checked by finance." });
    expect((await m.db.query.ruleExceptions.findMany({ where: eq(m.schema.ruleExceptions.campaignId, campaignId) })).map((e) => [e.kind, e.step])).toEqual([
      ["override", "PREVIEW"],
      ["skip", "COPY_REVIEW"],
    ]);
    const current = await itemOf(campaignId);
    await comments.addComment({ campaignId, targetType: "content_version", targetId: current.currentVersionId!, fieldPath: null, body: "Tighten the opening." });
    await m.campaigns.moveCampaign(campaignId, "PREVIEW");
    expect(await status(m, campaignId)).toBe("PREVIEW");

    // The copywriter's skip is gone; the requester's own override from Preview stays.
    expect((await m.exceptions.ruleExceptionsFor(campaignId)).map((e) => e.kind)).toEqual(["override"]);
    const [lapsed] = await eventsOf(campaignId, "rule.exceptions_lapsed");
    expect(describeEvent(lapsed.type, lapsed.payload, "Rita")).toBe(
      "The campaign went back to Preview, so 1 guardrail set aside at Copywriter review applies again",
    );

    // Back at Preview, a price on no fact sheet holds the campaign again.
    await actAs("retention");
    const saved = await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ paragraph: BANNED, offerLine: WRONG_PRICE }) });
    expect(saved.findings).toContainEqual(expect.objectContaining({ rule: "numeric_grounding", level: "fail" }));
    await expect(m.campaigns.moveCampaign(campaignId, "COPY_REVIEW")).rejects.toThrow(/Fix these first/);
  });

  it("are refused at Output, where the copy is signed off", async () => {
    const campaignId = await campaignAtPreview(m, actAs, "Exceptions At Output", ids.vpn);
    await actAs("retention");
    const item = await itemOf(campaignId);
    await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy() });
    await m.campaigns.moveCampaign(campaignId, "COPY_REVIEW");
    await actAs("copywriter");
    await m.campaigns.moveCampaign(campaignId, "OUTPUT");
    expect(await status(m, campaignId)).toBe("OUTPUT");

    await actAs("retention");
    const versionId = (await itemOf(campaignId)).currentVersionId!;
    const ask = { contentItemId: item.id, versionId, rule: "spam_lexicon", fieldPath: "header", reason: "Fine." };
    await expect(m.exceptions.skipRule({ campaignId, rule: "numeric_grounding", reason: "Fine." })).rejects.toThrow("The copy is signed off, so nothing more can be set aside at Output. To set a guardrail aside, click “Reopen the copy” first.");
    await expect(m.exceptions.overrideFinding(ask)).rejects.toThrow("The copy is signed off, so nothing more can be set aside at Output. To set a guardrail aside, click “Reopen the copy” first.");
    await expect(m.exceptions.dismissFinding(ask)).rejects.toThrow("The copy is signed off, so nothing more can be set aside at Output. To set a guardrail aside, click “Reopen the copy” first.");
    expect(await m.exceptions.ruleExceptionsFor(campaignId)).toEqual([]);
  });
});
