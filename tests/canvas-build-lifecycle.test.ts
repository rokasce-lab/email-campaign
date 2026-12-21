import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMods, seedPeople, type Mods, type Role } from "./exception-campaign";
import { braze, campaignAtOutput, canvasSending, fakeFetch, fakeOperator, operator, resetBraze, resetOperator, signIn, statusOf } from "./canvas-fakes";

/**
 * No campaign is held up by the draft Canvas: from Output it reaches Done
 * with building switched off, with it on and the build succeeding, with it on
 * and the build failing, with a build still running, and with only the route
 * by hand on. Through the real actions and moves against a real database,
 * with a fake Braze and a fake Operator.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-canvas-lifecycle-"));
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
let workspaceId = "";
const actAs = (role: Role) => signIn(m, ids[role], jar);

beforeAll(async () => {
  m = await loadMods();
  ids = await seedPeople(m);
  actions = await import("@/server/actions/braze");
  runner = await import("@/server/jobs/runner");
  const build = await import("@/server/braze/canvas-build");
  Object.assign(build.buildWait, { firstMs: 1, maxMs: 2, limitMs: 200 });
  const { operatorConnection } = await import("@/server/braze/operator");
  operatorConnection.open = async () => fakeOperator;
});

beforeEach(async () => {
  vi.stubEnv("BRAZE_API_KEY", "uat-key");
  vi.stubEnv("BRAZE_REST_ENDPOINT", "https://rest.fra-02.braze.eu");
  vi.stubEnv("BRAZE_WORKSPACE_NAME", "Braze UAT");
  vi.stubEnv("BRAZE_PROD_API_KEY", "");
  vi.stubEnv("BRAZE_OPERATOR_WORKSPACE_ID", "ws-uat");
  vi.stubEnv("BRAZE_CANVAS_BUILD", "");
  vi.stubEnv("BRAZE_CANVAS_BY_HAND", "");
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  resetBraze();
  resetOperator();
  const { brazeConfig } = await import("@/server/braze/client");
  const config = brazeConfig("uat");
  if (!config || "error" in config) throw new Error("UAT not configured in the test");
  workspaceId = config.workspaceId;
});

async function toDone(id: string) {
  await actAs("retention");
  await m.campaigns.moveCampaign(id, "DONE");
  expect(await statusOf(m, id)).toBe("DONE");
}

describe("a campaign at Output reaches Done", () => {
  it("with building switched off", async () => {
    const c = await campaignAtOutput(m, actAs, "Lifecycle-Off", ids.vpn, workspaceId);
    await actAs("developer");
    expect(await actions.buildBrazeCanvas(c.id, "uat")).toMatchObject({ ok: false });
    await toDone(c.id);
    expect(operator.sent).toEqual([]);
  });

  it("with building on and the build matching", async () => {
    vi.stubEnv("BRAZE_CANVAS_BUILD", "build-enabled");
    const c = await campaignAtOutput(m, actAs, "Lifecycle-Built", ids.vpn, workspaceId);
    operator.build = () => braze.canvases.set("built", canvasSending("Lifecycle-Built", [c.body]));
    await actAs("developer");
    const started = await actions.buildBrazeCanvas(c.id, "uat");
    if (!started.ok) throw new Error(started.message);
    await runner.runJob(started.jobId);
    expect((await actions.canvasBuild(c.id, "uat"))?.outcome).toMatchObject({ ok: true, state: "matches" });
    await toDone(c.id);
  });

  it("with building on and the build failing", async () => {
    vi.stubEnv("BRAZE_CANVAS_BUILD", "build-enabled");
    const c = await campaignAtOutput(m, actAs, "Lifecycle-Failed", ids.vpn, workspaceId);
    operator.sendFails = { ok: false, kind: "limit", message: "Daily limit reached." };
    await actAs("developer");
    const started = await actions.buildBrazeCanvas(c.id, "uat");
    if (!started.ok) throw new Error(started.message);
    await runner.runJob(started.jobId);
    expect((await actions.canvasBuild(c.id, "uat"))?.outcome).toMatchObject({ ok: false, state: "limit" });
    // Today's route is still there: link a Canvas assembled by hand.
    braze.canvases.set("by-hand", canvasSending("Lifecycle-Failed", [c.body]));
    expect(await actions.linkBrazeCanvas(c.id, "uat", "by-hand")).toMatchObject({ ok: true, canvas: { name: "Lifecycle-Failed" } });
    await toDone(c.id);
  });

  it("with a build still running, which ends on its own afterwards", async () => {
    vi.stubEnv("BRAZE_CANVAS_BUILD", "build-enabled");
    const c = await campaignAtOutput(m, actAs, "Lifecycle-Running", ids.vpn, workspaceId);
    operator.never = true;
    await actAs("developer");
    const started = await actions.buildBrazeCanvas(c.id, "uat");
    if (!started.ok) throw new Error(started.message);
    await toDone(c.id);
    await runner.runJob(started.jobId);
    const job = await m.db.query.jobs.findFirst({ where: (j, { eq }) => eq(j.id, started.jobId) });
    expect(job).toMatchObject({ status: "failed", lastError: expect.stringContaining("had not finished") });
    expect(operator.cancelled).toEqual(["op-job-1"]);
  });

  it("with only the route by hand on", async () => {
    vi.stubEnv("BRAZE_CANVAS_BY_HAND", "by-hand-enabled");
    const c = await campaignAtOutput(m, actAs, "Lifecycle-ByHand", ids.vpn, workspaceId);
    await actAs("developer");
    expect(await actions.buildBrazeCanvas(c.id, "uat")).toMatchObject({ ok: false, message: expect.stringContaining("switched off") });
    const shown = await actions.operatorInstruction(c.id, "uat");
    expect(shown).toMatchObject({ instruction: expect.stringContaining(c.template) });
    braze.canvases.set("operator-made", canvasSending("Lifecycle-ByHand", [c.body]));
    expect(await actions.checkCanvasByHand(c.id, "uat", "operator-made")).toMatchObject({ ok: true, state: "matches" });
    await toDone(c.id);
    expect(operator.sent).toEqual([]);
  });
});
