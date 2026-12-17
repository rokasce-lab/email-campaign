import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parseTeamRules, rulesFor, type RulesProposal } from "@/lib/rules/team-rules";
import type { AiReading } from "@/server/rules/extract";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-rules-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");
delete process.env.CONFLUENCE_BASE_URL;

let cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  rules: typeof import("@/server/actions/rules");
  campaigns: typeof import("@/server/actions/campaigns");
  extract: typeof import("@/server/rules/extract");
};
let m: Mods;
const ids: Record<string, string> = {};
const product: Record<"vpn" | "pass", string> = { vpn: "", pass: "" };

async function actAs(role: "admin" | "retention") {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

const pdf = (name: string) => {
  const fd = new FormData();
  fd.set("file", new File([Buffer.from("%PDF-1.4 page")], name, { type: "application/pdf" }));
  return fd;
};

const NAMING: RulesProposal["naming"] = {
  parts: [
    { label: "Product name", kind: "oneOf", values: ["V", "P"], optional: false, scope: "campaign", note: "" },
    { label: "Campaign type", kind: "words", values: [], optional: false, scope: "campaign", note: "" },
    { label: "Deal", kind: "deal", values: [], optional: false, scope: "campaign", note: "" },
    { label: "Extra details", kind: "send", values: [], optional: false, scope: "email", note: "" },
  ],
  examples: ["V-Retention-2y64-Main"],
};
/** The sections read from a page's tables, which no save from before them has. */
const NO_LISTS = { bannedPhrases: null, warningPhrases: null, allowedLinks: null, disclaimerWording: null, checks: null, limits: null };

const reads: Record<string, AiReading> = {
  "RET-Braze template naming rules-011226-112054.pdf": { naming: NAMING, footerBlocks: null, buttonColours: null },
  "RET-Knowledge base (General)-011226-111640.pdf": { naming: null, footerBlocks: ["V-footer-a_LOC", "V-footer-b_LOC"], buttonColours: null },
  "Unrelated.pdf": { naming: null, footerBlocks: null, buttonColours: null },
  "Broken naming.pdf": { naming: { ...NAMING!, examples: ["NotAName"] }, footerBlocks: null, buttonColours: null },
  // An answer with more than the AI is asked for: the voice is the page's own words, never the AI's.
  "Voice by the AI.pdf": { naming: null, footerBlocks: ["V-footer-c_LOC"], buttonColours: null, voice: "Written by the AI." } as AiReading,
};

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    rules: await import("@/server/actions/rules"),
    campaigns: await import("@/server/actions/campaigns"),
    extract: await import("@/server/rules/extract"),
  };
  for (const role of ["admin", "retention"] as const) {
    const [u] = await m.db.insert(m.schema.users).values({ email: `${role}@rules.test`, name: `The ${role}`, role, passwordHash: "x" }).returning();
    ids[role] = u.id;
  }
  const [vpn, pass] = await m.db.insert(m.schema.workstreams).values([{ name: "NordVPN", slug: "nordvpn" }, { name: "NordPass", slug: "nordpass" }]).returning();
  product.vpn = vpn.id;
  product.pass = pass.id;
  m.extract.__setRulesExtractorForTests(async (page) => {
    const proposal = reads[page.origin.kind === "pdf" ? page.origin.filename : ""];
    return proposal ? { ok: true, proposal, meta: { model: "fake", costUsdMicros: 0, latencyMs: 1 } } : { ok: false, error: "unknown page" };
  });
});

describe("importing the team's rules", () => {
  it("is for admins only", async () => {
    await actAs("retention");
    await expect(m.rules.proposeRulesFromPdf(pdf("Unrelated.pdf"))).rejects.toThrow();
  });

  it("proposes what a page holds, names the page without the export suffix, and saves only its sections", async () => {
    await actAs("admin");
    const naming = await m.rules.proposeRulesFromPdf(pdf("RET-Braze template naming rules-011226-112054.pdf"));
    expect(naming).toMatchObject({ ok: true, title: "Braze template naming rules", problems: [] });
    expect((await m.rules.readTeamRules()).all).toMatchObject({ naming: null, footerBlocks: null });

    if (!naming.ok) throw new Error("expected a proposal");
    expect(await m.rules.saveTeamRules({ ...naming, scope: "all" })).toMatchObject({ ok: true });

    const footers = await m.rules.proposeRulesFromPdf(pdf("RET-Knowledge base (General)-011226-111640.pdf"));
    if (!footers.ok) throw new Error("expected a proposal");
    expect(await m.rules.saveTeamRules({ ...footers, scope: "all" })).toMatchObject({ ok: true });

    const saved = await m.rules.readTeamRules();
    expect(saved.all.naming).toEqual(NAMING);
    expect(saved.all.footerBlocks).toEqual(["V-footer-a_LOC", "V-footer-b_LOC"]);
    expect(saved.sources.map((s) => [s.section, s.scope, s.title, s.importedBy])).toEqual([
      ["naming", "all", "Braze template naming rules", "The admin"],
      ["footerBlocks", "all", "Knowledge base (General)", "The admin"],
    ]);
  });

  it("refuses a page with none of the rules, and rules that refuse their own examples", async () => {
    await actAs("admin");
    expect(await m.rules.proposeRulesFromPdf(pdf("Unrelated.pdf"))).toMatchObject({ ok: false, error: expect.stringContaining("none of the rules") });
    const broken = await m.rules.proposeRulesFromPdf(pdf("Broken naming.pdf"));
    expect(broken).toMatchObject({ ok: true, problems: ['The page\'s own example "NotAName" does not follow these parts.'] });
    expect(await m.rules.saveTeamRules({ ...broken, scope: "all" })).toMatchObject({ ok: false });
    expect((await m.rules.readTeamRules()).all.naming).toEqual(NAMING);
  });

  it("takes no voice, visual guidance or examples from a PDF, or from the AI", async () => {
    await actAs("admin");
    const read = await m.rules.proposeRulesFromPdf(pdf("Voice by the AI.pdf"));
    expect(read).toMatchObject({ ok: true, problems: [], proposal: { footerBlocks: ["V-footer-c_LOC"], voice: null, visualGuidance: null, examples: null } });
  });

  it("signs off details whose campaign name breaks the saved naming rules, and holds it for a name with spaces", async () => {
    const { fullSpec } = await import("./spec-fixtures");
    await actAs("retention");
    const ws = (await m.campaigns.listWorkstreams())[0];
    const fd = new FormData();
    fd.set("name", "Naming check");
    fd.set("workstreamId", ws.id);
    const created = await m.campaigns.createCampaign(fd);
    if (!created.ok) throw new Error(created.error);

    await m.campaigns.saveDetails(created.id, fullSpec({ campaignName: "Renewal EarlyRenewal" }).details);
    await expect(m.campaigns.moveCampaign(created.id, "VISUALS")).rejects.toThrow(/Leave out spaces/);

    const saved = await m.campaigns.saveDetails(created.id, fullSpec({ campaignName: "Renewal_EarlyRenewal_LT" }).details);
    expect(saved).toEqual({ status: "saved", gaps: [] });
    await m.campaigns.moveCampaign(created.id, "VISUALS");
    expect((await m.campaigns.getCampaign(created.id))?.status).toBe("VISUALS");
  });

  it("refuses to save over stored rules it cannot read, and stores colours in one case for the page's product", async () => {
    await actAs("admin");
    const { eq } = await import("drizzle-orm");
    const before = (await m.db.query.settings.findFirst({ where: eq(m.schema.settings.key, "teamRules") }))!;
    await m.db.update(m.schema.settings).set({ value: { naming: { parts: "broken" } } as never }).where(eq(m.schema.settings.key, "teamRules"));
    const colours = { title: "Knowledge base (VPN)", origin: { kind: "pdf", filename: "vpn.pdf", sha256: "x" }, proposal: { naming: null, footerBlocks: null, buttonColours: { transactional: "#3e5fff", marketing: "#e02f1f" } }, scope: product.vpn };
    expect(await m.rules.saveTeamRules(colours)).toMatchObject({ ok: false, error: expect.stringContaining("can't be read") });

    await m.db.update(m.schema.settings).set({ value: before.value }).where(eq(m.schema.settings.key, "teamRules"));
    expect(await m.rules.saveTeamRules(colours)).toMatchObject({ ok: true });
    const saved = await m.rules.readTeamRules();
    expect(saved.products[product.vpn].buttonColours).toEqual({ transactional: "#3E5FFF", marketing: "#E02F1F" });
    expect(saved.all.buttonColours).toBeNull();
  });

  it("gives each product its own rules, with the rules for all products filling what a product leaves out", async () => {
    await actAs("admin");
    const pass = { title: "Knowledge base (Pass)", origin: { kind: "pdf", filename: "pass.pdf", sha256: "y" }, proposal: { naming: null, footerBlocks: null, buttonColours: { marketing: "#00cfb6" } }, scope: product.pass };
    expect(await m.rules.saveTeamRules({ ...pass, scope: "not-a-product" })).toMatchObject({ ok: false, error: expect.stringContaining("no longer in the list") });
    expect(await m.rules.saveTeamRules(pass)).toMatchObject({ ok: true });
    const saved = await m.rules.readTeamRules();

    expect(rulesFor(saved, product.pass)).toMatchObject({ naming: NAMING, footerBlocks: ["V-footer-a_LOC", "V-footer-b_LOC"], buttonColours: { transactional: null, marketing: "#00CFB6" } });
    expect(rulesFor(saved, product.vpn).buttonColours).toEqual({ transactional: "#3E5FFF", marketing: "#E02F1F" });
    expect(rulesFor(saved, null).buttonColours).toBeNull();
    expect(saved.sources.filter((s) => s.section === "buttonColours").map((s) => [s.scope, s.title])).toEqual([
      [product.vpn, "Knowledge base (VPN)"],
      [product.pass, "Knowledge base (Pass)"],
    ]);
  });

  it("reads rules saved before products had their own, giving each section to the product its page names", () => {
    const products = [
      { id: "p-vpn", name: "NordVPN", slug: "nordvpn-retention" },
      { id: "p-pass", name: "NordPass", slug: "nordpass" },
      { id: "p-cov", name: "Coveron", slug: "coveron" },
    ];
    const at = { origin: { kind: "pdf", filename: "f.pdf", sha256: "z" }, importedAt: "2026-12-01T13:02:43.894Z", importedBy: "Administrator" };
    const colours = { transactional: "#3E5FFF", marketing: "#E02F1F" };
    const flat = parseTeamRules(
      {
        naming: NAMING,
        footerBlocks: ["V-footer-a_LOC"],
        buttonColours: colours,
        sources: [
          { section: "naming", title: "Braze template naming rules", ...at },
          { section: "buttonColours", title: "Knowledge base (VPN)", ...at },
          { section: "footerBlocks", title: "Knowledge base (General)", ...at },
        ],
      },
      products,
    )!;
    expect(flat.all).toEqual({ naming: NAMING, footerBlocks: ["V-footer-a_LOC"], buttonColours: null, voice: null, visualGuidance: null, examples: null, templateSlots: null, ...NO_LISTS });
    expect(flat.products).toEqual({ "p-vpn": { naming: null, footerBlocks: null, buttonColours: colours, voice: null, visualGuidance: null, examples: null, templateSlots: null, ...NO_LISTS } });
    expect(flat.sources.map((s) => s.scope)).toEqual(["all", "p-vpn", "all"]);

    const bySender = parseTeamRules(
      {
        all: { naming: NAMING, footerBlocks: null, buttonColours: null },
        nordvpn: { naming: null, footerBlocks: null, buttonColours: colours },
        nordpass: { naming: null, footerBlocks: null, buttonColours: { transactional: null, marketing: "#00CFB6" } },
        sources: [{ section: "buttonColours", scope: "nordpass", title: "Knowledge base (Pass)", ...at }],
      },
      products,
    )!;
    expect(rulesFor(bySender, "p-vpn").buttonColours).toEqual(colours);
    expect(rulesFor(bySender, "p-pass").buttonColours).toEqual({ transactional: null, marketing: "#00CFB6" });
    expect(rulesFor(bySender, "p-cov")).toMatchObject({ naming: NAMING, buttonColours: null });
    expect(bySender.sources.map((s) => s.scope)).toEqual(["p-pass"]);
    expect(parseTeamRules(flat, products)).toEqual(flat);
  });

  it("reads rules saved while email colours were a section, without them", () => {
    const at = { origin: { kind: "confluence", pageId: "1", version: 3 }, importedAt: "2026-12-11T07:40:00.000Z", importedBy: "Administrator" };
    const button = { transactional: null, marketing: "#00CFB6" };
    const stored = {
      all: { naming: NAMING, footerBlocks: ["V-footer-a_LOC"], buttonColours: null },
      products: {
        "p-pass": { naming: null, footerBlocks: null, buttonColours: button, emailColours: { text: "#191A1C", background: "#F5F4F1", outerBackground: "#F5F4F1" } },
      },
      sources: [
        { section: "buttonColours", scope: "p-pass", title: "Knowledge base (Pass)", ...at },
        { section: "emailColours", scope: "p-pass", title: "Knowledge base (Pass)", ...at },
      ],
    };
    const rules = parseTeamRules(stored, [{ id: "p-pass", name: "NordPass", slug: "nordpass" }])!;
    expect(rules).not.toBeNull();
    expect(rulesFor(rules, "p-pass")).toEqual({ naming: NAMING, footerBlocks: ["V-footer-a_LOC"], buttonColours: button, voice: null, visualGuidance: null, examples: [], templateSlots: {}, ...NO_LISTS, checks: [] });
    expect(rules.sources.map((s) => s.section)).toEqual(["buttonColours"]);
  });

  it("matches a page's title to a product by name, and leaves a product it can't find to the admin", async () => {
    const { scopeFromTitle } = await import("@/lib/rules/team-rules");
    const products = [
      { id: "p-vpn", name: "NordVPN", slug: "nordvpn-retention" },
      { id: "p-pass", name: "NordPass", slug: "nordpass" },
      { id: "p-cov", name: "Coveron", slug: "coveron" },
    ];
    const scopes = ["Knowledge base (VPN)", "Knowledge base (Pass)", "KB (Coveron)", "Knowledge base (General)", "Rules (All products)", "Naming rules", "Footer (on)", "KB (C)", "KB (Incogni)"].map((t) => scopeFromTitle(t, products));
    expect(scopes).toEqual(["p-vpn", "p-pass", "p-cov", "all", "all", "all", null, null, null]);

    const at = { origin: { kind: "pdf", filename: "f.pdf", sha256: "z" }, importedAt: "2026-12-01T13:02:43.894Z", importedBy: "Administrator" };
    const old = parseTeamRules(
      { buttonColours: { transactional: "#3E5FFF", marketing: "#E02F1F" }, sources: [{ section: "buttonColours", title: "Knowledge base (Incogni)", ...at }] },
      products,
    )!;
    expect(old.all.buttonColours).toBeNull();
    for (const p of products) expect(rulesFor(old, p.id).buttonColours).toBeNull();
  });

  it("lets an admin choose which naming parts are optional, keeping the rest as imported", async () => {
    const { checkCampaignName } = await import("@/lib/spec/rules");
    const choose = (optional: Record<string, boolean>) => ({ scope: "all", parts: NAMING!.parts.map((p) => ({ label: p.label, optional: optional[p.label] ?? p.optional })) });
    await actAs("retention");
    await expect(m.rules.saveNamingOptional(choose({ "Campaign type": true }))).rejects.toThrow();

    await actAs("admin");
    const before = await m.rules.readTeamRules();
    expect(checkCampaignName("V-2y64", before.all.naming).map((i) => i.code)).toEqual(["naming_rules"]);
    expect(await m.rules.saveNamingOptional(choose({ "Campaign type": true }))).toMatchObject({ ok: true });
    const after = await m.rules.readTeamRules();
    expect(after.all.naming).toEqual({ ...NAMING, parts: NAMING!.parts.map((p) => (p.label === "Campaign type" ? { ...p, optional: true } : p)) });
    expect(after.sources).toEqual(before.sources);
    expect(checkCampaignName("V-2y64", after.all.naming)).toEqual([]);

    expect(await m.rules.saveNamingOptional(choose({ "Product name": true, "Campaign type": true, Deal: true }))).toEqual({
      ok: false,
      error: "A campaign name needs at least one part that is not optional.",
    });
    expect(await m.rules.saveNamingOptional({ scope: "all", parts: [{ label: "Something else", optional: true }] })).toMatchObject({ ok: false, error: expect.stringContaining("changed since") });
    expect((await m.rules.readTeamRules()).all.naming).toEqual(after.all.naming);

    expect(await m.rules.saveNamingOptional(choose({}))).toMatchObject({ ok: true });
    expect((await m.rules.readTeamRules()).all.naming).toEqual(NAMING);
  });

  it("keeps a version for each change to the rules, none for a save that changes nothing, and restores one", async () => {
    await actAs("admin");
    const history = () => m.rules.listTeamRulesVersions();
    const before = await history();
    const latest = before[0]?.versionNo ?? 0;
    expect(latest, "the earlier saves in this file made versions").toBeGreaterThan(0);

    const colours = (marketing: string) => ({ title: "Knowledge base (Pass)", origin: { kind: "pdf", filename: "pass.pdf", sha256: "w" }, proposal: { naming: null, footerBlocks: null, buttonColours: { marketing } }, scope: product.pass });
    const rulesNow = await m.rules.readTeamRules();
    expect(await m.rules.saveTeamRules(colours(rulesFor(rulesNow, product.pass).buttonColours!.marketing!))).toEqual({ ok: true, version: null });
    expect((await history()).length, "the same page read again keeps no version").toBe(before.length);

    expect(await m.rules.saveTeamRules(colours("#123456"))).toEqual({ ok: true, version: latest + 1 });
    const [newest] = await history();
    expect(newest).toMatchObject({ versionNo: latest + 1, createdBy: "The admin", summary: '"Knowledge base (Pass)": button colours for NordPass.' });
    expect(rulesFor(await m.rules.readTeamRules(), product.pass).buttonColours?.marketing).toBe("#123456");

    expect(await m.rules.restoreTeamRules(latest)).toEqual({ ok: true, version: latest + 2 });
    expect(rulesFor(await m.rules.readTeamRules(), product.pass).buttonColours?.marketing).toBe("#00CFB6");
    expect((await history())[0]).toMatchObject({ versionNo: latest + 2, summary: `Restored version ${latest}.` });
    expect(await m.rules.restoreTeamRules(999)).toMatchObject({ ok: false, error: "There is no version 999." });
  });

  it("keeps the rules from before history was kept as version 1", async () => {
    const { eq } = await import("drizzle-orm");
    await actAs("admin");
    const current = (await m.db.query.settings.findFirst({ where: eq(m.schema.settings.key, "teamRules") }))!.value;
    await m.db.delete(m.schema.teamRulesVersions);
    expect(await m.rules.saveTeamRules({ title: "Knowledge base (Pass)", origin: { kind: "pdf", filename: "p.pdf", sha256: "v" }, proposal: { naming: null, footerBlocks: null, buttonColours: { marketing: "#654321" } }, scope: product.pass })).toEqual({ ok: true, version: 2 });
    const [, first] = await m.rules.listTeamRulesVersions();
    expect(first).toMatchObject({ versionNo: 1, createdBy: null, summary: "The rules as they were before their history was kept." });
    expect(await m.rules.restoreTeamRules(1)).toMatchObject({ ok: true });
    const { products: _p, ...restored } = (await m.db.query.settings.findFirst({ where: eq(m.schema.settings.key, "teamRules") }))!.value as Record<string, unknown>;
    expect(restored.all).toEqual((current as Record<string, unknown>).all);
  });

  it("says Confluence is not connected yet, and what to do instead", async () => {
    await actAs("admin");
    expect(await m.rules.proposeRulesFromConfluence("12345")).toEqual({
      ok: false,
      error: "Confluence isn't connected yet. Export the page as a PDF and upload that instead.",
    });
  });
});

describe("what a page clears, limits across pages, and removing every rule", () => {
  const vpnPage = (proposal: Partial<RulesProposal>) => ({
    title: "Knowledge base (VPN)",
    origin: { kind: "confluence", pageId: "vpn-page", version: null },
    proposal: { naming: null, footerBlocks: null, buttonColours: null, ...NO_LISTS, ...proposal },
    scope: product.vpn,
  });

  it("clears a list a page's table is left empty for, keeps the rest, and says so in the version", async () => {
    await actAs("admin");
    expect(await m.rules.saveTeamRules(vpnPage({ allowedLinks: ["https://nordvpn.com"], bannedPhrases: ["unhackable"] }))).toMatchObject({ ok: true });
    expect(rulesFor(await m.rules.readTeamRules(), product.vpn)).toMatchObject({ allowedLinks: ["https://nordvpn.com"], bannedPhrases: ["unhackable"] });

    // The Allowed links table is left with only its heading row; the page has no Banned phrases table any more.
    const cleared = await m.rules.saveTeamRules(vpnPage({ allowedLinks: [] }));
    expect(cleared).toMatchObject({ ok: true, version: expect.any(Number) });
    const rules = await m.rules.readTeamRules();
    expect(rulesFor(rules, product.vpn)).toMatchObject({ allowedLinks: null, bannedPhrases: ["unhackable"] });
    expect(rules.products[product.vpn].allowedLinks).toBeNull();
    const sections = rules.sources.filter((s) => s.scope === product.vpn).map((s) => s.section);
    expect(sections).toContain("bannedPhrases");
    expect(sections).not.toContain("allowedLinks");
    expect((await m.rules.listTeamRulesVersions())[0].summary).toBe('"Knowledge base (VPN)": allowed links removed for NordVPN.');
    expect(await m.rules.saveTeamRules(vpnPage({ allowedLinks: [] })), "clearing it again changes nothing").toEqual({ ok: true, version: null });
  });

  it("refuses limits that would be out of order with another page's or Settings', and Settings out of order with a page's", async () => {
    await actAs("admin");
    const general = { title: "Knowledge base (General)", origin: { kind: "confluence", pageId: "general-page", version: null }, scope: "all" };
    expect(await m.rules.saveTeamRules({ ...general, proposal: { naming: null, footerBlocks: null, buttonColours: null, ...NO_LISTS, limits: { subjectTarget: 70 } } })).toMatchObject({ ok: true });
    expect(await m.rules.saveTeamRules(vpnPage({ limits: { subjectMax: 40 } }))).toEqual({
      ok: false,
      error:
        "For NordVPN campaigns, the page \"Knowledge base (General)\" sets “Subject, target characters” to 70, and the page \"Knowledge base (VPN)\" sets “Subject, maximum characters” to 40. “Subject, target characters” can't be more than “Subject, maximum characters”, so nothing was saved. Change one of the two numbers, then save again.",
    });
    expect(rulesFor(await m.rules.readTeamRules(), product.vpn).limits).toEqual({ subjectTarget: 70 });
    expect(await m.rules.saveTeamRules(vpnPage({ limits: { subjectMax: 40, subjectTarget: 35 } }))).toMatchObject({ ok: true });

    const admin = await import("@/server/actions/admin");
    const { getConfig } = await import("@/server/config");
    const settings = (await getConfig()).limits;
    expect(await admin.updateJsonSetting("limits", JSON.stringify({ ...settings, subjectMax: 60 }))).toEqual({
      ok: false,
      error:
        "For every product's campaigns, the page \"Knowledge base (General)\" sets “Subject, target characters” to 70, and Guardrail limits in Settings sets “Subject, maximum characters” to 60. “Subject, target characters” can't be more than “Subject, maximum characters”, so nothing was saved. Change one of the two numbers, then save again.",
    });
    expect(await admin.updateJsonSetting("limits", JSON.stringify({ ...settings, subjectMax: 80 }))).toEqual({ ok: true });
  });

  it("keeps the rule states an admin set when every rule is removed", async () => {
    await actAs("admin");
    expect(await m.rules.saveRuleStates({ scope: "all", states: { spam_lexicon: "block" } })).toMatchObject({ ok: true });
    expect(await m.rules.saveRuleStates({ scope: product.vpn, states: { banned_phrase: "off" } })).toMatchObject({ ok: true });
    const removed = await m.rules.removeAllTeamRules();
    expect(removed).toMatchObject({ ok: true, version: expect.any(Number) });
    const rules = await m.rules.readTeamRules();
    expect(rules.ruleStates).toEqual({ all: { spam_lexicon: "block" }, products: { [product.vpn]: { banned_phrase: "off" } } });
    expect(rules.all).toEqual(parseTeamRules(undefined, [])!.all);
    expect(rules.products).toEqual({});
    expect(rules.sources).toEqual([]);
  });
});
