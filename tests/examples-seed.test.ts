import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { shapeReport } from "@/lib/copy-report";

// Imported lazily: the seed module pulls in the database, and ES imports are
// hoisted above the temp-path assignment below. A static import here would
// have run the migration against the developer's real ./data/app.db.
type Seed = typeof import("@/server/db/seed-examples");
let GOLD_CAMPAIGNS: Seed["GOLD_CAMPAIGNS"];
let resolveGold: Seed["resolveGold"];

/**
 * The gold examples are what the model is told to imitate, so they must clear
 * the guardrails they will be graded by, resolve to the cells the finished
 * documents contain, and seed idempotently.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-examples-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");

const KNOWN = ["disc-auto-renew-v1", "disc-3p-tool-first-year-v4"];

beforeAll(async () => {
  const seed = await import("@/server/db/seed-examples");
  GOLD_CAMPAIGNS = seed.GOLD_CAMPAIGNS;
  resolveGold = seed.resolveGold;
});

describe("gold examples", () => {
  it("clear every guardrail against their own cell facts", () => {
    for (const campaign of GOLD_CAMPAIGNS) expect(() => resolveGold(campaign, KNOWN)).not.toThrow();
  });

  it("resolve to the cells the finished documents contain", () => {
    const counts = GOLD_CAMPAIGNS.map((c) => {
      const rows = resolveGold(c, KNOWN);
      return { name: c.brief().campaignName, emails: rows.filter((r) => r.block === "email").length, total: rows.length };
    });
    expect(counts).toEqual([
      { name: "26Q3 August Early Renewal Retention flow", emails: 8, total: 26 },
      { name: "26Q3 Retention flow / Upgrade period", emails: 2, total: 9 },
      { name: "HeyPolo x-sell campaign", emails: 6, total: 12 },
    ]);
  });

  it("have the retention shape: short bodies, no bullets, escalating subjects", () => {
    const er = resolveGold(GOLD_CAMPAIGNS[0], KNOWN).map((r) => r.payload);
    const shape = shapeReport(er);
    expect(shape.bodyWords.max).toBeLessThanOrEqual(45);
    expect(shape.withBullets).toBe(0);
    expect(shape.distinctSubjects).toBe(8);
  });

  it("derive the push title the way the copywriter did", () => {
    const er = resolveGold(GOLD_CAMPAIGNS[0], KNOWN);
    const push = er.find((r) => r.block === "push" && r.touchpointKey === "er1" && r.variantKey === "vertical=a")!.payload;
    if (push.channel !== "push") throw new Error("expected push");
    // Subject overflows 28; the header ("Renew early and save") fits and is used.
    expect(push.title.text).toBe("Renew early and save");
  });
});

describe("seedExamples", () => {
  beforeAll(async () => {
    const { db } = await import("@/server/db");
    const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
    migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
    const schema = await import("@/server/db/schema");
    await db.insert(schema.workstreams).values({ name: "NordVPN retention", slug: "nordvpn-retention" });
    await db.insert(schema.disclaimers).values([
      { id: "disc-auto-renew-v1", label: "Standard auto-renewal", text: "Services are subscription based and will automatically renew unless canceled." },
      { id: "disc-3p-tool-first-year-v4", label: "Third-party tool", text: "This price applies to the first year only." },
    ]);
  });

  it("writes every cell as gold once, and nothing twice", async () => {
    const { seedExamples } = await import("@/server/db/seed-examples");
    const first = await seedExamples();
    expect(first).toEqual({ created: 47, skipped: 0 });
    const again = await seedExamples();
    expect(again).toEqual({ created: 0, skipped: 47 });

    const { db } = await import("@/server/db");
    const schema = await import("@/server/db/schema");
    const rows = await db.select().from(schema.exampleLibrary);
    expect(rows.every((r) => r.quality === "gold" && r.touchpointKey && r.variantKey && r.block)).toBe(true);
  });
});
