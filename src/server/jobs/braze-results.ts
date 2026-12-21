import { z } from "zod";
import { refreshDueResults, type SweepOutcome } from "@/server/braze/results";

/**
 * The scheduled read of Braze results: every linked campaign that is due,
 * one after the other. Queued by the schedule in `server/braze/results.ts`;
 * a person's "Refresh results" reads one campaign at once instead.
 */
export const brazeResultsPayload = z.object({ reason: z.literal("schedule") });

export async function runBrazeResults(raw: unknown): Promise<SweepOutcome> {
  brazeResultsPayload.parse(raw);
  return refreshDueResults();
}
