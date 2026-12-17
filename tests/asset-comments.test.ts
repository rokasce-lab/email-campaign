import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Comments on an image: the mind map asks for a comment section next to the
 * visual, the same as next to each piece of copy. An open one holds that
 * image's approval and nothing else. Runs on the demo seed, through the app's
 * own actions.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-asset-comments-"));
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
  auth: typeof import("@/server/auth");
  campaigns: typeof import("@/server/actions/campaigns");
  assets: typeof import("@/server/actions/assets");
  comments: typeof import("@/server/actions/comments");
};
let m: Mods;
let id: string;

const signInAs = async (email: string) => {
  cookieJar = new Map();
  expect(await m.auth.signIn(email, "demo1234")).not.toBeNull();
};

const slot = async () => (await m.assets.assetsForCampaign(id)).find((a) => a.label === "Sticker")!;
const mine = async () => (await m.comments.commentsForCampaign(id)).filter((c) => c.targetType === "asset_version");

const upload = async (assetId: string, colour: string) => {
  const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: colour } }).png().toBuffer();
  const form = new FormData();
  form.set("assetId", assetId);
  form.set("altText", "A sticker");
  form.set("file", new File([new Uint8Array(png)], "sticker.png", { type: "image/png" }));
  await m.assets.uploadAssetVersion(form);
};

beforeAll(async () => {
  run("migrate.ts");
  run("seed.ts");
  run("seed-demo.ts");
  m = {
    auth: await import("@/server/auth"),
    campaigns: await import("@/server/actions/campaigns"),
    assets: await import("@/server/actions/assets"),
    comments: await import("@/server/actions/comments"),
  };
  await signInAs("design@nordsec.com");
  id = (await m.campaigns.listCampaigns()).find((c) => c.status === "COPY_REVIEW")!.id;
  await m.assets.createAssetSlot(id, "other", "Sticker");
  await upload((await slot()).id, "#cc0000");
}, 180_000);

describe("comments on an image", () => {
  it("pins to the image on screen and leaves the copy sign-off alone", async () => {
    const before = await m.comments.commentsForCampaign(id);
    const asset = await slot();
    await signInAs("copy@nordsec.com");
    await m.comments.addComment({
      campaignId: id,
      targetType: "asset_version",
      targetId: asset.currentVersionId!,
      body: "Too red for this brand.",
    });

    const [comment] = await mine();
    expect(comment).toMatchObject({ assetId: asset.id, current: true, blocking: false, feedToAi: false });
    // The copy's own comments, which do hold its sign-off, are untouched.
    const after = await m.comments.commentsForCampaign(id);
    expect(after.filter((c) => c.blocking)).toEqual(before.filter((c) => c.blocking));
  });

  it("holds the image's approval until it is resolved", async () => {
    await signInAs("design@nordsec.com");
    const asset = await slot();
    await expect(m.assets.approveAsset(asset.id)).rejects.toThrow(/1 open comment on this image must be resolved first/);

    // A new upload answers the comment but does not close it: a person does.
    await upload(asset.id, "#4687ff");
    const [comment] = await mine();
    expect(comment.current).toBe(false);
    await expect(m.assets.approveAsset(asset.id)).rejects.toThrow(/must be resolved first/);

    await m.comments.resolveComment(comment.id);
    await m.assets.approveAsset(asset.id);
    expect((await slot()).status).toBe("approved");
  });

  it("refuses a comment on a version that is no longer the current one", async () => {
    const asset = await slot();
    const old = asset.versions.find((v) => v.id !== asset.currentVersionId)!;
    await expect(
      m.comments.addComment({ campaignId: id, targetType: "asset_version", targetId: old.id, body: "Late note." }),
    ).rejects.toThrow(/replaced by a newer version/);
  });

  it("is not open to a role that cannot comment", async () => {
    await signInAs("dev@nordsec.com");
    const asset = await slot();
    await expect(
      m.comments.addComment({ campaignId: id, targetType: "asset_version", targetId: asset.currentVersionId!, body: "Hi" }),
    ).rejects.toThrow();
  });
});
