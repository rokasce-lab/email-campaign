import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { headline, percent, sortByResults, type ResultsSummary } from "@/lib/braze-results";
import { describeEvent } from "@/lib/event-labels";

/**
 * Results flowing back: a launched Canvas's totals read from Braze's Canvas
 * summary, kept as a dated row per read, and shown on the campaign and in the
 * example library. Against a fake Braze held in memory; no network.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-braze-results-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");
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

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  results: typeof import("@/server/braze/results");
  client: typeof import("@/server/braze/client");
  action: typeof import("@/server/actions/braze-results");
  admin: typeof import("@/server/actions/admin");
  queue: typeof import("@/server/jobs/queue");
  runner: typeof import("@/server/jobs/runner");
  auth: typeof import("@/server/auth");
};
let m: Mods;
const ids: Record<string, string> = {};

/* --------------------------------------------------------------- fake Braze */

/** Braze's Canvas summary, in the shape its documentation gives. */
function summaryBody(scale = 1, name = "Renewal 26Q4 flow"): Record<string, unknown> {
  return {
    data: {
      name,
      total_stats: { revenue: 120.5 * scale, conversions: 30 * scale, conversions_by_entry_time: 29 * scale, entries: 1000 * scale },
      variant_stats: {
        "variant-a": { name: "Variant A", revenue: 60, conversions: 20 * scale, conversions_by_entry_time: 19, entries: 500 * scale },
        "variant-b": { name: "Variant B", revenue: 60, conversions: 10 * scale, conversions_by_entry_time: 10, entries: 500 * scale },
      },
      step_stats: {
        "step-1": {
          name: "Main email",
          revenue: 100,
          conversions: 25 * scale,
          conversions_by_entry_time: 24,
          messages: {
            email: [
              { sent: 600 * scale, delivered: 590 * scale, opens: 400 * scale, unique_opens: 300 * scale, clicks: 80 * scale, unique_clicks: 60 * scale, unsubscribes: 3 * scale, bounces: 10 * scale },
              { sent: 400 * scale, delivered: 390 * scale, opens: 200 * scale, unique_opens: 150 * scale, clicks: 40 * scale, unique_clicks: 30 * scale, unsubscribes: 2 * scale, bounces: 10 * scale },
            ],
            android_push: [{ sent: 200 * scale, opens: 20 * scale, influenced_opens: 25 * scale, bounces: 1 * scale }],
          },
        },
        "step-2": { name: "Wait a day", revenue: 0, conversions: 5 * scale, conversions_by_entry_time: 5 },
      },
    },
    message: "success",
  };
}

type FakeCanvas = {
  name: string;
  draft: boolean;
  firstEntry: string | null;
  lastEntry: string | null;
  /** What the next summary reads answer: a body, or a failure. */
  summary: () => { status: number; body: Record<string, unknown> };
};
const fake = {
  canvases: new Map<string, FakeCanvas>(),
  calls: [] as URL[],
};

function fakeFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input);
  fake.calls.push(url);
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  const c = fake.canvases.get(`${url.host}/${url.searchParams.get("canvas_id")}`);
  switch (`${init?.method ?? "GET"} ${url.pathname}`) {
    case "GET /canvas/details":
      return c
        ? json({ name: c.name, draft: c.draft, archived: false, first_entry: c.firstEntry, last_entry: c.lastEntry, steps: [] })
        : json({ message: "Canvas not found" }, 404);
    case "GET /canvas/data_summary": {
      if (!c) return json({ message: "Canvas not found" }, 404);
      const r = c.summary();
      return json(r.body, r.status);
    }
  }
  return json({ message: `unexpected ${url.pathname}` }, 500);
}

const UAT = "rest.fra-02.braze.eu";
const PROD = "rest.iad-01.braze.com";
const at = (iso: string) => new Date(iso);
const summaryCalls = () => fake.calls.filter((u) => u.pathname === "/canvas/data_summary");

/* ------------------------------------------------------------------- set-up */

async function actAs(role: "developer" | "copywriter" | "admin") {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

async function newCampaign(name: string, status: "OUTPUT" | "DONE" | "DETAILS" = "DONE"): Promise<string> {
  const [c] = await m.db
    .insert(m.schema.campaigns)
    .values({ workstreamId: ids.workstream, name, slug: `${name.toLowerCase()}-${randomBytes(3).toString("hex")}`, status, ownerUserId: ids.admin })
    .returning();
  return c.id;
}

async function link(campaignId: string, target: "uat" | "production", canvasId: string, canvas: Partial<FakeCanvas> = {}) {
  const config = m.client.brazeConfig(target);
  if (!config || "error" in config) throw new Error("Braze isn't set up in the test");
  await m.db.insert(m.schema.brazeCanvases).values({
    campaignId,
    workspace: config.workspaceId,
    canvasId,
    canvasName: canvas.name ?? "Renewal 26Q4 flow",
    linkedAt: new Date(),
  });
  fake.canvases.set(`${new URL(config.endpoint).host}/${canvasId}`, {
    name: "Renewal 26Q4 flow",
    draft: false,
    firstEntry: "2026-12-10T09:00:00.000Z",
    lastEntry: "2026-12-14T18:00:00.000Z",
    summary: () => ({ status: 200, body: summaryBody() }),
    ...canvas,
  });
}

const rowsOf = (campaignId: string) =>
  m.db.select().from(m.schema.brazeResults).where(eq(m.schema.brazeResults.campaignId, campaignId)).all();

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    results: await import("@/server/braze/results"),
    client: await import("@/server/braze/client"),
    action: await import("@/server/actions/braze-results"),
    admin: await import("@/server/actions/admin"),
    queue: await import("@/server/jobs/queue"),
    runner: await import("@/server/jobs/runner"),
    auth: await import("@/server/auth"),
  };
  const hash = await m.auth.hashPassword("test1234");
  for (const role of ["admin", "developer", "copywriter"] as const) {
    const [u] = await m.db.insert(m.schema.users).values({ email: `${role}@results.test`, name: role, role, passwordHash: hash }).returning();
    ids[role] = u.id;
  }
  const [ws] = await m.db.insert(m.schema.workstreams).values({ name: "Renewal", slug: "renewal" }).returning();
  ids.workstream = ws.id;
});

beforeEach(() => {
  vi.stubEnv("BRAZE_RESULTS", "results-enabled");
  vi.stubEnv("BRAZE_RESULTS_INTERVAL_SECONDS", "");
  vi.stubEnv("BRAZE_API_KEY", "uat-key");
  vi.stubEnv("BRAZE_REST_ENDPOINT", `https://${UAT}`);
  vi.stubEnv("BRAZE_WORKSPACE_NAME", "Braze UAT");
  vi.stubEnv("BRAZE_PROD_API_KEY", "");
  vi.stubEnv("BRAZE_PROD_REST_ENDPOINT", "");
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  fake.calls = [];
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/* -------------------------------------------------------------------- tests */

describe("reading Braze's Canvas summary", () => {
  it("keeps the totals, each variant and each step's counts per channel, adding a step's messages together", () => {
    const parsed = m.results.parseCanvasSummary(summaryBody());
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.part.canvasName).toBe("Renewal 26Q4 flow");
    expect(parsed.part.total).toEqual({ entries: 1000, conversions: 30 });
    expect(parsed.part.variants).toEqual([
      { id: "variant-a", name: "Variant A", entries: 500, conversions: 20 },
      { id: "variant-b", name: "Variant B", entries: 500, conversions: 10 },
    ]);
    expect(parsed.part.steps[0]).toMatchObject({ id: "step-1", name: "Main email", conversions: 25 });
    expect(parsed.part.steps[0].messages.email).toMatchObject({ sent: 1000, delivered: 980, unique_opens: 450, unique_clicks: 90, unsubscribes: 5 });
    expect(parsed.part.steps[0].messages.android_push).toEqual({ sent: 200, opens: 20, influenced_opens: 25, bounces: 1 });
    // A step that sends nothing, such as a delay, has no channels.
    expect(parsed.part.steps[1]).toEqual({ id: "step-2", name: "Wait a day", conversions: 5, messages: {} });
  });

  it("keeps counts only: anything in a message that is not a number is left out", () => {
    const body = summaryBody();
    const step = (body.data as { step_stats: Record<string, { messages: { email: Array<Record<string, unknown>> } }> }).step_stats["step-1"];
    step.messages.email[0].recipient = "someone@example.com";
    step.messages.email[0].note = { nested: 1 };
    const parsed = m.results.parseCanvasSummary(body);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(JSON.stringify(parsed.part)).not.toContain("someone@example.com");
    expect(Object.keys(parsed.part.steps[0].messages.email)).not.toContain("note");
  });

  it("refuses an answer that is not a whole summary", () => {
    expect(m.results.parseCanvasSummary({ message: "series range must be greater than 0 and less than 14" })).toEqual({
      error: 'Braze answered "series range must be greater than 0 and less than 14"',
    });
    expect(m.results.parseCanvasSummary({ message: "success" })).toEqual({ error: "Braze's answer had no summary in it" });
    expect(m.results.parseCanvasSummary({ data: { name: "x" }, message: "success" })).toEqual({ error: "Braze's answer had no summary in it" });
  });

  it("works out the rates people compare, unique opens and clicks per delivered email", () => {
    const parsed = m.results.parseCanvasSummary(summaryBody());
    if ("error" in parsed) throw new Error(parsed.error);
    const summary: ResultsSummary = { ...parsed.part, from: "", to: "", windows: 1, lastEntry: null };
    const h = headline(summary);
    expect(h).toMatchObject({ entries: 1000, conversions: 30, sent: 1200, delivered: 980, opens: 450, clicks: 90, unsubscribes: 5 });
    expect(h.conversionRate).toBeCloseTo(0.03);
    expect(h.openRate).toBeCloseTo(450 / 980);
    expect(h.clickRate).toBeCloseTo(90 / 980);
    expect(h.leader).toEqual({ name: "Variant A", rate: 0.04 });
    expect(percent(h.conversionRate)).toBe("3.0%");
    expect(percent(h.openRate)).toBe("46%");
    expect(percent(null)).toBe("—");
  });

  it("names no leading variant on a tie or with one variant, and no email rates without email", () => {
    const base: ResultsSummary = { canvasName: "x", from: "", to: "", windows: 1, lastEntry: null, total: { entries: 10, conversions: 1 }, variants: [], steps: [] };
    const tie = headline({
      ...base,
      variants: [
        { id: "a", name: "A", entries: 5, conversions: 1 },
        { id: "b", name: "B", entries: 5, conversions: 1 },
      ],
    });
    expect(tie.leader).toBeNull();
    expect(headline({ ...base, variants: [{ id: "a", name: "A", entries: 5, conversions: 1 }] }).leader).toBeNull();
    const push = headline({ ...base, steps: [{ id: "s", name: "Push", conversions: 0, messages: { ios_push: { sent: 40, direct_opens: 4 } } }] });
    expect(push).toMatchObject({ sent: 40, delivered: null, opens: null, clicks: null, openRate: null, clickRate: null });
  });

  it("asks for at most 14 days at a time, back to the first entry, and no further than six parts", () => {
    const end = at("2026-12-21T12:00:00.000Z");
    expect(m.results.windowsFor(at("2026-12-18T12:00:00.000Z"), end)).toEqual([{ endingAt: end, length: 3 }]);
    expect(m.results.windowsFor(at("2026-12-01T12:00:00.000Z"), end).map((w) => [w.endingAt.toISOString(), w.length])).toEqual([
      ["2026-12-21T12:00:00.000Z", 14],
      ["2026-12-07T12:00:00.000Z", 6],
    ]);
    // A part of a day is a day.
    expect(m.results.windowsFor(at("2026-12-21T09:00:00.000Z"), end)).toEqual([{ endingAt: end, length: 1 }]);
    expect(m.results.windowsFor(at("2026-01-01T00:00:00.000Z"), end)).toHaveLength(6);
  });

  it("adds summaries of consecutive spans, matching variants and steps by Braze's id", () => {
    const one = m.results.parseCanvasSummary(summaryBody(1, "Old name"));
    const two = m.results.parseCanvasSummary(summaryBody(2));
    if ("error" in one || "error" in two) throw new Error("unparsed");
    const added = m.results.addParts([one.part, two.part]);
    expect(added.canvasName).toBe("Renewal 26Q4 flow");
    expect(added.total).toEqual({ entries: 3000, conversions: 90 });
    expect(added.variants.find((v) => v.id === "variant-b")).toEqual({ id: "variant-b", name: "Variant B", entries: 1500, conversions: 30 });
    expect(added.steps.find((s) => s.id === "step-1")?.messages.email.sent).toBe(3000);
  });
});

describe("refreshing a campaign's results", () => {
  it("does nothing at all while the switch is off", async () => {
    vi.stubEnv("BRAZE_RESULTS", "");
    const id = await newCampaign("Switched_Off");
    await link(id, "uat", "canvas-off");
    expect(await m.results.refreshResults(id)).toMatchObject({ ok: false, reason: "off" });
    expect(await m.results.refreshDueResults()).toMatchObject({ ok: false });
    expect(fake.calls).toEqual([]);
    expect(rowsOf(id)).toEqual([]);
  });

  it("never asks Braze about a campaign with no linked Canvas", async () => {
    const id = await newCampaign("No_Canvas");
    expect(await m.results.refreshResults(id)).toEqual({
      ok: false,
      reason: "no-canvas",
      message: "No Canvas is linked to this campaign, so there are no results to read.",
    });
    expect(fake.calls).toEqual([]);
    expect(rowsOf(id)).toEqual([]);
    expect(await m.results.resultsView(id)).toEqual({ latest: null, reads: 0, linked: false });
  });

  it("reads nothing from a Canvas that is still a draft, or that nobody has entered", async () => {
    const draft = await newCampaign("Draft_Canvas");
    await link(draft, "uat", "canvas-draft", { draft: true, firstEntry: null, lastEntry: null });
    expect(await m.results.refreshResults(draft)).toMatchObject({ ok: false, reason: "not-launched" });
    const empty = await newCampaign("Nobody_Entered");
    await link(empty, "uat", "canvas-empty", { firstEntry: null, lastEntry: null });
    expect(await m.results.refreshResults(empty)).toMatchObject({ ok: false, reason: "no-entries" });
    expect(summaryCalls()).toEqual([]);
    expect([...rowsOf(draft), ...rowsOf(empty)]).toEqual([]);
  });

  it("keeps a dated row with the summary, asking for the step and variant breakdowns", async () => {
    const id = await newCampaign("First_Read");
    await link(id, "uat", "canvas-1");
    const now = at("2026-12-15T10:00:00.000Z");
    const out = await m.results.refreshResults(id, now);
    expect(out).toMatchObject({ ok: true, workspace: "Braze UAT", headline: { entries: 1000, conversions: 30 } });
    const [call] = summaryCalls();
    expect(Object.fromEntries(call.searchParams)).toEqual({
      canvas_id: "canvas-1",
      ending_at: "2026-12-15T10:00:00.000Z",
      // Five days and an hour: a part of a day is a day.
      length: "6",
      include_variant_breakdown: "true",
      include_step_breakdown: "true",
    });
    const rows = rowsOf(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ canvasId: "canvas-1", workspaceName: "Braze UAT", readAt: now });
    expect(rows[0].summary).toMatchObject({
      canvasName: "Renewal 26Q4 flow",
      from: "2026-12-10T09:00:00.000Z",
      to: "2026-12-15T10:00:00.000Z",
      windows: 1,
      lastEntry: "2026-12-14T18:00:00.000Z",
      total: { entries: 1000, conversions: 30 },
    });
    // Revenue was in Braze's answer; only the counts the app shows are kept.
    expect(JSON.stringify(rows[0].summary)).not.toContain("revenue");
  });

  it("reads a Canvas that ran longer than 14 days in parts and adds them up", async () => {
    const id = await newCampaign("Long_Runner");
    await link(id, "uat", "canvas-long", { firstEntry: "2026-11-25T10:00:00.000Z" });
    const out = await m.results.refreshResults(id, at("2026-12-15T10:00:00.000Z"));
    expect(out).toMatchObject({ ok: true, headline: { entries: 2000, conversions: 60 } });
    expect(summaryCalls().map((u) => [u.searchParams.get("ending_at"), u.searchParams.get("length")])).toEqual([
      ["2026-12-15T10:00:00.000Z", "14"],
      ["2026-12-01T10:00:00.000Z", "6"],
    ]);
    expect(rowsOf(id)[0].summary).toMatchObject({ windows: 2, from: "2026-11-25T10:00:00.000Z" });
  });

  it("reads production's Canvas when the campaign is linked in both workspaces", async () => {
    vi.stubEnv("BRAZE_PROD_API_KEY", "prod-key");
    vi.stubEnv("BRAZE_PROD_REST_ENDPOINT", `https://${PROD}`);
    const id = await newCampaign("Both_Workspaces");
    await link(id, "uat", "canvas-uat");
    await link(id, "production", "canvas-prod");
    expect(await m.results.refreshResults(id, at("2026-12-15T10:00:00.000Z"))).toMatchObject({ ok: true, workspace: "Braze production" });
    expect(fake.calls.map((u) => u.host)).toEqual([PROD, PROD]);
    expect(rowsOf(id)[0].canvasId).toBe("canvas-prod");
  });

  it("keeps every read, newest first, and a failed read leaves the last one in place with its date", async () => {
    const id = await newCampaign("History");
    await link(id, "uat", "canvas-history");
    const first = at("2026-12-12T08:00:00.000Z");
    const second = at("2026-12-14T08:00:00.000Z");
    await m.results.refreshResults(id, first);
    fake.canvases.get(`${UAT}/canvas-history`)!.summary = () => ({ status: 200, body: summaryBody(2) });
    await m.results.refreshResults(id, second);

    const history = await m.results.resultsHistory(id);
    expect(history.map((r) => [r.readAt, r.summary.total.entries])).toEqual([
      [second, 2000],
      [first, 1000],
    ]);

    // Braze refuses the summary.
    fake.canvases.get(`${UAT}/canvas-history`)!.summary = () => ({ status: 500, body: { message: "Internal error" } });
    expect(await m.results.refreshResults(id, at("2026-12-15T08:00:00.000Z"))).toEqual({
      ok: false,
      reason: "failed",
      message: "Couldn't read the results in Braze UAT: Braze answered HTTP 500: Internal error",
    });
    // Braze answers, but not with a summary.
    fake.canvases.get(`${UAT}/canvas-history`)!.summary = () => ({ status: 200, body: { message: "success" } });
    expect(await m.results.refreshResults(id, at("2026-12-15T09:00:00.000Z"))).toMatchObject({ ok: false, reason: "failed" });
    // Braze can't be reached at all.
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    expect(await m.results.refreshResults(id, at("2026-12-15T10:00:00.000Z"))).toMatchObject({ ok: false, reason: "failed" });

    expect(rowsOf(id)).toHaveLength(2);
    fake.canvases.get(`${UAT}/canvas-history`)!.summary = () => ({ status: 200, body: summaryBody() });
    const view = await m.results.resultsView(id);
    expect(view).toMatchObject({ reads: 2, linked: true, latest: { readAt: second.toISOString(), headline: { entries: 2000 } } });
  });
});

describe("the schedule", () => {
  it("reads the campaigns that are due, skips the ones read lately or finished, and never one without a Canvas", async () => {
    const now = at("2026-12-20T12:00:00.000Z");
    const due = await newCampaign("Sweep_Due");
    await link(due, "uat", "canvas-due");
    const fresh = await newCampaign("Sweep_Fresh");
    await link(fresh, "uat", "canvas-fresh");
    await m.results.refreshResults(fresh, at("2026-12-20T10:00:00.000Z"));
    const finished = await newCampaign("Sweep_Finished");
    await link(finished, "uat", "canvas-finished", { firstEntry: "2026-10-01T09:00:00.000Z", lastEntry: "2026-10-05T09:00:00.000Z" });
    await m.results.refreshResults(finished, at("2026-11-20T10:00:00.000Z"));
    const unlinked = await newCampaign("Sweep_Unlinked");
    fake.calls = [];

    const out = await m.results.refreshDueResults(now);
    if (!out.ok) throw new Error(out.error);
    expect(out.read).toContain(due);
    expect(out.skipped).toEqual(expect.arrayContaining([
      { campaignId: fresh, why: "read recently" },
      { campaignId: finished, why: "finished" },
    ]));
    expect([...out.read, ...out.skipped.map((s) => s.campaignId), ...out.failed.map((f) => f.campaignId)]).not.toContain(unlinked);
    expect(fake.calls.some((u) => u.searchParams.get("canvas_id") === "canvas-fresh")).toBe(false);
    expect(fake.calls.some((u) => u.searchParams.get("canvas_id") === "canvas-finished")).toBe(false);
    expect(rowsOf(due)).toHaveLength(1);
    expect(rowsOf(unlinked)).toEqual([]);
  });

  it("runs as a job on the existing runner, and the job records what it read", async () => {
    const id = await newCampaign("Sweep_Job");
    await link(id, "uat", "canvas-job");
    const { jobId } = await m.queue.enqueue({ type: "braze_results", payload: { reason: "schedule" }, idempotencyKey: "braze_results" });
    await m.runner.runJob(jobId);
    const job = await m.queue.getJob(jobId);
    expect(job?.status).toBe("done");
    expect((job?.result as { read: string[] }).read).toContain(id);
    // The key is free again for the next round.
    expect(job?.idempotencyKey).toBe(`braze_results#${jobId}`);
  });
});

describe("Refresh results on the Output step", () => {
  it("is for the people who work in Braze there, and is written in the activity", async () => {
    const id = await newCampaign("Action_Read", "OUTPUT");
    await link(id, "uat", "canvas-action");
    await actAs("copywriter");
    expect(await m.action.refreshBrazeResults(id)).toMatchObject({ ok: false, message: expect.stringContaining("can't read Braze results") });
    expect(rowsOf(id)).toEqual([]);

    await actAs("developer");
    expect(await m.action.refreshBrazeResults(id)).toMatchObject({ ok: true });
    const events = m.db.select().from(m.schema.events).where(eq(m.schema.events.campaignId, id)).all();
    expect(events.map((e) => [e.type, e.actorId])).toEqual([["braze.results_read", ids.developer]]);
    expect(describeEvent(events[0].type, events[0].payload, "Dev")).toBe("Dev read the Canvas's results from Braze UAT: 1000 entries, 30 conversions");
  });

  it("is refused before Output, without asking Braze", async () => {
    const id = await newCampaign("Action_Early", "DETAILS");
    await link(id, "uat", "canvas-early");
    await actAs("developer");
    expect(await m.action.refreshBrazeResults(id)).toMatchObject({ ok: false, reason: "failed" });
    expect(fake.calls).toEqual([]);
  });
});

describe("results in the example library", () => {
  it("gives each promoted row its campaign's latest results, and sorts by them", async () => {
    const good = await newCampaign("Library_Good");
    const poor = await newCampaign("Library_Poor");
    await link(good, "uat", "canvas-good");
    await link(poor, "uat", "canvas-poor");
    await m.results.refreshResults(poor, at("2026-12-15T10:00:00.000Z"));
    fake.canvases.get(`${UAT}/canvas-good`)!.summary = () => {
      const body = summaryBody();
      (body.data as { total_stats: { conversions: number } }).total_stats.conversions = 90;
      return { status: 200, body };
    };
    await m.results.refreshResults(good, at("2026-12-15T10:00:00.000Z"));

    const brief = { campaignName: "x" } as never;
    const copy = { channel: "email" } as never;
    const row = (label: string, source: "promoted_from_campaign" | "drive_import") => ({
      label,
      source,
      tags: [],
      briefPayload: brief,
      approvedCopyPayload: copy,
      workstreamId: ids.workstream,
    });
    await m.db.insert(m.schema.exampleLibrary).values([
      row("Library_Poor · Main · EMAIL", "promoted_from_campaign"),
      row("Library_Good · Main · EMAIL", "promoted_from_campaign"),
      row("Library_Good · Imported", "drive_import"),
      row("Library_Unread · Main · EMAIL", "promoted_from_campaign"),
    ]);

    await actAs("admin");
    const listed = await m.admin.listExamples();
    const byLabel = new Map(listed.map((e) => [e.label, e.results]));
    expect(byLabel.get("Library_Good · Main · EMAIL")).toMatchObject({ conversionRate: 0.09, readAt: "2026-12-15T10:00:00.000Z" });
    expect(byLabel.get("Library_Poor · Main · EMAIL")?.conversionRate).toBeCloseTo(0.03);
    expect(byLabel.get("Library_Good · Imported")).toBeNull();
    expect(byLabel.get("Library_Unread · Main · EMAIL")).toBeNull();

    const sorted = sortByResults(listed, "conversionRate").map((e) => e.label);
    expect(sorted.slice(0, 2)).toEqual(["Library_Good · Main · EMAIL", "Library_Poor · Main · EMAIL"]);
    expect(sortByResults(listed, "newest")).toEqual(listed);

    vi.stubEnv("BRAZE_RESULTS", "");
    expect((await m.admin.listExamples()).every((e) => e.results === null)).toBe(true);
  });

  it("puts rows without the figure last, in the order they came, and highest first otherwise", () => {
    const r = (id: string, clickRate: number | null) => ({ id, results: { conversionRate: null, clickRate, openRate: null, readAt: "" } });
    const rows = [{ id: "none", results: null }, r("low", 0.01), r("null", null), r("high", 0.2), r("mid", 0.05)];
    expect(sortByResults(rows, "clickRate").map((x) => x.id)).toEqual(["high", "mid", "low", "none", "null"]);
    expect(sortByResults(rows, "openRate").map((x) => x.id)).toEqual(["none", "low", "null", "high", "mid"]);
  });
});
