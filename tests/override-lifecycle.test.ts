import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { describeEvent } from "@/lib/event-labels";
import { BANNED, campaignAtPreview, goodCopy, loadMods, seedPeople, status, type Mods, type Role } from "./exception-campaign";

/**
 * No rule is a hard stop: a campaign whose copy keeps blocking findings, a
 * banned claim and a fact check among them, reaches Done once a named person
 * overrides each with a reason. Through the real server actions against a
 * real database, as in lifecycle.test.ts; only Next's request context is mocked.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-override-lifecycle-"));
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

beforeAll(async () => {
  m = await loadMods();
  ids = await seedPeople(m);
});

const itemOf = async () => (await m.copy.itemsForCampaign(campaignId))[0];
/** $0.89 is on no fact sheet, so numeric grounding blocks the offer line. */
const OFFER = "Use the code NORDVIP at checkout and get it for just $0.99/month ($11.88 in total, VAT may apply, $0.89 after).";

describe("a campaign with overridden blocking findings, preview to done", () => {
  it("is held at Preview by its blocking findings", async () => {
    campaignId = await campaignAtPreview(m, actAs, "Override Lifecycle", ids.vpn);
    await actAs("admin");
    const item = await itemOf();
    const saved = await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy({ paragraph: BANNED, offerLine: OFFER }) });
    expect(saved.findings.filter((f) => f.level === "fail").map((f) => f.rule).sort()).toEqual(["banned_phrase", "numeric_grounding"]);

    await actAs("retention");
    await expect(m.campaigns.moveCampaign(campaignId, "COPY_REVIEW")).rejects.toThrow(/^Fix these first: /);
  });

  it("moves on once the requester overrides each, with a reason", async () => {
    await actAs("retention");
    const item = await itemOf();
    await m.exceptions.overrideFinding({
      contentItemId: item.id,
      versionId: item.currentVersionId!,
      rule: "banned_phrase",
      fieldPath: "body.paragraphs.0",
      reason: "Legal approved this claim for the renewal campaign.",
    });
    // One override lets one finding through; the fact check still holds the campaign.
    await expect(m.campaigns.moveCampaign(campaignId, "COPY_REVIEW")).rejects.toThrow(/\$0\.89/);

    const { findings } = await m.exceptions.overrideFinding({
      contentItemId: item.id,
      versionId: item.currentVersionId!,
      rule: "numeric_grounding",
      fieldPath: "body.offerLine",
      reason: "The partner sets the after-price; it is in their contract.",
    });
    expect(findings.filter((f) => f.level === "fail")).toEqual([]);

    await m.campaigns.moveCampaign(campaignId, "COPY_REVIEW");
    expect(await status(m, campaignId)).toBe("COPY_REVIEW");
  });

  it("shows the copywriter both overrides at their sign-off, and the sign-off takes", async () => {
    await actAs("copywriter");
    const item = await itemOf();
    const overridden = (item.version?.lint ?? []).filter((f) => f.override);
    expect(overridden.map((f) => [f.rule, f.level, f.override?.by])).toEqual(
      expect.arrayContaining([
        ["banned_phrase", "warn", "The retention"],
        ["numeric_grounding", "warn", "The retention"],
      ]),
    );
    const shown = await m.exceptions.ruleExceptionsFor(campaignId);
    expect(shown.map((e) => [e.ruleLabel, e.lapsed])).toEqual(
      expect.arrayContaining([
        ["Banned claims", false],
        ["Prices and numbers come from the fact sheet", false],
      ]),
    );

    await m.campaigns.moveCampaign(campaignId, "OUTPUT", "Overrides read and accepted.");
    expect(await status(m, campaignId)).toBe("OUTPUT");
    const live = (await m.campaigns.approvalsForCampaign(campaignId)).filter((a) => a.gate === "copy" && !a.voidedAt);
    expect(live.map((a) => a.approverId)).toEqual([ids.copywriter]);
    expect(live[0].note).toBe("Overrides read and accepted.");
  });

  it("reaches Done when the requester marks it exported", async () => {
    await actAs("retention");
    await m.campaigns.moveCampaign(campaignId, "DONE");
    expect(await status(m, campaignId)).toBe("DONE");
    // Done changes nothing any more, overrides included.
    await expect(m.exceptions.ruleExceptionsFor(campaignId)).resolves.toHaveLength(2);
    const [first] = await m.exceptions.ruleExceptionsFor(campaignId);
    await expect(m.exceptions.withdrawRuleException(first.id)).rejects.toThrow(/nothing on it changes/);
  });

  it("leaves both overrides in the audit trail as sentences", async () => {
    const rows = await m.db.query.events.findMany({
      where: and(eq(m.schema.events.campaignId, campaignId), eq(m.schema.events.type, "rule.overridden")),
    });
    expect(rows.map((e) => describeEvent(e.type, e.payload, "Rita"))).toEqual([
      "Rita overrode “Banned claims” on paragraph 1: Legal approved this claim for the renewal campaign.",
      "Rita overrode “Prices and numbers come from the fact sheet” on offer line: The partner sets the after-price; it is in their contract.",
    ]);
  });
});
