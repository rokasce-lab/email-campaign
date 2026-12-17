import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { asLegacyCampaign } from "./legacy-campaign";

/**
 * A whole Early Renewal run, end to end, with a provider that answers each
 * send with the copywriters' approved cells. This is the regression check for
 * the shape the pipeline produces: 34 items, sequential sends that saw the
 * earlier ones, shared rows aligned across variants, derived notifications,
 * guardrails clean, progress reported — everything the live run is judged on,
 * without the gateway.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-shape-"));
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
  report: typeof import("@/lib/copy-report");
  scope: typeof import("@/server/ai/scope");
};
let m: Mods;
const ids: Record<string, string> = {};
let campaignId = "";
const requests: import("@/server/ai/provider").GenerateRequest[] = [];

async function actAs(role: "retention" | "copywriter") {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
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
    jobs: await import("@/server/jobs/runner"),
    examples: await import("@/server/db/examples/early-renewal"),
    report: await import("@/lib/copy-report"),
    scope: await import("@/server/ai/scope"),
  };
  const auth = await import("@/server/auth");
  const hash = await auth.hashPassword("test1234");
  for (const [role, email] of [["retention", "r@s.test"], ["copywriter", "c@s.test"]] as const) {
    const [u] = await m.db.insert(m.schema.users).values({ email, name: role, role, passwordHash: hash }).returning();
    ids[role] = u.id;
  }
  const [ws] = await m.db.insert(m.schema.workstreams).values({ name: "NordVPN retention", slug: "nordvpn-retention" }).returning();
  ids.workstream = ws.id;
  await m.db.insert(m.schema.disclaimers).values({
    id: "disc-auto-renew-v1",
    label: "Standard auto-renewal",
    text: "Services are subscription based and will automatically renew unless canceled.",
  });
  const registry = await import("@/server/templates/registry");
  const { eq } = await import("drizzle-orm");
  for (const key of registry.TEMPLATE_KEYS) {
    const [def] = await m.db.insert(m.schema.templateDefinitions).values({ key, name: registry.TEMPLATES[key].name }).returning();
    const [v] = await m.db.insert(m.schema.templateVersions).values({
      templateDefinitionId: def.id, versionNo: 1, slotSchema: registry.TEMPLATES[key].slotSchema,
      sourceRef: `layouts/${key}.hbs`, sourceHash: registry.templateSourceHash(),
    }).returning();
    await m.db.update(m.schema.templateDefinitions).set({ currentVersionId: v.id }).where(eq(m.schema.templateDefinitions.id, def.id));
  }

  await actAs("retention");
  const form = new FormData();
  form.set("name", "Shape run");
  form.set("workstreamId", ids.workstream);
  const created = await m.campaigns.createCampaign(form);
  if (!created.ok) throw new Error(created.error);
  campaignId = (await m.campaigns.listCampaigns())[0].id;
  await asLegacyCampaign(m.db, m.schema, campaignId);
  await m.campaigns.saveBrief(campaignId, m.examples.earlyRenewalBrief());
  await m.campaigns.moveCampaign(campaignId, "VISUALS");
  await m.campaigns.moveCampaign(campaignId, "PREVIEW");
  expect(await m.copy.itemsForCampaign(campaignId)).toHaveLength(34);

  // The provider: for each send asked, the copywriters' A and B cells plus a
  // DP sibling for each — same subject and header, a body with no price. The
  // DP subject is deliberately *wrong* so the reconciliation has something to fix.
  m.aiSeam.__setProviderForTests({
    name: "fake:gold",
    available: () => true,
    async generate(request: import("@/server/ai/provider").GenerateRequest) {
      requests.push(request);
      const wanted = new Set(request.targetTouchpointKeys ?? []);
      const cells = m.examples.earlyRenewalCells
        .filter((c) => wanted.has(c.touchpointKey))
        .flatMap((c) => {
          const main = {
            touchpointId: c.touchpointKey,
            axisValues: c.axisValues,
            angle: "as approved",
            email: c.email,
            notifications: {
              modalBody: "", slideUpBody: "", pushTitle: "", pushBody: "", modalTitle: "",
              modalCtaLabel: "", contentCardTitle: "", contentCardBody: "", ...c.notifications,
            },
            notes: [{ fieldPath: "header", kind: "rationale", text: "Kept the approved header." }],
          };
          const dp = {
            ...main,
            axisValues: c.axisValues.map((a) => (a.axisId === "pricing" ? { ...a, valueId: "dp" } : a)),
            email: {
              ...c.email!,
              subjectOptions: ["A DP subject that must not survive"],
              body: { ...c.email!.body, offerLine: "", closing: "Get a special deal on a 2-year plan!" },
            },
          };
          return [main, dp];
        });
      return {
        ok: true,
        pkg: { cells, rationale: "Approved copy, replayed.", changeNotes: [] },
        meta: { model: "fake:gold", promptVersion: "system@v4+tooluse", inputTokens: 1000, outputTokens: 900, cacheReadTokens: 800, latencyMs: 5, stopReason: "tool_use" },
      };
    },
  } as never);
});

describe("a whole Early Renewal run", () => {
  it("writes all 34 items with no blocking findings and reports progress per send", async () => {
    await actAs("retention");
    const queued = await m.ai.enqueueCopyGeneration({ campaignId });
    if (!queued.ok) throw new Error(queued.detail);
    await m.jobs.runJob(queued.jobId);
    const status = await m.ai.generationJob(queued.jobId);
    expect(status?.status).toBe("done");
    const r = status!.result!;
    if (!r.ok) throw new Error(r.detail);
    expect(r.itemsWritten).toBe(34);
    expect(r.missingCells).toEqual([]);
    expect(r.blocking).toBe(0);
    expect(r.reconciled).toBeGreaterThan(0);
    expect(status!.progress?.chunkCount).toBe(4);
    expect(status!.progress?.chunksDone).toHaveLength(4);
    expect(status!.progress?.phase).toBe("saving");
  });

  it("ran the sends in order, each seeing what the earlier ones said", () => {
    expect(requests.map((r) => r.targetTouchpointKeys?.[0])).toEqual(["er1", "er2", "er3", "er4"]);
    const second = requests[1].otherSends!;
    const er1 = second.find((o) => o.touchpointKey === "er1")!;
    expect(er1.state).toBe("written_this_run");
    expect(er1.cells.map((c) => c.subject)).toContain("Renew early and save — limited-time deal");
    expect(second.find((o) => o.touchpointKey === "er3")!.state).toBe("unwritten");
    expect(requests[0].exemplars).toEqual([]);
  });

  it("produced the copywriters' shape: short bodies, no bullets, distinct subjects per vertical", async () => {
    const items = await m.copy.itemsForCampaign(campaignId);
    const emails = items.filter((i) => i.channel === "email").map((i) => i.version!.payload);
    const shape = m.report.shapeReport(emails);
    expect(shape.emails).toBe(16);
    expect(shape.bodyWords.min).toBeGreaterThanOrEqual(20);
    expect(shape.bodyWords.max).toBeLessThanOrEqual(60);
    expect(shape.withBullets).toBe(0);
    for (const vertical of ["a", "b"]) {
      const subjects = items
        .filter((i) => i.channel === "email" && i.variantKey === `pricing=main|vertical=${vertical}`)
        .map((i) => (i.version!.payload.channel === "email" ? i.version!.payload.subjectOptions[0].text : ""));
      expect(new Set(subjects).size).toBe(4);
    }
  });

  it("aligned the shared rows across Main and DP and kept the price out of DP", async () => {
    const items = await m.copy.itemsForCampaign(campaignId);
    const at = (variantKey: string) => items.find((i) => i.touchpointKey === "er1" && i.channel === "email" && i.variantKey === variantKey)!.version!.payload;
    const main = at("pricing=main|vertical=a");
    const dp = at("pricing=dp|vertical=a");
    if (main.channel !== "email" || dp.channel !== "email") throw new Error("expected emails");
    expect(dp.subjectOptions[0].text).toBe(main.subjectOptions[0].text);
    expect(dp.header.text).toBe(main.header.text);
    expect(dp.preheader.text).toBe(main.preheader.text);
    expect(m.report.bodyText(dp)).not.toContain("$");
    expect(m.report.bodyText(main)).toContain("$4.89/month");
  });

  it("derived the push title the way the copywriter did", async () => {
    const items = await m.copy.itemsForCampaign(campaignId);
    const push = items.find((i) => i.touchpointKey === "er1" && i.channel === "push" && i.variantKey === "vertical=a")!.version!.payload;
    if (push.channel !== "push") throw new Error("expected push");
    expect(push.title.text).toBe("Renew early and save");
    expect(push.title.source).toBe("derived");
  });

  it("scopes a single email's regeneration to its shared-row group and notifications", async () => {
    const brief = m.examples.earlyRenewalBrief();
    const items = await m.copy.itemsForCampaign(campaignId);
    const email = items.find((i) => i.touchpointKey === "er2" && i.channel === "email" && i.variantKey === "pricing=main|vertical=a")!;
    const group = m.scope.regenGroupFor(brief, email);
    expect(group).toEqual({ vertical: "a" });
    const scoped = m.scope.itemsForScope(brief, items, { kind: "emailGroup", touchpointKey: "er2", groupTuple: group });
    expect(scoped.map((i) => `${i.channel}:${i.variantKey}`).sort()).toEqual([
      "email:pricing=dp|vertical=a",
      "email:pricing=main|vertical=a",
      "push:vertical=a",
      "slide_up:vertical=a",
    ]);
  });

  it("regenerates one send without touching the others", async () => {
    const before = await m.copy.itemsForCampaign(campaignId);
    const untouched = before.find((i) => i.touchpointKey === "er1" && i.channel === "email")!.currentVersionId;
    await actAs("retention");
    const queued = await m.ai.enqueueCopyGeneration({ campaignId, scope: { kind: "touchpoint", touchpointKey: "er3" } });
    if (!queued.ok) throw new Error(queued.detail);
    await m.jobs.runJob(queued.jobId);
    const status = await m.ai.generationJob(queued.jobId);
    const r = status!.result!;
    if (!r.ok) throw new Error(r.detail);
    expect(r.itemsWritten).toBe(8); // 4 emails + 2 push + 2 modal
    const after = await m.copy.itemsForCampaign(campaignId);
    expect(after.find((i) => i.touchpointKey === "er1" && i.channel === "email")!.currentVersionId).toBe(untouched);
    expect(after.filter((i) => i.touchpointKey === "er3").every((i) => i.version?.versionNo === 2)).toBe(true);
  });
});
