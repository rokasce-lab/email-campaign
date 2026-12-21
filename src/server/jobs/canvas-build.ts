import { z } from "zod";
import type { CanvasPlan } from "@/lib/canvas-instruction";
import { runCanvasBuild as run, type BuildOutcome, type BuildProgress } from "@/server/braze/canvas-build";
import { BRAZE_TARGETS } from "@/server/braze/client";

/**
 * A draft Canvas built by Braze's assistant. The payload carries the
 * instruction as sent and the plan it was written from, so the check after
 * the build, and a restart, compare against exactly what was asked.
 */
export const canvasBuildPayload = z.object({
  campaignId: z.string().min(1),
  target: z.enum(BRAZE_TARGETS),
  actorId: z.string().min(1),
  mode: z.enum(["build", "fix"]),
  canvasId: z.string().nullable(),
  instruction: z.string().min(1),
  plan: z.custom<CanvasPlan>((v) => Boolean(v && typeof v === "object" && Array.isArray((v as CanvasPlan).variants))),
});

export async function runCanvasBuild(
  raw: unknown,
  progress: (p: BuildProgress) => Promise<void>,
  resumed: unknown,
): Promise<BuildOutcome> {
  return run(canvasBuildPayload.parse(raw), progress, (resumed as BuildProgress | null) ?? null);
}
