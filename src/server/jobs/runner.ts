/**
 * The in-process job runner.
 *
 * Polls the `jobs` table every two seconds, claims the oldest queued row, runs
 * its handler, and writes progress and the result back onto the row. Each lane
 * runs its own jobs one at a time, and the lanes run side by side, so an image
 * never waits behind a minute-long copy draft. Started
 * once per process from `instrumentation.ts`, and lazily by `enqueue` for
 * environments where that hook did not run; `globalThis` holds the singleton
 * so dev hot-reload and separate server-action bundles do not start a second
 * loop.
 *
 * On start, any row still `running` is a job the previous process died
 * holding. It is marked failed rather than resumed: copy generation writes
 * nothing until every chunk has succeeded, so an interrupted run left no
 * partial state to recover. A Canvas build is the exception: Braze's
 * assistant goes on working without the app, so the build is queued again
 * and picks up the wait from the job id kept on its row.
 */
import { and, asc, eq, inArray, lte } from "drizzle-orm";
import { envFlag } from "@/server/env";
import { db } from "@/server/db";
import { jobs } from "@/server/db/schema";
import { runCanvasBuild } from "./canvas-build";
import { runCopyGeneration } from "./copy-generation";
import { runVisualGeneration } from "./visual-generation";
import { runBrazeResults } from "./braze-results";
import { releaseKey, type JobRow, type JobType } from "./queue";

const POLL_MS = 2_000;

const LANES = {
  copy: ["copy_generation"],
  images: ["visual_generation"],
  braze: ["braze_results"],
  canvas: ["canvas_build"],
} as const satisfies Record<string, readonly JobType[]>;
type Lane = keyof typeof LANES;

type Runner = {
  timer: ReturnType<typeof setTimeout> | null;
  busy: Record<Lane, boolean>;
  stopped: boolean;
};

const g = globalThis as unknown as { __cfJobRunner?: Runner };

export function jobRunnerEnabled(): boolean {
  // `off` or `runner-disabled`; anything unrecognised keeps the default (on)
  // rather than silently leaving every generation queued forever.
  try {
    return envFlag("JOB_RUNNER", true);
  } catch (e) {
    console.error(`[jobs] ${(e as Error).message} Running the job runner anyway.`);
    return true;
  }
}

export function startJobRunner(): void {
  if (!jobRunnerEnabled()) return;
  if (g.__cfJobRunner) return;
  const runner: Runner = { timer: null, busy: { copy: false, images: false, braze: false, canvas: false }, stopped: false };
  g.__cfJobRunner = runner;

  void (async () => {
    await reapInterrupted();
    schedule(runner, 0);
  })();
}

/** Nudges the loop so a fresh job starts without waiting for the next poll. */
export function wakeJobRunner(): void {
  const runner = g.__cfJobRunner;
  if (!runner) return;
  schedule(runner, 0);
}

/** Tests and diagnostics: stop polling in this process. */
export function stopJobRunner(): void {
  const runner = g.__cfJobRunner;
  if (!runner) return;
  runner.stopped = true;
  if (runner.timer) clearTimeout(runner.timer);
  g.__cfJobRunner = undefined;
}

function schedule(runner: Runner, delay: number): void {
  if (runner.stopped) return;
  if (runner.timer) clearTimeout(runner.timer);
  runner.timer = setTimeout(() => tick(runner), delay);
  // Do not keep the process alive for the poller alone.
  if (typeof runner.timer === "object" && "unref" in runner.timer) runner.timer.unref();
}

function tick(runner: Runner): void {
  if (runner.stopped) return;
  for (const lane of Object.keys(LANES) as Lane[]) if (!runner.busy[lane]) void drain(runner, lane);
  schedule(runner, POLL_MS);
}

/** Runs one lane's queued jobs, oldest first, until it has none. */
async function drain(runner: Runner, lane: Lane): Promise<void> {
  runner.busy[lane] = true;
  try {
    for (;;) {
      if (runner.stopped) break;
      const job = await claim(LANES[lane]);
      if (!job) break;
      await runJob(job.id);
    }
  } catch (error) {
    console.error(`[jobs] ${lane} lane failed`, error);
  } finally {
    runner.busy[lane] = false;
  }
}

export async function reapInterrupted(): Promise<void> {
  const stuck = await db.query.jobs.findMany({ where: eq(jobs.status, "running") });
  for (const job of stuck) {
    if (job.type === "canvas_build") {
      await db.update(jobs).set({ status: "queued", runAt: new Date(), updatedAt: new Date() }).where(eq(jobs.id, job.id));
      continue;
    }
    await db
      .update(jobs)
      .set({
        status: "failed",
        lastError: "Interrupted by a server restart; nothing was written (generation is all-or-nothing). Start it again.",
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, job.id));
    await releaseKey(job);
  }
  const failed = stuck.filter((job) => job.type !== "canvas_build").length;
  if (failed) console.warn(`[jobs] marked ${failed} interrupted job(s) failed`);
  if (failed < stuck.length) console.warn(`[jobs] queued ${stuck.length - failed} interrupted Canvas build(s) to pick up again`);
}

/** A lane's oldest due queued job, moved to running — atomic enough for one process. */
async function claim(types: readonly JobType[]): Promise<JobRow | null> {
  const candidate = await db.query.jobs.findFirst({
    where: and(eq(jobs.status, "queued"), lte(jobs.runAt, new Date()), inArray(jobs.type, [...types])),
    orderBy: [asc(jobs.runAt), asc(jobs.createdAt)],
  });
  if (!candidate) return null;
  const [claimed] = await db
    .update(jobs)
    .set({ status: "running", startedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(jobs.id, candidate.id), eq(jobs.status, "queued")))
    .returning();
  return claimed ?? null;
}

/**
 * Runs one job to completion and records the outcome. Exported so tests can
 * drive a job without the poll loop.
 */
export async function runJob(jobId: string): Promise<void> {
  const job = await db.query.jobs.findFirst({ where: eq(jobs.id, jobId) });
  if (!job) return;
  if (job.status === "queued")
    await db
      .update(jobs)
      .set({ status: "running", startedAt: new Date(), updatedAt: new Date() })
      .where(eq(jobs.id, jobId));

  const progress = async (p: unknown) => {
    await db.update(jobs).set({ progress: p as never, updatedAt: new Date() }).where(eq(jobs.id, jobId));
  };

  try {
    const outcome =
      job.type === "copy_generation"
        ? await runCopyGeneration(job.payload, progress)
        : job.type === "visual_generation"
          ? await runVisualGeneration(job.payload)
          : job.type === "braze_results"
            ? await runBrazeResults(job.payload)
            : job.type === "canvas_build"
              ? await runCanvasBuild(job.payload, progress, job.progress)
              : null;
    if (!outcome) throw new Error(`Unknown job type "${job.type}"`);
    await db
      .update(jobs)
      .set({
        status: outcome.ok ? "done" : "failed",
        result: outcome as never,
        lastError: outcome.ok ? null : "detail" in outcome ? outcome.detail : outcome.error,
        attempts: job.attempts + 1,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, jobId));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await db
      .update(jobs)
      .set({ status: "failed", lastError: detail, attempts: job.attempts + 1, updatedAt: new Date() })
      .where(eq(jobs.id, jobId));
  } finally {
    await releaseKey(job);
  }
}
