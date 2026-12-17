import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { heypoloEmail } from "./fixtures";
import { walkFields } from "@/lib/schemas/copy";

/**
 * The few-shot corpus: the campaign's own workstream first and filtered in the
 * query (not after a global limit), rows grouped into campaigns, campaigns
 * printed in send order with a footer stating their shape.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-exemplars-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  ex: typeof import("@/server/ai/exemplars");
  examples: typeof import("@/server/db/examples/early-renewal");
};
let m: Mods;
const ws: Record<string, string> = {};

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    ex: await import("@/server/ai/exemplars"),
    examples: await import("@/server/db/examples/early-renewal"),
  };
  for (const slug of ["mine", "other", "empty"]) {
    const [row] = await m.db.insert(m.schema.workstreams).values({ name: slug, slug }).returning();
    ws[slug] = row.id;
  }
  const brief = m.examples.earlyRenewalBrief();
  // Nine older gold rows in another workstream, then one in ours.
  for (let i = 0; i < 9; i++)
    await m.db.insert(m.schema.exampleLibrary).values({
      workstreamId: ws.other,
      label: `Other · ${i}`,
      tags: ["other"],
      briefPayload: { ...brief, campaignName: `Other campaign ${i % 3}` },
      approvedCopyPayload: heypoloEmail(),
      touchpointKey: "er1",
      variantKey: "pricing=main|vertical=a",
      block: "email",
      quality: "gold",
      source: "manual",
    });
  await m.db.insert(m.schema.exampleLibrary).values({
    workstreamId: ws.mine,
    label: "Mine · er1",
    tags: ["early-renewal"],
    briefPayload: brief,
    approvedCopyPayload: heypoloEmail(),
    touchpointKey: "er1",
    variantKey: "pricing=main|vertical=a",
    block: "email",
    quality: "gold",
    source: "manual",
  });
  await m.db.insert(m.schema.exampleLibrary).values({
    workstreamId: ws.mine,
    label: "Mine · not gold",
    tags: [],
    briefPayload: brief,
    approvedCopyPayload: heypoloEmail(),
    quality: "ok",
    source: "promoted_from_campaign",
  });
});

describe("selectExemplars", () => {
  it("returns the workstream's own gold campaigns even when others are older and more numerous", async () => {
    const brief = m.examples.earlyRenewalBrief();
    const out = await m.ex.selectExemplars(m.db, { workstreamId: ws.mine, brief });
    expect(out.map((c) => c.campaignName)).toEqual(["26Q3 August Early Renewal Retention flow"]);
    expect(out[0].cells).toHaveLength(1);
    expect(out[0].cells[0].block).toBe("email");
  });

  it("falls back to every workstream only when the campaign's own has none, capped at three campaigns", async () => {
    const brief = m.examples.earlyRenewalBrief();
    const out = await m.ex.selectExemplars(m.db, { workstreamId: ws.empty, brief });
    expect(out.length).toBe(3);
  });

  it("fills in with signed-off campaigns a person edited, after gold, and never with untouched AI copy", async () => {
    const brief = m.examples.earlyRenewalBrief();
    const aiOnly = heypoloEmail();
    for (const f of walkFields(aiOnly)) f.field.source = "ai";
    const [signed] = await m.db.insert(m.schema.workstreams).values({ name: "signed", slug: "signed" }).returning();
    for (const [name, payload] of [["Edited by a person", heypoloEmail()], ["Approved as the AI wrote it", aiOnly]] as const)
      await m.db.insert(m.schema.exampleLibrary).values({
        workstreamId: signed.id,
        label: `${name} · er1`,
        tags: [],
        briefPayload: { ...brief, campaignName: name },
        approvedCopyPayload: payload,
        touchpointKey: "er1",
        variantKey: "pricing=main|vertical=a",
        block: "email",
        quality: "ok",
        source: "promoted_from_campaign",
      });

    // No gold of its own: its person-edited campaign comes before anyone else's gold.
    const out = await m.ex.selectExemplars(m.db, { workstreamId: signed.id, brief });
    expect(out.map((c) => c.campaignName)).toEqual(["Edited by a person"]);

    // With gold of its own, gold leads.
    await m.db.insert(m.schema.exampleLibrary).values({
      workstreamId: signed.id,
      label: "Gold · er1",
      tags: [],
      briefPayload: { ...brief, campaignName: "Gold campaign" },
      approvedCopyPayload: heypoloEmail(),
      touchpointKey: "er1",
      variantKey: "pricing=main|vertical=a",
      block: "email",
      quality: "gold",
      source: "manual",
    });
    const withGold = await m.ex.selectExemplars(m.db, { workstreamId: signed.id, brief });
    expect(withGold.map((c) => c.campaignName)).toEqual(["Gold campaign", "Edited by a person"]);
  });
});

describe("renderExemplarBlock", () => {
  it("says so when there are none", () => {
    expect(m.ex.renderExemplarBlock([])).toBe(m.ex.NO_EXEMPLARS);
  });

  it("prints campaigns in send order with a shape footer", async () => {
    const brief = m.examples.earlyRenewalBrief();
    const out = await m.ex.selectExemplars(m.db, { workstreamId: ws.mine, brief });
    const text = m.ex.renderExemplarBlock(out);
    expect(text).toContain("APPROVED CAMPAIGN 1 of 1");
    expect(text).toContain("### er1 · Early renewal #1");
    expect(text).toContain("Shape of the approved copy above");
    expect(text).toMatch(/Email body: median \d+ words/);
    // Condensed, not the whole payload.
    expect(text).not.toContain('"factOverrides"');
  });
});
