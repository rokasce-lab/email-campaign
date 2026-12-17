import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { rulesFor } from "@/lib/rules/team-rules";
import type { RulePage } from "@/server/rules/sources";
import { heypoloEmail } from "./fixtures";
import { fullSpec } from "./spec-fixtures";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-slots-"));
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
  reading: typeof import("@/server/rules/reading");
  inputs: typeof import("@/server/render/send-inputs");
};
let m: Mods;
const ids: Record<string, string> = {};
const product = { vpn: "", pass: "" };

async function actAs(role: "admin" | "retention") {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

/** A Confluence page holding a Template slots table, as Confluence stores it. */
const page = (title: string, rows: string[][], version = 1): RulePage => ({
  title,
  origin: { kind: "confluence", pageId: title, version },
  content: {
    type: "html",
    html: `<h2>Template slots</h2><table><tbody><tr><th><p>Slot</p></th><th><p>Value</p></th></tr>${rows.map((r) => `<tr><td><p>${r[0]}</p></td><td><p>${r[1]}</p></td></tr>`).join("")}</tbody></table>`,
  },
});

async function proposeAndSave(p: RulePage, scope: string) {
  const read = await m.reading.propose(p);
  if (!read.ok) throw new Error(read.error);
  return { read, saved: await m.rules.saveTeamRules({ title: read.title, origin: read.origin, proposal: read.proposal, scope }) };
}

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    rules: await import("@/server/actions/rules"),
    campaigns: await import("@/server/actions/campaigns"),
    reading: await import("@/server/rules/reading"),
    inputs: await import("@/server/render/send-inputs"),
  };
  for (const role of ["admin", "retention"] as const) {
    const [u] = await m.db.insert(m.schema.users).values({ email: `${role}@slots.test`, name: `The ${role}`, role, passwordHash: "x" }).returning();
    ids[role] = u.id;
  }
  const [vpn, pass] = await m.db
    .insert(m.schema.workstreams)
    .values([
      { name: "NordVPN", slug: "nordvpn" },
      { name: "NordPass", slug: "nordpass", templateKit: "nordpass" },
    ])
    .returning();
  product.vpn = vpn.id;
  product.pass = pass.id;
  // The AI reads nothing from these pages: the slots come from the table alone.
  (await import("@/server/rules/extract")).__setRulesExtractorForTests(async () => ({
    ok: true,
    proposal: { naming: null, footerBlocks: null, buttonColours: null, templateSlots: null },
    meta: { model: "fake", costUsdMicros: 0, latencyMs: 1 },
  }));
});

describe("importing template slots", () => {
  it("reads them from a Confluence page's table, never from the AI or a PDF", async () => {
    const read = await m.reading.propose(page("Knowledge base (VPN)", [["Badge", "Personal offer"], ["Default footer", "V-footer-transactional_LOC"]]));
    expect(read).toMatchObject({
      ok: true,
      problems: [],
      proposal: { templateSlots: [{ slot: "badge", value: "personal_offer" }, { slot: "footer", value: "V-footer-transactional_LOC" }] },
    });
    const pdf = await m.reading.propose({ title: "Knowledge base (VPN)", origin: { kind: "pdf", filename: "vpn.pdf", sha256: "x" }, content: { type: "pdf", data: Buffer.from("%PDF") } });
    expect(pdf).toMatchObject({ ok: false, noRules: true, error: expect.stringContaining("template slots") });
  });

  it("refuses a slot the product's template doesn't have, naming it, and saves nothing", async () => {
    await actAs("admin");
    const before = await m.rules.readTeamRules();
    const { saved } = await proposeAndSave(page("Knowledge base (Pass)", [["Badge", "Personal offer"]]), product.pass);
    expect(saved).toEqual({ ok: false, error: 'The NordPass email template has no slot "Badge". It has: Default footer.' });
    const logo = await proposeAndSave(page("Knowledge base (VPN)", [["Logo", "White"]]), product.vpn);
    expect(logo.saved).toMatchObject({ ok: false, error: expect.stringContaining('no slot "Logo"') });
    expect(await m.rules.readTeamRules()).toEqual(before);
  });

  it("refuses a value outside the slot's list, naming the slot", async () => {
    await actAs("admin");
    const { saved } = await proposeAndSave(page("Knowledge base (VPN)", [["Badge", "Gold"]]), product.vpn);
    expect(saved).toEqual({ ok: false, error: '"Badge" is "Gold". It can be: None, Personal offer, Black Friday.' });
    // The same page saved for all products is checked against every template, and NordVPN's still refuses it.
    expect((await proposeAndSave(page("Knowledge base (General)", [["Badge", "Gold"]]), "all")).saved).toMatchObject({ ok: false });
  });

  it("saves them per product as a version, fills a product's gaps from all products, and restores", async () => {
    await actAs("admin");
    const general = await proposeAndSave(page("Knowledge base (General)", [["Badge", "Black Friday"], ["Default footer", "V-footer-general_LOC"]]), "all");
    expect(general.saved).toMatchObject({ ok: true, version: expect.any(Number) });
    const pass = await proposeAndSave(page("Knowledge base (Pass)", [["Default footer", "{{content_blocks.${p-footer-upsell-dragdrop}}}"]]), product.pass);
    expect(pass.saved).toMatchObject({ ok: true });

    const rules = await m.rules.readTeamRules();
    expect(rulesFor(rules, product.vpn).templateSlots).toEqual({ badge: "black_friday", footer: "V-footer-general_LOC" });
    expect(rulesFor(rules, product.pass).templateSlots).toEqual({ badge: "black_friday", footer: "p-footer-upsell-dragdrop" });
    expect(rules.sources.filter((s) => s.section === "templateSlots").map((s) => [s.scope, s.title])).toEqual([
      ["all", "Knowledge base (General)"],
      [product.pass, "Knowledge base (Pass)"],
    ]);
    const [newest] = await m.rules.listTeamRulesVersions();
    expect(newest.summary).toBe('"Knowledge base (Pass)": template slots for NordPass.');

    // The same page read again changes nothing and keeps no version.
    expect((await proposeAndSave(page("Knowledge base (Pass)", [["Default footer", "p-footer-upsell-dragdrop"]], 2), product.pass)).saved).toEqual({ ok: true, version: null });

    expect(await m.rules.restoreTeamRules(newest.versionNo - 1)).toMatchObject({ ok: true });
    expect(rulesFor(await m.rules.readTeamRules(), product.pass).templateSlots).toEqual({ badge: "black_friday", footer: "V-footer-general_LOC" });
    expect(await m.rules.restoreTeamRules(newest.versionNo)).toMatchObject({ ok: true });
  });
});

describe("what an email is built from", () => {
  it("takes the slots into the render's inputs and fingerprint only when one is set", async () => {
    await actAs("retention");
    const fd = new FormData();
    fd.set("name", "Slots check");
    fd.set("workstreamId", product.vpn);
    const created = await m.campaigns.createCampaign(fd);
    if (!created.ok) throw new Error(created.error);
    // No footer of its own and no badge: the slots fill both.
    await m.campaigns.saveDetails(created.id, fullSpec({ contentBlock: { offerDuration: "Offer_ends_in_5_days", footer: "" } }).details);
    const [item] = await m.db.insert(m.schema.contentItems).values({ campaignId: created.id, touchpointKey: "main", channel: "email", variantKey: "-" }).returning();
    const [version] = await m.db.insert(m.schema.contentVersions).values({ contentItemId: item.id, versionNo: 1, payload: heypoloEmail() as never }).returning();
    const { eq } = await import("drizzle-orm");
    await m.db.update(m.schema.contentItems).set({ currentVersionId: version.id }).where(eq(m.schema.contentItems.id, item.id));
    const send = { main: { ...item, currentVersionId: version.id }, dp: null };

    const slotted = (await m.inputs.assemblyContext(created.id))!;
    expect(slotted).toMatchObject({
      templateSlots: { badge: "black_friday", footer: "V-footer-general_LOC" },
      badge: { kind: "built", badge: "black_friday" },
      footer: "{{content_blocks.${V-footer-general_LOC}}}",
      shellBlocksOff: [],
    });

    await actAs("admin");
    expect(await m.rules.removeAllTeamRules()).toMatchObject({ ok: true });
    const plain = (await m.inputs.assemblyContext(created.id))!;
    expect(plain).toMatchObject({ templateSlots: {}, badge: null, footer: "", shellBlocksOff: [] });

    const fingerprint = async (ctx: typeof plain) => (await m.inputs.resolveSend(ctx, send)).fingerprint;
    const { renderFingerprint } = await import("@/server/templates/sends");
    const { templateSourceHash } = await import("@/server/templates/registry");
    // With no slot set, the fingerprint is the one taken before slots existed.
    expect(await fingerprint(plain)).toBe(
      renderFingerprint({
        mainVersionId: version.id,
        dpVersionId: null,
        templateKey: (await m.inputs.resolveSend(plain, send)).templateKey,
        templateSource: templateSourceHash(),
        briefVersionId: plain.briefVersionId,
        disclaimer: null,
        hero: null,
        icons: [],
        footer: "",
      }),
    );
    const withSlots = await fingerprint(slotted);
    expect(withSlots).not.toBe(await fingerprint(plain));
    expect(await fingerprint({ ...slotted, templateSlots: { ...slotted.templateSlots, badge: "personal_offer" } })).not.toBe(withSlots);
  });
});
