import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * The job table and the runner around it. What has to hold: one generation per
 * campaign at a time, a finished job frees the slot, a job the process died
 * holding is failed rather than resumed, and an unknown job type fails cleanly.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-jobs-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");
process.env.JOB_RUNNER = "off";

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  queue: typeof import("@/server/jobs/queue");
  runner: typeof import("@/server/jobs/runner");
};
let m: Mods;

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    queue: await import("@/server/jobs/queue"),
    runner: await import("@/server/jobs/runner"),
  };
});

describe("enqueue", () => {
  it("hands back the job already in flight for the same key", async () => {
    const a = await m.queue.enqueue({ type: "copy_generation", payload: { campaignId: "c1" }, idempotencyKey: "k:c1" });
    const b = await m.queue.enqueue({ type: "copy_generation", payload: { campaignId: "c1" }, idempotencyKey: "k:c1" });
    expect(a.existing).toBe(false);
    expect(b).toEqual({ jobId: a.jobId, existing: true });
    expect(await m.queue.latestJobFor("copy_generation", "c1")).toMatchObject({ id: a.jobId, status: "queued" });
  });

  it("frees the slot when the job is released", async () => {
    const live = await m.queue.latestJobFor("copy_generation", "c1");
    await m.queue.releaseKey(live!);
    const c = await m.queue.enqueue({ type: "copy_generation", payload: { campaignId: "c1" }, idempotencyKey: "k:c1" });
    expect(c.existing).toBe(false);
    expect(c.jobId).not.toBe(live!.id);
  });
});

describe("runJob", () => {
  it("fails a job it cannot run, records why, and releases its key", async () => {
    const { jobId } = await m.queue.enqueue({ type: "nonsense" as never, payload: { campaignId: "c2" }, idempotencyKey: "k:c2" });
    await m.runner.runJob(jobId);
    const job = await m.queue.getJob(jobId);
    expect(job?.status).toBe("failed");
    expect(job?.lastError).toMatch(/Unknown job type/);
    expect(job?.idempotencyKey).toBe(`k:c2#${jobId}`);
  });

  it("fails a copy generation whose payload is malformed rather than crashing", async () => {
    const { jobId } = await m.queue.enqueue({ type: "copy_generation", payload: { campaignId: "c3" }, idempotencyKey: "k:c3" });
    await m.runner.runJob(jobId);
    const job = await m.queue.getJob(jobId);
    expect(job?.status).toBe("failed");
    expect(job?.lastError).toBeTruthy();
  });
});

describe("reaping", () => {
  it("marks a job the previous process died holding as failed, nothing written", async () => {
    const { jobId } = await m.queue.enqueue({ type: "copy_generation", payload: { campaignId: "c4" }, idempotencyKey: "k:c4" });
    const { eq } = await import("drizzle-orm");
    await m.db.update(m.schema.jobs).set({ status: "running" }).where(eq(m.schema.jobs.id, jobId));
    await m.runner.reapInterrupted();
    const job = await m.queue.getJob(jobId);
    expect(job?.status).toBe("failed");
    expect(job?.lastError).toMatch(/restart/);
    // The campaign can run again.
    const again = await m.queue.enqueue({ type: "copy_generation", payload: { campaignId: "c4" }, idempotencyKey: "k:c4" });
    expect(again.existing).toBe(false);
  });
});
