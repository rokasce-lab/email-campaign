import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftEmail } from "@/lib/schemas/copy-draft";
import type { GenerateRequest, GenerateResult } from "@/server/ai/provider";
import type { GenerationScope } from "@/server/ai/scope";
import { asLegacyCampaign } from "./legacy-campaign";

/**
 * Which comments still show open on the Preview step after each way of
 * regenerating copy. A comment the model was given and answered with a new
 * version is closed, whichever button started the run; one it never saw, or
 * whose item got no new version, stays open and keeps holding the sign-off.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-comments-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");
delete process.env.AI_ENABLED;
delete process.env.NEXOS_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
process.env.JOB_RUNNER = "off";

let cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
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
  comments: typeof import("@/server/actions/comments");
  ai: typeof import("@/server/actions/ai");
  aiSeam: typeof import("@/server/ai");
  auth: typeof import("@/server/auth");
  jobs: typeof import("@/server/jobs/runner");
  scope: typeof import("@/server/ai/scope");
};
let m: Mods;
const ids: Record<string, string> = {};
let campaignId = "";

async function actAs(role: "retention" | "copywriter" | "admin") {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

const ok = (pkg: unknown): GenerateResult => ({
  ok: true,
  pkg: pkg as never,
  meta: { model: "fake", promptVersion: "test", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, latencyMs: 1, stopReason: "end_turn" },
});

let round = 0;

/**
 * A model that rewrites the pre-header, header and opening of each listed
 * variant with text no earlier run wrote, keeps locked lines, leaves every
 * other line as the fixture has it, and records what it was asked. With
 * `same`, it writes the same text every time.
 */
function model(variants: Array<"a" | "b"> = ["a", "b"], opts: { same?: boolean } = {}) {
  const seen: GenerateRequest[] = [];
  const provider = {
    name: "fake",
    available: () => true,
    async generate(request: GenerateRequest): Promise<GenerateResult> {
      seen.push(request);
      const label = opts.same ? "same" : `round ${++round}`;
      const { heypoloDraftEmail } = await import("./fixtures");
      const cells = variants.map((v) => {
        const email: DraftEmail = heypoloDraftEmail();
        const cell = `variant=${v}`;
        const locked = (suffix: string) =>
          request.lockedFields.find((l) => l.path.includes(cell) && l.path.endsWith(`.${suffix}`))?.text;
        email.preheader = locked("preheader") ?? `Pre-header, ${label}`;
        email.header = locked("header") ?? `Header, ${label}`;
        email.body.opening = locked("body.opening") ?? `Opening, ${label}`;
        return {
          touchpointId: "t1",
          axisValues: [
            { axisId: "variant", valueId: v },
            { axisId: "sequence", valueId: "main" },
          ],
          angle: "Privacy-first family safety",
          email,
          notifications: {},
          notes: [],
        };
      });
      return ok({ cells, rationale: "", changeNotes: [] });
    },
  };
  m.aiSeam.__setProviderForTests(provider as never);
  return { fed: () => seen.flatMap((r) => (r.changeRequests ?? []).map((c) => c.body)) };
}

async function run(queued: Awaited<ReturnType<typeof m.ai.enqueueCopyGeneration>>) {
  if (!queued.ok) throw new Error(queued.detail);
  await m.jobs.runJob(queued.jobId);
  const job = await m.ai.generationJob(queued.jobId);
  if (!job?.result?.ok) throw new Error(`generation failed: ${JSON.stringify(job?.result ?? job?.lastError)}`);
}

const regenerate = (scope?: GenerationScope) => m.ai.enqueueCopyGeneration({ campaignId, scope }).then(run);
const reviseWithComments = () => m.ai.reviseWithComments(campaignId).then(run);

const emails = async () => {
  const items = (await m.copy.itemsForCampaign(campaignId)).filter((i) => i.channel === "email");
  const of = (v: "a" | "b") => items.find((i) => i.variantKey.includes(`variant=${v}`))!;
  return { a: of("a"), b: of("b") };
};

async function comment(item: { currentVersionId: string | null }, fieldPath: string | undefined, body: string) {
  return (await m.comments.addComment({ campaignId, targetType: "content_version", targetId: item.currentVersionId!, fieldPath, body })).id;
}

/** What the Preview step reads: each comment's open state, and the open blocking count that holds the sign-off. */
async function shown() {
  const all = await m.comments.commentsForCampaign(campaignId);
  return {
    open: all.filter((c) => !c.resolvedAt).map((c) => c.body).sort(),
    blocking: all.filter((c) => !c.resolvedAt && c.blocking).length,
  };
}

async function resolvedBy(commentId: string) {
  const events = await m.db.select().from(m.schema.events).all();
  return events
    .filter((e) => e.type === "comment.resolved" && (e.payload as { commentId?: string }).commentId === commentId)
    .map((e) => e.payload as { by?: string; versionId?: string });
}

async function closeEveryComment() {
  const all = await m.comments.commentsForCampaign(campaignId);
  for (const c of all.filter((c) => !c.resolvedAt)) await m.comments.resolveComment(c.id);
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
    comments: await import("@/server/actions/comments"),
    ai: await import("@/server/actions/ai"),
    aiSeam: await import("@/server/ai"),
    auth: await import("@/server/auth"),
    jobs: await import("@/server/jobs/runner"),
    scope: await import("@/server/ai/scope"),
  };

  const hash = await m.auth.hashPassword("test1234");
  for (const [role, email] of [
    ["retention", "r@comments.test"],
    ["copywriter", "c@comments.test"],
    ["admin", "a@comments.test"],
  ] as const) {
    const [u] = await m.db.insert(m.schema.users).values({ email, name: role, role, passwordHash: hash }).returning();
    ids[role] = u.id;
  }
  const [ws] = await m.db.insert(m.schema.workstreams).values({ name: "Comments", slug: "comments" }).returning();
  const { HEYPOLO_DISCLAIMER, heypoloFacts } = await import("./fixtures");
  await m.db.insert(m.schema.disclaimers).values({
    id: "disc-3p-tool-first-year-v4",
    label: "Third-party tool, first year pricing",
    text: HEYPOLO_DISCLAIMER,
  });

  await actAs("retention");
  const form = new FormData();
  form.set("name", "Comments Test");
  form.set("workstreamId", ws.id);
  const created = await m.campaigns.createCampaign(form);
  if (!created.ok) throw new Error(created.error);
  campaignId = (await m.campaigns.listCampaigns())[0].id;
  await asLegacyCampaign(m.db, m.schema, campaignId);
  const { briefPayload } = await import("@/lib/schemas/brief");
  await m.campaigns.saveBrief(
    campaignId,
    briefPayload.parse({
      campaignName: "Comments Test",
      promotedAction: "Try HeyPolo",
      mainTg: "Families",
      valueForTg: "Safety without surveillance",
      mainMessage: "Privacy-first family safety",
      templateKey: "bullets+none",
      facts: heypoloFacts,
      matrix: { channels: ["email"], variants: ["A", "B"], sequences: ["main"] },
    }),
  );
  await m.campaigns.moveCampaign(campaignId, "VISUALS");
  await m.campaigns.moveCampaign(campaignId, "PREVIEW");
  await m.copy.createContentItems(campaignId);

  model();
  await regenerate();
});

beforeEach(async () => {
  await actAs("retention");
  await closeEveryComment();
});

describe("comments after copy is regenerated on the Preview step", () => {
  it("Regenerate every send closes the comments it answered", async () => {
    const { a, b } = await emails();
    const opening = await comment(a, "body.opening", "Open with the family.");
    await comment(b, undefined, "Warmer overall.");
    const ai = model();

    await regenerate();

    expect(ai.fed().sort()).toEqual(["Open with the family.", "Warmer overall."]);
    expect(await shown()).toEqual({ open: [], blocking: 0 });
    const { a: after } = await emails();
    expect(await resolvedBy(opening)).toEqual([expect.objectContaining({ by: "ai_revision", versionId: after.currentVersionId })]);
  });

  it("regenerating the ticked sends closes the comments it answered", async () => {
    const { a } = await emails();
    await comment(a, "header", "Say it with the day count.");
    const ai = model();

    const items = (await m.copy.itemsForCampaign(campaignId)).map((i) => ({ ...i, regenGroupTuple: null }));
    const brief = await m.copy.currentBrief(campaignId);
    const scope = m.scope.sendsScope(
      items.map((i) => ({ ...i, regenGroupTuple: i.channel === "email" ? m.scope.regenGroupFor(brief!, i) : null })),
      ["t1"],
    );
    await regenerate(scope!);

    expect(ai.fed()).toEqual(["Say it with the day count."]);
    expect(await shown()).toEqual({ open: [], blocking: 0 });
  });

  it("Revise with comments closes the comments it answered", async () => {
    const { b } = await emails();
    await comment(b, "body.opening", "Shorter opening.");
    model();

    await reviseWithComments();

    expect(await shown()).toEqual({ open: [], blocking: 0 });
  });

  it("Rewrite with AI closes that line's comments and leaves the other lines' comments open", async () => {
    const { a } = await emails();
    await comment(a, "preheader", "Shorter pre-header.");
    await comment(a, "header", "Name the product in the header.");
    const ai = model();

    await regenerate({ kind: "field", touchpointKey: a.touchpointKey, variantKey: a.variantKey, path: "preheader" });

    expect(ai.fed()).toEqual(["Shorter pre-header."]);
    expect(await shown()).toEqual({ open: ["Name the product in the header."], blocking: 1 });
  });

  it("closes a Needs changes request once a regeneration answers it, which opens the sign-off", async () => {
    const { a } = await emails();
    await actAs("admin");
    await m.copy.setItemStatus(a.id, "changes_requested", {
      body: "Lead with the price.",
      fieldPath: "body.opening",
      versionId: a.currentVersionId!,
    });
    expect(await shown()).toEqual({ open: ["Lead with the price."], blocking: 1 });
    model();

    await regenerate();

    expect(await shown()).toEqual({ open: [], blocking: 0 });
  });

  it("leaves open a comment whose item the model gave no new version", async () => {
    const { a, b } = await emails();
    await comment(a, "body.opening", "A: warmer.");
    await comment(b, "body.opening", "B: warmer.");
    model(["a"]);

    await regenerate();

    expect(await shown()).toEqual({ open: ["B: warmer."], blocking: 1 });
  });

  it("never closes a comment kept out of the model's prompt", async () => {
    const { a } = await emails();
    await m.db.insert(m.schema.comments).values({
      campaignId,
      targetType: "content_version",
      targetId: a.currentVersionId!,
      fieldPath: "body.opening",
      reasonCode: "legal",
      body: "Legal note, not for the model.",
      blocking: true,
      feedToAi: false,
      authorUserId: ids.retention,
    });
    const ai = model();

    await regenerate();

    expect(ai.fed()).toEqual([]);
    expect(await shown()).toEqual({ open: ["Legal note, not for the model."], blocking: 1 });
  });

  describe("a comment whose line was replaced by a later save", () => {
    it("after a hand edit to another line, stays open and holding the sign-off until a revision answers it", async () => {
      const { a } = await emails();
      await comment(a, "header", "Name the product in the header.");
      await m.copy.saveCopyLine({ contentItemId: a.id, versionId: a.currentVersionId!, path: "preheader", text: "A pre-header a person wrote" });

      const [view] = (await m.comments.commentsForCampaign(campaignId)).filter((c) => !c.resolvedAt);
      expect(view).toMatchObject({ body: "Name the product in the header.", current: false });
      expect(await shown()).toEqual({ open: ["Name the product in the header."], blocking: 1 });

      const ai = model();

      await reviseWithComments();

      expect(ai.fed()).toEqual(["Name the product in the header."]);
      expect(await shown()).toEqual({ open: [], blocking: 0 });
    });

    it("left behind by a one-line rewrite is answered by the next regeneration", async () => {
      const { a } = await emails();
      await comment(a, "preheader", "Shorter pre-header.");
      await comment(a, "header", "Name the product in the header.");
      model();
      await regenerate({ kind: "field", touchpointKey: a.touchpointKey, variantKey: a.variantKey, path: "preheader" });
      expect(await shown()).toEqual({ open: ["Name the product in the header."], blocking: 1 });

      const ai = model();
      await regenerate();

      expect(ai.fed()).toEqual(["Name the product in the header."]);
      expect(await shown()).toEqual({ open: [], blocking: 0 });
    });
  });

  describe("a comment on one line", () => {
    it("stays open when that line was edited by hand, which locks it against the AI", async () => {
      const { a } = await emails();
      await m.copy.saveCopyLine({ contentItemId: a.id, versionId: a.currentVersionId!, path: "preheader", text: "A pre-header a person wrote" });
      const { a: edited } = await emails();
      await comment(edited, "preheader", "Shorter pre-header.");
      await comment(edited, "header", "Name the product in the header.");
      const ai = model();

      await regenerate();

      expect(ai.fed().sort()).toEqual(["Name the product in the header.", "Shorter pre-header."]);
      expect(await shown()).toEqual({ open: ["Shorter pre-header."], blocking: 1 });
    });

    it("stays open when the model returns that line unchanged", async () => {
      const { a } = await emails();
      await comment(a, "body.closing", "Close on the trial.");
      await comment(a, "header", "Name the product in the header.");
      const ai = model();

      await regenerate();

      expect(ai.fed().sort()).toEqual(["Close on the trial.", "Name the product in the header."]);
      expect(await shown()).toEqual({ open: ["Close on the trial."], blocking: 1 });
    });
  });

  it("leaves a whole-item comment open when the model returns the same copy", async () => {
    model(["a", "b"], { same: true });
    await regenerate();
    const { a } = await emails();
    await comment(a, undefined, "Warmer overall.");
    model(["a", "b"], { same: true });

    await regenerate();

    expect(await shown()).toEqual({ open: ["Warmer overall."], blocking: 1 });
  });
});
