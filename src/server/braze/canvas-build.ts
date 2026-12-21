import { and, desc, eq, sql } from "drizzle-orm";
import { canvasInstruction, canvasPlan, type CanvasPlan } from "@/lib/canvas-instruction";
import { rulesFor } from "@/lib/rules/team-rules";
import { NO_AXES } from "@/lib/schemas/variant-key";
import { nameLimits, OFFER_DAYS } from "@/lib/spec/rules";
import { currentBrief, currentSpec } from "@/server/actions/copy";
import { getConfig } from "@/server/config";
import { db } from "@/server/db";
import { brazeBlocks, brazeCanvases, brazeTemplates, campaigns, contentItems, jobs, workstreams } from "@/server/db/schema";
import { enqueue, type JobRow } from "@/server/jobs/queue";
import { logEvent } from "@/server/workflow/engine";
import { appVariablesFor } from "./app-block";
import { canvasesNamed, checkAgainstPlan, peekCanvas, type PlanCheck } from "./canvas";
import { requireBraze, type BrazeTarget } from "./client";
import { canvasBuildEnabled, operatorConnection, operatorSetupGap, type OperatorFailure } from "./operator";

/**
 * "Build draft Canvas": after the upload, the app writes the instruction from
 * the campaign's own details, hands it to Braze's assistant, waits for the
 * job, then reads the Canvas back over REST and compares it with what the
 * campaign asked for. A person still launches in Braze, and when the build
 * fails the Output step offers today's route: copy a base Canvas and
 * assemble it by hand.
 *
 * The job runs on the app's job runner and keeps the assistant's job id on its
 * row as soon as Braze gives it, so a restart picks the wait up again rather
 * than sending the instruction twice. A restart in the moment between
 * sending and keeping the id cannot tell whether Braze started a build, so
 * that job stops and says where to look.
 *
 * Nothing here holds a campaign up: no move waits on a build, and every
 * build ends, finished or failed, within `buildWait.limitMs` of being sent.
 */

/** How long to wait between looks at the assistant's job, and when to give up on it. Tests shorten these. */
export const buildWait = { firstMs: 15_000, maxMs: 60_000, factor: 1.5, limitMs: 20 * 60_000, misses: 3 };

export type BuildMode = "build" | "fix";

export type BuildPayload = {
  campaignId: string;
  target: BrazeTarget;
  actorId: string;
  mode: BuildMode;
  /** The Canvas a follow-up changes; null for a new build. */
  canvasId: string | null;
  instruction: string;
  plan: CanvasPlan;
};

/** Kept on the job row while it runs; what a restart resumes from. */
export type BuildProgress = {
  phase: "sending" | "waiting" | "reading";
  operatorJobId?: string;
  sentAt?: number;
  polls?: number;
  reply?: string;
};

export type BuildOutcome =
  | {
      ok: true;
      state: "matches" | "differences";
      canvas: { id: string; name: string };
      differences: string[];
      notes: string[];
      byHand: string[];
      /** Null for a Canvas a person had the Operator build in Braze and the app only checked. */
      reply: string | null;
      operatorJobId: string | null;
    }
  | {
      ok: false;
      state: "not_draft" | "limit" | "timeout" | "signin" | "failed";
      error: string;
      reply: string | null;
      operatorJobId: string | null;
      /** A Canvas the job left behind, when one is found under the planned name. */
      canvas: { id: string; name: string; draft: boolean } | null;
    };

export type BuildView = {
  jobId: string;
  mode: BuildMode;
  status: JobRow["status"];
  phase: BuildProgress["phase"] | null;
  startedAt: string;
  /** The assistant's latest words while it works. */
  reply: string | null;
  outcome: BuildOutcome | null;
  lastError: string | null;
};

const keyFor = (campaignId: string, target: BrazeTarget) => `canvas_build:${campaignId}:${target}`;

/** The plan for the campaign as it stands, from its details and what the upload put in this workspace. */
export async function planFor(campaignId: string, target: BrazeTarget): Promise<{ plan: CanvasPlan } | { error: string }> {
  const config = requireBraze(target);
  if ("error" in config) return config;
  const [campaign, spec, brief, uploaded, block, settings] = await Promise.all([
    db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) }),
    currentSpec(campaignId),
    currentBrief(campaignId),
    db
      .select({ templateName: brazeTemplates.templateName, touchpointKey: contentItems.touchpointKey, variantKey: contentItems.variantKey })
      .from(brazeTemplates)
      .innerJoin(contentItems, eq(contentItems.id, brazeTemplates.contentItemId))
      .where(and(eq(brazeTemplates.campaignId, campaignId), eq(brazeTemplates.workspace, config.workspaceId))),
    db.query.brazeBlocks.findFirst({ where: and(eq(brazeBlocks.campaignId, campaignId), eq(brazeBlocks.workspace, config.workspaceId)) }),
    getConfig(),
  ]);
  if (!campaign || !brief) return { error: "Campaign not found." };
  if (uploaded.length === 0) return { error: `Upload this campaign's emails to ${config.workspace} first: the Canvas is built from them.` };
  const canvasName = spec?.details.campaignName.trim() || campaign.name;
  const issue = nameLimits(canvasName, rulesFor(settings.teamRules, campaign.workstreamId).naming)[0];
  if (issue) return { error: `The Canvas can't be named "${canvasName}": ${issue.message}` };
  const product = await db.query.workstreams.findFirst({ where: eq(workstreams.id, campaign.workstreamId) });

  const planned = canvasPlan({
    workspace: config.workspace,
    canvasName,
    tags: [product?.name ?? "", campaign.quarterTag ?? ""],
    audience: brief.mainTg,
    offerDays: spec ? (OFFER_DAYS[spec.details.offerDuration.choice] ?? null) : null,
    brief,
    emails: uploaded.map((u) => ({ ...u, variantKey: u.variantKey || NO_AXES })),
    appCopy: block ? { block: block.blockName, variables: await appVariablesFor(campaignId) } : null,
  });
  if ("missing" in planned)
    return { error: `The upload to ${config.workspace} does not cover every send. Upload the emails again. ${planned.missing.join("; ")}.` };
  return { plan: planned };
}

/** The newest build for a campaign in a workspace, as the Braze panel shows it. */
export async function latestBuild(campaignId: string, target: BrazeTarget): Promise<BuildView | null> {
  const job = await db.query.jobs.findFirst({
    where: sql`${jobs.type} = 'canvas_build' and json_extract(${jobs.payload}, '$.campaignId') = ${campaignId} and json_extract(${jobs.payload}, '$.target') = ${target}`,
    orderBy: [desc(sql`rowid`)],
  });
  if (!job) return null;
  const progress = job.progress as BuildProgress | null;
  return {
    jobId: job.id,
    mode: (job.payload as BuildPayload).mode,
    status: job.status,
    phase: progress?.phase ?? null,
    startedAt: job.createdAt.toISOString(),
    reply: progress?.reply ?? null,
    outcome: (job.result as BuildOutcome | null) ?? null,
    lastError: job.lastError,
  };
}

/**
 * Queues a build, or with `fix` a follow-up that sends the last build's
 * differences back with the whole description again. Refuses, before
 * anything reaches Braze, what would make a second Canvas or act on a stale one.
 */
export async function startCanvasBuild(
  campaignId: string,
  target: BrazeTarget,
  actorId: string,
  mode: BuildMode,
): Promise<{ ok: true; jobId: string } | { ok: false; message: string }> {
  const fail = (message: string) => ({ ok: false as const, message });
  if (!canvasBuildEnabled()) return fail("Building a Canvas with Braze's assistant is switched off. Set BRAZE_CANVAS_BUILD once it has been checked in the test workspace.");
  const gap = operatorSetupGap(target);
  if (gap) return fail(gap);
  const config = requireBraze(target);
  if ("error" in config) return fail(config.error);

  const last = await latestBuild(campaignId, target);
  if (last && (last.status === "queued" || last.status === "running")) return fail("A build for this workspace is already running. Wait for it to finish.");
  const planned = await planFor(campaignId, target);
  if ("error" in planned) return fail(planned.error);
  const { plan } = planned;

  let fix: { canvasId: string; differences: string[] } | undefined;
  if (mode === "fix") {
    const linked = await db.query.brazeCanvases.findFirst({
      where: and(eq(brazeCanvases.campaignId, campaignId), eq(brazeCanvases.workspace, config.workspaceId)),
    });
    const outcome = last?.outcome;
    if (!outcome?.ok || outcome.state !== "differences" || linked?.canvasId !== outcome.canvas.id)
      return fail("There are no differences to fix: the last build here matched, failed, or its Canvas is no longer the one linked.");
    fix = { canvasId: outcome.canvas.id, differences: outcome.differences };
  } else {
    const named = await canvasesNamed(target, plan.canvasName);
    if ("error" in named) return fail(`Couldn't check ${config.workspace} for a Canvas of the same name: ${named.error}`);
    if (named.length)
      return fail(`${config.workspace} already has a Canvas named "${plan.canvasName}". Link it with Change, or rename or archive it in Braze before building another.`);
  }

  const instruction = canvasInstruction(plan, fix);
  const payload: BuildPayload = { campaignId, target, actorId, mode, canvasId: fix?.canvasId ?? null, instruction, plan };
  const { jobId, existing } = await enqueue({ type: "canvas_build", payload, idempotencyKey: keyFor(campaignId, target), maxAttempts: 1 });
  if (existing) return fail("A build for this workspace is already running. Wait for it to finish.");
  await logEvent({
    campaignId,
    actorId,
    type: "braze.canvas_build_started",
    payload: { workspace: config.workspace, mode, jobId, canvas: plan.canvasName, canvasId: fix?.canvasId ?? null, instruction },
  });
  const { wakeJobRunner } = await import("@/server/jobs/runner");
  wakeJobRunner();
  return { ok: true, jobId };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const KIND_STATE: Record<OperatorFailure["kind"], "limit" | "signin" | "failed"> = {
  limit: "limit",
  signin: "signin",
  refused: "failed",
  unreachable: "failed",
};

/**
 * Runs one build to its end, from wherever a restart left it. Every end is
 * recorded in the audit trail with who started it, the job id, the
 * assistant's reply and what the check found.
 */
export async function runCanvasBuild(
  p: BuildPayload,
  progress: (p: BuildProgress) => Promise<void>,
  resumed: BuildProgress | null,
): Promise<BuildOutcome> {
  let outcome: BuildOutcome;
  try {
    outcome = await build(p, progress, resumed);
  } catch (error) {
    outcome = { ok: false, state: "failed", error: error instanceof Error ? error.message : String(error), reply: null, operatorJobId: resumed?.operatorJobId ?? null, canvas: null };
  }
  await logEvent({
    campaignId: p.campaignId,
    actorType: "system",
    type: "braze.canvas_build_finished",
    payload: {
      workspace: p.plan.workspace,
      target: p.target,
      startedBy: p.actorId,
      mode: p.mode,
      operatorJobId: outcome.operatorJobId,
      reply: outcome.reply,
      outcome: outcome.state,
      canvas: outcome.canvas?.name ?? null,
      canvasId: outcome.canvas?.id ?? null,
      differences: outcome.ok ? outcome.differences : [],
      error: outcome.ok ? null : outcome.error,
    },
  });
  return outcome;
}

async function build(p: BuildPayload, progress: (p: BuildProgress) => Promise<void>, resumed: BuildProgress | null): Promise<BuildOutcome> {
  const name = p.plan.canvasName;
  const where = p.plan.workspace;
  const failed = async (state: Exclude<BuildOutcome["state"], "matches" | "differences">, error: string, operatorJobId: string | null, reply: string | null): Promise<BuildOutcome> => ({
    ok: false,
    state,
    error,
    reply,
    operatorJobId,
    canvas: await leftBehind(p),
  });

  if (resumed?.phase === "sending" && !resumed.operatorJobId)
    return {
      ok: false,
      state: "failed",
      error: `The app restarted while sending the instruction, so it can't tell whether Braze started building. Look in ${where} for a Canvas named "${name}" before building again.`,
      reply: null,
      operatorJobId: null,
      canvas: null,
    };

  const client = await operatorConnection.open(p.target);
  if ("error" in client) return { ok: false, state: "signin", error: client.error, reply: null, operatorJobId: null, canvas: null };

  let state: BuildProgress = resumed?.operatorJobId ? resumed : { phase: "sending" };
  if (!state.operatorJobId) {
    await progress(state);
    const sent = await client.send(p.instruction);
    if (!sent.ok) return { ok: false, state: KIND_STATE[sent.kind], error: sent.message, reply: null, operatorJobId: null, canvas: null };
    state = { phase: "waiting", operatorJobId: sent.jobId, sentAt: Date.now(), polls: 0 };
    await progress(state);
    await logEvent({ campaignId: p.campaignId, actorType: "system", type: "braze.canvas_build_sent", payload: { workspace: where, operatorJobId: sent.jobId } });
  }
  const jobId = state.operatorJobId!;

  // Poll with a growing pause until the job ends or the limit passes; the limit counts from sending, across restarts.
  let reply = state.reply ?? "";
  let misses = 0;
  if (state.phase === "waiting")
    for (;;) {
      const left = state.sentAt! + buildWait.limitMs - Date.now();
      if (left <= 0) {
        const cancelled = await client.cancel(jobId);
        return failed(
          "timeout",
          `Braze's assistant had not finished after ${Math.round(buildWait.limitMs / 60_000)} minutes, so the job was ${cancelled.ok ? "cancelled" : `left (cancelling failed: ${cancelled.message})`}.`,
          jobId,
          reply || null,
        );
      }
      await sleep(Math.min(left, buildWait.firstMs * buildWait.factor ** (state.polls ?? 0), buildWait.maxMs));
      const r = await client.result(jobId);
      if (!r.ok) {
        if (r.kind === "signin" || r.kind === "limit") return failed(KIND_STATE[r.kind], r.message, jobId, reply || null);
        // A missed answer or two is the network; more is Braze saying no.
        if (++misses >= buildWait.misses) return failed("failed", r.message, jobId, reply || null);
        continue;
      }
      misses = 0;
      reply = r.reply;
      if (r.state === "running") {
        state = { ...state, polls: (state.polls ?? 0) + 1, reply };
        await progress(state);
        continue;
      }
      if (r.state !== "finished")
        return failed("failed", `Braze's assistant ${r.state === "cancelled" ? "stopped the job" : "could not finish the job"}.`, jobId, reply || null);
      break;
    }

  await progress({ ...state, phase: "reading", reply });
  let canvasId = p.canvasId;
  if (!canvasId) {
    const named = await canvasesNamed(p.target, name);
    if ("error" in named) return failed("failed", `The job finished, but ${where}'s Canvases couldn't be read: ${named.error}`, jobId, reply);
    if (named.length !== 1)
      return failed(
        "failed",
        named.length
          ? `The job finished and ${where} now has ${named.length} Canvases named "${name}". Keep one, archive the others in Braze, then link it.`
          : `The job finished, but ${where} has no Canvas named "${name}". The assistant's reply says what it did.`,
        jobId,
        reply,
      );
    canvasId = named[0].id;
  }
  const check = await checkAgainstPlan(p.campaignId, p.target, canvasId, p.plan);
  if (!check.ok) return failed("failed", check.message, jobId, reply);
  return outcomeOf(check, p.plan, reply, jobId);
}

/** What a read-back means, the same after a job and after a check by hand. */
export function outcomeOf(check: Extract<PlanCheck, { ok: true }>, plan: CanvasPlan, reply: string | null, operatorJobId: string | null): BuildOutcome {
  if (!check.canvas.draft)
    return {
      ok: false,
      state: "not_draft",
      error: check.differences[0],
      reply,
      operatorJobId,
      canvas: { id: check.canvas.id, name: check.canvas.name, draft: false },
    };
  return {
    ok: true,
    state: check.differences.length ? "differences" : "matches",
    canvas: { id: check.canvas.id, name: check.canvas.name },
    differences: check.differences,
    notes: check.notes,
    byHand: [...plan.byHand, "Check each delay and, with variants, each share in Braze: its API does not return them."],
    reply,
    operatorJobId,
  };
}

/** A Canvas under the planned name after a failed job: it may be partly built, and it must not be live. */
async function leftBehind(p: BuildPayload): Promise<{ id: string; name: string; draft: boolean } | null> {
  const id = p.canvasId ?? (await canvasesNamed(p.target, p.plan.canvasName).then((n) => ("error" in n || n.length !== 1 ? null : n[0].id)));
  if (!id) return null;
  const peek = await peekCanvas(p.target, id);
  return "error" in peek ? null : { id, ...peek };
}
