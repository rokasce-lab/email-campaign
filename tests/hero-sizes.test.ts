import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { animatedGif, frameCount } from "./gif-fixture";

/**
 * The hero size from the team's email visuals guide (1200×675; GIFs up to 1 MB
 * and looping), through the app's own upload and assembly on the demo seed's
 * Output campaign. The 1200×340 "smaller image" the app once offered is retired.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-hero-sizes-"));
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
  assets: typeof import("@/server/actions/assets");
  render: typeof import("@/server/actions/render");
  store: typeof import("@/server/assets/store");
};
let m: Mods;
let id: string;
let heroId: string;

const signInAs = async (email: string) => {
  cookieJar = new Map();
  expect(await m.auth.signIn(email, "demo1234")).not.toBeNull();
};

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#4687ff" } }).png().toBuffer();

async function upload(bytes: Buffer, type: string, name: string) {
  await signInAs("design@nordsec.com");
  const form = new FormData();
  form.set("assetId", heroId);
  form.set("altText", "A phone that blocks a call");
  form.set("file", new File([new Uint8Array(bytes)], name, { type }));
  await m.assets.uploadAssetVersion(form);
}

const hero = async () => (await m.db.query.assets.findFirst({ where: eq(m.schema.assets.id, heroId) }))!;
const currentVersion = async () =>
  (await m.db.query.assetVersions.findFirst({ where: eq(m.schema.assetVersions.id, (await hero()).currentVersionId!) }))!;

/** Sets the Step 1 image placement on the current brief version, as Campaign details would. */
async function setImage(image: string) {
  const brief = (await m.db.query.briefs.findFirst({ where: eq(m.schema.briefs.campaignId, id) }))!;
  const version = (await m.db.query.briefVersions.findFirst({ where: eq(m.schema.briefVersions.id, brief.currentVersionId!) }))!;
  const spec = structuredClone(version.spec!);
  spec.details.emailTemplate = { ...spec.details.emailTemplate, image } as typeof spec.details.emailTemplate;
  await m.db.update(m.schema.briefVersions).set({ spec }).where(eq(m.schema.briefVersions.id, version.id));
}

/** What assembling every email reports: the renders that failed, with their errors. */
async function assembleErrors(): Promise<string[]> {
  await signInAs("dev@nordsec.com");
  await m.render.assembleCampaign(id);
  return (await m.render.rendersForCampaign(id)).flatMap((r) => (r.report?.errors ?? []).map((e) => `${e.rule}: ${e.detail}`));
}

/** The hero <img> of every assembled email, as width×height. */
async function renderedHeroSizes(): Promise<string[]> {
  await signInAs("dev@nordsec.com");
  const out = await m.render.assembleCampaign(id);
  expect(out.failed).toBe(0);
  return (await m.render.rendersForCampaign(id))
    .filter((r) => r.channel === "email")
    .map((r) => {
      const tag = /<img alt="[^"]*" height="(\d+)" src="[^"]*" style="clear: both; display: block; max-width: 100%;[^"]*" width="(\d+)">/.exec(r.html);
      return tag ? `${tag[2]}×${tag[1]}` : "none";
    });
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
    assets: await import("@/server/actions/assets"),
    render: await import("@/server/actions/render"),
    store: await import("@/server/assets/store"),
  };
  await signInAs("retention@nordsec.com");
  id = (await m.campaigns.listCampaigns()).find((c) => c.name === "Renewal_EarlyRenewal-26Q4_LT")!.id;
  heroId = (await m.assets.assetsForCampaign(id)).find((a) => a.kind === "hero")!.id;
}, 180_000);

describe("the hero image at the team's sizes", () => {
  it("seeds the demo hero at 1200×675 and shows it 513×289, as the sent emails do", async () => {
    const v = await currentVersion();
    expect([v.width, v.height]).toEqual([1200, 675]);
    expect(await renderedHeroSizes()).toEqual(["513×289", "513×289", "513×289"]);
  });

  it("refuses the old 600×450, naming the sizes it takes", async () => {
    await expect(upload(await png(600, 450), "image/png", "old.png")).rejects.toThrow(
      "Image is 600×450; the hero slot takes 1200×675.",
    );
  });

  it("refuses the retired 1200×340 image", async () => {
    await expect(upload(await png(1200, 340), "image/png", "smaller.png")).rejects.toThrow(
      "Image is 1200×340; the hero slot takes 1200×675.",
    );
  });

  it("opens and assembles a campaign that chose the retired smaller image, on the standard one, shown 513×289", async () => {
    await setImage("smaller");
    expect(await assembleErrors()).toEqual([]);
    expect(await renderedHeroSizes()).toEqual(["513×289", "513×289", "513×289"]);
    await setImage("standard");
  });

  it("refuses a GIF over 1 MB in plain words", async () => {
    const gif = await animatedGif({ width: 1200, height: 675 });
    const heavy = Buffer.concat([gif, Buffer.alloc(2_300_000 - gif.byteLength)]);
    await expect(upload(heavy, "image/gif", "heavy.gif")).rejects.toThrow("GIFs must be 1 MB or less; this one is 2.3 MB.");
  });

  it("refuses an animated GIF that stops instead of looping", async () => {
    await expect(upload(await animatedGif({ width: 1200, height: 675, loop: 1 }), "image/gif", "once.gif")).rejects.toThrow(
      "Animated GIFs must loop; this one plays 1 time and stops.",
    );
  });

  it("stores a looping GIF hero with every frame and shows it 513×289", async () => {
    await upload(await animatedGif({ width: 1200, height: 675, frames: 2 }), "image/gif", "anim.gif");
    const v = await currentVersion();
    expect([v.width, v.height, v.mime]).toEqual([1200, 675, "image/gif"]);
    expect(v.filename).toMatch(/\.gif$/);
    expect(await frameCount(await m.store.storage.get(v.storageKey))).toBe(2);
    await m.assets.approveAsset(heroId);
    expect(await renderedHeroSizes()).toEqual(["513×289", "513×289", "513×289"]);
  });
});

describe("a hero approved at the old 600×450", () => {
  it("stays approved, and assembly refuses it for the size the template takes", async () => {
    const bytes = await png(600, 450);
    const key = m.store.storageKey("legacy", "hero-600x450.png", bytes);
    await m.store.storage.put(key, bytes);
    const prior = await m.db.query.assetVersions.findMany({ where: eq(m.schema.assetVersions.assetId, heroId) });
    const creator = (await m.db.query.users.findFirst())!.id;
    const [legacy] = await m.db
      .insert(m.schema.assetVersions)
      .values({ assetId: heroId, versionNo: prior.length + 1, storageKey: key, altText: "Old hero", width: 600, height: 450, bytes: bytes.byteLength, mime: "image/png", filename: "hero-600x450.png", source: "designer_upload", createdBy: creator })
      .returning();
    await m.db.update(m.schema.assets).set({ currentVersionId: legacy.id, status: "approved" }).where(eq(m.schema.assets.id, heroId));

    expect(new Set(await assembleErrors())).toEqual(
      new Set([
        'hero_size: Template "Plain text, standard image" takes a 1200×675 hero, and the approved hero is another size. Approve a 1200×675 hero on the Visuals step, or pick the image that fits it in Campaign details.',
      ]),
    );
    expect((await hero()).status).toBe("approved");
  });
});
