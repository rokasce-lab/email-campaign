import { and, desc, eq, sql } from "drizzle-orm";
import { canvasInstruction } from "@/lib/canvas-instruction";
import { db } from "@/server/db";
import { events } from "@/server/db/schema";
import { envFlag } from "@/server/env";
import { logEvent } from "@/server/workflow/engine";
import { checkAgainstPlan } from "./canvas";
import { outcomeOf, planFor, type BuildOutcome } from "./canvas-build";
import type { BrazeTarget } from "./client";

/**
 * The route by hand, beside the automatic build: the app shows the
 * instruction the build job would send, word for word, and a person pastes it
 * into BrazeAI Operator in the Braze dashboard, approving each step there.
 * Then they pick the Canvas it made, and the app reads it back and compares
 * it with the campaign exactly as it does after a job. It needs neither
 * Operator Connect nor the app's own sign-in to Braze's MCP server, only the
 * REST key the upload already uses.
 *
 * Its own switch, BRAZE_CANVAS_BY_HAND, independent of BRAZE_CANVAS_BUILD.
 */

export const canvasByHandEnabled = (): boolean => {
  try {
    return envFlag("BRAZE_CANVAS_BY_HAND", false);
  } catch {
    return false;
  }
};

const OFF = "Building the Canvas with the Operator by hand is switched off. Set BRAZE_CANVAS_BY_HAND to switch it on.";

/** The instruction to paste into the Operator: the one a new build job sends. */
export async function instructionByHand(campaignId: string, target: BrazeTarget): Promise<{ instruction: string; canvasName: string } | { error: string }> {
  if (!canvasByHandEnabled()) return { error: OFF };
  const planned = await planFor(campaignId, target);
  if ("error" in planned) return planned;
  return { instruction: canvasInstruction(planned.plan), canvasName: planned.plan.canvasName };
}

export type ByHandCheck = { at: string; by: string | null; outcome: BuildOutcome };

/**
 * Links the Canvas the person picked and checks it against the campaign. The
 * audit trail gets the same record as a job's end, marked manual, with the
 * instruction the person was shown.
 */
export async function checkByHand(campaignId: string, target: BrazeTarget, canvasId: string, actorId: string): Promise<BuildOutcome> {
  const fail = (error: string): BuildOutcome => ({ ok: false, state: "failed", error, reply: null, operatorJobId: null, canvas: null });
  if (!canvasByHandEnabled()) return fail(OFF);
  const id = canvasId.trim();
  if (!id) return fail("Choose the Canvas the Operator built, or paste its id.");
  const planned = await planFor(campaignId, target);
  if ("error" in planned) return fail(planned.error);
  const check = await checkAgainstPlan(campaignId, target, id, planned.plan);
  if (!check.ok) return fail(check.message);
  const outcome = outcomeOf(check, planned.plan, null, null);
  await logEvent({
    campaignId,
    actorId,
    type: "braze.canvas_build_finished",
    payload: {
      manual: true,
      workspace: planned.plan.workspace,
      target,
      startedBy: actorId,
      instruction: canvasInstruction(planned.plan),
      operatorJobId: null,
      reply: null,
      outcome: outcome.state,
      canvas: check.canvas.name,
      canvasId: check.canvas.id,
      differences: outcome.ok ? outcome.differences : [],
      error: outcome.ok ? null : outcome.error,
      result: outcome,
    },
  });
  return outcome;
}

/** The newest check by hand in this workspace, from the audit trail. */
export async function latestCheckByHand(campaignId: string, target: BrazeTarget): Promise<ByHandCheck | null> {
  const row = await db.query.events.findFirst({
    where: and(
      eq(events.campaignId, campaignId),
      eq(events.type, "braze.canvas_build_finished"),
      sql`json_extract(${events.payload}, '$.manual') = 1 and json_extract(${events.payload}, '$.target') = ${target}`,
    ),
    orderBy: [desc(events.id)],
  });
  const outcome = (row?.payload as { result?: BuildOutcome } | null)?.result;
  return row && outcome ? { at: row.createdAt.toISOString(), by: row.actorId, outcome } : null;
}
