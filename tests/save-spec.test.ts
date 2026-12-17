import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { savedGaps } from "./saved-gaps";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { blankSpec, type CampaignSpec } from "@/lib/spec/schema";
import { specToBrief } from "@/lib/spec/to-brief";
import { fullSpec } from "./spec-fixtures";

/**
 * The mind-map spec through the real server actions: a new campaign starts
 * from a blank spec, saving a spec writes a version carrying both the spec and
 * the brief derived from it, and the brief step is judged by the spec.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-spec-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");

let cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined,
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`REDIRECT:${to}`), { digest: `REDIRECT:${to}` });
  },
}));

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  campaigns: typeof import("@/server/actions/campaigns");
  copy: typeof import("@/server/actions/copy");
};
let m: Mods;
const ids: Record<string, string> = {};

async function actAs(role: "retention" | "copywriter") {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

const versions = async (campaignId: string) => {
  const brief = await m.db.query.briefs.findFirst({
    where: (b, { eq }) => eq(b.campaignId, campaignId),
  });
  return m.db.query.briefVersions.findMany({
    where: (v, { eq }) => eq(v.briefId, brief!.id),
  });
};

let campaignId: string;

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
  };
  const auth = await import("@/server/auth");
  const hash = await auth.hashPassword("test1234");
  for (const [role, email] of [["retention", "r@a.test"], ["copywriter", "c@a.test"]] as const) {
    const [u] = await m.db.insert(m.schema.users).values({ email, name: role, role, passwordHash: hash }).returning();
    ids[role] = u.id;
  }
  const [ws] = await m.db.insert(m.schema.workstreams).values({ name: "A", slug: "a" }).returning();
  await actAs("retention");
  const form = new FormData();
  form.set("name", "Spec campaign");
  form.set("workstreamId", ws.id);
  const created = await m.campaigns.createCampaign(form);
  if (!created.ok) throw new Error(created.error);
  campaignId = created.id;
});

describe("saveSpec", () => {
  it("starts a campaign from a blank spec and its brief", async () => {
    expect(await m.copy.currentSpec(campaignId)).toEqual(blankSpec());
    expect(await m.copy.currentBrief(campaignId)).toEqual(specToBrief(blankSpec()));
  });

  it("writes one version holding the spec and the brief derived from it", async () => {
    const before = (await versions(campaignId)).length;
    const spec = fullSpec();
    const gaps = savedGaps(await m.campaigns.saveDetails(campaignId, spec.details));
    expect(gaps).toEqual([]);

    expect((await versions(campaignId)).length).toBe(before + 1);
    expect((await m.copy.currentSpec(campaignId))?.details).toEqual(spec.details);
    expect(await m.copy.currentBrief(campaignId)).toEqual(specToBrief({ ...blankSpec(), details: spec.details }));
  });

  it("returns what the spec still needs instead of refusing a draft", async () => {
    const gaps = savedGaps(await m.campaigns.saveDetails(campaignId, fullSpec({ sender: { choice: "", other: "" } }).details));
    expect(gaps.map((g) => g.path)).toEqual(["details.sender"]);
  });

  it("refuses a spec that is not a spec", async () => {
    await expect(m.campaigns.saveDetails(campaignId, { channels: ["fax"] })).rejects.toThrow();
  });

  it("refuses anyone but retention", async () => {
    await actAs("copywriter");
    await expect(m.campaigns.saveDetails(campaignId, fullSpec().details)).rejects.toThrow();
    await actAs("retention");
  });
});

describe("the details sign-off on a spec campaign", () => {
  it("is refused while the spec has gaps, and names them", async () => {
    await m.campaigns.saveDetails(campaignId, fullSpec({ sender: { choice: "", other: "" } }).details);
    await expect(m.campaigns.moveCampaign(campaignId, "VISUALS")).rejects.toThrow(/still need: Sender is required/);
  });

  it("moves to VISUALS once the spec is complete", async () => {
    await m.campaigns.saveDetails(campaignId, fullSpec().details);
    await m.campaigns.moveCampaign(campaignId, "VISUALS");
    const row = await m.db.query.campaigns.findFirst({ where: (c, { eq }) => eq(c.id, campaignId) });
    expect(row!.status).toBe("VISUALS");
  });
});

const status = async () =>
  (await m.db.query.campaigns.findFirst({ where: (c, { eq }) => eq(c.id, campaignId) }))!.status;

/** Step 1 again, the way a requester gets there from Visuals. */
const backToDetails = async () => {
  if ((await status()) === "VISUALS") await m.campaigns.moveCampaign(campaignId, "DETAILS");
};

describe("saveSpec past the details step", () => {
  it("refuses a save once the details are confirmed, and writes nothing", async () => {
    await backToDetails();
    await m.campaigns.saveDetails(campaignId, fullSpec().details);
    await m.campaigns.moveCampaign(campaignId, "VISUALS");
    const before = (await versions(campaignId)).length;

    await expect(
      m.campaigns.saveDetails(campaignId, fullSpec({ mainTg: "Someone else" }).details),
    ).rejects.toThrow(/read only once you continue to Visuals/);
    expect((await versions(campaignId)).length).toBe(before);
    expect(await status()).toBe("VISUALS");
  });
});

describe("saveBrief on a campaign with a spec", () => {
  beforeEach(backToDetails);

  it("refuses, because a legacy save would drop the spec", async () => {
    await m.campaigns.saveDetails(campaignId, fullSpec().details);
    const payload = (await m.copy.currentBrief(campaignId))!;
    const before = (await versions(campaignId)).length;
    await expect(m.campaigns.saveBrief(campaignId, payload)).rejects.toThrow(/Campaign details/);
    expect((await versions(campaignId)).length).toBe(before);
    expect((await m.copy.currentSpec(campaignId))?.details).toEqual(fullSpec().details);
  });
});

describe("addQuotableFact on a spec campaign", () => {
  beforeEach(backToDetails);
  const withDeal = (over: Partial<CampaignSpec["details"]["deal"]>) => {
    const base = fullSpec();
    return fullSpec({ deal: { ...base.details.deal, ...over } });
  };

  it("fills the empty Deal field a price fits, and the brief's facts show it", async () => {
    await m.campaigns.saveDetails(campaignId, withDeal({ priceTotal: "" }).details);
    const before = (await versions(campaignId)).length;

    await m.campaigns.addQuotableFact({ campaignId, value: "$4.89" });

    expect((await versions(campaignId)).length).toBe(before + 1);
    const spec = await m.copy.currentSpec(campaignId);
    expect(spec?.details.deal.priceTotal).toBe("$4.89");
    expect((await m.copy.currentBrief(campaignId))?.facts.priceTotal).toBe("$4.89");
  });

  it("fills the monthly price and the coupon code in their own fields", async () => {
    await m.campaigns.saveDetails(campaignId, withDeal({ priceMonthly: "", couponCode: "" }).details);
    await m.campaigns.addQuotableFact({ campaignId, value: "$0.99/month" });
    await m.campaigns.addQuotableFact({ campaignId, value: "SAVE2024" });
    const facts = (await m.copy.currentBrief(campaignId))!.facts;
    expect(facts.priceMonthly).toBe("$0.99/month");
    expect(facts.couponCode).toBe("SAVE2024");
  });

  it("refuses a value that fits no empty Deal field, and writes nothing", async () => {
    await m.campaigns.saveDetails(campaignId, fullSpec().details);
    const before = (await versions(campaignId)).length;

    for (const value of ["$4.89", "VAT may apply", "30"])
      expect(await m.campaigns.addQuotableFact({ campaignId, value })).toEqual({
        ok: false,
        reason: expect.stringMatching(/Deal on Campaign details/),
      });

    expect((await versions(campaignId)).length).toBe(before);
    expect((await m.copy.currentBrief(campaignId))?.facts.extra).toEqual(specToBrief(fullSpec()).facts.extra);
  });

  it("saves nothing when the value is already in Deal", async () => {
    await m.campaigns.saveDetails(campaignId, fullSpec().details);
    const before = (await versions(campaignId)).length;
    await m.campaigns.addQuotableFact({ campaignId, value: "$74.16" });
    expect((await versions(campaignId)).length).toBe(before);
  });

  it("sends a signed-off campaign back to Campaign details", async () => {
    await m.campaigns.saveDetails(campaignId, withDeal({ priceTotal: "" }).details);
    await m.campaigns.moveCampaign(campaignId, "VISUALS");
    expect(await m.campaigns.addQuotableFact({ campaignId, value: "$4.89" })).toMatchObject({ ok: true, revertedToDetails: true });
  });
});
