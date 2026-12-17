import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DraftEmail } from "@/lib/schemas/copy-draft";
import type { GenerateRequest, GenerateResult } from "@/server/ai/provider";
import { asLegacyCampaign } from "./legacy-campaign";

/**
 * "Revise with comments" after a person edited a line once: the edit is theirs
 * and survives the revision, whatever the model would have written there.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-revise-edits-"));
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
  ai: typeof import("@/server/actions/ai");
  aiSeam: typeof import("@/server/ai");
  auth: typeof import("@/server/auth");
  jobs: typeof import("@/server/jobs/runner");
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

const packageOf = (email: DraftEmail) => ({
  cells: [
    {
      touchpointId: "t1",
      axisValues: [
        { axisId: "variant", valueId: "a" },
        { axisId: "sequence", valueId: "main" },
      ],
      angle: "Privacy-first family safety",
      email,
      notifications: {},
      notes: [],
    },
  ],
  rationale: "",
  changeNotes: [],
});

/** A model that rewrites every line it may, and returns locked lines as it was told them. */
async function obedientRewriter(request: GenerateRequest): Promise<GenerateResult> {
  const { heypoloDraftEmail } = await import("./fixtures");
  const email = heypoloDraftEmail();
  const lockedText = (suffix: string) => request.lockedFields.find((l) => l.path.endsWith(`.${suffix}`))?.text;
  email.preheader = lockedText("preheader") ?? "A pre-header the model rewrote";
  email.header = lockedText("header") ?? "A header the model rewrote";
  email.body.opening = lockedText("body.opening") ?? "An opening the model rewrote";
  return ok(packageOf(email));
}

const emailNow = async () => {
  const [item] = await m.copy.itemsForCampaign(campaignId);
  const payload = item.version!.payload;
  if (payload.channel !== "email") throw new Error("unexpected channel");
  return { item, payload };
};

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
    ["retention", "r@revise.test"],
    ["copywriter", "c@revise.test"],
    ["admin", "a@revise.test"],
  ] as const) {
    const [u] = await m.db.insert(m.schema.users).values({ email, name: role, role, passwordHash: hash }).returning();
    ids[role] = u.id;
  }
  const [ws] = await m.db.insert(m.schema.workstreams).values({ name: "Revise", slug: "revise" }).returning();
  const { HEYPOLO_DISCLAIMER, heypoloFacts } = await import("./fixtures");
  await m.db.insert(m.schema.disclaimers).values({
    id: "disc-3p-tool-first-year-v4",
    label: "Third-party tool, first year pricing",
    text: HEYPOLO_DISCLAIMER,
  });

  await actAs("retention");
  const form = new FormData();
  form.set("name", "Revise Test");
  form.set("workstreamId", ws.id);
  const created = await m.campaigns.createCampaign(form);
  if (!created.ok) throw new Error(created.error);
  campaignId = (await m.campaigns.listCampaigns())[0].id;
  await asLegacyCampaign(m.db, m.schema, campaignId);
  const { briefPayload } = await import("@/lib/schemas/brief");
  await m.campaigns.saveBrief(
    campaignId,
    briefPayload.parse({
      campaignName: "Revise Test",
      promotedAction: "Try HeyPolo",
      mainTg: "Families",
      valueForTg: "Safety without surveillance",
      mainMessage: "Privacy-first family safety",
      templateKey: "bullets+none",
      facts: heypoloFacts,
      matrix: { channels: ["email"], variants: ["A"], sequences: ["main"] },
    }),
  );
  await m.campaigns.moveCampaign(campaignId, "VISUALS");
  await m.campaigns.moveCampaign(campaignId, "PREVIEW");
  await m.copy.createContentItems(campaignId);

});

describe("revise with comments on copy a person wrote", () => {
  it("keeps every line written by hand in one save, though no earlier version existed", async () => {
    await actAs("admin");
    const { heypoloEmail } = await import("./fixtures");
    const [item] = await m.copy.itemsForCampaign(campaignId);
    expect(item.currentVersionId).toBeNull();
    const { blankPayload } = await import("@/lib/schemas/blank");
    const written = blankPayload("email");
    const typed = heypoloEmail();
    if (written.channel !== "email" || typed.channel !== "email") throw new Error("unexpected channel");
    written.subjectOptions[0].text = typed.subjectOptions[0].text;
    written.preheader.text = "A pre-header a person wrote once";
    written.header.text = "A header a person wrote once";
    written.body.opening.text = typed.body.opening.text;
    await m.copy.saveCopyVersion({ contentItemId: item.id, payload: written });

    const { item: saved } = await emailNow();
    await m.copy.setItemStatus(saved.id, "changes_requested", {
      body: "Open with the family, not the product.",
      fieldPath: "body.opening",
      versionId: saved.currentVersionId!,
    });

    m.aiSeam.__setProviderForTests({ name: "fake", available: () => true, generate: obedientRewriter } as never);
    const queued = await m.ai.reviseWithComments(campaignId);
    if (!queued.ok) throw new Error(queued.detail);
    await m.jobs.runJob(queued.jobId);
    const job = await m.ai.generationJob(queued.jobId);
    expect(job?.result).toMatchObject({ ok: true });

    const { payload } = await emailNow();
    expect(payload.preheader).toMatchObject({ text: "A pre-header a person wrote once", source: "human", locked: true });
    expect(payload.header).toMatchObject({ text: "A header a person wrote once", source: "human", locked: true });
  });

  it("locks a line a person adds in a later save, such as a new bullet", async () => {
    await actAs("admin");
    const { item, payload } = await emailNow();
    payload.body.bullets.push({
      lead: { text: "Full control.", source: "human", status: "draft", locked: false, lastEditedBy: null, derivedFrom: null },
      text: { text: "Share what you want, when you want.", source: "human", status: "draft", locked: false, lastEditedBy: null, derivedFrom: null },
    });
    await m.copy.saveCopyVersion({ contentItemId: item.id, payload });

    const { payload: saved } = await emailNow();
    expect(saved.body.bullets.at(-1)).toMatchObject({
      lead: { text: "Full control.", source: "human", locked: true },
      text: { text: "Share what you want, when you want.", source: "human", locked: true },
    });
  });
});
