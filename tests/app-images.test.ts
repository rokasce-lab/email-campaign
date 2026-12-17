import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import JSZip from "jszip";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The demo campaign with every channel picks a Standard visual for its modal
 * and its content card, so each gets an image slot on the Visuals step, and
 * an approved one goes in the export zip beside the email's.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-app-images-"));
delete process.env.AI_ENABLED;
const env = {
  ...process.env,
  DATA_DIR: dir,
  DATABASE_PATH: path.join(dir, "app.db"),
  JOB_RUNNER: "off",
  AI_IMAGE_PROVIDER: "placeholder",
};
Object.assign(process.env, env);

const cookieJar = new Map<string, string>();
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

let db: typeof import("@/server/db").db;
let schema: typeof import("@/server/db/schema");
let assets: typeof import("@/server/actions/assets");
let jobs: typeof import("@/server/jobs/visual-generation");
let exportRoute: typeof import("@/app/campaigns/[id]/export/route");
let id: string;

beforeAll(async () => {
  run("migrate.ts");
  run("seed.ts");
  run("seed-demo.ts");
  db = (await import("@/server/db")).db;
  schema = await import("@/server/db/schema");
  assets = await import("@/server/actions/assets");
  jobs = await import("@/server/jobs/visual-generation");
  exportRoute = await import("@/app/campaigns/[id]/export/route");
  const auth = await import("@/server/auth");
  expect(await auth.signIn("retention@nordsec.com", "demo1234")).not.toBeNull();
  const campaigns = await import("@/server/actions/campaigns");
  id = (await campaigns.listCampaigns()).find((c) => c.name === "V-Renewal-AllChannels-26Q4-December-2y81.36")!.id;
}, 180_000);

const appSlots = async () =>
  (await assets.assetsForCampaign(id)).filter((a) => a.kind === "modal_standard" || a.kind === "card_standard");

describe("modal and content card images", () => {
  it("Prepare visuals creates and drafts one slot per message, at the team's 1200×900", async () => {
    const out = await assets.prepareVisuals(id);
    expect(out.created).toEqual(expect.arrayContaining(["Modal visual", "Content card visual"]));
    expect(out.drafting).toEqual(expect.arrayContaining(["Modal visual", "Content card visual"]));

    const queued = await db.query.jobs.findMany({
      where: and(eq(schema.jobs.type, "visual_generation"), eq(schema.jobs.status, "queued")),
    });
    for (const job of queued) {
      const outcome = await jobs.runVisualGeneration(job.payload);
      expect(outcome.ok, outcome.ok ? "" : outcome.error).toBe(true);
      await db.update(schema.jobs).set({ status: "done", idempotencyKey: `done#${job.id}` }).where(eq(schema.jobs.id, job.id));
    }

    const slots = await appSlots();
    expect(slots.map((a) => a.kind).sort()).toEqual(["card_standard", "modal_standard"]);
    for (const slot of slots) {
      expect(slot).toMatchObject({ status: "in_review", version: { source: "ai", width: 1200, height: 900 } });
      expect(slot.version!.filename).toMatch(/-braze-/);
      expect(slot.version!.bytes).toBeLessThanOrEqual(500_000);
    }
    expect((await assets.prepareVisuals(id)).created).toEqual([]);
  });

  it("takes an upload only at the team's size", async () => {
    const modal = (await appSlots()).find((a) => a.kind === "modal_standard")!;
    const upload = async (width: number, height: number) => {
      const png = await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
      const form = new FormData();
      form.set("assetId", modal.id);
      form.set("altText", "A shield over a laptop");
      form.set("file", new File([new Uint8Array(png)], "modal.png", { type: "image/png" }));
      return assets.uploadAssetVersion(form);
    };
    await expect(upload(1200, 675)).rejects.toThrow(/takes 1200×900/);
    await upload(1200, 900);
    expect((await appSlots()).find((a) => a.kind === "modal_standard")!.version).toMatchObject({ source: "designer_upload", width: 1200, height: 900 });
  });

  it("puts the approved modal image in the export zip, its manifest and README", async () => {
    const modal = (await appSlots()).find((a) => a.kind === "modal_standard")!;
    await assets.approveAsset(modal.id);
    const res = await exportRoute.GET(new Request("http://localhost/export"), { params: Promise.resolve({ id }) });
    expect(res.status).toBe(200);
    const zip = await JSZip.loadAsync(await res.arrayBuffer());
    const filename = modal.version!.filename;
    expect(zip.file(`images/${filename}`)).not.toBeNull();
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"));
    expect(manifest.images).toContainEqual(expect.objectContaining({ filename, kind: "modal_standard", status: "approved", width: 1200, height: 900 }));
    expect(await zip.file("README.txt")!.async("string")).toMatch(/modal and content card images/);
  });
});
