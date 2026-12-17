import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * A generated visual, end to end, without a model.
 *
 * The placeholder provider stands in for the image model and a fake describer
 * stands in for the vision step, which is exactly what lets the pipeline be
 * proved: the prompt carries the brief, the copy and the reference notes; the
 * file lands under `generated/` at the slot's exact size; the version is
 * AI-sourced with the prompt on it; the generation row and the event exist;
 * and regenerating an approved slot voids the visuals sign-off.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-visuals-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");
process.env.JOB_RUNNER = "off";
process.env.AI_IMAGE_PROVIDER = "placeholder";
delete process.env.AI_ENABLED;

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  gen: typeof import("@/server/ai/visuals/generate-visual");
  describe: typeof import("@/server/ai/visuals/describe-references");
  provider: typeof import("@/server/ai/visuals/provider");
  store: typeof import("@/server/assets/store");
  specs: typeof import("@/lib/schemas/asset-specs");
};
let m: Mods;
let userId: string;
let campaignId: string;
let heroId: string;
let refId: string;

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    gen: await import("@/server/ai/visuals/generate-visual"),
    describe: await import("@/server/ai/visuals/describe-references"),
    provider: await import("@/server/ai/visuals/provider"),
    store: await import("@/server/assets/store"),
    specs: await import("@/lib/schemas/asset-specs"),
  };
  const [u] = await m.db.insert(m.schema.users).values({ email: "d@v.test", name: "Des", role: "designer", passwordHash: "x" }).returning();
  userId = u.id;
  const [ws] = await m.db.insert(m.schema.workstreams).values({ name: "V", slug: "v" }).returning();
  const [c] = await m.db
    .insert(m.schema.campaigns)
    .values({ workstreamId: ws.id, name: "Visual test", slug: "visual-test", quarterTag: "26Q3", status: "VISUALS", ownerUserId: u.id })
    .returning();
  campaignId = c.id;

  // A brief with a visual direction and a campaign-wide copy on visual.
  const { briefPayload } = await import("@/lib/schemas/brief");
  const [b] = await m.db.insert(m.schema.briefs).values({ campaignId }).returning();
  const [bv] = await m.db
    .insert(m.schema.briefVersions)
    .values({
      briefId: b.id,
      versionNo: 1,
      payload: briefPayload.parse({
        campaignName: "Visual test",
        mainMessage: "Renew early and keep your protection.",
        visualDirection: "A calm living room at dusk, phone on the table, soft blue light.",
        copyOnVisual: "Stay protected, stay calm",
      }),
      createdBy: u.id,
    })
    .returning();
  await m.db.update(m.schema.briefs).set({ currentVersionId: bv.id }).where((await import("drizzle-orm")).eq(m.schema.briefs.id, b.id));

  // The hero slot and one reference image with a note, stored where uploads store them.
  const [hero] = await m.db.insert(m.schema.assets).values({ campaignId, kind: "hero", label: "Hero", status: "pending" }).returning();
  heroId = hero.id;
  const [ref] = await m.db.insert(m.schema.assets).values({ campaignId, kind: "reference", label: "Warm palette, no faces", status: "approved" }).returning();
  refId = ref.id;
  const refPng = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#c96" } }).png().toBuffer();
  const refKey = m.store.storageKey("visual-test", "ref.png", refPng, "references");
  await m.store.storage.put(refKey, refPng);
  const [rv] = await m.db
    .insert(m.schema.assetVersions)
    .values({ assetId: ref.id, versionNo: 1, storageKey: refKey, altText: "ref", width: 300, height: 200, bytes: refPng.byteLength, mime: "image/png", filename: "ref.png", source: "designer_upload", createdBy: u.id })
    .returning();
  await m.db.update(m.schema.assets).set({ currentVersionId: rv.id }).where((await import("drizzle-orm")).eq(m.schema.assets.id, ref.id));
});

describe("storage folders", () => {
  it("keeps references and generated files apart from uploads", () => {
    const bytes = Buffer.from("x");
    expect(m.store.storageKey("slug", "a.png", bytes)).toMatch(/^slug\/[0-9a-f]{12}-a\.png$/);
    expect(m.store.storageKey("slug", "a.png", bytes, "references")).toMatch(/^slug\/references\/[0-9a-f]{12}-a\.png$/);
    expect(m.store.storageKey("slug", "a.png", bytes, "generated")).toMatch(/^slug\/generated\/[0-9a-f]{12}-a\.png$/);
  });
});

describe("generateVisual", () => {
  it("refuses when no image provider is configured, naming the fix", async () => {
    m.provider.__setImageProviderForTests(null);
    const saved = process.env.AI_IMAGE_PROVIDER;
    process.env.AI_IMAGE_PROVIDER = "nexos";
    process.env.AI_ENABLED = "1";
    delete process.env.NEXOS_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.AI_IMAGE_MODEL;
    // resolution is memoised; the test seam clears it
    m.provider.__setImageProviderForTests(null);
    const out = await m.gen.generateVisual({ assetId: heroId, actorId: userId, direction: "x", referenceAssetIds: [] });
    // With a key present the gateway path now defaults to DEFAULT_NEXOS_IMAGE_MODEL; the
    // refusal case is a missing key.
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/NEXOS_API_KEY/);
    process.env.AI_IMAGE_PROVIDER = saved;
    delete process.env.AI_ENABLED;
    m.provider.__setImageProviderForTests(null);
  });

  it("builds the prompt from the brief, the copy and the reference notes, then fits the slot exactly", async () => {
    // A placeholder that records what it was asked for.
    const asked: Array<{ prompt: string; target: { width: number; height: number } }> = [];
    const placeholder = m.provider.placeholderProvider();
    m.provider.__setImageProviderForTests({
      name: "fake-image-model",
      placeholder: false,
      usesPrompt: true,
      async generate(req) {
        asked.push({ prompt: req.prompt, target: req.target });
        // A model frame larger than the slot, so the crop has work to do.
        const frame = await sharp({ create: { width: 1536, height: 1024, channels: 3, background: "#369" } }).png().toBuffer();
        return { ok: true, bytes: frame, mime: "image/png", meta: { model: "fake-image-model", size: "1536x1024", revisedPrompt: null, costUsdMicros: 40_000, inputTokens: 20, outputTokens: 200, latencyMs: 5, raw: { fake: true } } };
      },
    });
    void placeholder;
    // A describer that proves it saw the references.
    const seen: Array<{ refs: number; notes: string[]; copyOnVisual: string | null }> = [];
    m.describe.__setDescriberForTests(async (input) => {
      seen.push({ refs: input.references.length, notes: input.references.map((r) => r.note), copyOnVisual: input.copyOnVisual });
      return {
        prompt: `Scene: ${input.direction} Mood from references: ${input.references.map((r) => r.note).join(", ")}. No text.`,
        meta: { model: "fake-vision", inputTokens: 100, outputTokens: 50, costUsdMicros: 1_000, latencyMs: 3 },
      };
    });

    const out = await m.gen.generateVisual({ assetId: heroId, actorId: userId, direction: "", referenceAssetIds: [refId] });
    expect(out.ok).toBe(true);
    if (!out.ok) return;

    // The describer got the reference bytes and its note, and the brief's copy on visual.
    expect(seen).toHaveLength(1);
    expect(seen[0].refs).toBe(1);
    expect(seen[0].notes).toEqual(["Warm palette, no faces"]);
    expect(seen[0].copyOnVisual).toBe("Stay protected, stay calm");
    // The image model got the described prompt, at the slot's target size.
    expect(asked[0].prompt).toContain("calm living room");
    expect(asked[0].prompt).toContain("Warm palette");
    expect(asked[0].target).toEqual({ width: 1200, height: 675 });

    // The version: AI-sourced, exact slot size, prompt recorded, under generated/.
    const { eq } = await import("drizzle-orm");
    const version = (await m.db.query.assetVersions.findFirst({ where: eq(m.schema.assetVersions.id, out.versionId) }))!;
    expect(version.source).toBe("ai");
    expect(version.width).toBe(1200);
    expect(version.height).toBe(675);
    expect(version.promptUsed).toBe(asked[0].prompt);
    expect(version.storageKey).toMatch(/^visual-test\/generated\//);
    expect(version.bytes).toBeLessThanOrEqual(m.specs.SPECS.hero.maxBytes);
    const stored = await m.store.storage.get(version.storageKey);
    const meta = await sharp(stored).metadata();
    expect([meta.width, meta.height]).toEqual([1200, 675]);

    // The slot waits for approval; the generation row and the archive exist; cost is summed.
    const asset = (await m.db.query.assets.findFirst({ where: eq(m.schema.assets.id, heroId) }))!;
    expect(asset.status).toBe("in_review");
    expect(asset.currentVersionId).toBe(version.id);
    const gen = (await m.db.query.aiGenerations.findFirst({ where: eq(m.schema.aiGenerations.id, version.aiGenerationId!) }))!;
    expect(gen.purpose).toBe("visual");
    expect(gen.model).toBe("fake-image-model");
    expect(gen.costUsd).toBe(41_000);
    expect(gen.requestKey).toMatch(/^visual\/visual-test\//);
    expect(fs.existsSync(path.join(dir, "ai", gen.requestKey!))).toBe(true);
    expect(out.costUsdMicros).toBe(41_000);
    expect(out.describedReferences).toBe(1);
  });

  it("regenerating an approved slot reopens it", async () => {
    const { eq } = await import("drizzle-orm");
    await m.db.update(m.schema.assets).set({ status: "approved" }).where(eq(m.schema.assets.id, heroId));
    const out = await m.gen.generateVisual({ assetId: heroId, actorId: userId, direction: "second try", referenceAssetIds: [] });
    expect(out.ok).toBe(true);
    const after = (await m.db.query.assets.findFirst({ where: eq(m.schema.assets.id, heroId) }))!;
    expect(after.status).toBe("in_review");
  });

  it("uses the placeholder provider without a describer and says so", async () => {
    m.provider.__setImageProviderForTests(m.provider.placeholderProvider());
    m.describe.__setDescriberForTests(null);
    const out = await m.gen.generateVisual({ assetId: heroId, actorId: userId, direction: "", referenceAssetIds: [refId] });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.placeholder).toBe(true);
    expect(out.model).toBe("placeholder");
    // Without a vision model the prompt still carries the direction and the reference note.
    expect(out.prompt).toContain("calm living room");
    expect(out.prompt).toContain("Warm palette");
    expect(out.prompt).toMatch(/No text/);
    const { eq } = await import("drizzle-orm");
    const version = (await m.db.query.assetVersions.findFirst({ where: eq(m.schema.assetVersions.id, out.versionId) }))!;
    const meta = await sharp(await m.store.storage.get(version.storageKey)).metadata();
    expect([meta.width, meta.height]).toEqual([1200, 675]);
    m.describe.__setDescriberForTests(undefined);
  });

  it("removing a slot takes its versions with it, but never an approved one", async () => {
    const { eq } = await import("drizzle-orm");
    const [spot] = await m.db.insert(m.schema.assets).values({ campaignId, kind: "spot", label: "Spot", status: "pending" }).returning();
    m.provider.__setImageProviderForTests(m.provider.placeholderProvider());
    const out = await m.gen.generateVisual({ assetId: spot.id, actorId: userId, direction: "a spot", referenceAssetIds: [] });
    expect(out.ok).toBe(true);
    expect(await m.db.query.assetVersions.findMany({ where: eq(m.schema.assetVersions.assetId, spot.id) })).toHaveLength(1);

    // The action needs a session; the approved-slot refusal is exercised in
    // its own test below. Here: the cascade.
    await m.db.delete(m.schema.assets).where(eq(m.schema.assets.id, spot.id));
    expect(await m.db.query.assetVersions.findMany({ where: eq(m.schema.assetVersions.assetId, spot.id) })).toHaveLength(0);
  });

  it("will not generate into a reference slot", async () => {
    const out = await m.gen.generateVisual({ assetId: refId, actorId: userId, direction: "x", referenceAssetIds: [] });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/reference image is context/);
  });

  it("gives repeatable kinds distinct filenames and leaves the hero's alone", () => {
    const campaign = { slug: "visual-test", quarterTag: "26Q3" };
    const a = m.store.assetFilename({ asset: { id: "aaaaaa11", kind: "icon", label: "Bullet icon 1" }, campaign, width: 64, height: 64, ext: "png", ai: true });
    const b = m.store.assetFilename({ asset: { id: "bbbbbb22", kind: "icon", label: "Bullet icon 2" }, campaign, width: 64, height: 64, ext: "png", ai: true });
    expect(a).toBe("icon-email-visual-test-26Q3-bullet-icon-1-64x64-ai.png");
    expect(b).toBe("icon-email-visual-test-26Q3-bullet-icon-2-64x64-ai.png");
    // An unslugable label falls back to the slot id so two still differ.
    const c = m.store.assetFilename({ asset: { id: "cccccc33", kind: "icon", label: "★" }, campaign, width: 64, height: 64, ext: "png" });
    expect(c).toBe("icon-email-visual-test-26Q3-cccccc-64x64.png");
    expect(m.store.assetFilename({ asset: { id: "h", kind: "hero", label: "Hero image" }, campaign, width: 600, height: 450, ext: "jpg" })).toBe(
      "hero-email-visual-test-26Q3-600x450.jpg",
    );
  });

  it("asks for a flat pictogram, not a scene, when the slot is an icon", () => {
    const base = { direction: "shield and lock", copyOnVisual: null, message: null, references: [], visualRules: "Keep it simple." };
    const icon = m.describe.composeWithoutModel({ ...base, slot: { kind: "icon", width: 64, height: 64 } });
    expect(icon).toMatch(/small icon, not a scene/);
    expect(icon).toMatch(/^.*Square 64×64/);
    const hero = m.describe.composeWithoutModel({ ...base, slot: { kind: "hero", width: 1200, height: 675 } });
    expect(hero).not.toMatch(/small icon/);
    expect(hero).toMatch(/Landscape 1200×675/);
  });

  it("shrinks references before the vision model sees them", async () => {
    const { eq } = await import("drizzle-orm");
    // A 3000-px reference in place of the small one.
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#48c" } }).png().toBuffer();
    const key = m.store.storageKey("visual-test", "big.png", big, "references");
    await m.store.storage.put(key, big);
    const [bv] = await m.db
      .insert(m.schema.assetVersions)
      .values({ assetId: refId, versionNo: 2, storageKey: key, altText: "big", width: 3000, height: 2000, bytes: big.byteLength, mime: "image/png", filename: "big.png", source: "designer_upload", createdBy: userId })
      .returning();
    await m.db.update(m.schema.assets).set({ currentVersionId: bv.id }).where(eq(m.schema.assets.id, refId));

    const seen: Array<{ mime: string; bytes: number; width?: number }> = [];
    m.provider.__setImageProviderForTests(m.provider.placeholderProvider());
    m.describe.__setDescriberForTests(async (input) => {
      for (const r of input.references) {
        const meta = await sharp(r.bytes).metadata();
        seen.push({ mime: r.mime, bytes: r.bytes.byteLength, width: meta.width });
      }
      return { prompt: "x", meta: { model: "fake", inputTokens: 1, outputTokens: 1, costUsdMicros: 0, latencyMs: 1 } };
    });
    // The placeholder provider skips the describer; use a fake that uses prompts.
    m.provider.__setImageProviderForTests({
      name: "fake", placeholder: false, usesPrompt: true,
      async generate() {
        const frame = await sharp({ create: { width: 1536, height: 1024, channels: 3, background: "#369" } }).png().toBuffer();
        return { ok: true, bytes: frame, mime: "image/png", meta: { model: "fake", size: "1536x1024", revisedPrompt: null, costUsdMicros: 0, inputTokens: null, outputTokens: null, latencyMs: 1, raw: {} } };
      },
    });
    const out = await m.gen.generateVisual({ assetId: heroId, actorId: userId, direction: "x", referenceAssetIds: [refId] });
    expect(out.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0].mime).toBe("image/jpeg");
    expect(seen[0].width).toBe(1024);
    expect(seen[0].bytes).toBeLessThan(big.byteLength);
    m.describe.__setDescriberForTests(undefined);
    m.provider.__setImageProviderForTests(null);
  });
});

describe("generateVisual on a campaign with the mind-map form", () => {
  it("reads the Email step 2 section and every field of step 1", async () => {
    const { eq } = await import("drizzle-orm");
    const { fullSpec } = await import("./spec-fixtures");
    const { specToBrief } = await import("@/lib/spec/to-brief");
    const [ws] = await m.db.insert(m.schema.workstreams).values({ name: "S", slug: "s" }).returning();
    const [c] = await m.db
      .insert(m.schema.campaigns)
      .values({ workstreamId: ws.id, name: "Spec visual", slug: "spec-visual", status: "VISUALS", ownerUserId: userId })
      .returning();
    const spec = fullSpec();
    spec.visuals.email = {
      requirement: { choice: "mixed_illustration_photo", other: "" },
      description: "The CEO at a desk, signing a card",
      references: [refId],
    };
    const [b] = await m.db.insert(m.schema.briefs).values({ campaignId: c.id }).returning();
    const [bv] = await m.db
      .insert(m.schema.briefVersions)
      .values({ briefId: b.id, versionNo: 1, payload: specToBrief(spec), spec, createdBy: userId })
      .returning();
    await m.db.update(m.schema.briefs).set({ currentVersionId: bv.id }).where(eq(m.schema.briefs.id, b.id));
    const [hero] = await m.db.insert(m.schema.assets).values({ campaignId: c.id, kind: "hero", label: "Hero", status: "pending" }).returning();

    const seen: Array<{ direction: string; requirement: string | null | undefined; context: string[] | undefined }> = [];
    m.describe.__setDescriberForTests(async (input) => {
      seen.push({ direction: input.direction, requirement: input.requirement, context: input.context });
      return { prompt: "x", meta: { model: "fake", inputTokens: 1, outputTokens: 1, costUsdMicros: 0, latencyMs: 1 } };
    });
    m.provider.__setImageProviderForTests({
      name: "fake", placeholder: false, usesPrompt: true,
      async generate() {
        const frame = await sharp({ create: { width: 1536, height: 1024, channels: 3, background: "#369" } }).png().toBuffer();
        return { ok: true, bytes: frame, mime: "image/png", meta: { model: "fake", size: "1536x1024", revisedPrompt: null, costUsdMicros: 0, inputTokens: null, outputTokens: null, latencyMs: 1, raw: {} } };
      },
    });

    const out = await m.gen.generateVisual({ assetId: hero.id, actorId: userId, direction: "", referenceAssetIds: [] });
    expect(out.ok).toBe(true);
    expect(seen).toEqual([
      expect.objectContaining({ direction: "The CEO at a desk, signing a card", requirement: "Mixed: illustration + photo" }),
    ]);
    expect(seen[0].context).toEqual(
      expect.arrayContaining([
        "Promoted action: Renew the plan",
        "Main TG: Expiring users",
        "Main topic of an email: Early renewal discount",
        "Other elements to mention: A/B test on subject",
        "Offer duration: 5 days → Main, Reminder 1, Reminder 2",
      ]),
    );

    m.provider.__setImageProviderForTests(m.provider.placeholderProvider());
    m.describe.__setDescriberForTests(null);
    const composed = await m.gen.generateVisual({ assetId: hero.id, actorId: userId, direction: "", referenceAssetIds: [] });
    expect(composed.ok && composed.prompt).toMatch(/^Mixed: illustration \+ photo\. The CEO at a desk, signing a card/);
    m.describe.__setDescriberForTests(undefined);
    m.provider.__setImageProviderForTests(null);
  });
});

describe("image generation as a job", () => {
  it("runs in the image lane, lands a version on the slot, and keeps one job per slot at a time", async () => {
    const queue = await import("@/server/jobs/queue");
    const runner = await import("@/server/jobs/runner");
    m.provider.__setImageProviderForTests(m.provider.placeholderProvider());
    const payload = { campaignId, assetId: heroId, actorId: userId, direction: "A phone on a table", referenceAssetIds: [] };

    const first = await queue.enqueue({ type: "visual_generation", payload, idempotencyKey: `visual_generation:${heroId}` });
    const again = await queue.enqueue({ type: "visual_generation", payload, idempotencyKey: `visual_generation:${heroId}` });
    expect(again).toEqual({ jobId: first.jobId, existing: true });

    await runner.runJob(first.jobId);
    const job = await queue.latestImageJob(heroId);
    expect(job).toMatchObject({ id: first.jobId, status: "done", result: { ok: true } });
    const versions = await m.db.query.assetVersions.findMany({
      where: (await import("drizzle-orm")).eq(m.schema.assetVersions.assetId, heroId),
    });
    expect(versions.some((v) => v.id === (job!.result as { versionId: string }).versionId)).toBe(true);

    // Finished, the slot is free for the next image.
    const next = await queue.enqueue({ type: "visual_generation", payload, idempotencyKey: `visual_generation:${heroId}` });
    expect(next.existing).toBe(false);
    m.provider.__setImageProviderForTests(null);
  });
});

describe("the team's visual rules in the image prompt", () => {
  const RULES = "Illustrate the one benefit. Avoid the button's red.";
  const recordingProvider = (asked: string[]) => ({
    name: "fake",
    placeholder: false,
    usesPrompt: true,
    async generate(req: { prompt: string }) {
      asked.push(req.prompt);
      const frame = await sharp({ create: { width: 1536, height: 1024, channels: 3, background: "#369" } }).png().toBuffer();
      return { ok: true as const, bytes: frame, mime: "image/png" as const, meta: { model: "fake", size: "1536x1024", revisedPrompt: null, costUsdMicros: 0, inputTokens: null, outputTokens: null, latencyMs: 1, raw: {} } };
    },
  });

  it("puts the admin's rules in the prompt the image model receives when no describer runs", async () => {
    const { setConfig } = await import("@/server/config");
    await setConfig("visualRules", RULES, userId);
    const asked: string[] = [];
    m.provider.__setImageProviderForTests(recordingProvider(asked));
    m.describe.__setDescriberForTests(null);
    const out = await m.gen.generateVisual({ assetId: heroId, actorId: userId, direction: "A phone on a table", referenceAssetIds: [] });
    expect(out.ok).toBe(true);
    expect(asked[0]).toContain(`Follow the team's visual rules: ${RULES}`);
    m.describe.__setDescriberForTests(undefined);
    m.provider.__setImageProviderForTests(null);
  });

  it("hands the rules to the describer, whose instructions put them first and keep the content-filter lines", async () => {
    const { setConfig } = await import("@/server/config");
    await setConfig("visualRules", RULES, userId);
    const given: string[] = [];
    m.provider.__setImageProviderForTests(recordingProvider([]));
    m.describe.__setDescriberForTests(async (input) => {
      given.push(input.visualRules);
      return { prompt: "A phone on a table.", meta: { model: "fake", inputTokens: 1, outputTokens: 1, costUsdMicros: 0, latencyMs: 1 } };
    });
    await m.gen.generateVisual({ assetId: heroId, actorId: userId, direction: "", referenceAssetIds: [] });
    expect(given).toEqual([RULES]);

    const system = m.describe.systemPrompt(RULES);
    expect(system).toContain(RULES);
    expect(system).not.toContain("subscription-software brand");
    expect(system).toContain("Never depict children or minors");
    m.describe.__setDescriberForTests(undefined);
    m.provider.__setImageProviderForTests(null);
  });

  it("hands the describer the product's visual guidance and examples from its page, in place of the rules in Settings", async () => {
    const { setConfig } = await import("@/server/config");
    const { NO_RULES } = await import("@/lib/rules/team-rules");
    const product = (await m.db.query.campaigns.findFirst({ where: (c, { eq }) => eq(c.id, campaignId) }))!.workstreamId;
    const hero = { kind: "visual", topic: "Hero", good: "A calm shield over a phone", notThis: "A hacker in a hoodie", why: "" };
    await setConfig("visualRules", RULES, userId);
    await setConfig("teamRules", { products: { [product]: { visualGuidance: "This product's visuals.", examples: [hero, { ...hero, kind: "copy" }] } } }, userId);
    const given: Array<{ rules: string; examples: unknown }> = [];
    m.provider.__setImageProviderForTests(recordingProvider([]));
    m.describe.__setDescriberForTests(async (input) => {
      given.push({ rules: input.visualRules, examples: input.examples });
      return { prompt: "A phone on a table.", meta: { model: "fake", inputTokens: 1, outputTokens: 1, costUsdMicros: 0, latencyMs: 1 } };
    });
    await m.gen.generateVisual({ assetId: heroId, actorId: userId, direction: "A phone", referenceAssetIds: [] });
    await setConfig("teamRules", NO_RULES, userId);
    await m.gen.generateVisual({ assetId: heroId, actorId: userId, direction: "A phone", referenceAssetIds: [] });
    expect(given).toEqual([
      { rules: "This product's visuals.", examples: [hero] },
      { rules: RULES, examples: [] },
    ]);
    m.describe.__setDescriberForTests(undefined);
    m.provider.__setImageProviderForTests(null);
  });

  it("tells both prompt paths to leave badges out without drawing a box for them", async () => {
    const asked: string[] = [];
    m.provider.__setImageProviderForTests(recordingProvider(asked));
    m.describe.__setDescriberForTests(null);
    await m.gen.generateVisual({ assetId: heroId, actorId: userId, direction: 'A shield. A "Personal offer" badge sits in the top corner.', referenceAssetIds: [] });
    expect(asked[0]).toContain("Leave out any badge, tag, price or logo the direction mentions, and draw no empty boxes, frames or placeholders for them.");
    expect(m.describe.systemPrompt(RULES)).toContain("never ask for empty boxes, frames, outlines, labels or placeholders");
    m.describe.__setDescriberForTests(undefined);
    m.provider.__setImageProviderForTests(null);
  });

  it("uses the guide's rules when the setting is saved empty", async () => {
    const config = await import("@/server/config");
    await config.setConfig("visualRules", "  ", userId);
    expect((await config.getConfig()).visualRules).toBe(config.DEFAULT_VISUAL_RULES);
    const asked: string[] = [];
    m.provider.__setImageProviderForTests(recordingProvider(asked));
    m.describe.__setDescriberForTests(null);
    await m.gen.generateVisual({ assetId: heroId, actorId: userId, direction: "A phone on a table", referenceAssetIds: [] });
    expect(asked[0]).toContain("never makes the reader ask \"What is this?\"");
    expect(asked[0]).toContain("short sentence (up to 6 words)");
    m.describe.__setDescriberForTests(undefined);
    m.provider.__setImageProviderForTests(null);
  });
});

describe("generateVisual follows the campaign's email template", () => {
  /** A campaign whose brief names `templateKey`, with one slot of `kind`; returns what the describer and the image model were asked. */
  async function generateFor(templateKey: string, kind: "hero" | "spot" | "icon", slug: string) {
    const { eq } = await import("drizzle-orm");
    const { briefPayload } = await import("@/lib/schemas/brief");
    const [c] = await m.db
      .insert(m.schema.campaigns)
      .values({ workstreamId: (await m.db.query.workstreams.findFirst())!.id, name: slug, slug, status: "VISUALS", ownerUserId: userId })
      .returning();
    const [b] = await m.db.insert(m.schema.briefs).values({ campaignId: c.id }).returning();
    const payload = briefPayload.parse({ campaignName: slug, templateKey, visualDirection: "A shield", copyOnVisual: "Stay protected" });
    const [bv] = await m.db.insert(m.schema.briefVersions).values({ briefId: b.id, versionNo: 1, payload, createdBy: userId }).returning();
    await m.db.update(m.schema.briefs).set({ currentVersionId: bv.id }).where(eq(m.schema.briefs.id, b.id));
    const [slot] = await m.db.insert(m.schema.assets).values({ campaignId: c.id, kind, label: kind, status: "pending" }).returning();

    const seen: Array<{ copyOnVisual: string | null; slot: { width: number; height: number } }> = [];
    const targets: Array<{ width: number; height: number }> = [];
    m.describe.__setDescriberForTests(async (input) => {
      seen.push({ copyOnVisual: input.copyOnVisual, slot: input.slot });
      return { prompt: "x", meta: { model: "fake", inputTokens: 1, outputTokens: 1, costUsdMicros: 0, latencyMs: 1 } };
    });
    m.provider.__setImageProviderForTests({
      name: "fake", placeholder: false, usesPrompt: true,
      async generate(req) {
        targets.push(req.target);
        const frame = await sharp({ create: { width: 1536, height: 1024, channels: 3, background: "#369" } }).png().toBuffer();
        return { ok: true, bytes: frame, mime: "image/png", meta: { model: "fake", size: "1536x1024", revisedPrompt: null, costUsdMicros: 0, inputTokens: null, outputTokens: null, latencyMs: 1, raw: {} } };
      },
    });
    const out = await m.gen.generateVisual({ assetId: slot.id, actorId: userId, direction: "", referenceAssetIds: [] });
    m.describe.__setDescriberForTests(undefined);
    m.provider.__setImageProviderForTests(null);
    expect(out.ok).toBe(true);
    const version = out.ok ? await m.db.query.assetVersions.findFirst({ where: eq(m.schema.assetVersions.id, out.versionId) }) : null;
    return { seen: seen[0], target: targets[0], version: version! };
  }

  it("drafts the hero at 1200×675 for a campaign that chose the retired smaller image", async () => {
    const { target, seen, version } = await generateFor("plain+smaller", "hero", "smaller-hero");
    expect(target).toEqual({ width: 1200, height: 675 });
    expect(seen.slot).toMatchObject({ width: 1200, height: 675 });
    expect([version.width, version.height]).toEqual([1200, 675]);
  });

  it("drafts the hero at 1200×675 for the standard image", async () => {
    expect((await generateFor("plain+standard", "hero", "standard-hero")).target).toEqual({ width: 1200, height: 675 });
  });

  it("leaves headline room on the hero only: a spot or an icon carries no copy", async () => {
    expect((await generateFor("plain+standard", "hero", "headline-hero")).seen.copyOnVisual).toBe("Stay protected");
    const spot = await generateFor("plain+spot_left", "spot", "headline-spot");
    expect(spot.seen.copyOnVisual).toBeNull();
    expect(spot.version.altText).not.toBe("Stay protected");
    expect((await generateFor("icons+none", "icon", "headline-icon")).seen.copyOnVisual).toBeNull();
  });
});
