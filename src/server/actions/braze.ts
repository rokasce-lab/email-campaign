"use server";

import { requireUser } from "@/server/auth";
import { allowedAtOutput } from "@/server/braze/allowed";
import { uploadAppBlock, type AppBlockOutcome } from "@/server/braze/app-block";
import { copyCanvas, linkCanvas, linkedCanvas, listCanvases, type CanvasOutcome, type CanvasSummary } from "@/server/braze/canvas";
import { latestBuild, startCanvasBuild, type BuildMode, type BuildOutcome, type BuildView } from "@/server/braze/canvas-build";
import { checkByHand, instructionByHand } from "@/server/braze/canvas-by-hand";
import { BRAZE_TARGETS, type BrazeTarget } from "@/server/braze/client";
import { readDealBlock } from "@/server/braze/content-blocks";
import type { DealLookup } from "@/lib/deal-block";
import { uploadCampaign, type UploadOutcome } from "@/server/braze/upload";
import { logEvent } from "@/server/workflow/engine";

async function allowed(campaignId: string, target: BrazeTarget, doing: string): Promise<{ userId: string } | { refused: string }> {
  if (!BRAZE_TARGETS.includes(target)) return { refused: "Unknown Braze workspace." };
  return allowedAtOutput(campaignId, doing);
}

/** The plans the deal's content block offers, for step 1's plan picker. Read-only, so anyone signed in. */
export async function dealPlans(blockName: string): Promise<DealLookup> {
  await requireUser();
  return readDealBlock(blockName);
}

/** The assembled emails, as Braze email templates. */
export async function uploadToBraze(campaignId: string, target: BrazeTarget = "uat"): Promise<UploadOutcome> {
  const who = await allowed(campaignId, target, "upload to Braze");
  if ("refused" in who) return { ok: false, message: who.refused, uploaded: [] };
  const outcome = await uploadCampaign(campaignId, target);
  await logEvent({
    campaignId,
    actorType: "user",
    actorId: who.userId,
    type: outcome.ok ? "braze.uploaded" : "braze.upload_refused",
    payload: outcome.ok
      ? { workspace: outcome.workspace, emails: outcome.emails, warnings: outcome.warnings }
      : { message: outcome.message, uploaded: outcome.uploaded },
  });
  return outcome;
}

/** The push, in-app, content card and banner copy, as one content block. */
export async function uploadAppCopyToBraze(campaignId: string, target: BrazeTarget): Promise<AppBlockOutcome> {
  const who = await allowed(campaignId, target, "upload to Braze");
  if ("refused" in who) return { ok: false, message: who.refused };
  const outcome = await uploadAppBlock(campaignId, target);
  await logEvent({
    campaignId,
    actorType: "user",
    actorId: who.userId,
    type: outcome.ok ? "braze.app_copy_uploaded" : "braze.upload_refused",
    payload: outcome.ok
      ? { workspace: outcome.workspace, block: outcome.blockName, action: outcome.action, variables: outcome.variables }
      : { message: outcome.message, uploaded: [] },
  });
  return outcome;
}

export async function canvasesInBraze(
  campaignId: string,
  target: BrazeTarget,
): Promise<{ canvases: CanvasSummary[] } | { error: string }> {
  const who = await allowed(campaignId, target, "read Braze");
  if ("refused" in who) return { error: who.refused };
  return listCanvases(target);
}

/** Links an existing Canvas, or with `copy` starts one as a copy of it. */
export async function linkBrazeCanvas(
  campaignId: string,
  target: BrazeTarget,
  canvasId: string,
  copy = false,
  copyName?: string,
): Promise<CanvasOutcome> {
  const who = await allowed(campaignId, target, "link a Canvas");
  if ("refused" in who) return { ok: false, message: who.refused };
  const outcome = copy ? await copyCanvas(campaignId, target, canvasId, copyName) : await linkCanvas(campaignId, target, canvasId);
  if (outcome.ok)
    await logEvent({
      campaignId,
      actorType: "user",
      actorId: who.userId,
      type: copy ? "braze.canvas_copied" : "braze.canvas_linked",
      payload: { workspace: outcome.workspace, canvas: outcome.canvas.name, canvasId: outcome.canvas.id, warnings: outcome.warnings },
    });
  return outcome;
}

/** Reads the linked Canvas again, to see what it holds now. Null when none is linked. */
export async function checkBrazeCanvas(campaignId: string, target: BrazeTarget): Promise<CanvasOutcome | null> {
  const who = await allowed(campaignId, target, "read Braze");
  if ("refused" in who) return { ok: false, message: who.refused };
  return linkedCanvas(campaignId, target);
}

/**
 * Starts a draft-Canvas build by Braze's assistant, or with `fix` a follow-up
 * that sends the last build's differences back. The build runs as a job; the
 * panel follows it with `canvasBuild`.
 */
export async function buildBrazeCanvas(
  campaignId: string,
  target: BrazeTarget,
  mode: BuildMode = "build",
): Promise<{ ok: true; jobId: string } | { ok: false; message: string }> {
  const who = await allowed(campaignId, target, "build a Canvas in Braze");
  if ("refused" in who) return { ok: false, message: who.refused };
  return startCanvasBuild(campaignId, target, who.userId, mode === "fix" ? "fix" : "build");
}

/** Where the newest build for this workspace stands. */
export async function canvasBuild(campaignId: string, target: BrazeTarget): Promise<BuildView | null> {
  const who = await allowed(campaignId, target, "read Braze");
  if ("refused" in who) return null;
  return latestBuild(campaignId, target);
}

/** The instruction to paste into the Operator in Braze: the same text a build job sends. */
export async function operatorInstruction(campaignId: string, target: BrazeTarget): Promise<{ instruction: string; canvasName: string } | { error: string }> {
  const who = await allowed(campaignId, target, "build a Canvas in Braze");
  if ("refused" in who) return { error: who.refused };
  return instructionByHand(campaignId, target);
}

/** Links the Canvas the Operator built by hand and checks it as a build job's Canvas is checked. */
export async function checkCanvasByHand(campaignId: string, target: BrazeTarget, canvasId: string): Promise<BuildOutcome> {
  const who = await allowed(campaignId, target, "check a Canvas in Braze");
  if ("refused" in who) return { ok: false, state: "failed", error: who.refused, reply: null, operatorJobId: null, canvas: null };
  return checkByHand(campaignId, target, canvasId, who.userId);
}
