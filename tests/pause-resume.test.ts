import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { fullSpec } from "./spec-fixtures";

/**
 * Pause is a hold on the step, not a step of its own. Resuming lifts the hold
 * and leaves the campaign wherever it now stands, so a sign-off voided while
 * paused cannot be skipped.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-pause-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");
process.env.JOB_RUNNER = "off";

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
  engine: typeof import("@/server/workflow/engine");
  moves: typeof import("@/server/workflow/moves");
  exportRoute: typeof import("@/app/campaigns/[id]/export/route");
  assets: typeof import("@/server/actions/assets");
  comments: typeof import("@/server/actions/comments");
};
let m: Mods;
const ids: Record<string, string> = {};
let campaignId: string;

async function actAs(role: "retention" | "copywriter") {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    campaigns: await import("@/server/actions/campaigns"),
    engine: await import("@/server/workflow/engine"),
    moves: await import("@/server/workflow/moves"),
    exportRoute: await import("@/app/campaigns/[id]/export/route"),
    assets: await import("@/server/actions/assets"),
    comments: await import("@/server/actions/comments"),
  };
  const auth = await import("@/server/auth");
  const hash = await auth.hashPassword("test1234");
  for (const [role, email] of [["retention", "r@p.test"], ["copywriter", "c@p.test"]] as const) {
    const [u] = await m.db.insert(m.schema.users).values({ email, name: role, role, passwordHash: hash }).returning();
    ids[role] = u.id;
  }
  const [ws] = await m.db.insert(m.schema.workstreams).values({ name: "P", slug: "p" }).returning();
  await actAs("retention");
  const form = new FormData();
  form.set("name", "Pause me");
  form.set("workstreamId", ws.id);
  const created = await m.campaigns.createCampaign(form);
  if (!created.ok) throw new Error(created.error);
  campaignId = created.id;

  const spec = fullSpec();
  spec.details.deal.priceTotal = "";
  await m.campaigns.saveDetails(campaignId, spec.details);
  await m.campaigns.moveCampaign(campaignId, "VISUALS");
  // The copy steps are not under test; the details sign-off above is real.
  const { eq } = await import("drizzle-orm");
  await m.db.update(m.schema.campaigns).set({ status: "OUTPUT" }).where(eq(m.schema.campaigns.id, campaignId));
});

const row = async () =>
  (await m.db.query.campaigns.findFirst({ where: (c, { eq }) => eq(c.id, campaignId) }))!;

const exportStatus = async () =>
  (await m.exportRoute.GET(new Request("http://test/export"), { params: Promise.resolve({ id: campaignId }) })).status;

describe("pause and resume", () => {
  it("holds the campaign at its step, and only the requester or an admin can lift it", async () => {
    await m.campaigns.moveCampaign(campaignId, "pause");
    expect(await row()).toMatchObject({ status: "OUTPUT", pausedBy: ids.retention });
    expect((await row()).pausedAt).not.toBeNull();
    await expect(m.campaigns.moveCampaign(campaignId, "DONE")).rejects.toThrow(/paused/);
    expect(await exportStatus()).toBe(409);

    await actAs("copywriter");
    await expect(m.campaigns.moveCampaign(campaignId, "resume")).rejects.toThrow(/cannot resume/);
    await actAs("retention");
  });

  it("sends a paused campaign back to the details when a deal value is added, and resumes there", async () => {
    expect(await m.campaigns.addQuotableFact({ campaignId, value: "$4.89" })).toMatchObject({ ok: true, revertedToDetails: true });
    expect(await row()).toMatchObject({ status: "DETAILS" });
    expect((await row()).pausedAt).not.toBeNull();

    const live = await m.db.query.approvals.findMany({
      where: (a, { and, eq, isNull }) => and(eq(a.campaignId, campaignId), isNull(a.voidedAt)),
    });
    expect(live).toEqual([]);

    await m.campaigns.moveCampaign(campaignId, "resume");
    expect(await row()).toMatchObject({ status: "DETAILS", pausedAt: null, pausedBy: null });
    expect(await exportStatus()).toBe(409);

    const types = (await m.db.query.events.findMany({ where: (e, { eq }) => eq(e.campaignId, campaignId) })).map((e) => e.type);
    expect(types.slice(-4)).toEqual(["campaign.paused", "brief.version_created", "approval.voided", "campaign.resumed"]);
  });

  it("writes nothing when the campaign moved on after the move was planned", async () => {
    const at = { status: "DETAILS" as const, paused: false };
    const plan = m.moves.planMove({
      at,
      move: "pause",
      role: "retention",
      snap: m.db.transaction((tx) => m.engine.buildSnapshot(tx, campaignId)),
    })!;
    await m.campaigns.saveDetails(campaignId, fullSpec().details);
    await m.campaigns.moveCampaign(campaignId, "VISUALS");
    const before = (await m.db.query.events.findMany()).length;

    expect(() =>
      m.db.transaction((tx) => m.engine.applyMove(tx, { campaignId, actorId: ids.retention, plan })),
    ).toThrow(/moved on/);
    expect(await row()).toMatchObject({ status: "VISUALS", pausedAt: null });
    expect((await m.db.query.events.findMany()).length).toBe(before);
  });
});

describe("a paused campaign is read only", () => {
  it("refuses the visuals form, image work and comment handling until it is resumed", async () => {
    expect(await row()).toMatchObject({ status: "VISUALS", pausedAt: null });
    await m.assets.createAssetSlot(campaignId, "hero", "Hero image");
    const hero = (await m.assets.assetsForCampaign(campaignId)).find((a) => a.kind === "hero")!;
    const { id: commentId } = await m.comments.addComment({
      campaignId,
      targetType: "brief_version",
      targetId: "brief",
      body: "The hero should show the app.",
    });

    await m.campaigns.moveCampaign(campaignId, "pause");
    const step2 = { visuals: { email: { requirement: { choice: "standard_size", other: "" } } }, translationWrapper: false };
    await expect(m.campaigns.saveVisuals(campaignId, step2)).rejects.toThrow(
      "The campaign is paused. Resume it to change the Step 2 answers.",
    );
    await expect(
      m.assets.startAssetImage({ assetId: hero.id, direction: "A phone", referenceAssetIds: [] }),
    ).rejects.toThrow("The campaign is paused. Resume it to approve, generate or remove images.");
    await expect(m.assets.createAssetSlot(campaignId, "icon", "Icon")).rejects.toThrow(/paused/);
    await expect(m.comments.resolveComment(commentId)).rejects.toThrow(/paused/);

    await m.campaigns.moveCampaign(campaignId, "resume");
    await m.campaigns.saveVisuals(campaignId, step2);
    await m.comments.resolveComment(commentId);
  });

  it("refuses the details form while paused at Campaign details", async () => {
    await m.campaigns.moveCampaign(campaignId, "DETAILS");
    await m.campaigns.moveCampaign(campaignId, "pause");
    await expect(m.campaigns.saveDetails(campaignId, fullSpec().details)).rejects.toThrow(
      "The campaign is paused. Resume it to change the campaign details.",
    );
    await m.campaigns.moveCampaign(campaignId, "resume");
    await m.campaigns.saveDetails(campaignId, fullSpec().details);
  });
});

describe("the step guards", () => {
  it("hold for any caller of the engine, which reads the gaps itself", async () => {
    await m.campaigns.saveDetails(campaignId, fullSpec({ mainTg: "" }).details);
    const user = { id: ids.retention, email: "r@p.test", name: "retention", role: "retention" as const };
    expect(() => m.engine.transition({ campaignId, move: "VISUALS", user })).toThrow(
      "The details still need: Main TG is required.",
    );
    expect(await row()).toMatchObject({ status: "DETAILS" });

    await m.campaigns.saveDetails(campaignId, fullSpec().details);
    m.engine.transition({ campaignId, move: "VISUALS", user });
    expect(await row()).toMatchObject({ status: "VISUALS" });
  });
});
