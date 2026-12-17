import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { RULE_SECTIONS, rulesFor } from "@/lib/rules/team-rules";
import type { AiReading } from "@/server/rules/extract";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-rule-pages-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");
process.env.CONFLUENCE_BASE_URL = "https://team.atlassian.net";
process.env.CONFLUENCE_EMAIL = "bot@example.com";
process.env.CONFLUENCE_API_TOKEN = "token";
process.env.CONFLUENCE_ROOT_PAGE = "100";

let cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

/** Confluence: 100 is the knowledge base page, with the VPN and General pages under it. */
const PAGES: Record<string, { title: string; version: number; parent: string | null }> = {
  "100": { title: "RT Comms AI", version: 34, parent: null },
  "200": { title: "Knowledge base (VPN)", version: 13, parent: "100" },
  "300": { title: "Knowledge base (General)", version: 4, parent: "100" },
  "150": { title: "Team notes", version: 2, parent: "100" },
  "250": { title: "Braze naming rules", version: 1, parent: "100" },
};
const READS: Record<string, AiReading | null> = {
  "RT Comms AI": null,
  "Team notes": null,
  "Braze naming rules": null,
  "Knowledge base (VPN)": { naming: null, footerBlocks: null, buttonColours: { transactional: "#3E5FFF", marketing: "#E02F1F" } },
  "Knowledge base (General)": { naming: null, footerBlocks: ["V-footer-a_LOC"], buttonColours: null },
};
const readTitles: string[] = [];
/** A page's body as Confluence stores it, where the test needs more than its title. */
const BODIES: Record<string, string> = {};

let m: {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  rules: typeof import("@/server/actions/rules");
};

beforeAll(async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    const route = url.replace("https://team.atlassian.net/wiki/api/v2/", "");
    const children = route.match(/^pages\/(\d+)\/children/);
    if (children) return Response.json({ results: Object.entries(PAGES).filter(([, p]) => p.parent === children[1]).map(([id]) => ({ id })) });
    const id = route.match(/^pages\/(\d+)/)![1];
    const p = PAGES[id];
    return Response.json({ id, title: p.title, version: { number: p.version }, parentId: p.parent, parentType: p.parent ? "page" : null, body: { storage: { value: BODIES[id] ?? `<p>${p.title}</p>` } } });
  });
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  m = { db: dbMod.db, schema: await import("@/server/db/schema"), rules: await import("@/server/actions/rules") };
  const [admin] = await m.db.insert(m.schema.users).values({ email: "admin@pages.test", name: "The admin", role: "admin", passwordHash: "x" }).returning();
  await m.db.insert(m.schema.workstreams).values({ name: "NordVPN", slug: "nordvpn" });
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({ userId: admin.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 864e5) });
  cookieJar = new Map([["cf_session", token]]);
  (await import("@/server/rules/extract")).__setRulesExtractorForTests(async (page) => {
    readTitles.push(page.title);
    const proposal = READS[page.title];
    return { ok: true, proposal: proposal ?? { naming: null, footerBlocks: null, buttonColours: null }, meta: { model: "fake", costUsdMicros: 0, latencyMs: 1 } };
  });
});

const statuses = (pages: { title: string; status: string }[]) => Object.fromEntries(pages.map((p) => [p.title, p.status]));
const check = async () => {
  readTitles.length = 0;
  const out = await m.rules.checkAllRulePages();
  if (!out.ok) throw new Error(out.error);
  return out.pages;
};

describe("checking every knowledge-base page", () => {
  it("reads each page once, and proposes only what would change", async () => {
    const pages = await check();
    expect(statuses(pages)).toEqual({
      "Team notes": "no-rules",
      "Braze naming rules": "no-rules",
      "Knowledge base (VPN)": "proposal",
      "Knowledge base (General)": "proposal",
    });
    expect(readTitles, "the knowledge base page itself is the team's notes, not rules").not.toContain("RT Comms AI");
    expect(readTitles).toHaveLength(4);
    expect(await m.rules.listTeamRulesVersions(), "checking saves nothing").toEqual([]);

    const vpn = pages.find((p) => p.title === "Knowledge base (VPN)")!;
    if (vpn.status !== "proposal") throw new Error("expected a proposal");
    const nordvpn = (await m.db.select().from(m.schema.workstreams))[0].id;
    expect(await m.rules.saveTeamRules({ ...vpn.proposal, scope: nordvpn })).toEqual({ ok: true, version: 1 });
  });

  it("does not read a page again until its Confluence version moves", async () => {
    const pages = await check();
    expect(statuses(pages)).toEqual({
      "Team notes": "unchanged",
      "Braze naming rules": "unchanged",
      "Knowledge base (VPN)": "unchanged",
      "Knowledge base (General)": "proposal",
    });
    expect(readTitles, "only the page whose rules were never saved is read").toEqual(["Knowledge base (General)"]);
  });

  it("settles a page edited without changing its rules, with no proposal and no version", async () => {
    PAGES["200"].version = 14;
    expect(statuses(await check())["Knowledge base (VPN)"]).toBe("same");
    expect(statuses(await check())["Knowledge base (VPN)"]).toBe("unchanged");
    expect(await m.rules.listTeamRulesVersions()).toHaveLength(1);
  });

  it("proposes a page whose rules changed", async () => {
    PAGES["200"].version = 15;
    READS["Knowledge base (VPN)"] = { naming: null, footerBlocks: null, buttonColours: { transactional: "#3E5FFF", marketing: "#00CFB6" } };
    expect(statuses(await check())["Knowledge base (VPN)"]).toBe("proposal");
  });
});

describe("saves and checks that meet the admin's own choices", () => {
  it("keeps both of two saves made at the same time", async () => {
    const [vpn] = await m.db.select().from(m.schema.workstreams);
    const [pass] = await m.db.insert(m.schema.workstreams).values({ name: "NordPass", slug: "nordpass" }).returning();
    const colours = (title: string, scope: string, marketing: string) => ({ title, origin: { kind: "pdf", filename: `${title}.pdf`, sha256: title }, proposal: { naming: null, footerBlocks: null, buttonColours: { marketing } }, scope });
    const out = await Promise.all([
      m.rules.saveTeamRules(colours("Knowledge base (VPN)", vpn.id, "#111111")),
      m.rules.saveTeamRules(colours("Knowledge base (Pass)", pass.id, "#222222")),
    ]);
    expect(out.every((o) => o.ok)).toBe(true);
    const saved = await m.rules.readTeamRules();
    expect(saved.products[vpn.id]?.buttonColours?.marketing).toBe("#111111");
    expect(saved.products[pass.id]?.buttonColours?.marketing).toBe("#222222");
  });

  it("keeps the naming parts an admin made optional when the page is read again", async () => {
    const naming = { parts: [
      { label: "Product name", kind: "oneOf", values: ["V"], optional: false, scope: "campaign", note: "" },
      { label: "Campaign type", kind: "words", values: [], optional: false, scope: "campaign", note: "" },
    ], examples: ["V-Retention"] } as const;
    READS["Braze naming rules"] = { naming: structuredClone(naming) as never, footerBlocks: null, buttonColours: null };
    PAGES["250"].version = 40;
    const first = (await check()).find((p) => p.title === "Braze naming rules")!;
    if (first.status !== "proposal") throw new Error(`expected a proposal, got ${first.status}`);
    expect(await m.rules.saveTeamRules({ ...first.proposal, scope: "all" })).toMatchObject({ ok: true });
    expect(await m.rules.saveNamingOptional({ scope: "all", parts: [{ label: "Product name", optional: false }, { label: "Campaign type", optional: true }] })).toMatchObject({ ok: true });

    PAGES["250"].version = 41;
    const again = (await check()).find((p) => p.title === "Braze naming rules")!;
    expect(again.status, "the page's rules are the ones in use, optional parts aside").toBe("same");
    expect((await check()).find((p) => p.title === "Braze naming rules")!.status).toBe("unchanged");

    READS["Braze naming rules"] = { naming: { ...structuredClone(naming), examples: ["V-Retention", "V-Upgrade"] } as never, footerBlocks: null, buttonColours: null };
    PAGES["250"].version = 42;
    const changed = (await check()).find((p) => p.title === "Braze naming rules")!;
    if (changed.status !== "proposal") throw new Error(`expected a proposal, got ${changed.status}`);
    await m.rules.saveTeamRules({ ...changed.proposal, scope: "all" });
    const part = (await m.rules.readTeamRules()).all.naming!.parts.find((p) => p.label === "Campaign type")!;
    expect(part.optional, "saving the changed page keeps the admin's choice").toBe(true);
  });
});

describe("a page checked before the app read a section", () => {
  it("is read again once, for the sections the app reads now", async () => {
    const before = await m.db.select().from(m.schema.settings).where((await import("drizzle-orm")).eq(m.schema.settings.key, "teamRulesPageChecks"));
    const checks = before[0].value as Record<string, Record<string, unknown>>;
    for (const c of Object.values(checks)) c.readFor = "naming,footerBlocks";
    await m.db.update(m.schema.settings).set({ value: checks as never }).where((await import("drizzle-orm")).eq(m.schema.settings.key, "teamRulesPageChecks"));
    const settled = Object.keys(checks).length;
    const first = await check();
    expect(readTitles.length, "every settled page is read again").toBeGreaterThanOrEqual(settled);
    const settledNow = first.filter((p) => p.status === "same" || p.status === "no-rules").map((p) => p.title);
    expect(settledNow.length).toBeGreaterThan(0);
    const second = await check();
    expect(second.filter((p) => settledNow.includes(p.title)).map((p) => p.status), "then not again").toEqual(settledNow.map(() => "unchanged"));
  });

  it("is not read again for a section the app no longer reads", async () => {
    const { eq } = await import("drizzle-orm");
    const [row] = await m.db.select().from(m.schema.settings).where(eq(m.schema.settings.key, "teamRulesPageChecks"));
    const checks = row.value as Record<string, Record<string, unknown>>;
    for (const c of Object.values(checks)) c.readFor = `${RULE_SECTIONS.join(",")},emailColours`;
    await m.db.update(m.schema.settings).set({ value: checks as never }).where(eq(m.schema.settings.key, "teamRulesPageChecks"));
    const settled = Object.entries(checks).filter(([id, c]) => PAGES[id]?.version === c.version).map(([, c]) => c.title as string);
    expect(settled.length).toBeGreaterThan(0);
    const pages = await check();
    expect(readTitles.filter((t) => settled.includes(t)), "no settled page is read").toEqual([]);
    expect(pages.filter((p) => settled.includes(p.title)).map((p) => p.status)).toEqual(settled.map(() => "unchanged"));
  });
});

describe("removing every rule to start again", () => {
  it("empties the rules as a version that can be restored, and reads every page again on the next check", async () => {
    const before = await m.rules.readTeamRules();
    const last = (await m.rules.listTeamRulesVersions())[0].versionNo;
    const out = await m.rules.removeAllTeamRules();
    expect(out).toEqual({ ok: true, version: last + 1 });
    const after = await m.rules.readTeamRules();
    expect(after.all).toEqual({
      naming: null,
      footerBlocks: null,
      buttonColours: null,
      voice: null,
      visualGuidance: null,
      examples: null,
      templateSlots: null,
      bannedPhrases: null,
      warningPhrases: null,
      allowedLinks: null,
      disclaimerWording: null,
      checks: null,
      limits: null,
    });
    expect(after.products).toEqual({});
    expect(after.sources).toEqual([]);
    expect((await m.rules.listTeamRulesVersions())[0].summary).toBe("Removed all rules.");

    const pages = await check();
    expect(pages.filter((p) => p.status === "unchanged"), "no page counts as settled").toEqual([]);
    expect(readTitles).toHaveLength(pages.length);

    expect(await m.rules.restoreTeamRules(last)).toMatchObject({ ok: true });
    expect((await m.rules.readTeamRules()).products).toEqual(before.products);
  });
});

describe("the voice, visual guidance and examples on a page", () => {
  const page = (examples: string) =>
    `<h2>Footers</h2><p>Kept on the General page.</p>
    <h2>Voice</h2><p>Plain words, one value per email.</p>
    <h2>Visual guidance</h2><p>One calm scene.</p>
    <h2>Copy examples</h2><table><tbody><tr><th>Topic</th><th>Good</th><th>Not this</th></tr>${examples}</tbody></table>`;

  it("reads them from the page as written, saves them for the page's product, and reads the page again only when it moves", async () => {
    const vpn = (await m.db.select().from(m.schema.workstreams)).find((w) => w.slug === "nordvpn")!.id;
    PAGES["400"] = { title: "Copy guide (VPN)", version: 1, parent: "100" };
    BODIES["400"] = page("<tr><td>Subject</td><td>Your VPN ends in 3 days</td><td>LAST CHANCE</td></tr>");
    const read = (await check()).find((p) => p.title === "Copy guide (VPN)")!;
    if (read.status !== "proposal") throw new Error(`expected a proposal, got ${read.status}`);
    expect(read.proposal.proposal).toMatchObject({
      naming: null,
      footerBlocks: null,
      voice: "Plain words, one value per email.",
      visualGuidance: "One calm scene.",
      examples: [{ kind: "copy", topic: "Subject", good: "Your VPN ends in 3 days", notThis: "LAST CHANCE", why: "" }],
    });
    expect(read.proposal.problems).toEqual([]);

    expect(await m.rules.saveTeamRules({ ...read.proposal, scope: vpn })).toMatchObject({ ok: true });
    const saved = await m.rules.readTeamRules();
    expect(rulesFor(saved, vpn)).toMatchObject({ voice: "Plain words, one value per email.", visualGuidance: "One calm scene." });
    expect(saved.all.voice, "the page is for NordVPN only").toBeNull();
    expect(saved.sources.filter((s) => s.title === "Copy guide (VPN)").map((s) => s.section)).toEqual(["voice", "visualGuidance", "examples"]);
    expect((await m.rules.listTeamRulesVersions())[0].summary).toBe('"Copy guide (VPN)": copy voice, visual guidance, good and not-this examples for NordVPN.');
    expect((await check()).find((p) => p.title === "Copy guide (VPN)")!.status).toBe("unchanged");
  });

  it("will not save a page whose examples table has a row without a good example, and says which", async () => {
    PAGES["400"].version = 2;
    BODIES["400"] = page("<tr><td>Subject</td><td></td><td>LAST CHANCE</td></tr>");
    const read = (await check()).find((p) => p.title === "Copy guide (VPN)")!;
    if (read.status !== "proposal") throw new Error(`expected a proposal, got ${read.status}`);
    expect(read.proposal.problems).toEqual(['In the examples table under "Copy examples", "Subject" has no good example.']);
  });
});

describe("the lists, checks and limits on a page", () => {
  const row = (cells: string[]) => `<tr>${cells.map((c) => `<td><p>${c}</p></td>`).join("")}</tr>`;
  const page = (checks: string[][]) =>
    `<h2>Banned phrases</h2><table><tbody>${row(["Banned phrases"])}${row(["unhackable"])}</tbody></table>
    <h2>Checks</h2><table><tbody>${row(["Rule", "Check", "Field", "When", "Values", "Good", "Not this", "Why"])}${checks.map(row).join("")}</tbody></table>
    <h2>Limits</h2><table><tbody>${row(["Limit", "Value"])}${row(["Subject, maximum characters", "60"])}</tbody></table>`;
  const LIFETIME = ["No lifetime promises", "Must not contain", "Subject", "Marketing", "lifetime", "Your VPN ends in 3 days", "Lifetime protection", ""];

  it("reads them from the page's tables, saves them for the page's product as a version, and settles the page", async () => {
    const vpn = (await m.db.select().from(m.schema.workstreams)).find((w) => w.slug === "nordvpn")!.id;
    PAGES["500"] = { title: "Guardrails (VPN)", version: 1, parent: "100" };
    BODIES["500"] = page([LIFETIME]);
    const read = (await check()).find((p) => p.title === "Guardrails (VPN)")!;
    if (read.status !== "proposal") throw new Error(`expected a proposal, got ${read.status}`);
    expect(read.proposal.problems).toEqual([]);
    expect(read.proposal.proposal).toMatchObject({
      bannedPhrases: ["unhackable"],
      checks: [{ id: "team:no-lifetime-promises", kind: "mustNotContain", field: "subject", values: ["lifetime"] }],
      limits: { subjectMax: 60 },
    });

    const before = (await m.rules.listTeamRulesVersions())[0].versionNo;
    expect(await m.rules.saveTeamRules({ ...read.proposal, scope: vpn })).toEqual({ ok: true, version: before + 1 });
    const saved = await m.rules.readTeamRules();
    expect(rulesFor(saved, vpn)).toMatchObject({ bannedPhrases: ["unhackable"], limits: { subjectMax: 60 } });
    expect(rulesFor(saved, vpn).checks.map((c) => c.id)).toEqual(["team:no-lifetime-promises"]);
    expect(saved.all.checks, "the page is for NordVPN only").toBeNull();
    expect((await m.rules.listTeamRulesVersions())[0].summary).toBe('"Guardrails (VPN)": banned phrases, team checks, limits for NordVPN.');
    expect((await check()).find((p) => p.title === "Guardrails (VPN)")!.status).toBe("unchanged");

    // Read again after an edit that changes nothing, it is settled with no new version.
    PAGES["500"].version = 2;
    expect((await check()).find((p) => p.title === "Guardrails (VPN)")!.status).toBe("same");
    expect((await m.rules.listTeamRulesVersions())[0].versionNo).toBe(before + 1);
  });

  it("lets an admin set a team check's state, as a version, and refuses a check no page gives", async () => {
    const vpn = (await m.db.select().from(m.schema.workstreams)).find((w) => w.slug === "nordvpn")!.id;
    expect(await m.rules.saveRuleStates({ scope: vpn, states: { "team:no-lifetime-promises": "block" } })).toMatchObject({ ok: true });
    expect((await m.rules.listTeamRulesVersions())[0].summary).toBe("Rule states for NordVPN: No lifetime promises block.");
    expect(await m.rules.saveRuleStates({ scope: vpn, states: { "team:no-such-check": "block" } })).toEqual({
      ok: false,
      error: "The app has no rule team:no-such-check. Reload the page and try again.",
    });
  });

  it("will not save a page whose check fails its own examples, or a proposal sent with one", async () => {
    PAGES["500"].version = 3;
    BODIES["500"] = page([LIFETIME, ["No free", "Must not contain", "Body", "", "free", "Free for a year", "Freedom", ""]]);
    const read = (await check()).find((p) => p.title === "Guardrails (VPN)")!;
    if (read.status !== "proposal") throw new Error(`expected a proposal, got ${read.status}`);
    expect(read.proposal.problems).toEqual([
      'In the checks table under "Checks", "No free" flags its own good example: "Free for a year".',
      'In the checks table under "Checks", "No free" does not catch its own not-this example: "Freedom".',
    ]);
    const vpn = (await m.db.select().from(m.schema.workstreams)).find((w) => w.slug === "nordvpn")!.id;
    const forged = { ...read.proposal.proposal.checks![0], id: "team:no-free", name: "No free", values: ["free"], good: "Free for a year", notThis: "Freedom" };
    const proposal = { ...read.proposal.proposal, checks: [...read.proposal.proposal.checks!, forged] };
    expect(await m.rules.saveTeamRules({ ...read.proposal, proposal, scope: vpn })).toEqual({
      ok: false,
      error: '"No free" flags its own good example: "Free for a year". "No free" does not catch its own not-this example: "Freedom".',
    });
    expect(await m.rules.saveTeamRules({ ...read.proposal, proposal: { ...read.proposal.proposal, checks: null, allowedLinks: ["http://nordvpn.com"] }, scope: vpn })).toEqual({
      ok: false,
      error: '"http://nordvpn.com" is not an https link; only https links can be allowed.',
    });
  });

  it("restores the rules from before the page's checks, and the page is read again for them", async () => {
    const vpn = (await m.db.select().from(m.schema.workstreams)).find((w) => w.slug === "nordvpn")!.id;
    const versions = await m.rules.listTeamRulesVersions();
    const withoutChecks = versions.find((v) => v.summary.startsWith('"Guardrails (VPN)"'))!.versionNo - 1;
    expect(await m.rules.restoreTeamRules(withoutChecks)).toMatchObject({ ok: true });
    const restored = await m.rules.readTeamRules();
    expect(rulesFor(restored, vpn)).toMatchObject({ bannedPhrases: null, checks: [], limits: null });
    expect(restored.ruleStates.products[vpn] ?? {}, "the state set after them goes with them").toEqual({});
  });
});
