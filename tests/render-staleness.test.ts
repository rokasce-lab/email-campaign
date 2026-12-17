import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import { BADGE_STRIP_MARK } from "@/server/templates/blocks";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * An assembled email is current while every input its bytes were built from
 * is unchanged, and an assembly writes every send or none. Runs on the demo
 * seed's Output campaign, through the app's own actions, changing one input at
 * a time.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-render-staleness-"));
const env = { ...process.env, DATA_DIR: dir, DATABASE_PATH: path.join(dir, "app.db"), JOB_RUNNER: "off" };
Object.assign(process.env, env);

let cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const tsx = path.join(process.cwd(), "node_modules/tsx/dist/cli.mjs");
const run = (script: string) =>
  execFileSync(process.execPath, [tsx, `src/server/db/${script}`], { env, encoding: "utf8" });

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  auth: typeof import("@/server/auth");
  campaigns: typeof import("@/server/actions/campaigns");
  copy: typeof import("@/server/actions/copy");
  assets: typeof import("@/server/actions/assets");
  render: typeof import("@/server/actions/render");
};
let m: Mods;
let id: string;

const signInAs = async (email: string) => {
  cookieJar = new Map();
  expect(await m.auth.signIn(email, "demo1234")).not.toBeNull();
};

const currentFlags = async () => (await m.render.rendersForCampaign(id)).map((r) => r.current);

async function assembleFresh() {
  await signInAs("dev@nordsec.com");
  await m.render.assembleCampaign(id);
  expect(await currentFlags()).toEqual([true, true, true]);
}

beforeAll(async () => {
  run("migrate.ts");
  run("seed.ts");
  run("seed-demo.ts");
  m = {
    db: (await import("@/server/db")).db,
    schema: await import("@/server/db/schema"),
    auth: await import("@/server/auth"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
    assets: await import("@/server/actions/assets"),
    render: await import("@/server/actions/render"),
  };
  await signInAs("retention@nordsec.com");
  id = (await m.campaigns.listCampaigns()).find((c) => c.name === "Renewal_EarlyRenewal-26Q4_LT")!.id;
}, 180_000);

describe("a render is out of date once an input of its bytes changes", () => {
  it("stays current while nothing changes, across reads and a second assembly", async () => {
    expect(await currentFlags()).toEqual([true, true, true]);
    expect(await currentFlags()).toEqual([true, true, true]);
    await assembleFresh();
  });

  it("goes out of date when a new hero version is approved", async () => {
    await signInAs("design@nordsec.com");
    const hero = (await m.assets.assetsForCampaign(id)).find((a) => a.kind === "hero")!;
    const upload = new FormData();
    upload.set("assetId", hero.id);
    upload.set("altText", "A new hero");
    const png = await sharp({ create: { width: 1200, height: 675, channels: 3, background: "#123456" } }).png().toBuffer();
    upload.set("file", new File([new Uint8Array(png)], "hero-2.png", { type: "image/png" }));
    await m.assets.uploadAssetVersion(upload);
    await m.assets.approveAsset(hero.id);

    expect(await currentFlags()).toEqual([false, false, false]);
    await assembleFresh();
  });

  it("goes out of date when its send's template changes", async () => {
    const { eq } = await import("drizzle-orm");
    const item = (await m.copy.itemsForCampaign(id)).find((i) => i.variantKey.includes("main"))!;
    const brief = (await m.db.query.briefs.findFirst({ where: eq(m.schema.briefs.campaignId, id) }))!;
    const version = (await m.db.query.briefVersions.findFirst({ where: eq(m.schema.briefVersions.id, brief.currentVersionId!) }))!;
    const payload = structuredClone(version.payload);
    payload.touchpoints = payload.touchpoints.map((t) => (t.key === item.touchpointKey ? { ...t, templateKey: "standard-no-image" } : t));
    await m.db.update(m.schema.briefVersions).set({ payload }).where(eq(m.schema.briefVersions.id, version.id));

    expect((await currentFlags()).filter((c) => !c)).toHaveLength(1);
    await assembleFresh();
  });

  it("goes out of date when the DP copy branched into it changes", async () => {
    const { eq } = await import("drizzle-orm");
    const dp = (await m.copy.itemsForCampaign(id)).find((i) => i.variantKey.includes("dp"))!;
    const current = await m.db.query.contentVersions.findFirst({
      where: eq(m.schema.contentVersions.id, dp.currentVersionId!),
    });
    const [next] = await m.db
      .insert(m.schema.contentVersions)
      .values({ contentItemId: dp.id, versionNo: current!.versionNo + 1, payload: current!.payload })
      .returning();
    await m.db.update(m.schema.contentItems).set({ currentVersionId: next.id }).where(eq(m.schema.contentItems.id, dp.id));

    expect((await currentFlags()).filter((c) => !c)).toHaveLength(1);
    await assembleFresh();
  });

  it("counts a render from before fingerprints as out of date", async () => {
    const { eq } = await import("drizzle-orm");
    const [render] = await m.render.rendersForCampaign(id);
    await m.db.update(m.schema.renders).set({ inputsHash: null }).where(eq(m.schema.renders.id, render.id));
    expect((await currentFlags()).filter((c) => !c)).toHaveLength(1);
    await assembleFresh();
  });

  it("goes out of date when the Deal changes", async () => {
    await signInAs("retention@nordsec.com");
    await m.campaigns.addQuotableFact({ campaignId: id, value: "SAVE2024" });
    expect(await currentFlags()).toEqual([false, false, false]);
  });
});

describe("a render follows the badge the spec picks", () => {
  const setBadge = async (badge: { choice: string; other: string }) => {
    const { eq } = await import("drizzle-orm");
    const brief = await m.db.query.briefs.findFirst({ where: eq(m.schema.briefs.campaignId, id) });
    const row = await m.db.query.briefVersions.findFirst({ where: eq(m.schema.briefVersions.id, brief!.currentVersionId!) });
    const spec = row!.spec as { details: { emailTemplate: object } };
    // In place: the brief version stays the same, so only the badge input can move the fingerprint.
    await m.db
      .update(m.schema.briefVersions)
      .set({ spec: { ...spec, details: { ...spec.details, emailTemplate: { ...spec.details.emailTemplate, badge } } } as never })
      .where(eq(m.schema.briefVersions.id, row!.id));
  };
  const stripCount = async () =>
    (await m.render.rendersForCampaign(id)).map((r) => r.html.split(BADGE_STRIP_MARK).length - 1);

  it("goes out of date when the badge the campaign was assembled with is taken away", async () => {
    await assembleFresh();
    expect(await stripCount()).toEqual([1, 1, 1]);
    await setBadge({ choice: "", other: "" });
    expect(await currentFlags()).toEqual([false, false, false]);
    await assembleFresh();
    expect(await stripCount()).toEqual([0, 0, 0]);
  });

  it("stays current when the badge is only described in words, since nothing is built from it", async () => {
    await setBadge({ choice: "other", other: "A purple Cyber Monday strip" });
    expect(await currentFlags()).toEqual([true, true, true]);
  });

  it("goes out of date once a badge with a design is picked, and the new render carries the strip", async () => {
    await setBadge({ choice: "black_friday", other: "" });
    expect(await currentFlags()).toEqual([false, false, false]);
    await assembleFresh();
    expect(await stripCount()).toEqual([1, 1, 1]);
  });
});

describe("assembly is all or nothing", () => {
  const renderCount = async () =>
    (await m.db.query.renders.findMany({ where: (r, { eq }) => eq(r.campaignId, id) })).length;

  async function withoutCopy(variant: "main" | "dp", attempt: () => Promise<unknown>) {
    const { eq } = await import("drizzle-orm");
    const item = (await m.copy.itemsForCampaign(id)).find(
      (i) => i.touchpointKey === "reminder_1" && i.variantKey.includes(variant),
    )!;
    await m.db.update(m.schema.contentItems).set({ currentVersionId: null }).where(eq(m.schema.contentItems.id, item.id));
    try {
      await attempt();
    } finally {
      await m.db
        .update(m.schema.contentItems)
        .set({ currentVersionId: item.currentVersionId })
        .where(eq(m.schema.contentItems.id, item.id));
    }
  }

  it("refuses a send whose main copy is missing, and writes nothing", async () => {
    await signInAs("dev@nordsec.com");
    const before = await renderCount();
    await withoutCopy("main", () =>
      expect(m.render.assembleCampaign(id)).rejects.toThrow('Nothing was assembled. "Reminder 1" has no copy yet.'),
    );
    expect(await renderCount()).toBe(before);
  });

  it("refuses a send whose DP copy is missing, and writes nothing", async () => {
    const before = await renderCount();
    await withoutCopy("dp", () =>
      expect(m.render.assembleCampaign(id)).rejects.toThrow(
        'Nothing was assembled. The DP version of "Reminder 1" has no copy yet.',
      ),
    );
    expect(await renderCount()).toBe(before);
  });

  it("writes one render per send when every send has its copy", async () => {
    const before = await renderCount();
    await m.render.assembleCampaign(id);
    expect(await renderCount()).toBe(before + 3);
  });
});
