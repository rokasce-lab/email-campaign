/**
 * The job queue: a table, not a service.
 *
 * One container, one SQLite file, four or five campaigns a month. A job is a
 * row; the runner (./runner.ts) claims rows in this same process. The
 * idempotency key keeps one generation per campaign at a time and is released
 * — renamed — when the job finishes, so the campaign can run again.
 */
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { jobs } from "@/server/db/schema";

export type JobType = "copy_generation" | "visual_generation" | "braze_results" | "canvas_build";
export type JobRow = typeof jobs.$inferSelect;

export async function enqueue(args: {
  type: JobType;
  payload: unknown;
  idempotencyKey: string;
  maxAttempts?: number;
}): Promise<{ jobId: string; existing: boolean }> {
  try {
    const [row] = await db
      .insert(jobs)
      .values({
        type: args.type,
        payload: args.payload as never,
        idempotencyKey: args.idempotencyKey,
        maxAttempts: args.maxAttempts ?? 1,
      })
      .returning();
    return { jobId: row.id, existing: false };
  } catch (error) {
    // The key is taken: a run for this campaign is queued or in flight. Hand
    // that one back rather than starting a second.
    const live = await db.query.jobs.findFirst({
      where: eq(jobs.idempotencyKey, args.idempotencyKey),
    });
    if (live) return { jobId: live.id, existing: true };
    throw error;
  }
}

/** Frees the campaign's slot once a job is done or failed. */
export async function releaseKey(job: Pick<JobRow, "id" | "idempotencyKey">): Promise<void> {
  if (!job.idempotencyKey || job.idempotencyKey.includes("#")) return;
  await db
    .update(jobs)
    .set({ idempotencyKey: `${job.idempotencyKey}#${job.id}` })
    .where(eq(jobs.id, job.id));
}

/**
 * The newest job of a type for one campaign — what the page polls.
 *
 * Ordered by rowid rather than `created_at`: timestamps are stored to the
 * second, and two jobs queued within one second (a regeneration straight after
 * a run) would tie and come back in either order.
 */
export async function latestJobFor(type: JobType, campaignId: string): Promise<JobRow | null> {
  const row = await db.query.jobs.findFirst({
    where: sql`${jobs.type} = ${type} and json_extract(${jobs.payload}, '$.campaignId') = ${campaignId}`,
    orderBy: [desc(sql`rowid`)],
  });
  return row ?? null;
}

/** The newest image job for one slot. */
export async function latestImageJob(assetId: string): Promise<JobRow | null> {
  const row = await db.query.jobs.findFirst({
    where: sql`${jobs.type} = 'visual_generation' and json_extract(${jobs.payload}, '$.assetId') = ${assetId}`,
    orderBy: [desc(sql`rowid`)],
  });
  return row ?? null;
}

export async function getJob(id: string): Promise<JobRow | null> {
  return (await db.query.jobs.findFirst({ where: eq(jobs.id, id) })) ?? null;
}
