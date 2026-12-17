import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { previewHtml } from "@/lib/preview-html";

/**
 * The copy pages preview a send before anything is assembled. Runs on the demo
 * seed through the app's own actions and the preview route.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-send-preview-"));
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
  copy: typeof import("@/server/actions/copy");
  render: typeof import("@/server/actions/render");
  route: typeof import("@/app/campaigns/[id]/preview/[itemId]/route");
};
let m: Mods;
let output: { id: string };

const previewOf = (campaignId: string, itemId: string) =>
  m.route.GET(new Request("http://localhost/preview"), { params: Promise.resolve({ id: campaignId, itemId }) });

/** The preview of a send its product's email template can build. */
async function builtPreview(campaignId: string, itemId: string) {
  const preview = await m.render.previewSend(campaignId, itemId);
  if (preview && "refused" in preview) throw new Error(preview.refused);
  return preview;
}

beforeAll(async () => {
  run("migrate.ts");
  run("seed.ts");
  run("seed-demo.ts");
  m = {
    auth: await import("@/server/auth"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
    render: await import("@/server/actions/render"),
    route: await import("@/app/campaigns/[id]/preview/[itemId]/route"),
  };
  expect(await m.auth.signIn("retention@nordsec.com", "demo1234")).not.toBeNull();
  output = (await m.campaigns.listCampaigns()).find((c) => c.name === "Renewal_EarlyRenewal-26Q4_LT")!;
}, 180_000);

describe("previewSend", () => {
  it("returns the bytes Assemble stored, for a main cell and for the DP cell branched into it", async () => {
    const items = await m.copy.itemsForCampaign(output.id);
    const renders = await m.render.rendersForCampaign(output.id);
    for (const item of items.filter((i) => i.touchpointKey === "main")) {
      const stored = renders.find((r) => r.touchpointKey === "main")!;
      expect((await builtPreview(output.id, item.id))?.html).toBe(stored.html);
    }
  });

  it("is refused to someone who is not signed in", async () => {
    const [item] = await m.copy.itemsForCampaign(output.id);
    cookieJar = new Map();
    expect((await previewOf(output.id, item.id)).status).toBe(401);
    expect(await m.auth.signIn("copy@nordsec.com", "demo1234")).not.toBeNull();
    const res = await previewOf(output.id, item.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
  });
});

describe("the Main and DP versions of one send", () => {
  it("each preview only their own branch, with no branch labels", async () => {
    const emails = (await m.copy.itemsForCampaign(output.id)).filter((i) => i.touchpointKey === "main" && i.channel === "email");
    const main = emails.find((i) => i.variantKey.includes("main"))!;
    const dp = emails.find((i) => i.variantKey.includes("dp"))!;
    const textOf = async (itemId: string) => {
      const res = await previewOf(output.id, itemId);
      expect(res.status).toBe(200);
      return (await res.text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    };
    const dpOnly = "reserved for loyal users like you";
    const mainOnly = "Get the 2-year Basic plan at a special price";

    const mainText = await textOf(main.id);
    expect(mainText).toContain(mainOnly);
    expect(mainText).not.toContain(dpOnly);

    const dpText = await textOf(dp.id);
    expect(dpText).toContain(dpOnly);
    expect(dpText).not.toContain(mainOnly);

    for (const text of [mainText, dpText]) {
      expect(text).not.toContain("DP users");
      expect(text).not.toContain("Everyone else");
    }
  });
});

describe("a send that is not ready", () => {
  it("renders bracketed slot names for a send with no copy, for the DP cell too, and says so", async () => {
    const { eq } = await import("drizzle-orm");
    const { db } = await import("@/server/db");
    const { contentItems } = await import("@/server/db/schema");
    const items = await m.copy.itemsForCampaign(output.id);
    const main = items.find((i) => i.touchpointKey === "reminder_1" && i.variantKey.includes("main"))!;
    const dp = items.find((i) => i.touchpointKey === "reminder_1" && i.variantKey.includes("dp"))!;
    await db.update(contentItems).set({ currentVersionId: null }).where(eq(contentItems.id, dp.id));

    expect((await builtPreview(output.id, main.id))?.placeholders).toEqual([]);
    const partial = await builtPreview(output.id, dp.id);
    expect(partial?.placeholders).toEqual(["dp copy"]);
    expect(previewHtml(partial!.html, {}, partial!.branch)).toContain("[Header]");

    await db.update(contentItems).set({ currentVersionId: null }).where(eq(contentItems.id, main.id));
    const res = await previewOf(output.id, dp.id);
    expect(res.status).toBe(200);
    const html = await res.text();
    for (const slot of ["[Subject]", "[Preheader]", "[Header]", "[Opening paragraph]", "[Button label]"])
      expect(html, slot).toContain(slot);
    expect(res.headers.get("x-preview-placeholders")).toContain("copy");
    expect(html).toContain("Placeholder shown for");
  });

  it("draws a labelled grey box where an unapproved hero goes", async () => {
    const { eq } = await import("drizzle-orm");
    const { db } = await import("@/server/db");
    const { assets, contentItems } = await import("@/server/db/schema");
    const hero = (await db.query.assets.findMany({ where: eq(assets.campaignId, output.id) })).find(
      (a) => a.kind === "hero",
    )!;
    await db.update(assets).set({ status: "pending" }).where(eq(assets.id, hero.id));
    const [item] = await db.query.contentItems.findMany({ where: eq(contentItems.campaignId, output.id) });
    await db.update(contentItems).set({ templateKey: "standard-with-image" }).where(eq(contentItems.id, item.id));

    const preview = await builtPreview(output.id, item.id);
    expect(preview?.placeholders).toContain("hero image");
    const src = /src="(data:image\/svg\+xml,[^"]+)"/.exec(preview!.html)?.[1];
    const svg = decodeURIComponent(src!.replace("data:image/svg+xml,", ""));
    expect(svg).toContain("Hero image (step 2 Visuals)");
    expect(svg).toContain('width="1200" height="675"');
  });
});

describe("a campaign whose template is Other", () => {
  it("previews with the requester's description on top and the plain, no-image layout underneath", async () => {
    const { eq } = await import("drizzle-orm");
    const { db } = await import("@/server/db");
    const { briefs, briefVersions } = await import("@/server/db/schema");
    const brief = (await db.query.briefs.findFirst({ where: eq(briefs.campaignId, output.id) }))!;
    const version = (await db.query.briefVersions.findFirst({ where: eq(briefVersions.id, brief.currentVersionId!) }))!;
    const spec = version.spec as NonNullable<typeof version.spec>;
    spec.details.emailTemplate = { ...spec.details.emailTemplate, text: "", image: "", otherTemplate: "Two columns with a product shot" };
    await db.update(briefVersions).set({ spec }).where(eq(briefVersions.id, version.id));
    const item = (await m.copy.itemsForCampaign(output.id)).find((i) => i.channel === "email")!;

    const preview = await builtPreview(output.id, item.id);
    expect(preview?.templateNote).toBe("Two columns with a product shot");
    expect(preview?.placeholders).not.toContain("hero image");

    const html = await (await previewOf(output.id, item.id)).text();
    expect(html).toContain("Requested: Two columns with a product shot");
  });
});
