import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { CampaignSpec } from "@/lib/spec/schema";
import { fullSpec } from "./spec-fixtures";

/**
 * Step 2 through the real server actions: the details sign-off no longer waits
 * on the visuals, the move to preview does, and the visuals save only at the
 * Visuals step without touching the details or their sign-off.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-visuals-form-"));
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

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  campaigns: typeof import("@/server/actions/campaigns");
  copy: typeof import("@/server/actions/copy");
};
let m: Mods;
const ids: Record<string, string> = {};
let workstreamId: string;

async function actAs(role: "retention" | "copywriter") {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

/** A spec campaign whose details are complete, with Email ticked and no step 2 yet. */
async function campaignWithDetails(name: string): Promise<string> {
  const form = new FormData();
  form.set("name", name);
  form.set("workstreamId", workstreamId);
  const created = await m.campaigns.createCampaign(form);
  if (!created.ok) throw new Error(created.error);
  await m.campaigns.saveDetails(created.id, fullSpec().details);
  return created.id;
}

const step2 = (visuals: CampaignSpec["visuals"]) => ({ visuals });
const emailStandard = step2({ email: { requirement: { choice: "standard_size", other: "" }, description: "A calm desk at dusk", references: [] } });

const status = async (id: string) =>
  (await m.db.query.campaigns.findFirst({ where: (c, { eq }) => eq(c.id, id) }))!.status;

const versionCount = async (id: string) => {
  const brief = await m.db.query.briefs.findFirst({ where: (b, { eq }) => eq(b.campaignId, id) });
  return (await m.db.query.briefVersions.findMany({ where: (v, { eq }) => eq(v.briefId, brief!.id) })).length;
};

const liveDetailsSignOffs = async (id: string) =>
  m.db.query.approvals.findMany({
    where: (a, { and, eq, isNull }) => and(eq(a.campaignId, id), eq(a.gate, "brief"), isNull(a.voidedAt)),
  });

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
  for (const [role, email] of [["retention", "r@v.test"], ["copywriter", "c@v.test"]] as const) {
    const [u] = await m.db.insert(m.schema.users).values({ email, name: role, role, passwordHash: hash }).returning();
    ids[role] = u.id;
  }
  const [ws] = await m.db.insert(m.schema.workstreams).values({ name: "V", slug: "v" }).returning();
  workstreamId = ws.id;
  await actAs("retention");
});

describe("the two gates of a spec campaign with Email ticked", () => {
  it("signs off the details without visuals, and holds the preview until the email requirement is set", async () => {
    const id = await campaignWithDetails("Gates");
    await m.campaigns.moveCampaign(id, "VISUALS");
    expect(await status(id)).toBe("VISUALS");

    await expect(m.campaigns.moveCampaign(id, "PREVIEW")).rejects.toThrow(
      /visuals still need: Email: visual requirement is required/,
    );
    expect(await status(id)).toBe("VISUALS");

    const { gaps } = await m.campaigns.saveVisuals(id, emailStandard);
    expect(gaps).toEqual([]);
    await m.campaigns.moveCampaign(id, "PREVIEW");
    expect(await status(id)).toBe("PREVIEW");
  });
});

describe("the translation tags wrapper", () => {
  it("is saved with the details, kept when they are saved without it, and left alone by step 2", async () => {
    const id = await campaignWithDetails("Wrapper");
    await m.campaigns.saveDetails(id, fullSpec().details, true);
    expect((await m.copy.currentSpec(id))!.translationWrapper).toBe(true);

    await m.campaigns.saveDetails(id, fullSpec().details);
    expect((await m.copy.currentSpec(id))!.translationWrapper).toBe(true);

    await m.campaigns.moveCampaign(id, "VISUALS");
    await m.campaigns.saveVisuals(id, emailStandard);
    expect((await m.copy.currentSpec(id))!.translationWrapper).toBe(true);
  });

  it("refuses a value that is not a yes or no, and writes nothing", async () => {
    const id = await campaignWithDetails("Wrapper typed");
    const before = await versionCount(id);
    await expect(m.campaigns.saveDetails(id, fullSpec().details, "yes" as never)).rejects.toThrow();
    expect(await versionCount(id)).toBe(before);
  });
});

describe("saveVisuals", () => {
  it("is refused before the details are signed off, and writes nothing", async () => {
    const id = await campaignWithDetails("Too early");
    const before = await versionCount(id);
    await expect(m.campaigns.saveVisuals(id, emailStandard)).rejects.toThrow(/once the details are confirmed/);
    expect(await versionCount(id)).toBe(before);
  });

  it("saves step 2 only, and leaves the details and their sign-off standing", async () => {
    const id = await campaignWithDetails("Keeps sign-off");
    await m.campaigns.moveCampaign(id, "VISUALS");
    const signOffs = await liveDetailsSignOffs(id);
    expect(signOffs).toHaveLength(1);
    const before = await versionCount(id);

    const tampered = { ...emailStandard, translationWrapper: true, details: { ...fullSpec().details, mainTg: "Someone else" } };
    await m.campaigns.saveVisuals(id, tampered);

    expect(await versionCount(id)).toBe(before + 1);
    const spec = (await m.copy.currentSpec(id))!;
    expect(spec.visuals.email?.requirement).toEqual({ choice: "standard_size", other: "" });
    expect(spec.translationWrapper).toBe(false);
    expect(spec.details).toEqual(fullSpec().details);
    expect(await status(id)).toBe("VISUALS");
    expect(await liveDetailsSignOffs(id)).toEqual(signOffs);
  });

  it("is refused while the campaign is paused at Visuals", async () => {
    const id = await campaignWithDetails("Paused");
    await m.campaigns.moveCampaign(id, "VISUALS");
    await m.campaigns.moveCampaign(id, "pause");
    const before = await versionCount(id);
    await expect(m.campaigns.saveVisuals(id, emailStandard)).rejects.toThrow(/paused/);
    expect(await versionCount(id)).toBe(before);
    await m.campaigns.moveCampaign(id, "resume");
    await m.campaigns.saveVisuals(id, emailStandard);
    expect(await versionCount(id)).toBe(before + 1);
  });

  it("is refused once the campaign has gone to preview", async () => {
    const id = await campaignWithDetails("Too late");
    await m.campaigns.moveCampaign(id, "VISUALS");
    await m.campaigns.saveVisuals(id, emailStandard);
    await m.campaigns.moveCampaign(id, "PREVIEW");
    const before = await versionCount(id);
    await expect(m.campaigns.saveVisuals(id, step2({}))).rejects.toThrow(/moved past the Visuals step/);
    expect(await versionCount(id)).toBe(before);
  });

  it("is refused to anyone but the requester", async () => {
    const id = await campaignWithDetails("Copywriter");
    await m.campaigns.moveCampaign(id, "VISUALS");
    await actAs("copywriter");
    await expect(m.campaigns.saveVisuals(id, emailStandard)).rejects.toThrow("At Visuals, only the requester and an admin can change the Step 2 answers.");
    await actAs("retention");
  });

  it("keeps the visuals when the details are saved again", async () => {
    const id = await campaignWithDetails("Round trip");
    await m.campaigns.moveCampaign(id, "VISUALS");
    await m.campaigns.saveVisuals(id, emailStandard);
    await m.campaigns.moveCampaign(id, "DETAILS");
    await m.campaigns.saveDetails(id, fullSpec({ mainTg: "Lapsed users" }).details);
    const spec = (await m.copy.currentSpec(id))!;
    expect(spec.details.mainTg).toBe("Lapsed users");
    expect(spec.visuals.email?.description).toBe("A calm desk at dusk");
  });
});
