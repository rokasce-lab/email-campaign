import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { describeEvent } from "@/lib/event-labels";
import { loadMods, seedPeople, type Mods, type Role } from "./exception-campaign";
import { braze, campaignAtOutput, canvasSending, fakeFetch, fakeOperator, operator, resetBraze, resetOperator, signIn } from "./canvas-fakes";

/**
 * "Build draft Canvas" and the route by hand, through the app's actions and
 * its job runner against a real database, with a fake Braze and a fake
 * Operator. The job is run by `runJob`, as the runner would; the runner's
 * poll loop is off.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-canvas-build-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");
process.env.JOB_RUNNER = "off";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
    delete: (name: string) => jar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

let m: Mods;
let ids: Awaited<ReturnType<typeof seedPeople>>;
let actions: typeof import("@/server/actions/braze");
let runner: typeof import("@/server/jobs/runner");
let build: typeof import("@/server/braze/canvas-build");
let workspaceId = "";

const actAs = (role: Role) => signIn(m, ids[role], jar);

beforeAll(async () => {
  m = await loadMods();
  ids = await seedPeople(m);
  actions = await import("@/server/actions/braze");
  runner = await import("@/server/jobs/runner");
  build = await import("@/server/braze/canvas-build");
  const { operatorConnection } = await import("@/server/braze/operator");
  operatorConnection.open = async () => fakeOperator;
  Object.assign(build.buildWait, { firstMs: 1, maxMs: 2, limitMs: 200 });
});

beforeEach(async () => {
  vi.stubEnv("BRAZE_API_KEY", "uat-key");
  vi.stubEnv("BRAZE_REST_ENDPOINT", "https://rest.fra-02.braze.eu");
  vi.stubEnv("BRAZE_WORKSPACE_NAME", "Braze UAT");
  vi.stubEnv("BRAZE_PROD_API_KEY", "");
  vi.stubEnv("BRAZE_OPERATOR_WORKSPACE_ID", "ws-uat");
  vi.stubEnv("BRAZE_CANVAS_BUILD", "build-enabled");
  vi.stubEnv("BRAZE_CANVAS_BY_HAND", "");
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  resetBraze();
  resetOperator();
  const { brazeConfig } = await import("@/server/braze/client");
  const config = brazeConfig("uat");
  if (!config || "error" in config) throw new Error("UAT not configured in the test");
  workspaceId = config.workspaceId;
});

let n = 0;
/** A fresh campaign at Output with its email uploaded; the fake Operator builds `bodies` when it finishes. */
async function ready(builds?: (c: { name: string; body: string }) => Parameters<typeof canvasSending>) {
  const name = `Canvas-Build-${++n}`;
  const c = await campaignAtOutput(m, actAs, name, ids.vpn, workspaceId);
  operator.build = () => {
    const args = builds ? builds({ name, body: c.body }) : ([name, [c.body.replace(/\n\s*/g, " ")]] as Parameters<typeof canvasSending>);
    braze.canvases.set(`canvas-${name}`, canvasSending(...args));
  };
  await actAs("developer");
  return { ...c, name };
}

async function startAndRun(campaignId: string, mode: "build" | "fix" = "build") {
  const started = await actions.buildBrazeCanvas(campaignId, "uat", mode);
  if (!started.ok) throw new Error(started.message);
  await runner.runJob(started.jobId);
  return (await actions.canvasBuild(campaignId, "uat"))!;
}

const eventsOf = async (campaignId: string, type: string) =>
  m.db.query.events.findMany({ where: and(eq(m.schema.events.campaignId, campaignId), eq(m.schema.events.type, type)) });

describe("building the draft Canvas", () => {
  it("is refused, before anything reaches Braze, while switched off", async () => {
    const c = await ready();
    vi.stubEnv("BRAZE_CANVAS_BUILD", "");
    braze.calls = [];
    expect(await actions.buildBrazeCanvas(c.id, "uat")).toEqual({ ok: false, message: expect.stringContaining("switched off") });
    expect(braze.calls).toEqual([]);
    expect(operator.sent).toEqual([]);
    const status = await (await import("@/server/braze/status")).brazeStatus(c.id);
    expect(status).toMatchObject({ canBuildCanvas: false, canCheckByHand: false, operator: null });
    expect(status.workspaces[0]).toMatchObject({ build: null, buildGap: null, byHand: null });
  });

  it("is refused for a copywriter and before the emails are uploaded", async () => {
    const c = await ready();
    await actAs("copywriter");
    expect(await actions.buildBrazeCanvas(c.id, "uat")).toMatchObject({ ok: false, message: expect.stringContaining("can't build a Canvas") });
    await actAs("developer");
    await m.db.delete(m.schema.brazeTemplates).where(eq(m.schema.brazeTemplates.campaignId, c.id));
    expect(await actions.buildBrazeCanvas(c.id, "uat")).toMatchObject({ ok: false, message: expect.stringContaining("Upload this campaign's emails") });
    expect(operator.sent).toEqual([]);
  });

  it("builds, finds the Canvas by its name, and reports that it matches", async () => {
    const c = await ready();
    const view = await startAndRun(c.id);
    expect(view.status).toBe("done");
    expect(view.outcome).toMatchObject({
      ok: true,
      state: "matches",
      canvas: { id: `canvas-${c.name}`, name: c.name },
      differences: [],
      operatorJobId: "op-job-1",
    });
    // The reply is shown, never relied on: the id it gives is not the one the app found.
    expect(view.outcome?.reply).toContain("whatever-I-say");
    expect(operator.sent).toHaveLength(1);
    expect(operator.sent[0]).toContain(`use the email template named exactly ${c.template}`);
    expect(operator.sent[0]).not.toContain("Signed-off email");
    // The built Canvas is now the campaign's linked Canvas.
    const status = await (await import("@/server/braze/status")).brazeStatus(c.id);
    expect(status.workspaces[0].canvas).toMatchObject({ id: `canvas-${c.name}`, name: c.name });
  });

  it("records who started it, the instruction, the job id, the reply and the outcome", async () => {
    const c = await ready();
    await startAndRun(c.id);
    const [started] = await eventsOf(c.id, "braze.canvas_build_started");
    expect(started).toMatchObject({ actorId: ids.developer, payload: { mode: "build", canvas: c.name, instruction: operator.sent[0] } });
    const [sent] = await eventsOf(c.id, "braze.canvas_build_sent");
    expect(sent.payload).toMatchObject({ operatorJobId: "op-job-1" });
    const [finished] = await eventsOf(c.id, "braze.canvas_build_finished");
    expect(finished).toMatchObject({
      actorType: "system",
      payload: { startedBy: ids.developer, operatorJobId: "op-job-1", outcome: "matches", canvasId: `canvas-${c.name}`, reply: expect.stringContaining("draft") },
    });
    expect(describeEvent(started.type, started.payload, "Devi")).toBe(`Devi asked Braze's assistant to build the draft Canvas ${c.name} in Braze UAT`);
    expect(describeEvent(finished.type, finished.payload, null)).toBe("The Canvas build in Braze UAT matches the campaign");
  });

  it("lists the differences when the Canvas is not what was asked, and a follow-up restates everything", async () => {
    const c = await ready(({ name }) => [name, ["<p>The base Canvas's old email</p>"], { tags: [] }]);
    const view = await startAndRun(c.id);
    expect(view.outcome).toMatchObject({ ok: true, state: "differences" });
    const differences = view.outcome?.ok ? view.outcome.differences : [];
    expect(differences).toEqual([
      expect.stringContaining("sends an email that isn't one of this campaign's"),
      `The uploaded email "${c.template}" isn't sent by any step yet.`,
      "The Canvas lacks the tag NordVPN.",
      `The Canvas has no step sending the email "${c.template}" (${c.name}).`,
    ]);

    operator.looks = 0;
    operator.build = () => braze.canvases.set(`canvas-${c.name}`, canvasSending(c.name, [c.body]));
    const fixed = await startAndRun(c.id, "fix");
    const [, again] = operator.sent;
    expect(again).toMatch(new RegExp(`^Change the existing Canvas named "${c.name}" \\(Canvas id canvas-${c.name}\\)`));
    for (const d of differences) expect(again).toContain(`- ${d}`);
    // Jobs remember nothing: the follow-up carries the whole description again.
    expect(again).toContain(operator.sent[0].slice(operator.sent[0].indexOf("Rules for everything below:")));
    expect(fixed.outcome).toMatchObject({ ok: true, state: "matches", canvas: { id: `canvas-${c.name}` } });
  });

  it("checks the email is still the one signed off, byte for byte", async () => {
    const c = await ready();
    // Someone, or the assistant, edited the uploaded template in Braze; the step sends the edited one.
    const edited = c.body.replace("Signed-off", "Rewritten");
    braze.templates.set(`tpl-${c.name}`, { body: edited });
    operator.build = () => braze.canvases.set(`canvas-${c.name}`, canvasSending(c.name, [edited]));
    const view = await startAndRun(c.id);
    expect(view.outcome).toMatchObject({ ok: true, state: "differences" });
    expect(view.outcome?.ok && view.outcome.differences).toEqual([
      `The email template "${c.template}" in Braze UAT no longer holds the email that was uploaded and signed off. Upload the emails again.`,
    ]);
  });

  it("stops and says so loudly when the Canvas comes back launched, and offers no follow-up", async () => {
    const c = await ready(({ name, body }) => [name, [body], { draft: false }]);
    const view = await startAndRun(c.id);
    expect(view.status).toBe("failed");
    expect(view.outcome).toMatchObject({ ok: false, state: "not_draft", canvas: { draft: false }, error: expect.stringContaining("is NOT a draft") });
    expect(await actions.buildBrazeCanvas(c.id, "uat", "fix")).toMatchObject({ ok: false, message: expect.stringContaining("no differences to fix") });
  });

  it("fails cleanly at the daily limit, with nothing sent", async () => {
    const c = await ready();
    operator.sendFails = { ok: false, kind: "limit", message: "Daily Operator cost cap reached for this company." };
    const view = await startAndRun(c.id);
    expect(view.status).toBe("failed");
    expect(view.outcome).toMatchObject({ ok: false, state: "limit", operatorJobId: null, canvas: null });
    expect(view.lastError).toContain("cap reached");
    const [finished] = await eventsOf(c.id, "braze.canvas_build_finished");
    expect(describeEvent(finished.type, finished.payload, null)).toBe("The Canvas build in Braze UAT stopped at Braze's daily limit");
  });

  it("gives up after the limit, cancels the job, and reports what it left behind", async () => {
    const c = await ready();
    operator.never = true;
    const go = await actions.buildBrazeCanvas(c.id, "uat");
    if (!go.ok) throw new Error(go.message);
    // The job makes part of a Canvas before it is stopped.
    braze.canvases.set(`canvas-${c.name}`, canvasSending(c.name, []));
    await runner.runJob(go.jobId);
    const view = (await actions.canvasBuild(c.id, "uat"))!;
    expect(view.outcome).toMatchObject({
      ok: false,
      state: "timeout",
      error: expect.stringContaining("was cancelled"),
      canvas: { id: `canvas-${c.name}`, draft: true },
    });
    expect(operator.cancelled).toEqual(["op-job-1"]);
  });

  it("refuses a second build while one runs, and a build over a Canvas of the same name", async () => {
    const c = await ready();
    const first = await actions.buildBrazeCanvas(c.id, "uat");
    expect(first.ok).toBe(true);
    expect(await actions.buildBrazeCanvas(c.id, "uat")).toMatchObject({ ok: false, message: expect.stringContaining("already running") });
    if (first.ok) await runner.runJob(first.jobId);
    expect(await actions.buildBrazeCanvas(c.id, "uat")).toMatchObject({ ok: false, message: expect.stringContaining(`already has a Canvas named "${c.name}"`) });
  });

  it("picks the wait up again after a restart, without sending the instruction twice", async () => {
    const c = await ready();
    const started = await actions.buildBrazeCanvas(c.id, "uat");
    if (!started.ok) throw new Error(started.message);
    // The previous process sent it, kept Braze's job id, and died while waiting.
    operator.sent.push("sent before the restart");
    await m.db
      .update(m.schema.jobs)
      .set({ status: "running", progress: { phase: "waiting", operatorJobId: "op-job-1", sentAt: Date.now(), polls: 3 } as never })
      .where(eq(m.schema.jobs.id, started.jobId));
    await runner.reapInterrupted();
    expect((await m.db.query.jobs.findFirst({ where: eq(m.schema.jobs.id, started.jobId) }))?.status).toBe("queued");
    await runner.runJob(started.jobId);
    expect(operator.sent).toEqual(["sent before the restart"]);
    expect((await actions.canvasBuild(c.id, "uat"))?.outcome).toMatchObject({ ok: true, state: "matches", operatorJobId: "op-job-1" });
  });

  it("does not guess after a restart in the middle of sending", async () => {
    const c = await ready();
    const started = await actions.buildBrazeCanvas(c.id, "uat");
    if (!started.ok) throw new Error(started.message);
    await m.db.update(m.schema.jobs).set({ status: "running", progress: { phase: "sending" } as never }).where(eq(m.schema.jobs.id, started.jobId));
    await runner.reapInterrupted();
    await runner.runJob(started.jobId);
    expect(operator.sent).toEqual([]);
    expect((await actions.canvasBuild(c.id, "uat"))?.outcome).toMatchObject({ ok: false, state: "failed", error: expect.stringContaining("restarted while sending") });
  });
});

describe("the route by hand", () => {
  beforeEach(() => {
    vi.stubEnv("BRAZE_CANVAS_BY_HAND", "by-hand-enabled");
  });

  it("shows exactly the instruction a build job sends", async () => {
    const c = await ready();
    const shown = await actions.operatorInstruction(c.id, "uat");
    const started = await actions.buildBrazeCanvas(c.id, "uat");
    if (!started.ok || "error" in shown) throw new Error("refused");
    const job = await m.db.query.jobs.findFirst({ where: eq(m.schema.jobs.id, started.jobId) });
    expect(shown).toEqual({ instruction: (job?.payload as { instruction: string }).instruction, canvasName: c.name });
    await runner.runJob(started.jobId);
    expect(operator.sent).toEqual([shown.instruction]);
  });

  it("works with the automatic build switched off, and is refused with its own switch off", async () => {
    const c = await ready();
    vi.stubEnv("BRAZE_CANVAS_BUILD", "");
    expect(await actions.operatorInstruction(c.id, "uat")).toMatchObject({ instruction: expect.stringContaining(c.template) });
    vi.stubEnv("BRAZE_CANVAS_BY_HAND", "");
    expect(await actions.operatorInstruction(c.id, "uat")).toEqual({ error: expect.stringContaining("switched off") });
    expect(await actions.checkCanvasByHand(c.id, "uat", "any")).toMatchObject({ ok: false, error: expect.stringContaining("switched off") });
  });

  it("checks the Canvas the person picks: matches, differences, not a draft", async () => {
    const c = await ready();
    vi.stubEnv("BRAZE_CANVAS_BUILD", "");
    braze.canvases.set("made-by-hand", canvasSending(c.name, [c.body]));
    expect(await actions.checkCanvasByHand(c.id, "uat", "made-by-hand")).toMatchObject({ ok: true, state: "matches", reply: null, operatorJobId: null });

    braze.canvases.set("made-by-hand", canvasSending("Another-name", [c.body, "<p>An extra email</p>"]));
    const off = await actions.checkCanvasByHand(c.id, "uat", "made-by-hand");
    expect(off).toMatchObject({ ok: true, state: "differences" });
    expect(off.ok && off.differences).toEqual([
      expect.stringContaining(`Step "Send 1" sends an email that isn't one of this campaign's`),
      `The Canvas is named "Another-name", not "${c.name}".`,
      "The Canvas has 1 step that sends nothing; the campaign asks for 0 Delay steps.",
    ]);

    braze.canvases.set("made-by-hand", canvasSending(c.name, [c.body], { draft: false }));
    expect(await actions.checkCanvasByHand(c.id, "uat", "made-by-hand")).toMatchObject({ ok: false, state: "not_draft", error: expect.stringContaining("NOT a draft") });

    expect(await actions.checkCanvasByHand(c.id, "uat", "nope")).toMatchObject({ ok: false, state: "failed", error: expect.stringContaining("Canvas not found") });
  });

  it("records each check in the audit trail, marked manual, and the panel shows the newest", async () => {
    const c = await ready();
    braze.canvases.set("made-by-hand", canvasSending(c.name, [c.body]));
    await actions.checkCanvasByHand(c.id, "uat", "made-by-hand");
    const shown = await actions.operatorInstruction(c.id, "uat");
    const [row] = await eventsOf(c.id, "braze.canvas_build_finished");
    expect(row).toMatchObject({
      actorId: ids.developer,
      payload: { manual: true, startedBy: ids.developer, canvasId: "made-by-hand", outcome: "matches", instruction: "instruction" in shown ? shown.instruction : "?" },
    });
    expect(describeEvent(row.type, row.payload, "Devi")).toBe(`Devi checked the Canvas ${c.name} in Braze UAT, built with the Operator by hand: it matches the campaign`);
    const status = await (await import("@/server/braze/status")).brazeStatus(c.id);
    expect(status.canCheckByHand).toBe(true);
    expect(status.workspaces[0].byHand).toMatchObject({ by: ids.developer, outcome: { ok: true, state: "matches" } });
  });
});
