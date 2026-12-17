"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { aiGenerations, campaigns, contentItems, contentVersions } from "@/server/db/schema";
import { aiChangeRequests } from "@/server/copy/change-requests";
import { requireUser, type SessionUser } from "@/server/auth";
import { providerStatus } from "@/server/ai";
import { currentBrief, currentSpec } from "@/server/actions/copy";
import { nothingBuilt } from "@/lib/spec/schema";
import { cellKey } from "@/lib/schemas/variant-key";
import {
  type GenerateOutcome,
  type GenerationProgress,
} from "@/server/ai/generate-copy";
import { revisionScope, type GenerationScope } from "@/server/ai/scope";
import { enqueue, getJob, latestJobFor } from "@/server/jobs/queue";
import { startJobRunner, wakeJobRunner } from "@/server/jobs/runner";
import { logEvent } from "@/server/workflow/engine";
import { positionOf } from "@/server/workflow/states";
import { generationClosed, requireRight } from "@/server/workflow/rights";

/**
 * The AI surface of the app: queue a generation, read its progress, read the
 * model's notes. The generation itself runs in `server/ai/generate-copy.ts`
 * under the job runner, so a four-send campaign is a minute of visible
 * progress rather than a spinner tied to one browser tab.
 */
export type EnqueueOutcome =
  | { ok: true; jobId: string; existing: boolean }
  | { ok: false; reason: "unavailable" | "closed" | "error"; detail: string };

export async function enqueueCopyGeneration(args: {
  campaignId: string;
  scope?: GenerationScope;
  /** Free text from the copywriter, handed to the model as a requested change. */
  instruction?: string;
}): Promise<EnqueueOutcome> {
  const user = await requireUser();
  return queueGeneration(user, args);
}

/**
 * Revise the copy the open comments are about. The scope is one email group
 * for each commented item. Like any run, it resolves the comments it feeds to
 * the model when the job writes the new versions, not when it is queued.
 */
export async function reviseWithComments(campaignId: string): Promise<EnqueueOutcome> {
  const user = await requireUser();
  const brief = await currentBrief(campaignId);
  if (!brief) return { ok: false, reason: "error", detail: "The brief must be saved before copy can be revised." };
  const items = await db.query.contentItems.findMany({ where: eq(contentItems.campaignId, campaignId) });
  const open = await aiChangeRequests(campaignId, items.map((i) => i.id));
  const scope = revisionScope(brief, items, open.map((c) => c.contentItemId));
  if (!scope) return { ok: false, reason: "error", detail: "There are no open comments on the copy to revise." };
  return queueGeneration(user, { campaignId, scope });
}

async function queueGeneration(
  user: SessionUser,
  args: {
    campaignId: string;
    scope?: GenerationScope;
    instruction?: string;
  },
): Promise<EnqueueOutcome> {
  const status = providerStatus();
  if (!status.available)
    return { ok: false, reason: "unavailable", detail: status.reason ?? "AI generation is switched off." };

  const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, args.campaignId) });
  if (!campaign) return { ok: false, reason: "error", detail: "Campaign not found" };
  const at = positionOf(campaign);
  const closed = generationClosed(at);
  if (closed) return { ok: false, reason: "closed", detail: closed };
  requireRight(at, user.role, "generate");
  if (!(await currentBrief(args.campaignId)))
    return { ok: false, reason: "error", detail: "The brief must be saved before copy can be generated." };
  const unbuilt = nothingBuilt(await currentSpec(args.campaignId));
  if (unbuilt) return { ok: false, reason: "error", detail: unbuilt };
  const items = await db.query.contentItems.findMany({ where: eq(contentItems.campaignId, args.campaignId) });
  if (items.length === 0)
    return { ok: false, reason: "error", detail: "Create the content items from the brief first." };

  const instruction = args.instruction?.trim().slice(0, 2000) || undefined;
  const scope = args.scope ?? { kind: "campaign" };

  // Make sure a runner exists even where instrumentation did not run.
  startJobRunner();
  const { jobId, existing } = await enqueue({
    type: "copy_generation",
    payload: {
      campaignId: args.campaignId,
      actorId: user.id,
      scope,
      instruction,
    },
    idempotencyKey: `copy_generation:${args.campaignId}`,
    maxAttempts: 1,
  });
  if (!existing) {
    await logEvent({
      campaignId: args.campaignId,
      actorId: user.id,
      type: "ai.generation_queued",
      payload: { jobId, scope, hasInstruction: Boolean(instruction) },
    });
    wakeJobRunner();
  }
  revalidatePath(`/campaigns/${args.campaignId}/copy`);
  return { ok: true, jobId, existing };
}

export type GenerationStatusView = {
  id: string;
  status: "queued" | "running" | "done" | "failed";
  scope: GenerationScope;
  hasInstruction: boolean;
  progress: GenerationProgress | null;
  result: GenerateOutcome | null;
  lastError: string | null;
  startedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

function toView(job: NonNullable<Awaited<ReturnType<typeof getJob>>>): GenerationStatusView {
  const payload = job.payload as { scope?: GenerationScope; instruction?: string };
  return {
    id: job.id,
    status: job.status,
    scope: payload.scope ?? { kind: "campaign" },
    hasInstruction: Boolean(payload.instruction),
    progress: (job.progress as GenerationProgress | null) ?? null,
    result: (job.result as GenerateOutcome | null) ?? null,
    lastError: job.lastError,
    startedAt: job.startedAt?.getTime() ?? null,
    createdAt: job.createdAt.getTime(),
    updatedAt: job.updatedAt.getTime(),
  };
}

/** The newest generation job for a campaign — what the Copy tab polls. */
export async function generationStatus(campaignId: string): Promise<GenerationStatusView | null> {
  await requireUser();
  const job = await latestJobFor("copy_generation", campaignId);
  return job ? toView(job) : null;
}

/** One job by id, for a caller that wants exactly the run it started. */
export async function generationJob(jobId: string): Promise<GenerationStatusView | null> {
  await requireUser();
  const job = await getJob(jobId);
  return job ? toView(job) : null;
}

/** Whether the UI should show any AI affordance at all, and why not. */
export async function aiStatus(): Promise<{ available: boolean; reason: string | null }> {
  await requireUser();
  return providerStatus();
}

/**
 * The model's notes for one content item.
 *
 * Walks version -> generation -> suggestions, filtered to this item's cell.
 * Notes are recorded against the email cell they were written for, so a
 * notification item reads the notes of the email it derives from — which is
 * the right answer, because that is the copy the note is about.
 */
export async function suggestionsForItem(
  contentItemId: string,
): Promise<Array<{ fieldPath: string; kind: string; text: string }>> {
  await requireUser();
  const item = await db.query.contentItems.findFirst({ where: eq(contentItems.id, contentItemId) });
  if (!item?.currentVersionId) return [];
  const version = await db.query.contentVersions.findFirst({ where: eq(contentVersions.id, item.currentVersionId) });
  if (!version?.aiGenerationId) return [];
  const generation = await db.query.aiGenerations.findFirst({ where: eq(aiGenerations.id, version.aiGenerationId) });
  const notes = generation?.suggestions ?? [];
  if (notes.length === 0) return [];
  const mine = cellKey(item.touchpointKey, item.variantKey, "email");
  return notes
    .filter((n) => n.cellKey === null || n.cellKey === mine)
    .map((n) => ({ fieldPath: n.fieldPath, kind: n.kind, text: n.text }));
}
