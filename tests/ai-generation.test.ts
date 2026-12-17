import sharp from "sharp";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DraftEmail } from "@/lib/schemas/copy-draft";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asLegacyCampaign } from "./legacy-campaign";

/**
 * The generation path, proved without a live endpoint.
 *
 * The cases that matter here are exactly the ones a real model cannot be relied
 * on to produce on demand: a response that violates a lock, a refusal, a
 * gateway failure, and copy that trips a guardrail. A fake provider makes each
 * of them deterministic, which is the only way the guarantees the tool makes to
 * copywriters can be regression-tested at all.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-ai-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");
// Hermetic: vitest.config loads `.env`, which on a developer machine may turn
// AI on. This suite proves the pipeline with a fake provider and must never
// reach a gateway — the first case asserts exactly that.
delete process.env.AI_ENABLED;
delete process.env.NEXOS_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
// Jobs are driven by hand here; no poll loop.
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
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`REDIRECT:${to}`), { digest: `REDIRECT:${to}` });
  },
}));

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  campaigns: typeof import("@/server/actions/campaigns");
  copy: typeof import("@/server/actions/copy");
  ai: typeof import("@/server/actions/ai");
  aiSeam: typeof import("@/server/ai");
  auth: typeof import("@/server/auth");
  jobs: typeof import("@/server/jobs/runner");
};
let m: Mods;
const ids: Record<string, string> = {};
let campaignId = "";
let itemId = "";

async function actAs(role: "retention" | "copywriter" | "admin") {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

const briefFor = async () => {
  const { briefPayload } = await import("@/lib/schemas/brief");
  const { heypoloFacts } = await import("./fixtures");
  return briefPayload.parse({
    campaignName: "AI Test",
    promotedAction: "Try HeyPolo",
    mainTg: "Families",
    valueForTg: "Safety without surveillance",
    mainMessage: "Privacy-first family safety",
    templateKey: "bullets+none",
    // The same fact sheet the fixtures quote — grounding rejects any value
    // that is not in here, so the two have to agree.
    facts: heypoloFacts,
    matrix: { channels: ["email"], variants: ["A"], sequences: ["main"] },
  });
};

/** A provider that returns exactly what a test tells it to. */
function fakeProvider(
  respond: (
    request: import("@/server/ai/provider").GenerateRequest,
  ) => import("@/server/ai/provider").GenerateResult,
) {
  return {
    name: "fake:test-model",
    available: () => true,
    async generate(request: import("@/server/ai/provider").GenerateRequest) {
      return respond(request);
    },
  };
}

/** The draft email inside a one-cell package. */
function emailIn(pkg: Awaited<ReturnType<typeof packageWith>>) {
  const email = pkg.cells[0].email;
  if (!email) throw new Error("expected an email draft");
  return email;
}

const okResult = (pkg: unknown) =>
  ({
    ok: true,
    pkg,
    meta: {
      model: "fake:test-model",
      promptVersion: "system@v2+structured",
      inputTokens: 1500,
      outputTokens: 800,
      cacheReadTokens: 1200,
      latencyMs: 42,
      stopReason: "end_turn",
    },
  }) as import("@/server/ai/provider").GenerateResult;

/**
 * A wire-format draft covering the one cell `briefFor` asks for.
 *
 * Bare strings, no provenance and no signature — the server inflates all of
 * that. The variant tuple is stated as structured pairs and the server
 * canonicalises it, so a test never has to spell a variant key.
 */
async function packageWith(overrides: Partial<DraftEmail> = {}) {
  const { heypoloDraftEmail } = await import("./fixtures");
  return {
    cells: [
      {
        touchpointId: "t1",
        axisValues: [
          { axisId: "variant", valueId: "a" },
          { axisId: "sequence", valueId: "main" },
        ],
        angle: "Privacy-first family safety",
        email: { ...heypoloDraftEmail(), ...overrides },
        notifications: {},
        notes: [],
      },
    ],
    rationale: "One angle for the test.",
    changeNotes: [],
  };
}

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });

  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
    ai: await import("@/server/actions/ai"),
    aiSeam: await import("@/server/ai"),
    auth: await import("@/server/auth"),
    jobs: await import("@/server/jobs/runner"),
  };

  const hash = await m.auth.hashPassword("test1234");
  for (const [role, email] of [
    ["retention", "r@ai.test"],
    ["copywriter", "c@ai.test"],
    ["admin", "a@ai.test"],
  ] as const) {
    const [u] = await m.db
      .insert(m.schema.users)
      .values({ email, name: role, role, passwordHash: hash })
      .returning();
    ids[role] = u.id;
  }

  const [ws] = await m.db
    .insert(m.schema.workstreams)
    .values({ name: "AI", slug: "ai" })
    .returning();
  ids.workstream = ws.id;

  const { HEYPOLO_DISCLAIMER } = await import("./fixtures");
  await m.db.insert(m.schema.disclaimers).values({
    id: "disc-3p-tool-first-year-v4",
    label: "Third-party tool, first year pricing",
    text: HEYPOLO_DISCLAIMER,
  });

  await actAs("retention");
  const form = new FormData();
  form.set("name", "AI Test");
  form.set("workstreamId", ids.workstream);
  const created = await m.campaigns.createCampaign(form);
  if (!created.ok) throw new Error(created.error);
  campaignId = (await m.campaigns.listCampaigns())[0].id;
  await asLegacyCampaign(m.db, m.schema, campaignId);

  await m.campaigns.saveBrief(campaignId, await briefFor());
  await m.campaigns.moveCampaign(campaignId, "VISUALS");
  await m.campaigns.moveCampaign(campaignId, "PREVIEW");
  await m.copy.createContentItems(campaignId);
  itemId = (await m.copy.itemsForCampaign(campaignId))[0].id;
});

beforeEach(() => {
  m.aiSeam.__setProviderForTests(null);
});

const generations = async () =>
  m.db.select().from(m.schema.aiGenerations).all();

/**
 * Generation is a job now: the action queues it, the runner executes it, the
 * status read returns the outcome. Driven synchronously here so the assertions
 * read as they did when the action ran inline.
 */
async function generate(
  scope?: import("@/server/ai/scope").GenerationScope,
  instruction?: string,
) {
  const queued = await m.ai.enqueueCopyGeneration({ campaignId, scope, instruction });
  if (!queued.ok)
    return { ok: false as const, reason: queued.reason as string, detail: queued.detail };
  await m.jobs.runJob(queued.jobId);
  const status = await m.ai.generationJob(queued.jobId);
  if (!status?.result)
    throw new Error(`job ${queued.jobId} ended without a result: ${status?.lastError}`);
  return status.result;
}

describe("AI copy generation", () => {
  it("is invisible with no provider configured", async () => {
    await actAs("retention");
    const result = await generate();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("unavailable");
    // Nothing is metered for a call that never left the building.
    expect(await generations()).toHaveLength(0);
  });

  it("writes an AI-authored version, archives the exchange and meters it", async () => {
    m.aiSeam.__setProviderForTests(
      fakeProvider(() => okResult(pkg)) as never,
    );
    const pkg = await packageWith();

    await actAs("retention");
    const result = await generate();
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.detail);
    expect(result.itemsWritten).toBe(1);
    expect(result.blocking).toBe(0);
    expect(result.meta.cacheReadTokens).toBe(1200);

    const [item] = await m.copy.itemsForCampaign(campaignId);
    expect(item.version?.authorType).toBe("ai");
    // Provenance is set by the server, never taken from the model's own claim.
    const { walkFields } = await import("@/lib/schemas/copy");
    expect(
      walkFields(item.version!.payload).every((f) => f.field.source === "ai"),
    ).toBe(true);

    const rows = await generations();
    expect(rows).toHaveLength(1);
    expect(rows[0].purpose).toBe("copy_draft");
    expect(rows[0].inputTokens).toBe(1500);
    expect(rows[0].error).toBeNull();
    expect(rows[0].requestKey).toBeTruthy();
    expect(rows[0].teamRulesVersion, "no team rules were ever saved").toBeNull();

    // The archive is on disk, in its own root — not mixed in with assets.
    const archived = path.join(dir, "ai", campaignId, rows[0].id, "response.json");
    expect(fs.existsSync(archived)).toBe(true);
    expect(fs.existsSync(path.join(dir, "assets", "ai"))).toBe(false);

    expect(item.version?.aiGenerationId).toBe(rows[0].id);
  });

  it("rejects the whole generation when it changes a locked field", async () => {
    // A human edit locks the field it touched.
    await actAs("admin");
    const { heypoloEmail } = await import("./fixtures");
    const edited = heypoloEmail();
    if (edited.channel !== "email") throw new Error("fixture changed");
    edited.header.text = "A header the copywriter wrote themselves";
    await m.copy.saveCopyVersion({ contentItemId: itemId, payload: edited });

    const before = await m.copy.itemsForCampaign(campaignId);
    const versionBefore = before[0].currentVersionId;

    // The model returns something else in that field.
    const rogue = await packageWith();
    emailIn(rogue).header = "A header the model invented instead";
    m.aiSeam.__setProviderForTests(fakeProvider(() => okResult(rogue)) as never);

    const result = await generate();
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a rejection");
    expect(result.reason).toBe("locked_fields");
    expect(result.detail).toMatch(/header/);

    // Nothing was applied — not even the fields that were fine.
    const after = await m.copy.itemsForCampaign(campaignId);
    expect(after[0].currentVersionId).toBe(versionBefore);
    expect(after[0].version?.authorType).toBe("human");

    // ...but the attempt is on the record, with the reason.
    const rows = await generations();
    expect(rows.at(-1)?.error).toMatch(/locked/i);
  });

  it("returns locked fields byte-identical and is accepted", async () => {
    const [item] = await m.copy.itemsForCampaign(campaignId);
    const current = item.version!.payload;
    if (current.channel !== "email") throw new Error("unexpected channel");

    const compliant = await packageWith();
    const compliantEmail = emailIn(compliant);
    compliantEmail.header = current.header.text; // the locked value, unchanged
    compliantEmail.body.opening = "A fresh opening from the model.";

    m.aiSeam.__setProviderForTests(
      fakeProvider(() => okResult(compliant)) as never,
    );

    await actAs("retention");
    const result = await generate();
    expect(result.ok).toBe(true);

    const [after] = await m.copy.itemsForCampaign(campaignId);
    const payloadAfter = after.version!.payload;
    if (payloadAfter.channel !== "email") throw new Error("unexpected channel");
    // The lock survives the regeneration, and so does its provenance.
    expect(payloadAfter.header.locked).toBe(true);
    expect(payloadAfter.header.source).toBe("human");
    expect(payloadAfter.header.text).toBe(current.header.text);
    expect(payloadAfter.body.opening.source).toBe("ai");
  });

  it("stores guardrail failures on the version so the gate still blocks", async () => {
    // $0.98 is not in the fact sheet.
    const wrong = await packageWith({ header: "Family safety for $0.98/month" });
    // Keep the locked header intact so lock-and-verify is not what fails.
    const [item] = await m.copy.itemsForCampaign(campaignId);
    const current = item.version!.payload;
    if (current.channel !== "email") throw new Error("unexpected channel");
    const wrongEmail = emailIn(wrong);
    wrongEmail.header = current.header.text;
    wrongEmail.body.paragraphs[0] =
      "Get it for $0.98/month, a price nobody approved.";

    m.aiSeam.__setProviderForTests(fakeProvider(() => okResult(wrong)) as never);

    await actAs("retention");
    const result = await generate();
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.detail);
    expect(result.blocking).toBeGreaterThan(0);

    // Generated copy is not exempt from the guardrails: the campaign cannot
    // move to review while the invented price is in there.
    await expect(
      m.campaigns.moveCampaign(campaignId, "COPY_REVIEW"),
    ).rejects.toThrow(/^Fix these first: .+ · EMAIL .*: /);
  });

  it("records a refusal without touching the copy", async () => {
    const [before] = await m.copy.itemsForCampaign(campaignId);
    m.aiSeam.__setProviderForTests(
      fakeProvider(() => ({
        ok: false,
        reason: "refusal",
        detail: "The model declined this request.",
      })) as never,
    );

    await actAs("retention");
    const result = await generate();
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.reason).toBe("refusal");

    const [after] = await m.copy.itemsForCampaign(campaignId);
    expect(after.currentVersionId).toBe(before.currentVersionId);
    expect(await generations()).toEqual(
      expect.arrayContaining([expect.objectContaining({ stopReason: null })]),
    );
  });

  it("passes open comments to the model as change requests, and only those meant for it", async () => {
    const comments = await import("@/server/actions/comments");
    const [item] = await m.copy.itemsForCampaign(campaignId);

    await actAs("retention");
    await comments.addComment({
      campaignId,
      targetType: "content_version",
      targetId: item.currentVersionId!,
      fieldPath: "body.opening",
      body: "Dial the opening back.",
    });
    // A comment written before every comment went to the AI.
    await m.db.insert(m.schema.comments).values({
      campaignId,
      targetType: "content_version",
      targetId: item.currentVersionId!,
      fieldPath: "body.closing",
      reasonCode: "legal",
      body: "Internal note the model must not see.",
      blocking: true,
      feedToAi: false,
      authorUserId: ids.retention,
    });

    let seen: Array<{ path: string; body: string }> = [];
    const pkg = await packageWith();
    const current = item.version!.payload;
    if (current.channel !== "email") throw new Error("unexpected channel");
    emailIn(pkg).header = current.header.text;
    emailIn(pkg).body.opening = "A quieter opening.";

    m.aiSeam.__setProviderForTests(
      fakeProvider((request) => {
        seen = request.changeRequests ?? [];
        return okResult(pkg);
      }) as never,
    );

    await actAs("retention");
    const result = await generate();
    expect(result.ok).toBe(true);

    expect(seen).toEqual([{ path: "body.opening", body: "Dial the opening back." }]);
    expect((await generations()).at(-1)?.purpose).toBe("copy_revision");

    // The comment the model answered is closed; the one kept from it stays open.
    const stored = await m.db.select().from(m.schema.comments).all();
    expect(stored.filter((c) => c.campaignId === campaignId && !c.resolvedAt).map((c) => c.body)).toEqual([
      "Internal note the model must not see.",
    ]);
  });

  it("sends only human-marked gold examples as exemplars", async () => {
    const { heypoloEmail, heypoloFacts } = await import("./fixtures");
    const briefPayloadFor = await briefFor();

    // Two library rows: one gold, one merely promoted. Only the gold one is an
    // exemplar — otherwise the model learns from its own unedited output.
    await m.db.insert(m.schema.exampleLibrary).values([
      {
        workstreamId: ids.workstream,
        label: "Gold example",
        tags: ["email"],
        briefPayload: briefPayloadFor,
        approvedCopyPayload: heypoloEmail(),
        quality: "gold",
        source: "promoted_from_campaign",
      },
      {
        workstreamId: ids.workstream,
        label: "Not yet curated",
        tags: ["email"],
        briefPayload: briefPayloadFor,
        approvedCopyPayload: heypoloEmail(),
        quality: "ok",
        source: "promoted_from_campaign",
      },
    ]);
    expect(heypoloFacts.couponCode).toBe("NORDVIP");

    let exemplarCount = -1;
    let charter = "";
    const pkg = await packageWith();
    const [item] = await m.copy.itemsForCampaign(campaignId);
    const current = item.version!.payload;
    if (current.channel !== "email") throw new Error("unexpected channel");
    emailIn(pkg).header = current.header.text;

    m.aiSeam.__setProviderForTests(
      fakeProvider((request) => {
        exemplarCount = request.exemplars.length;
        charter = request.voiceCharter;
        return okResult(pkg);
      }) as never,
    );

    // The charter is config-as-content, so it reaches the prompt from settings.
    const { setConfig } = await import("@/server/config");
    await setConfig("voiceCharter", "Simplicity is the core principle.", ids.retention);

    await actAs("retention");
    const result = await generate();
    expect(result.ok).toBe(true);
    expect(exemplarCount).toBe(1);
    expect(charter).toBe("Simplicity is the core principle.");
  });

  it("writes with the product's voice and copy examples from its page, and the voice charter when no page gives one", async () => {
    const pkg = await packageWith();
    const [item] = await m.copy.itemsForCampaign(campaignId);
    const current = item.version!.payload;
    if (current.channel !== "email") throw new Error("unexpected channel");
    emailIn(pkg).header = current.header.text;
    const seen: Array<{ charter: string; examples: unknown }> = [];
    m.aiSeam.__setProviderForTests(
      fakeProvider((request) => {
        seen.push({ charter: request.voiceCharter, examples: request.copyExamples });
        return okResult(pkg);
      }) as never,
    );
    const { setConfig } = await import("@/server/config");
    const { NO_RULES } = await import("@/lib/rules/team-rules");
    const subject = { kind: "copy", topic: "Subject", good: "Your plan ends in 3 days", notThis: "LAST CHANCE", why: "" };
    const hero = { kind: "visual", topic: "Hero", good: "A calm shield", notThis: "", why: "" };
    await setConfig("voiceCharter", "Simplicity is the core principle.", ids.retention);
    await setConfig("teamRules", { all: { voice: "General voice.", examples: [hero] }, products: { [ids.workstream]: { voice: "This product's voice.", examples: [subject] } }, sources: [] }, ids.retention);

    await actAs("retention");
    expect((await generate()).ok).toBe(true);
    await setConfig("teamRules", NO_RULES, ids.retention);
    expect((await generate()).ok).toBe(true);
    expect(seen).toEqual([
      { charter: "This product's voice.", examples: [subject] },
      { charter: "Simplicity is the core principle.", examples: [] },
    ]);
  });

  it("records the team rules version each generation was written under", async () => {
    const pkg = await packageWith();
    const [item] = await m.copy.itemsForCampaign(campaignId);
    const current = item.version!.payload;
    if (current.channel !== "email") throw new Error("unexpected channel");
    emailIn(pkg).header = current.header.text;
    m.aiSeam.__setProviderForTests(fakeProvider(() => okResult(pkg)) as never);
    const { setConfig } = await import("@/server/config");
    const { NO_RULES } = await import("@/lib/rules/team-rules");
    const latest = async () => (await generations()).at(-1)?.teamRulesVersion;

    await actAs("retention");
    // Rules set straight into Settings are rules from before their history was kept: version 1 once it is.
    await setConfig("teamRules", { all: { voice: "General voice." }, products: {}, sources: [] }, ids.retention);
    expect((await generate()).ok).toBe(true);
    expect(await latest()).toBe(1);
    await m.db.insert(m.schema.teamRulesVersions).values({ versionNo: 12, rules: {} as never, summary: "A later save.", createdBy: null });
    expect((await generate()).ok).toBe(true);
    expect(await latest()).toBe(12);
    await m.db.delete(m.schema.teamRulesVersions);
    await setConfig("teamRules", NO_RULES, ids.retention);
    expect((await generate()).ok).toBe(true);
    expect(await latest()).toBeNull();
  });

  it("records progress on the job and hands the copywriter's instruction to the model", async () => {
    let seen: string | undefined;
    const pkg = await packageWith();
    const [item] = await m.copy.itemsForCampaign(campaignId);
    const current = item.version!.payload;
    if (current.channel !== "email") throw new Error("unexpected channel");
    emailIn(pkg).header = current.header.text;

    m.aiSeam.__setProviderForTests(
      fakeProvider((request) => {
        seen = request.instruction;
        return okResult(pkg);
      }) as never,
    );

    await actAs("retention");
    const result = await generate({ kind: "campaign" }, "Lead with the day count.");
    expect(result.ok).toBe(true);
    expect(seen).toMatch(/day count/);

    const status = await m.ai.generationStatus(campaignId);
    expect(status?.status).toBe("done");
    expect(status?.hasInstruction).toBe(true);
    expect(status?.progress?.phase).toBe("saving");
    expect(status?.progress?.chunkCount).toBe(1);
    expect(status?.progress?.chunksDone).toHaveLength(1);
  });

  it("runs one campaign at a time, handing back the job already in flight", async () => {
    const pkg = await packageWith();
    const [item] = await m.copy.itemsForCampaign(campaignId);
    const current = item.version!.payload;
    if (current.channel !== "email") throw new Error("unexpected channel");
    emailIn(pkg).header = current.header.text;
    m.aiSeam.__setProviderForTests(fakeProvider(() => okResult(pkg)) as never);

    await actAs("retention");
    const first = await m.ai.enqueueCopyGeneration({ campaignId });
    const second = await m.ai.enqueueCopyGeneration({ campaignId });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) throw new Error("enqueue failed");
    expect(second.existing).toBe(true);
    expect(second.jobId).toBe(first.jobId);

    await m.jobs.runJob(first.jobId);
    // The slot is free again once the job has finished.
    const third = await m.ai.enqueueCopyGeneration({ campaignId });
    expect(third.ok && !third.existing).toBe(true);
    if (third.ok) await m.jobs.runJob(third.jobId);
  });

  describe("revise with comments", () => {
    const eventsOf = async (type: string) =>
      (await m.db.select().from(m.schema.events).all()).filter(
        (e) => e.campaignId === campaignId && e.type === type,
      );

    it("revises the commented item and resolves exactly the comments it fed to the model", async () => {
      const comments = await import("@/server/actions/comments");
      const [item] = await m.copy.itemsForCampaign(campaignId);
      const current = item.version!.payload;
      if (current.channel !== "email") throw new Error("unexpected channel");

      await actAs("retention");
      const { id: opening } = await comments.addComment({
        campaignId,
        targetType: "content_version",
        targetId: item.currentVersionId!,
        fieldPath: "body.opening",
        body: "Open with the family, not the product.",
      });
      const { id: whole } = await comments.addComment({
        campaignId,
        targetType: "content_version",
        targetId: item.currentVersionId!,
        body: "Warmer overall.",
      });
      // A comment on an image pins to that image's current version, so there has to be one.
      const assets = await import("@/server/actions/assets");
      await assets.createAssetSlot(campaignId, "other", "Photo");
      const slot = (await assets.assetsForCampaign(campaignId)).find((a) => a.label === "Photo")!;
      const upload = new FormData();
      upload.set("assetId", slot.id);
      upload.set("altText", "A photo");
      upload.set(
        "file",
        new File(
          [new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: "#222" } }).png().toBuffer())],
          "photo.png",
          { type: "image/png" },
        ),
      );
      await assets.uploadAssetVersion(upload);
      const { id: image } = await comments.addComment({
        campaignId,
        targetType: "asset_version",
        targetId: (await assets.assetsForCampaign(campaignId)).find((a) => a.id === slot.id)!.currentVersionId!,
        body: "The photo is too dark.",
      });

      let seen: Array<{ path: string; body: string }> = [];
      const pkg = await packageWith();
      emailIn(pkg).header = current.header.text;
      emailIn(pkg).body.opening = "A revised opening about the family.";
      m.aiSeam.__setProviderForTests(
        fakeProvider((request) => {
          seen = request.changeRequests ?? [];
          return okResult(pkg);
        }) as never,
      );

      await actAs("retention");
      const queued = await m.ai.reviseWithComments(campaignId);
      if (!queued.ok) throw new Error(queued.detail);

      // Queued is not done: nothing is resolved until the job has written copy.
      const midway = await m.db.select().from(m.schema.comments).all();
      expect(midway.filter((c) => [opening, whole].includes(c.id)).every((c) => !c.resolvedAt)).toBe(true);

      await m.jobs.runJob(queued.jobId);
      const job = await m.ai.generationJob(queued.jobId);
      expect(job?.result?.ok).toBe(true);

      expect(seen.map((c) => c.body).sort()).toEqual(["Open with the family, not the product.", "Warmer overall."]);

      const [after] = await m.copy.itemsForCampaign(campaignId);
      expect(after.currentVersionId).not.toBe(item.currentVersionId);
      expect(after.version?.authorType).toBe("ai");
      expect(Array.isArray(after.version?.lint)).toBe(true);

      const stored = await m.db.select().from(m.schema.comments).all();
      const byId = new Map(stored.map((c) => [c.id, c]));
      expect(byId.get(opening)?.resolvedAt).toBeTruthy();
      expect(byId.get(whole)?.resolvedAt).toBeTruthy();
      expect(byId.get(image)?.resolvedAt).toBeNull();

      const resolved = (await eventsOf("comment.resolved")).map((e) => e.payload as { commentId: string; versionId: string });
      expect(resolved.filter((e) => [opening, whole].includes(e.commentId)).map((e) => e.versionId)).toEqual([
        after.currentVersionId,
        after.currentVersionId,
      ]);
      expect(resolved.some((e) => e.commentId === image)).toBe(false);
    });

    it("has nothing to revise once the only open comments are not on current copy", async () => {
      await actAs("retention");
      const result = await m.ai.reviseWithComments(campaignId);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.detail).toMatch(/no open comments/);
    });

    it("leaves the comments open when the model refuses", async () => {
      const comments = await import("@/server/actions/comments");
      const [item] = await m.copy.itemsForCampaign(campaignId);

      await actAs("retention");
      const { id } = await comments.addComment({
        campaignId,
        targetType: "content_version",
        targetId: item.currentVersionId!,
        body: "Make it shorter.",
      });
      m.aiSeam.__setProviderForTests(
        fakeProvider(() => ({ ok: false, reason: "refusal", detail: "The model declined this request." })) as never,
      );

      const queued = await m.ai.reviseWithComments(campaignId);
      if (!queued.ok) throw new Error(queued.detail);
      await m.jobs.runJob(queued.jobId);

      const [after] = await m.copy.itemsForCampaign(campaignId);
      expect(after.currentVersionId).toBe(item.currentVersionId);
      const row = (await m.db.select().from(m.schema.comments).all()).find((c) => c.id === id);
      expect(row?.resolvedAt).toBeNull();
    });
  });

  describe("rewriting one line", () => {
    const emailNow = async () => {
      const [item] = await m.copy.itemsForCampaign(campaignId);
      const payload = item.version!.payload;
      if (payload.channel !== "email") throw new Error("unexpected channel");
      return { item, payload };
    };
    const lineOf = async (path: string) => {
      const { item } = await emailNow();
      return { kind: "field" as const, touchpointKey: item.touchpointKey, variantKey: item.variantKey, path };
    };

    it("keeps every other field as stored, whatever the model returned for it", async () => {
      await actAs("admin");
      const { payload } = await emailNow();
      payload.header.text = "A header a person wrote";
      await m.copy.saveCopyVersion({ contentItemId: itemId, payload });
      const { payload: before } = await emailNow();

      const pkg = await packageWith();
      emailIn(pkg).preheader = "A shorter pre-header from the model";
      emailIn(pkg).header = "The model rewrote the header too";
      emailIn(pkg).body.opening = "And the opening";
      let seen: import("@/server/ai/provider").GenerateRequest | undefined;
      m.aiSeam.__setProviderForTests(fakeProvider((r) => ((seen = r), okResult(pkg))) as never);

      await actAs("retention");
      const result = await generate(await lineOf("preheader"), "make it shorter");
      if (!result.ok) throw new Error(result.detail);

      const { item, payload: after } = await emailNow();
      expect(after.preheader.text).toBe("A shorter pre-header from the model");
      expect(after.preheader).toMatchObject({ source: "ai", locked: false });
      expect(after.header).toEqual(before.header);
      expect(after.body).toEqual(before.body);
      expect(after.subjectOptions).toEqual(before.subjectOptions);
      expect(item.version?.changeSummary).toBe("AI rewrite of the pre-header");

      expect(seen?.instruction).toContain("make it shorter");
      expect(seen?.instruction).toContain(JSON.stringify(before.preheader.text));
    });

    it("rewrites a line a person locked when that is the line asked for, and no other", async () => {
      const { payload: before } = await emailNow();
      expect(before.header.locked).toBe(true);

      const pkg = await packageWith();
      emailIn(pkg).header = "A header the requester asked the AI for";
      let locked: string[] = [];
      m.aiSeam.__setProviderForTests(
        fakeProvider((r) => ((locked = r.lockedFields.map((l) => l.path)), okResult(pkg))) as never,
      );

      await actAs("retention");
      const result = await generate(await lineOf("header"), "say it with the day count");
      if (!result.ok) throw new Error(result.detail);

      const { payload: after } = await emailNow();
      expect(after.header).toMatchObject({ text: "A header the requester asked the AI for", source: "ai", locked: false });
      expect(after.preheader).toEqual(before.preheader);
      expect(locked.some((p) => p.endsWith(".header"))).toBe(false);
    });

    it("changes nothing when asked for a line the email does not have", async () => {
      const { item: before } = await emailNow();
      const pkg = await packageWith();
      m.aiSeam.__setProviderForTests(fakeProvider(() => okResult(pkg)) as never);

      await actAs("retention");
      const result = await generate(await lineOf("body.paragraphs.9"));
      expect(result.ok).toBe(false);
      const { item: after } = await emailNow();
      expect(after.currentVersionId).toBe(before.currentVersionId);
    });
  });

  it("refuses to generate outside the copy stages", async () => {
    m.aiSeam.__setProviderForTests(
      fakeProvider(() => okResult({})) as never,
    );
    await actAs("retention");
    await m.campaigns.moveCampaign(campaignId, "pause");

    const result = await generate();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.detail).toMatch(/campaign is paused/);
  });
});
