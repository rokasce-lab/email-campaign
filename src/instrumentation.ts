/**
 * Next.js calls `register()` once per server start. The job runner lives here
 * so a deployment has it running before the first request, and so does the
 * snapshot schedule — in the process rather than in a shell beside it, see
 * `server/backup.ts` for why.
 *
 * The import sits *inside* the runtime check, not after an early return.
 * Webpack compiles this file for the edge runtime too, and it only skips the
 * import when the whole `if` block is provably dead — `NEXT_RUNTIME` is a
 * compile-time constant, so the block is dropped in the edge bundle and
 * better-sqlite3 (which needs `fs`) never lands there.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startJobRunner } = await import("@/server/jobs/runner");
    startJobRunner();
    const { startBackupSchedule } = await import("@/server/backup");
    startBackupSchedule();
    // DEMO: off unless the knowledge hub demo is on and Confluence is connected.
    const { startKnowledgeSync } = await import("@/server/knowledge/sync");
    startKnowledgeSync();
    // Off unless BRAZE_RESULTS is on: queues reads of launched Canvases' results for the job runner.
    const { startResultsSchedule } = await import("@/server/braze/results");
    startResultsSchedule();
  }
}
