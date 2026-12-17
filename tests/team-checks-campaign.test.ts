import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { describeEvent } from "@/lib/event-labels";
import { campaignAtPreview, goodCopy, loadMods, seedPeople, status, type Mods, type Role } from "./exception-campaign";

/**
 * A check the team wrote on its page, on a real campaign: it advises with its
 * good example beside the finding, blocks only once an admin sets it to, and
 * then lets the campaign through on a named override or skip like any rule.
 * The product's banned phrases from the page take the place of the ones in
 * Settings. Its warning can be dismissed like any warning. The rules preview
 * and the noise report know the check by its rule
 * id and name. Through the real server actions against a real database; only
 * Next's request context is mocked.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-team-checks-"));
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
let campaignId = "";

async function actAs(role: Role) {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

const RULE = "team:no-lifetime-promises";
const field = (text: string) => ({ text, source: "human" as const, status: "draft" as const, locked: false, lastEditedBy: null });
const lifetime = (text = "Lifetime safety for the people you love") => ({ ...goodCopy(), subjectOptions: [field(text)] });
const itemOf = async () => (await m.copy.itemsForCampaign(campaignId))[0];
const save = async (payload: unknown) => (await m.copy.saveCopyVersion({ contentItemId: (await itemOf()).id, payload })).findings;

beforeAll(async () => {
  m = await loadMods();
  ids = await seedPeople(m);
  await actAs("admin");
  const saved = await m.rules.saveTeamRules({
    title: "Guardrails (VPN)",
    origin: { kind: "confluence", pageId: "500", version: 1 },
    scope: ids.vpn,
    proposal: {
      bannedPhrases: ["peace of mind"],
      checks: [
        {
          id: RULE,
          name: "No lifetime promises",
          kind: "mustNotContain",
          field: "subject",
          when: { messageTypes: ["marketing"] },
          values: ["lifetime", "forever"],
          good: "Your VPN ends in 3 days",
          notThis: "Lifetime protection",
        },
      ],
    },
  });
  if (!saved.ok) throw new Error(saved.error);
  campaignId = await campaignAtPreview(m, actAs, "Team Checks", ids.vpn);
});

describe("a team check on a campaign", () => {
  it("advises, with the page's good example, and nothing blocks", async () => {
    await actAs("retention");
    const findings = await save(lifetime());
    expect(findings).toEqual([
      {
        rule: RULE,
        level: "warn",
        detail: "No lifetime promises: the subject has “lifetime”.",
        fieldPath: "subjectOptions.0",
        span: "lifetime",
        example: "Your VPN ends in 3 days",
      },
    ]);
    expect(findings.some((f) => f.rule === "banned_phrase"), "Settings' “guaranteed” is not this product's list").toBe(false);
  });

  it("is in the preview of a rules change: set to block, and a new check a page brings", async () => {
    await actAs("admin");
    const blocking = await m.rules.previewRulesChange({ kind: "states", scope: ids.vpn, states: { [RULE]: "block" } });
    if (!blocking.ok) throw new Error(blocking.error);
    expect(blocking.impact.targets.map((t) => [t.name, t.rules])).toEqual([
      ["Team Checks", [{ rule: RULE, label: "No lifetime promises", newly: 0, stopped: 0, nowBlocking: 1, nowAdvising: 0 }]],
    ]);

    const page = await m.rules.previewRulesChange({
      kind: "import",
      title: "Guardrails (VPN)",
      origin: { kind: "confluence", pageId: "500", version: 2 },
      scope: ids.vpn,
      proposal: {
        checks: [
          {
            id: "team:name-the-loved-ones",
            name: "Name the loved ones",
            kind: "mustContain",
            field: "subject",
            values: ["family"],
            good: "Safety for your family",
            notThis: "Safety for you",
          },
        ],
      },
    });
    if (!page.ok) throw new Error(page.error);
    // The page's checks take the place of the ones saved, so the lifetime check stops and the new one fires.
    expect(page.impact.targets.map((t) => t.rules.map((r) => [r.label, r.newly, r.stopped]))).toEqual([
      [
        ["Name the loved ones", 1, 0],
        ["No lifetime promises", 0, 1],
      ],
    ]);
  });

  it("uses the product's banned phrases from the page in place of the ones in Settings", async () => {
    await actAs("retention");
    const findings = await save(goodCopy({ paragraph: "It gives you peace of mind, sharing only what everyone has agreed to share, and nothing beyond that." }));
    expect(findings.map((f) => [f.rule, f.level, f.span])).toEqual([["banned_phrase", "fail", "peace of mind"]]);
  });

  it("blocks once an admin sets it to block, until a named person overrides it", async () => {
    await actAs("admin");
    expect(await m.rules.saveRuleStates({ scope: ids.vpn, states: { [RULE]: "block" } })).toMatchObject({ ok: true });
    await actAs("retention");
    const findings = await save(lifetime());
    expect(findings.map((f) => [f.rule, f.level])).toEqual([[RULE, "fail"]]);
    await expect(m.campaigns.moveCampaign(campaignId, "COPY_REVIEW")).rejects.toThrow(/^Fix these first: /);

    const item = await itemOf();
    const out = await m.exceptions.overrideFinding({
      contentItemId: item.id,
      versionId: item.currentVersionId!,
      rule: RULE,
      fieldPath: "subjectOptions.0",
      reason: "The lifetime deal is the offer this time.",
    });
    expect(out.findings).toEqual([expect.objectContaining({ rule: RULE, level: "warn", example: "Your VPN ends in 3 days", override: expect.objectContaining({ by: "The retention" }) })]);
    await m.campaigns.moveCampaign(campaignId, "COPY_REVIEW");
    expect(await status(m, campaignId)).toBe("COPY_REVIEW");
  });

  it("can be set as not applying to the campaign, and the trail names it", async () => {
    await actAs("copywriter");
    await m.exceptions.skipRule({ campaignId, rule: RULE, reason: "A lifetime-deal campaign." });
    const item = await itemOf();
    expect((item.version?.lint ?? []).filter((f) => f.rule === RULE)).toEqual([]);
    const shown = await m.exceptions.ruleExceptionsFor(campaignId);
    expect(shown.map((e) => [e.kind, e.ruleLabel])).toEqual(
      expect.arrayContaining([
        ["skip", "No lifetime promises"],
        ["override", "No lifetime promises"],
      ]),
    );
    const skipped = await m.db.query.events.findFirst({ where: (e, { eq }) => eq(e.type, "rule.skipped") });
    expect(describeEvent(skipped!.type, skipped!.payload, "Rita")).toBe("Rita set “No lifetime promises” as not applying to this campaign: A lifetime-deal campaign.");
  });

  it("can have its warning dismissed, and is counted in the noise report under its name", async () => {
    await actAs("admin");
    await m.rules.saveRuleStates({ scope: ids.vpn, states: {} });
    await actAs("copywriter");
    const skip = (await m.exceptions.ruleExceptionsFor(campaignId)).find((e) => e.kind === "skip")!;
    await m.exceptions.withdrawRuleException(skip.id);
    await save(lifetime("Forever safe, for the people you love"));
    const item = await itemOf();
    const { findings } = await m.exceptions.dismissFinding({ contentItemId: item.id, versionId: item.currentVersionId!, rule: RULE, fieldPath: "subjectOptions.0" });
    expect(findings).toEqual([expect.objectContaining({ rule: RULE, level: "warn", span: "forever", dismissed: expect.objectContaining({ reason: "" }) })]);

    await actAs("admin");
    const { ruleNoiseReport } = await import("@/server/actions/rule-reports");
    expect((await ruleNoiseReport(90)).find((r) => r.rule === RULE)).toEqual({
      rule: RULE,
      label: "No lifetime promises",
      productId: ids.vpn,
      product: "NordVPN",
      fired: 1,
      campaigns: 1,
      dismissed: 1,
      signedOffPast: 0,
      overridden: 1,
      skipped: 1,
    });
  });
});
