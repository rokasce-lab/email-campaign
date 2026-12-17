import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * "Prepare visuals" and the description nobody has to write, on the demo
 * seed: the early-renewal campaign (standard image, hero approved) and the
 * upgrade on the Icons template (three bullets, three icons picked).
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-prepare-visuals-"));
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

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  auth: typeof import("@/server/auth");
  campaigns: typeof import("@/server/actions/campaigns");
  assets: typeof import("@/server/actions/assets");
  copy: typeof import("@/server/actions/copy");
  jobs: typeof import("@/server/jobs/visual-generation");
  textModel: typeof import("@/server/ai/visuals/text-model");
  draft: typeof import("@/server/ai/visuals/draft-description");
  suggest: typeof import("@/server/ai/visuals/suggest-icons");
  describer: typeof import("@/server/ai/visuals/describe-references");
  provider: typeof import("@/server/ai/visuals/provider");
};
let m: Mods;
let renewal: string;
let icons: string;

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
    copy: await import("@/server/actions/copy"),
    jobs: await import("@/server/jobs/visual-generation"),
    textModel: await import("@/server/ai/visuals/text-model"),
    draft: await import("@/server/ai/visuals/draft-description"),
    suggest: await import("@/server/ai/visuals/suggest-icons"),
    describer: await import("@/server/ai/visuals/describe-references"),
    provider: await import("@/server/ai/visuals/provider"),
  };
  expect(await m.auth.signIn("design@nordsec.com", "demo1234")).not.toBeNull();
  const list = await m.campaigns.listCampaigns();
  renewal = list.find((c) => c.name === "Renewal_EarlyRenewal-26Q4_LT")!.id;
  icons = list.find((c) => c.name === "V-Upgrade-Complete-26Q4-December-2y98.16")!.id;
}, 180_000);

afterEach(() => {
  m.textModel.__setTextModelForTests(undefined);
  m.describer.__setDescriberForTests(undefined);
  m.provider.__setImageProviderForTests(null);
});

/** Rewrites the current spec in place: the Step 1 template and the Step 2 email description. */
async function editSpec(campaignId: string, change: { emailTemplate?: Record<string, unknown>; description?: string }) {
  const brief = (await m.db.query.briefs.findFirst({ where: eq(m.schema.briefs.campaignId, campaignId) }))!;
  const version = (await m.db.query.briefVersions.findFirst({ where: eq(m.schema.briefVersions.id, brief.currentVersionId!) }))!;
  const spec = structuredClone(version.spec!) as unknown as {
    details: Record<string, unknown>;
    visuals: { email: Record<string, unknown> };
  };
  if (change.emailTemplate) spec.details.emailTemplate = { ...(spec.details.emailTemplate as object), ...change.emailTemplate };
  if (change.description !== undefined) spec.visuals.email = { ...spec.visuals.email, description: change.description };
  await m.db.update(m.schema.briefVersions).set({ spec: spec as never }).where(eq(m.schema.briefVersions.id, version.id));
}

const slotsOf = async (campaignId: string) =>
  (await m.assets.assetsForCampaign(campaignId)).filter((a) => a.kind !== "reference");

async function runQueuedImages(campaignId: string) {
  const queued = await m.db.query.jobs.findMany({
    where: and(eq(m.schema.jobs.type, "visual_generation"), eq(m.schema.jobs.status, "queued")),
  });
  for (const job of queued.filter((j) => (j.payload as { campaignId: string }).campaignId === campaignId)) {
    const outcome = await m.jobs.runVisualGeneration(job.payload);
    expect(outcome.ok, outcome.ok ? "" : outcome.error).toBe(true);
    await m.db.update(m.schema.jobs).set({ status: "done", idempotencyKey: `done#${job.id}` }).where(eq(m.schema.jobs.id, job.id));
  }
}

describe("prepareVisuals on an image template", () => {
  it("leaves an approved hero alone and says there is nothing to do", async () => {
    const before = await slotsOf(renewal);
    const out = await m.assets.prepareVisuals(renewal);
    expect(out).toMatchObject({ created: [], drafting: [], suggested: [], failed: [] });
    expect(out.summary).toBe("Nothing to prepare: every slot the template needs has an image.");
    const after = await slotsOf(renewal);
    expect(after.map((a) => [a.id, a.status, a.currentVersionId])).toEqual(before.map((a) => [a.id, a.status, a.currentVersionId]));
  });

  it("creates and drafts the spot a spot template needs, once, however often it is pressed", async () => {
    await editSpec(renewal, { emailTemplate: { image: "spot_left" } });
    const first = await m.assets.prepareVisuals(renewal);
    expect(first.created).toEqual(["Spot image"]);
    expect(first.drafting).toEqual(["Spot image"]);
    expect(first.summary).toBe("Created 1 slot, started drafting the spot with AI.");

    const second = await m.assets.prepareVisuals(renewal);
    expect(second).toMatchObject({ created: [], drafting: [], alreadyDrafting: ["Spot image"] });
    expect(second.summary).toBe("Spot image still drafting.");

    await runQueuedImages(renewal);
    const spot = (await slotsOf(renewal)).find((a) => a.kind === "spot")!;
    expect(spot).toMatchObject({ status: "in_review", version: { source: "ai", width: 340, height: 340 } });

    const third = await m.assets.prepareVisuals(renewal);
    expect(third).toMatchObject({ created: [], drafting: [], alreadyDrafting: [], suggested: [] });
    expect((await slotsOf(renewal)).find((a) => a.kind === "spot")!.versions).toHaveLength(1);
  });

  it("reports a slot it cannot draft without stopping the rest", async () => {
    await editSpec(renewal, { emailTemplate: { text: "icons", image: "standard" } });
    await m.db.delete(m.schema.assets).where(and(eq(m.schema.assets.campaignId, renewal), eq(m.schema.assets.kind, "hero")));
    const saved = process.env.AI_IMAGE_PROVIDER;
    process.env.AI_IMAGE_PROVIDER = "nexos";
    process.env.AI_ENABLED = "1";
    delete process.env.NEXOS_API_KEY;
    m.provider.__setImageProviderForTests(null);
    try {
      const out = await m.assets.prepareVisuals(renewal);
      expect(out.created).toEqual(["Hero image"]);
      expect(out.failed).toEqual([{ slot: "Hero image", error: expect.stringMatching(/Generate with AI is off: .*NEXOS_API_KEY/) }]);
      // The renewal copy has no bullets, so the icons wait for copy that has them.
      expect(out.waitingForCopy).toBe(true);
      expect(out.summary).toBe("Created 1 slot. Icons come once the copy has bullets.");
    } finally {
      process.env.AI_IMAGE_PROVIDER = saved;
      delete process.env.AI_ENABLED;
    }
  });
});

describe("prepareVisuals on the Icons template", () => {
  it("creates an icon slot per bullet and suggests a team icon for each, waiting for approval", async () => {
    await m.db.delete(m.schema.assets).where(and(eq(m.schema.assets.campaignId, icons), eq(m.schema.assets.kind, "icon")));
    m.textModel.__setTextModelForTests(null);
    const out = await m.assets.prepareVisuals(icons);
    expect(out.created).toEqual(["Bullet icon 1", "Bullet icon 2", "Bullet icon 3"]);
    expect(out.suggested).toEqual([
      { slot: "Bullet icon 1", icon: "Malware protection" },
      { slot: "Bullet icon 2", icon: "Scam checker" },
      { slot: "Bullet icon 3", icon: "Dark Web Monitor" },
    ]);
    expect(out.summary).toBe("Created 3 slots, suggested 3 icons to approve.");
    const slots = (await slotsOf(icons)).filter((a) => a.kind === "icon");
    expect(slots.map((a) => [a.status, a.version?.source])).toEqual(Array(3).fill(["in_review", "library_reuse"]));

    const again = await m.assets.prepareVisuals(icons);
    expect(again).toMatchObject({ created: [], suggested: [], failed: [] });
    expect((await slotsOf(icons)).filter((a) => a.kind === "icon").map((a) => a.versions.length)).toEqual([1, 1, 1]);

    expect(await m.assets.approveSuggestedIcons(icons)).toEqual({ approved: 3, heldByComments: 0 });
    expect((await slotsOf(icons)).filter((a) => a.kind === "icon").map((a) => a.status)).toEqual(Array(3).fill("approved"));
  });

  it("adds only the icon a bullet written after the approved ones lacks, at Output too", async () => {
    // As in the campaign that hit it: icons picked and approved, then the copy gained a bullet.
    const before = (await slotsOf(icons)).filter((a) => a.kind === "icon");
    expect(before.map((a) => a.status)).toEqual(Array(3).fill("approved"));
    await m.db.delete(m.schema.assets).where(eq(m.schema.assets.id, before[2].id));
    await m.db.update(m.schema.campaigns).set({ status: "OUTPUT" }).where(eq(m.schema.campaigns.id, icons));

    const out = await m.assets.prepareVisuals(icons);
    expect(out.created).toEqual(["Bullet icon 3"]);
    expect(out.suggested).toEqual([{ slot: "Bullet icon 3", icon: "Dark Web Monitor" }]);
    const after = (await slotsOf(icons)).filter((a) => a.kind === "icon");
    expect(after.map((a) => a.status)).toEqual(["approved", "approved", "in_review"]);
    expect(await m.assets.approveSuggestedIcons(icons)).toEqual({ approved: 1, heldByComments: 0 });
    await m.db.update(m.schema.campaigns).set({ status: "VISUALS" }).where(eq(m.schema.campaigns.id, icons));
  });

  it("takes the model's picks from the set and falls back to the words for one outside it", async () => {
    await m.db.delete(m.schema.assets).where(and(eq(m.schema.assets.campaignId, icons), eq(m.schema.assets.kind, "icon")));
    const asked: string[] = [];
    m.textModel.__setTextModelForTests(async ({ user }) => {
      asked.push(user);
      return 'Here: ["icon-threat-protection", "NordVPN-logo", "icon-dwm-phone-number"]';
    });
    const out = await m.assets.prepareVisuals(icons);
    expect(asked[0]).toContain("1. Next-gen antivirus. Blocks malware before it reaches your device.");
    expect(out.suggested.map((s) => s.icon)).toEqual(["Threat protection", "Scam checker", "Dark Web Monitor, phone number"]);
  });

  it("says the icons wait for copy when there is none yet", async () => {
    await m.db.delete(m.schema.assets).where(and(eq(m.schema.assets.campaignId, icons), eq(m.schema.assets.kind, "icon")));
    const items = await m.db.query.contentItems.findMany({ where: eq(m.schema.contentItems.campaignId, icons) });
    for (const item of items)
      await m.db.update(m.schema.contentItems).set({ currentVersionId: null }).where(eq(m.schema.contentItems.id, item.id));
    const out = await m.assets.prepareVisuals(icons);
    expect(out).toMatchObject({ created: [], suggested: [], waitingForCopy: true });
    expect(out.summary).toBe("Icons come once the copy has bullets.");
  });
});

describe("iconByKeywords", () => {
  it("prefers the rare word a bullet shares with a label, and falls back to a check mark", () => {
    expect(m.suggest.iconByKeywords({ lead: "Call and message protection.", text: "Warns you about scam calls." })).toBe("icon-scam-checker");
    expect(m.suggest.iconByKeywords({ lead: "Strong passwords", text: "Kept in one vault." })).toBe("icon-nordpass");
    expect(m.suggest.iconByKeywords({ lead: "A fresh look", text: "Cleaner and calmer." })).toBe("icon-check");
  });
});

describe("the visual description, drafted from the details", () => {
  it("asks the model with the template, the visual type, every detail and the team's rules", async () => {
    const calls: Array<{ system: string; user: string }> = [];
    m.textModel.__setTextModelForTests(async ({ system, user }) => {
      calls.push({ system, user });
      return "  A laptop on a sofa in calm evening light.  ";
    });
    const spec = (await m.copy.currentSpec(renewal))!;
    const out = await m.draft.draftDescription({ spec, requirement: "Spot illustration", visualRules: "Brand blues only." });
    expect(out).toEqual({ ok: true, text: "A laptop on a sofa in calm evening light." });
    expect(calls[0].system).toContain("Brand blues only.");
    expect(calls[0].user).toContain("Email template: Icons, standard image.");
    expect(calls[0].user).toContain("Visual type: Spot illustration.");
    expect(calls[0].user).toContain("- Promoted action: Renew early: get a 2-year plan at a special price");
  });

  it("says plainly when no text model is configured", async () => {
    m.textModel.__setTextModelForTests(null);
    const spec = (await m.copy.currentSpec(renewal))!;
    const out = await m.draft.draftDescription({ spec, requirement: "", visualRules: "x" });
    expect(out).toMatchObject({ ok: false, reason: expect.stringMatching(/^No text model is configured/) });
  });

  it("is refused outside the Visuals step, as the Step 2 answers are", async () => {
    await expect(m.campaigns.draftVisualDescription(renewal, { choice: "", other: "" })).rejects.toThrow(/Step 2 answers/);
  });
});

describe("generating with the description left empty", () => {
  async function emptySpot() {
    await editSpec(renewal, { emailTemplate: { text: "plain", image: "spot_right" }, description: "" });
    await m.db.delete(m.schema.assets).where(and(eq(m.schema.assets.campaignId, renewal), eq(m.schema.assets.kind, "spot")));
    const [spot] = await m.db.insert(m.schema.assets).values({ campaignId: renewal, kind: "spot", label: "Spot image", status: "pending" }).returning();
    const actor = (await m.db.query.users.findFirst())!.id;
    const prompts: string[] = [];
    m.provider.__setImageProviderForTests({
      name: "fake-image-model",
      placeholder: false,
      usesPrompt: true,
      async generate(req) {
        prompts.push(req.prompt);
        const frame = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: "#369" } }).png().toBuffer();
        return { ok: true, bytes: frame, mime: "image/png", meta: { model: "fake", size: "1024x1024", revisedPrompt: null, costUsdMicros: null, inputTokens: null, outputTokens: null, latencyMs: 1, raw: {} } };
      },
    });
    return { spot: spot.id, actor, prompts };
  }

  it("without any model, builds the direction from the details", async () => {
    const { spot, actor, prompts } = await emptySpot();
    m.textModel.__setTextModelForTests(null);
    m.describer.__setDescriberForTests(null);
    const out = await m.jobs.runVisualGeneration({ campaignId: renewal, assetId: spot, actorId: actor, direction: "", referenceAssetIds: [] });
    expect(out.ok).toBe(true);
    expect(prompts[0]).toContain("Spot illustration for an email about");
    expect(prompts[0]).toContain("inviting the reader to Renew early: get a 2-year plan at a special price");
  });

  it("with a text model, hands the describer the same draft Write it for me gives", async () => {
    const { spot, actor } = await emptySpot();
    m.textModel.__setTextModelForTests(async () => "A shield over a calendar, two years ahead.");
    const directions: string[] = [];
    m.describer.__setDescriberForTests(async (input) => {
      directions.push(input.direction);
      return { prompt: `PROMPT: ${input.direction}`, meta: { model: "fake", inputTokens: null, outputTokens: null, costUsdMicros: null, latencyMs: 1 } };
    });
    const out = await m.jobs.runVisualGeneration({ campaignId: renewal, assetId: spot, actorId: actor, direction: "", referenceAssetIds: [] });
    expect(out.ok && out.prompt).toBe("PROMPT: A shield over a calendar, two years ahead.");
    expect(directions).toEqual(["A shield over a calendar, two years ahead."]);
  });
});

describe("removing an approved image", () => {
  it("is allowed, and marks the emails assembled with it as changed", async () => {
    const render = await import("@/server/actions/render");
    const id = (await m.campaigns.listCampaigns()).find((c) => c.name === "V-Renewal-AllChannels-26Q4-December-2y81.36")!.id;
    const current = async () =>
      (await render.rendersForCampaign(id)).filter((r) => r.channel === "email" && r.current).length;
    expect(await current()).toBe(3);
    const hero = (await m.assets.assetsForCampaign(id)).find((a) => a.kind === "hero")!;
    expect(hero.status).toBe("approved");
    await m.assets.removeAsset(hero.id);
    expect((await m.assets.assetsForCampaign(id)).some((a) => a.kind === "hero")).toBe(false);
    expect(await current()).toBe(0);
  });
});
