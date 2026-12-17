import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { copyPayload } from "@/lib/schemas/copy";
import { BANNED, campaignAtPreview, goodCopy, loadMods, seedPeople, type Mods, type Role } from "./exception-campaign";

/**
 * The impact preview of a rules change: the open campaigns and the gold
 * examples checked against the rules in use and the rules after the change,
 * through the real server actions against a real database. Only Next's
 * request context is mocked.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-rules-impact-"));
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

/** Every row the preview could have touched, to show it touched none. */
async function everything() {
  const s = m.schema;
  return JSON.stringify(
    await Promise.all([
      m.db.select().from(s.settings),
      m.db.select().from(s.teamRulesVersions),
      m.db.select().from(s.contentVersions),
      m.db.select().from(s.contentItems),
      m.db.select().from(s.events),
      m.db.select().from(s.ruleExceptions),
      m.db.select().from(s.exampleLibrary),
      m.db.select().from(s.campaigns),
    ]),
  );
}

beforeAll(async () => {
  m = await loadMods();
  ids = await seedPeople(m);

  // A NordVPN campaign whose copy makes a banned claim, and a NordPass one whose copy passes everything.
  vpnCampaign = await campaignAtPreview(m, actAs, "Impact VPN", ids.vpn);
  passCampaign = await campaignAtPreview(m, actAs, "Impact Pass", ids.pass);
  await actAs("admin");
  await m.copy.saveCopyVersion({ contentItemId: (await itemOf(vpnCampaign)).id, payload: goodCopy({ paragraph: BANNED }) });
  await m.copy.saveCopyVersion({ contentItemId: (await itemOf(passCampaign)).id, payload: goodCopy() });

  // A gold example for NordVPN with the same claim in it, as a cell of the campaign's brief.
  const item = await itemOf(vpnCampaign);
  const brief = await m.copy.currentBrief(vpnCampaign);
  await m.db.insert(m.schema.exampleLibrary).values({
    workstreamId: ids.vpn,
    label: "Gold Renewal · Email",
    tags: [],
    briefPayload: { ...brief!, campaignName: "Gold Renewal" },
    approvedCopyPayload: copyPayload.parse(goodCopy({ paragraph: BANNED })),
    touchpointKey: item.touchpointKey,
    variantKey: item.variantKey,
    block: "email",
    quality: "gold",
  });
});

describe("previewing a rules change", () => {
  it("is refused to anyone but an admin", async () => {
    await actAs("retention");
    await expect(m.rules.previewRulesChange({ kind: "states", scope: "all", states: {} })).rejects.toThrow(/Admin/);
  });

  it("refuses a change not in the expected form", async () => {
    await actAs("admin");
    expect(await m.rules.previewRulesChange({ kind: "nothing" })).toMatchObject({ ok: false });
    expect(await m.rules.previewRulesChange({ kind: "restore", versionNo: 99 })).toEqual({ ok: false, error: "There is no version 99." });
  });

  it("shows a rule turned off stopping on the product's campaign and gold example, and nowhere else, writing nothing", async () => {
    await actAs("admin");
    const before = await everything();
    const out = await m.rules.previewRulesChange({ kind: "states", scope: ids.vpn, states: { banned_phrase: "off" } });
    expect(await everything()).toBe(before);

    if (!out.ok) throw new Error(out.error);
    expect(out.impact.checked).toEqual({ campaigns: 2, examples: 1 });
    expect(out.impact.targets).toEqual([
      {
        kind: "campaign",
        id: vpnCampaign,
        name: "Impact VPN",
        product: "NordVPN",
        rules: [{ rule: "banned_phrase", label: "Banned claims", newly: 0, stopped: 1, nowBlocking: 0, nowAdvising: 0 }],
      },
      {
        kind: "example",
        id: `${ids.vpn}|Gold Renewal`,
        name: "Gold Renewal",
        product: "NordVPN",
        rules: [{ rule: "banned_phrase", label: "Banned claims", newly: 0, stopped: 1, nowBlocking: 0, nowAdvising: 0 }],
      },
    ]);
  });

  it("shows a blocking rule set to advise as no longer blocking", async () => {
    await actAs("admin");
    const out = await m.rules.previewRulesChange({ kind: "states", scope: "all", states: { banned_phrase: "advise" } });
    if (!out.ok) throw new Error(out.error);
    expect(out.impact.targets.map((t) => [t.name, t.rules.map((r) => [r.rule, r.nowAdvising])])).toEqual([
      ["Impact VPN", [["banned_phrase", 1]]],
      ["Gold Renewal", [["banned_phrase", 1]]],
    ]);
  });

  it("shows nothing for a change that touches no check, such as a page's voice", async () => {
    await actAs("admin");
    const out = await m.rules.previewRulesChange({
      kind: "import",
      title: "Knowledge base (VPN)",
      origin: { kind: "pdf", filename: "kb.pdf", sha256: "x" },
      proposal: { voice: "Plain and warm." },
      scope: ids.vpn,
    });
    expect(out).toEqual({ ok: true, impact: { checked: { campaigns: 2, examples: 1 }, targets: [] } });
  });

  it("shows a restore bringing back a rule a later version turned off, against the rules as saved", async () => {
    await actAs("admin");
    const first = await m.rules.saveRuleStates({ scope: ids.vpn, states: { banned_phrase: "block" } });
    const saved = await m.rules.saveRuleStates({ scope: ids.vpn, states: { banned_phrase: "off" } });
    if (!first.ok || !first.version || !saved.ok || !saved.version) throw new Error("not saved");
    const before = await everything();
    const out = await m.rules.previewRulesChange({ kind: "restore", versionNo: first.version });
    expect(await everything()).toBe(before);
    if (!out.ok) throw new Error(out.error);
    expect(out.impact.targets.map((t) => [t.name, t.rules.map((r) => [r.rule, r.newly])])).toEqual([
      ["Impact VPN", [["banned_phrase", 1]]],
      ["Gold Renewal", [["banned_phrase", 1]]],
    ]);
  });

  it("leaves out a rule the campaign skips, and campaigns that are done", async () => {
    await actAs("admin");
    await m.rules.saveRuleStates({ scope: ids.vpn, states: {} });
    await actAs("retention");
    await m.exceptions.skipRule({ campaignId: vpnCampaign, rule: "banned_phrase", reason: "A partner campaign with its own legal text." });
    await m.db.update(m.schema.campaigns).set({ status: "DONE" }).where(eq(m.schema.campaigns.id, passCampaign));

    await actAs("admin");
    const out = await m.rules.previewRulesChange({ kind: "states", scope: "all", states: { banned_phrase: "off" } });
    if (!out.ok) throw new Error(out.error);
    expect(out.impact.checked).toEqual({ campaigns: 1, examples: 1 });
    expect(out.impact.targets.map((t) => t.name)).toEqual(["Gold Renewal"]);
  });
});

describe("comparing findings", () => {
  const finding = (rule: string, level: "warn" | "fail", fieldPath = "body") => ({ rule, level, detail: "", fieldPath });

  it("counts by rule what appears, what goes and what changes level, per cell", async () => {
    const { compareFindings } = await import("@/server/rules/impact");
    expect(
      compareFindings([
        { key: "a", before: [finding("banned_phrase", "fail"), finding("spam_allcaps", "warn")], after: [finding("banned_phrase", "warn")] },
        // The same finding in another cell is another finding.
        { key: "b", before: [], after: [finding("banned_phrase", "fail"), finding("spam_allcaps", "warn", "header")] },
        { key: "c", before: [finding("cta_words", "warn")], after: [finding("cta_words", "fail")] },
      ]),
    ).toEqual([
      { rule: "banned_phrase", label: "Banned claims", newly: 1, stopped: 0, nowBlocking: 0, nowAdvising: 1 },
      { rule: "spam_allcaps", label: "All-caps words", newly: 1, stopped: 1, nowBlocking: 0, nowAdvising: 0 },
      { rule: "cta_words", label: "Call to action, word count", newly: 0, stopped: 0, nowBlocking: 1, nowAdvising: 0 },
    ]);
  });

  it("names a rule the app does not list by its id, so rules added later show without a change here", async () => {
    const { compareFindings } = await import("@/server/rules/impact");
    expect(compareFindings([{ key: "a", before: [], after: [finding("made_up_rule", "warn")] }])).toEqual([
      { rule: "made_up_rule", label: "made_up_rule", newly: 1, stopped: 0, nowBlocking: 0, nowAdvising: 0 },
    ]);
  });

  it("names a team check from its page by the check's name", async () => {
    const { compareFindings } = await import("@/server/rules/impact");
    expect(compareFindings([{ key: "a", before: [], after: [finding("team:no-jargon", "warn")] }])).toEqual([
      { rule: "team:no-jargon", label: "No jargon", newly: 1, stopped: 0, nowBlocking: 0, nowAdvising: 0 },
    ]);
  });
});
