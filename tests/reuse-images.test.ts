import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Using an image without uploading or generating it again: an address from
 * the Braze media library, an image approved in another campaign, and the
 * team icons an admin has marked as already in Braze. Fetch is stubbed; the
 * demo seed gives two campaigns with an approved 1200×675 hero.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-reuse-images-"));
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
const run = (script: string) => execFileSync(process.execPath, [tsx, `src/server/db/${script}`], { env, encoding: "utf8" });

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  auth: typeof import("@/server/auth");
  campaigns: typeof import("@/server/actions/campaigns");
  assets: typeof import("@/server/actions/assets");
  admin: typeof import("@/server/actions/admin");
  guard: typeof import("@/server/assets/braze-image-url");
};
let m: Mods;
let renewal: string;
let allChannels: string;
let cancellation: string;

const signInAs = async (email: string, password = "[REDACTED]") => {
  cookieJar = new Map();
  expect(await m.auth.signIn(email, password)).not.toBeNull();
};

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 20, g: 120, b: 200 } } }).png().toBuffer();

const BRAZE = "https://braze-images.com/appboy/communication/assets/image_assets/images/abc123/original.png";

/** Serves `routes` by address; anything else is a 404. Records every address asked for. */
function serve(routes: Record<string, () => Response | Promise<Response>>) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: URL | string) => {
      asked.push(String(input));
      return routes[String(input)]?.() ?? new Response("not found", { status: 404 });
    }),
  );
  return asked;
}
const image = (bytes: Buffer, type = "image/png") => () =>
  new Response(new Uint8Array(bytes), { headers: { "content-type": type, "content-length": String(bytes.byteLength) } });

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
    admin: await import("@/server/actions/admin"),
    guard: await import("@/server/assets/braze-image-url"),
  };
  await signInAs("design@nordsec.com");
  const list = await m.campaigns.listCampaigns();
  renewal = list.find((c) => c.name === "Renewal_EarlyRenewal-26Q4_LT")!.id;
  allChannels = list.find((c) => c.name === "V-Renewal-AllChannels-26Q4-December-2y81.36")!.id;
  cancellation = list.find((c) => c.name === "V-Cancellation-SaveDeal-December-2y114.96")!.id;
}, 180_000);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetching an image from a Braze address", () => {
  it("refuses a host that is not Braze's, before any request", async () => {
    const asked = serve({});
    await expect(m.guard.fetchBrazeImage("https://example.com/a.png", 1_000_000)).rejects.toThrow(/example.com is not an image host the emails use/);
    await expect(m.guard.fetchBrazeImage("https://braze-images.com.evil.io/a.png", 1_000_000)).rejects.toThrow(/not an image host the emails use/);
    await expect(m.guard.fetchBrazeImage("https://169.254.169.254/latest", 1_000_000)).rejects.toThrow(/not an image host the emails use/);
    await expect(m.guard.fetchBrazeImage("not a url", 1_000_000)).rejects.toThrow(/not a web address/);
    await expect(m.guard.fetchBrazeImage("https://s1.nordcdn.com/a.png", 1_000_000)).rejects.toThrow(/not an image host the emails use/);
    await expect(m.guard.fetchBrazeImage("https://nordcdn.com/a.png", 1_000_000)).rejects.toThrow(/not an image host the emails use/);
    expect(asked).toEqual([]);
  });

  it("refuses plain http", async () => {
    const asked = serve({});
    await expect(m.guard.fetchBrazeImage(BRAZE.replace("https:", "http:"), 1_000_000)).rejects.toThrow(/must start with https/);
    expect(asked).toEqual([]);
  });

  it("takes an image from Nord's image CDN", async () => {
    const nord = "https://sb.nordcdn.com/m/43a92b0a1f464b22/original/icon.png";
    serve({ [nord]: image(await png(64, 64)) });
    expect((await m.guard.fetchBrazeImage(nord, 1_000_000)).url).toBe(nord);
  });

  it("follows a redirect within Braze's hosts and refuses one that leaves them", async () => {
    const bytes = await png(64, 64);
    const moved = "https://cdn.braze.eu/appboy/x.png";
    serve({
      [BRAZE]: () => new Response(null, { status: 302, headers: { location: moved } }),
      [moved]: image(bytes),
    });
    expect((await m.guard.fetchBrazeImage(BRAZE, 1_000_000)).url).toBe(moved);

    const asked = serve({ [BRAZE]: () => new Response(null, { status: 301, headers: { location: "http://10.0.0.1/admin" } }) });
    await expect(m.guard.fetchBrazeImage(BRAZE, 1_000_000)).rejects.toThrow(/https/);
    expect(asked).toEqual([BRAZE]);
  });

  it("refuses an image over the slot's budget, by its header or by what arrives", async () => {
    const bytes = await png(400, 400);
    serve({ [BRAZE]: image(bytes) });
    await expect(m.guard.fetchBrazeImage(BRAZE, 100)).rejects.toThrow(/over/);
    serve({ [BRAZE]: () => new Response(new Uint8Array(bytes), { headers: { "content-type": "image/png" } }) });
    await expect(m.guard.fetchBrazeImage(BRAZE, 100)).rejects.toThrow(/over/);
  });

  it("refuses what is not a PNG, JPEG or GIF, by its header and by its bytes", async () => {
    serve({ [BRAZE]: () => new Response("<html></html>", { headers: { "content-type": "text/html" } }) });
    await expect(m.guard.fetchBrazeImage(BRAZE, 1_000_000)).rejects.toThrow(/text\/html/);
    serve({ [BRAZE]: () => new Response("<html></html>", { headers: { "content-type": "image/png" } }) });
    await expect(m.guard.fetchBrazeImage(BRAZE, 1_000_000)).rejects.toThrow(/does not hold a PNG, JPEG or GIF/);
  });

  it("says so when Braze does not answer in time", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(Object.assign(new Error("timed out"), { name: "TimeoutError" }))));
    await expect(m.guard.fetchBrazeImage(BRAZE, 1_000_000)).rejects.toThrow(/within 10 seconds/);
  });
});

describe("pasting a Braze image address into a slot", () => {
  it("refuses an image at a size the template does not take, naming the size", async () => {
    await signInAs("design@nordsec.com");
    const hero = (await m.assets.assetsForCampaign(renewal)).find((a) => a.kind === "hero")!;
    serve({ [BRAZE]: image(await png(1200, 340)) });
    await expect(m.assets.pasteBrazeImage({ assetId: hero.id, url: BRAZE, altText: "A phone" })).rejects.toThrow(
      "Image is 1200×340; the hero slot takes 1200×675.",
    );
    expect((await m.assets.assetsForCampaign(renewal)).find((a) => a.kind === "hero")!.version!.id).toBe(hero.version!.id);
  });

  it("keeps the image as a version waiting for approval that points at the Braze address", async () => {
    await signInAs("design@nordsec.com");
    const hero = (await m.assets.assetsForCampaign(allChannels)).find((a) => a.kind === "hero")!;
    const bytes = await png(1200, 675);
    serve({ [BRAZE]: image(bytes) });
    await m.assets.pasteBrazeImage({ assetId: hero.id, url: BRAZE, altText: "A phone blocking a call" });
    const after = (await m.assets.assetsForCampaign(allChannels)).find((a) => a.kind === "hero")!;
    expect(after.status).toBe("in_review");
    expect(after.version).toMatchObject({ source: "braze_url", publicUrl: BRAZE, width: 1200, height: 675, altText: "A phone blocking a call" });
    expect(after.version!.versionNo).toBe(hero.version!.versionNo + 1);
    expect(fs.readFileSync(path.join(dir, "assets", after.version!.storageKey)).equals(bytes)).toBe(true);
    await m.assets.useAssetVersion(hero.version!.id);
    await m.assets.approveAsset(hero.id);
  });

  it("is refused to a copywriter", async () => {
    await signInAs("copy@nordsec.com");
    const hero = (await m.assets.assetsForCampaign(renewal)).find((a) => a.kind === "hero")!;
    serve({ [BRAZE]: image(await png(1200, 675)) });
    await expect(m.assets.pasteBrazeImage({ assetId: hero.id, url: BRAZE, altText: "x" })).rejects.toThrow();
  });
});

describe("reusing an image approved in another campaign", () => {
  /** A slot in `campaignId` whose current version is `version`, at `status`. */
  const slotWith = async (
    campaignId: string,
    kind: "hero" | "spot",
    status: "approved" | "in_review",
    version: Partial<typeof m.schema.assetVersions.$inferInsert>,
  ) => {
    const { assets, assetVersions, users } = m.schema;
    const [user] = await m.db.select().from(users).limit(1);
    const [asset] = await m.db.insert(assets).values({ campaignId, kind, label: `${kind} ${status}`, status }).returning();
    const [v] = await m.db
      .insert(assetVersions)
      .values({
        assetId: asset.id,
        versionNo: 1,
        storageKey: `fixture/${asset.id}.png`,
        width: 1200,
        height: 675,
        bytes: 1000,
        mime: "image/png",
        filename: `${kind}-fixture.png`,
        createdBy: user.id,
        ...version,
      })
      .returning();
    await m.db.update(assets).set({ currentVersionId: v.id }).where(eq(assets.id, asset.id));
    return v;
  };

  it("lists only approved heroes from other campaigns at the template's size, newest first, once per file", async () => {
    await signInAs("design@nordsec.com");
    const target = (await m.assets.assetsForCampaign(renewal)).find((a) => a.kind === "hero")!;
    const elsewhere = (await m.assets.assetsForCampaign(allChannels)).find((a) => a.kind === "hero")!;
    const before = await m.assets.reusableImages(target.id);
    expect(before.map((r) => r.versionId)).toEqual([elsewhere.version!.id]);
    expect(before[0]).toMatchObject({ campaignName: "V-Renewal-AllChannels-26Q4-December-2y81.36", width: 1200, height: 675, hosting: null });

    await slotWith(cancellation, "hero", "in_review", {});
    await slotWith(cancellation, "spot", "approved", { width: 340, height: 340 });
    await slotWith(cancellation, "hero", "approved", { height: 340 });
    await slotWith(cancellation, "hero", "approved", { mime: "image/webp" });
    await slotWith(renewal, "hero", "approved", {});
    const copy = await slotWith(cancellation, "hero", "approved", { storageKey: elsewhere.version!.storageKey });
    const fresh = await slotWith(cancellation, "hero", "approved", { createdAt: new Date(Date.now() + 60_000) });

    const listed = await m.assets.reusableImages(target.id);
    expect(listed.map((r) => r.versionId)).toEqual([fresh.id, copy.id]);
    expect(listed.every((r) => r.campaignName !== "Renewal_EarlyRenewal-26Q4_LT")).toBe(true);
  });

  it("puts the same file in the slot, waiting for approval, with its Braze entries so nothing is uploaded again", async () => {
    await signInAs("design@nordsec.com");
    const { brazeImages } = m.schema;
    const target = (await m.assets.assetsForCampaign(renewal)).find((a) => a.kind === "hero")!;
    const source = await slotWith(cancellation, "hero", "approved", { publicUrl: null });
    await m.db.insert(brazeImages).values({
      campaignId: cancellation,
      assetVersionId: source.id,
      workspace: "uat-workspace",
      url: "https://braze-images.com/appboy/reused.png",
      uploadedAt: new Date(),
    });
    expect((await m.assets.reusableImages(target.id)).find((r) => r.versionId === source.id)?.hosting).toBe("braze");

    await m.assets.reuseImage(target.id, source.id);
    const after = (await m.assets.assetsForCampaign(renewal)).find((a) => a.kind === "hero")!;
    expect(after.status).toBe("in_review");
    expect(after.version).toMatchObject({ source: "library_reuse", storageKey: source.storageKey, filename: source.filename });
    expect(after.version!.id).not.toBe(source.id);
    const copied = await m.db.select().from(brazeImages).where(eq(brazeImages.assetVersionId, after.version!.id));
    expect(copied.map((c) => [c.campaignId, c.workspace, c.url])).toEqual([[renewal, "uat-workspace", "https://braze-images.com/appboy/reused.png"]]);
  });

  it("refuses an image that does not fit, and lists nothing for an icon slot", async () => {
    await signInAs("design@nordsec.com");
    const target = (await m.assets.assetsForCampaign(renewal)).find((a) => a.kind === "hero")!;
    const small = await slotWith(cancellation, "hero", "approved", { height: 340 });
    await expect(m.assets.reuseImage(target.id, small.id)).rejects.toThrow(/cannot be reused in this slot/);
    await m.assets.createAssetSlot(renewal, "icon", "Bullet icon 1");
    const icon = (await m.assets.assetsForCampaign(renewal)).find((a) => a.kind === "icon")!;
    expect(await m.assets.reusableImages(icon.id)).toEqual([]);
  });
});

describe("team icons already in Braze", () => {
  const ICON_URL = "https://braze-images.com/appboy/communication/assets/image_assets/images/icon-check/original.png";

  it("is an admin setting checked by fetching the address", async () => {
    await signInAs("admin@nordsec.com", "changeme-now");
    serve({ [ICON_URL]: image(fs.readFileSync(path.join(process.cwd(), "public/email-icons/icon-check.png"))) });
    expect(await m.admin.updateTeamIconUrl("icon-check", "https://example.com/icon.png")).toMatchObject({ ok: false, error: expect.stringMatching(/not an image host the emails use/) });
    expect(await m.admin.updateTeamIconUrl("NordVPN-logo", ICON_URL)).toMatchObject({ ok: false });
    expect(await m.admin.updateTeamIconUrl("icon-check", ICON_URL)).toEqual({ ok: true });

    await signInAs("design@nordsec.com");
    await expect(m.admin.updateTeamIconUrl("icon-check", "")).rejects.toThrow();
  });

  it("gives a picked icon that address, and an icon without one none", async () => {
    await signInAs("design@nordsec.com");
    const icon = (await m.assets.assetsForCampaign(renewal)).find((a) => a.kind === "icon")!;
    await m.assets.pickLibraryIcon(icon.id, "icon-check");
    const picked = (await m.assets.assetsForCampaign(renewal)).find((a) => a.id === icon.id)!;
    expect(picked.version).toMatchObject({ filename: "icon-check.png", publicUrl: ICON_URL, source: "library_reuse" });

    await m.assets.pickLibraryIcon(icon.id, "icon-hangup");
    expect((await m.assets.assetsForCampaign(renewal)).find((a) => a.id === icon.id)!.version!.publicUrl).toBeNull();
  });

  it("is forgotten when cleared", async () => {
    await signInAs("admin@nordsec.com", "changeme-now");
    expect(await m.admin.updateTeamIconUrl("icon-check", "")).toEqual({ ok: true });
    const stored = await m.db.query.settings.findFirst({ where: eq(m.schema.settings.key, "teamIconUrls") });
    expect(stored?.value).toEqual({});
  });
});
