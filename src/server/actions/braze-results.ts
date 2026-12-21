"use server";

import { allowedAtOutput } from "@/server/braze/allowed";
import { refreshResults, type RefreshOutcome } from "@/server/braze/results";
import { logEvent } from "@/server/workflow/engine";

/**
 * "Refresh results" on the Output step: reads the linked Canvas's numbers
 * from Braze now. The same people as every other Braze action there. A read
 * that fails keeps the last numbers and says why.
 */
export async function refreshBrazeResults(campaignId: string): Promise<RefreshOutcome> {
  const who = await allowedAtOutput(campaignId, "read Braze results");
  if ("refused" in who) return { ok: false, reason: "failed", message: who.refused };
  const outcome = await refreshResults(campaignId);
  if (outcome.ok)
    await logEvent({
      campaignId,
      actorType: "user",
      actorId: who.userId,
      type: "braze.results_read",
      payload: { workspace: outcome.workspace, entries: outcome.headline.entries, conversions: outcome.headline.conversions },
    });
  return outcome;
}
