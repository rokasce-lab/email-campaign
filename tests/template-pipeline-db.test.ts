import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The template a campaign's details name reaches every reader of the brief:
 * the preview, assembly's inputs and the icon pairing. Runs on the demo seed's
 * Output campaign, whose brief is rewritten under each test.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-template-pipeline-"));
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
  render: typeof import("@/server/actions/render");
  inputs: typeof import("@/server/render/send-inputs");
};
let m: Mods;
let id: string;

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
    render: await import("@/server/actions/render"),
    inputs: await import("@/server/render/send-inputs"),
  };
  expect(await m.auth.signIn("retention@nordsec.com", "demo1234")).not.toBeNull();
  id = (await m.campaigns.listCampaigns()).find((c) => c.name === "Renewal_EarlyRenewal-26Q4_LT")!.id;
}, 180_000);

/** Rewrites the current brief version's Step 1 template, leaving the stored brief key and the items' keys as they were. */
async function setSpecTemplate(emailTemplate: Record<string, unknown>) {
  const brief = (await m.db.query.briefs.findFirst({ where: eq(m.schema.briefs.campaignId, id) }))!;
  const version = (await m.db.query.briefVersions.findFirst({ where: eq(m.schema.briefVersions.id, brief.currentVersionId!) }))!;
  const spec = structuredClone(version.spec!) as unknown as { details: Record<string, unknown> };
  spec.details.emailTemplate = emailTemplate;
  await m.db.update(m.schema.briefVersions).set({ spec: spec as never }).where(eq(m.schema.briefVersions.id, version.id));
  return version.payload.templateKey;
}

const firstSend = async () => {
  const ctx = (await m.inputs.assemblyContext(id))!;
  const send = m.inputs.sendsOf(ctx.spec, await m.inputs.emailItemsOf(id))[0];
  return { ctx, send };
};

describe("a spec saved with the old Spot image pick", () => {
  it("renders as spot right everywhere, though the stored brief key still names the standard layout", async () => {
    const stored = await setSpecTemplate({ template: { choice: "spot_image", other: "" } });
    expect(stored).toBe("plain+standard");
    const { ctx, send } = await firstSend();
    expect(send.main.templateKey).toBe("plain+standard");

    expect(ctx.brief.templateKey).toBe("plain+spot_right");
    expect((await m.copy.currentBriefVersion(id))?.payload.templateKey).toBe("plain+spot_right");
    expect((await m.inputs.resolveSend(ctx, send)).templateKey).toBe("plain+spot_right");

    const preview = await m.render.previewSend(id, send.main.id);
    if (!preview || "refused" in preview) throw new Error("no preview");
    expect(preview?.placeholders).toContain("spot image");
    expect(preview?.placeholders).not.toContain("hero image");
  });
});

describe("an icons template with an icon still waiting for approval", () => {
  it("keeps each approved icon beside its own bullet and stands in for the missing one", async () => {
    await setSpecTemplate({ text: "icons", image: "none" });
    const creator = (await m.db.query.users.findFirst())!.id;
    const start = Date.now();
    for (const n of [1, 2, 3]) {
      const [asset] = await m.db
        .insert(m.schema.assets)
        .values({ campaignId: id, kind: "icon", label: `Bullet icon ${n}`, status: n === 2 ? "in_review" : "approved", createdAt: new Date(start + n * 1000) })
        .returning();
      const [version] = await m.db
        .insert(m.schema.assetVersions)
        .values({ assetId: asset.id, versionNo: 1, storageKey: `icons/icon-${n}.png`, altText: `Icon ${n}`, width: 64, height: 64, bytes: 100, mime: "image/png", filename: `icon-${n}.png`, publicUrl: `https://cdn.example.com/icon-${n}.png`, source: "designer_upload", createdBy: creator })
        .returning();
      await m.db.update(m.schema.assets).set({ currentVersionId: version.id }).where(eq(m.schema.assets.id, asset.id));
    }

    const { ctx, send } = await firstSend();
    expect(ctx.icons.map((i) => i?.slot.src ?? null)).toEqual([
      "https://cdn.example.com/icon-1.png",
      null,
      "https://cdn.example.com/icon-3.png",
    ]);

    // With no copy the preview's stand-in has three bullets: one row per icon.
    await m.db.update(m.schema.contentItems).set({ currentVersionId: null }).where(eq(m.schema.contentItems.id, send.main.id));
    const preview = await m.render.previewSend(id, send.main.id);
    if (!preview || "refused" in preview) throw new Error("no preview");
    expect(preview.placeholders).toContain("bullet icon");
    const html = preview.html;
    const first = html.indexOf("icon-1.png");
    const third = html.indexOf("icon-3.png");
    const standIn = html.indexOf("data:image/svg+xml", first);
    expect(first).toBeGreaterThan(-1);
    expect(standIn).toBeGreaterThan(first);
    expect(third).toBeGreaterThan(standIn);
    expect(html.indexOf("[Bullet 2 text]")).toBeGreaterThan(standIn);
    expect(html.indexOf("[Bullet 2 text]")).toBeLessThan(third);
  });
});

describe("the product's template settings in a render's fingerprint", () => {
  it("count only when they differ from the defaults", async () => {
    const withCopy = async () => {
      for (const c of await m.campaigns.listCampaigns()) {
        const ctx = await m.inputs.assemblyContext(c.id);
        if (!ctx) continue;
        for (const send of m.inputs.sendsOf(ctx.spec, await m.inputs.emailItemsOf(c.id))) {
          const { fingerprint } = await m.inputs.resolveSend(ctx, send);
          if (fingerprint) return { campaignId: c.id, fingerprint };
        }
      }
      throw new Error("no demo send has copy");
    };
    const { campaignId, fingerprint: before } = await withCopy();
    const campaign = (await m.db.query.campaigns.findFirst({ where: eq(m.schema.campaigns.id, campaignId) }))!;
    const product = eq(m.schema.workstreams.id, campaign.workstreamId);
    const now = async () => (await withCopy()).fingerprint;

    await m.db.update(m.schema.workstreams).set({ dpAttribute: "pass_user" }).where(product);
    expect(await now()).not.toBe(before);
    await m.db.update(m.schema.workstreams).set({ dpAttribute: "vpn_user" }).where(product);
    expect(await now()).toBe(before);
  });
});

describe("a campaign whose product's email template lacks its layout", () => {
  it("is refused by assembly and the preview with what to change, and Step 1 flags the image", async () => {
    const campaign = (await m.db.query.campaigns.findFirst({ where: eq(m.schema.campaigns.id, id) }))!;
    const product = eq(m.schema.workstreams.id, campaign.workstreamId);
    const brief = (await m.db.query.briefs.findFirst({ where: eq(m.schema.briefs.campaignId, id) }))!;
    const version = (await m.db.query.briefVersions.findFirst({ where: eq(m.schema.briefVersions.id, brief.currentVersionId!) }))!;
    const template = (version.spec as unknown as { details: { emailTemplate: Record<string, unknown> } }).details.emailTemplate;
    await setSpecTemplate({ ...template, text: "plain", image: "spot_left", otherTemplate: null });
    await m.db.update(m.schema.workstreams).set({ templateKit: "nordpass" }).where(product);
    try {
      const refusal = "The NordPass email template has no Spot image, left layout yet. Pick another image in Campaign details.";
      const before = (await m.db.select().from(m.schema.renders)).length;
      await expect(m.render.assembleCampaign(id)).rejects.toThrow(refusal);
      expect((await m.db.select().from(m.schema.renders)).length, "nothing was assembled").toBe(before);

      const item = (await m.inputs.emailItemsOf(id))[0];
      expect(await m.render.previewSend(id, item.id)).toEqual({ refused: refusal });

      const { buildSnapshot } = await import("@/server/workflow/engine");
      expect(m.db.transaction((tx) => buildSnapshot(tx, id)).missing.details).toContain(
        "Spot image, left is not available for NordPass yet: no NordPass example has it. Pick another image",
      );
    } finally {
      await m.db.update(m.schema.workstreams).set({ templateKit: "nordvpn" }).where(product);
      await setSpecTemplate(template);
    }
  });
});
