import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { asLegacyCampaign } from "./legacy-campaign";

/**
 * One-line rewrites on Early Renewal, where Main and DP share a regeneration
 * group. The provider answers each send with the copywriters' approved cells
 * plus a DP sibling for each.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-field-group-"));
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
  jobs: typeof import("@/server/jobs/runner");
  examples: typeof import("@/server/db/examples/early-renewal");
};
let m: Mods;
let userId = "";
let campaignId = "";
let openingSuffix = "";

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
    jobs: await import("@/server/jobs/runner"),
    examples: await import("@/server/db/examples/early-renewal"),
  };
  const auth = await import("@/server/auth");
  const [u] = await m.db
    .insert(m.schema.users)
    .values({ email: "r@fg.test", name: "retention", role: "retention", passwordHash: await auth.hashPassword("test1234") })
    .returning();
  userId = u.id;
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId,
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);

  const [ws] = await m.db.insert(m.schema.workstreams).values({ name: "NordVPN retention", slug: "nordvpn-retention" }).returning();
  await m.db.insert(m.schema.disclaimers).values({
    id: "disc-auto-renew-v1",
    label: "Standard auto-renewal",
    text: "Services are subscription based and will automatically renew unless canceled.",
  });
  const form = new FormData();
  form.set("name", "Field group");
  form.set("workstreamId", ws.id);
  const created = await m.campaigns.createCampaign(form);
  if (!created.ok) throw new Error(created.error);
  campaignId = (await m.campaigns.listCampaigns())[0].id;
  await asLegacyCampaign(m.db, m.schema, campaignId);
  await m.campaigns.saveBrief(campaignId, m.examples.earlyRenewalBrief());
  await m.campaigns.moveCampaign(campaignId, "VISUALS");
  await m.campaigns.moveCampaign(campaignId, "PREVIEW");

  m.aiSeam.__setProviderForTests({
    name: "fake:gold",
    available: () => true,
    async generate(request: import("@/server/ai/provider").GenerateRequest) {
      const wanted = new Set(request.targetTouchpointKeys ?? []);
      const cells = m.examples.earlyRenewalCells
        .filter((c) => wanted.has(c.touchpointKey))
        .flatMap((c) => {
          const main = {
            touchpointId: c.touchpointKey,
            axisValues: c.axisValues,
            angle: "as approved",
            email: { ...c.email!, body: { ...c.email!.body, opening: `${c.email!.body.opening}${openingSuffix}` } },
            notifications: {
              modalBody: "", slideUpBody: "", pushTitle: "", pushBody: "", modalTitle: "",
              modalCtaLabel: "", contentCardTitle: "", contentCardBody: "", ...c.notifications,
            },
            notes: [],
          };
          const dp = {
            ...main,
            axisValues: c.axisValues.map((a) => (a.axisId === "pricing" ? { ...a, valueId: "dp" } : a)),
            email: { ...main.email, body: { ...main.email.body, offerLine: "", closing: "Get a special deal on a 2-year plan!" } },
          };
          return [main, dp];
        });
      return {
        ok: true,
        pkg: { cells, rationale: "Approved copy, replayed.", changeNotes: [] },
        meta: { model: "fake:gold", promptVersion: "test", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, latencyMs: 1, stopReason: "tool_use" },
      };
    },
  } as never);

  const first = await run(undefined);
  if (!first.ok) throw new Error(first.detail);
});

async function run(scope: import("@/server/ai/scope").GenerationScope | undefined, instruction?: string) {
  const queued = await m.ai.enqueueCopyGeneration({ campaignId, scope, instruction });
  if (!queued.ok) return { ok: false as const, detail: queued.detail };
  await m.jobs.runJob(queued.jobId);
  const status = await m.ai.generationJob(queued.jobId);
  if (!status?.result) throw new Error(`job ended without a result: ${status?.lastError}`);
  return status.result;
}

const emailAt = async (variantKey: string) =>
  (await m.copy.itemsForCampaign(campaignId)).find(
    (i) => i.touchpointKey === "er2" && i.channel === "email" && i.variantKey === variantKey,
  )!;

const MAIN = "pricing=main|vertical=a";
const DP = "pricing=dp|vertical=a";

describe("rewriting one line of an email in a shared-row group", () => {
  it("rewrites Main's opening when the DP sibling has a line a person typed", async () => {
    const dp = await emailAt(DP);
    const payload = structuredClone(dp.version!.payload);
    if (payload.channel !== "email") throw new Error("expected an email");
    payload.body.closing.text = "A closing a person typed on DP";
    await m.copy.saveCopyVersion({ contentItemId: dp.id, payload });

    openingSuffix = " Warmer now.";
    const result = await run({ kind: "field", touchpointKey: "er2", variantKey: MAIN, path: "body.opening" }, "warmer");
    if (!result.ok) throw new Error(result.detail);

    const main = (await emailAt(MAIN)).version!.payload;
    if (main.channel !== "email") throw new Error("expected an email");
    expect(main.body.opening.text).toMatch(/ Warmer now\.$/);
    const dpAfter = (await emailAt(DP)).version!.payload;
    if (dpAfter.channel !== "email") throw new Error("expected an email");
    expect(dpAfter.body.closing.text).toBe("A closing a person typed on DP");
  });

  it.each(["__proto__", "constructor", "toString"])("refuses the path %s, which names no line, and changes nothing", async (path) => {
    const before = (await emailAt(MAIN)).currentVersionId;
    const result = await run({ kind: "field", touchpointKey: "er2", variantKey: MAIN, path });
    expect(result).toMatchObject({ ok: false, detail: "This line isn't in the email, so it cannot be rewritten." });
    expect((await emailAt(MAIN)).currentVersionId).toBe(before);
  });
});
