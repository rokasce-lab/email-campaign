/**
 * The generation core — one run, from a scope to written versions.
 *
 * Extracted from the server action so a background job can run it with no
 * request context: it takes an actor id rather than reading a session, never
 * calls `revalidatePath`, and reports progress through a callback. Everything
 * below the seam — the provider, the prompt, lock-and-verify, the archive —
 * is unchanged.
 *
 * Order matters, and it is not the obvious one:
 *
 *   1. chunks run in send order, each seeing what the earlier sends said, so
 *      reminders escalate instead of repeating;
 *   2. the whole response is resolved and every locked field verified BEFORE
 *      anything is written — a regeneration that clobbers one human edit costs
 *      more trust than a failed one, so it fails whole;
 *   3. every attempt, success or failure, is archived with tokens and cost;
 *   4. versions are written through the same helper the typed path uses, so
 *      guardrails and approval-voiding cannot be skipped here.
 */
import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { aiGenerations, campaigns, contentItems, contentVersions } from "@/server/db/schema";
import { getConfig } from "@/server/config";
import {
  copyProvider,
  describeViolations,
  providerStatus,
  verifyLockedFields,
} from "@/server/ai";
import type { GenerateRequest } from "./provider";
import { writeCopyVersion, type WriteResult } from "@/server/copy/write-version";
import { currentBrief } from "@/server/actions/copy";
import { aiChangeRequests, answeredBy, resolveConsumedComments } from "@/server/copy/change-requests";
import { logEvent } from "@/server/workflow/engine";
import { walkFields, type CopyPayload, type LintFinding } from "@/lib/schemas/copy";
import type { BriefPayload } from "@/lib/schemas/brief";
import type { BlockKind } from "@/lib/schemas/blocks";
import { cellKey, encodeVariantKey, parseCellKey } from "@/lib/schemas/variant-key";
import { resolveDraft } from "@/server/copy/resolve-draft";
import { planChunks } from "@/server/ai/plan-chunks";
import { expectedCells, itemLabel } from "@/server/copy/expected-cells";
import { generationClosed } from "@/server/workflow/rights";
import { positionOf } from "@/server/workflow/states";
import { selectExemplars } from "./exemplars";
import { guidanceFor } from "./guidance";
import { guardrailsFor } from "@/server/guardrails/team";
import { itemsForScope, scopeTouchpointKeys, type GenerationScope } from "./scope";
import { archive, latestGenerationId } from "./generation-archive";
import { runChunks } from "./run-chunks";
import { emailsSharingField, fieldInstruction, spliceField, type FieldTarget } from "./field-rewrite";
import { fieldLabel } from "@/lib/field-labels";
import { rederiveSiblings } from "@/server/copy/rederive";


type Item = typeof contentItems.$inferSelect;

export type GenerationProgress = {
  phase: "planning" | "writing" | "resolving" | "verifying" | "saving";
  chunkIndex: number;
  chunkCount: number;
  chunkLabel: string;
  chunksDone: Array<{
    label: string;
    latencyMs: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
  }>;
};

export type GenerateOutcome =
  | {
      ok: true;
      generationId: string | null;
      itemsWritten: number;
      blocking: number;
      warnings: number;
      rationale: string;
      changeNotes: Array<{ touchpointId: string; fieldPath: string; text: string }>;
      /** Cells the brief asked for that the model did not return. */
      missingCells: string[];
      missingCellLabels: string[];
      /** Shared-row values copied from the owning sibling. */
      reconciled: number;
      costMicros: number | null;
      meta: {
        model: string;
        promptVersion: string;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        latencyMs: number;
      };
    }
  | { ok: false; reason: string; detail: string };

const noteCellKey = (touchpointId: string, axisValues: Array<{ axisId: string; valueId: string }>) =>
  cellKey(
    touchpointId,
    encodeVariantKey(Object.fromEntries(axisValues.map((a) => [a.axisId, a.valueId]))),
    "email",
  );

export async function generateCopy(args: {
  campaignId: string;
  actorId: string;
  scope: GenerationScope;
  instruction?: string;
  onProgress?: (p: GenerationProgress) => Promise<void> | void;
}): Promise<GenerateOutcome> {
  const status = providerStatus();
  if (!status.available)
    return { ok: false, reason: "unavailable", detail: status.reason ?? "AI generation is switched off." };

  const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, args.campaignId) });
  if (!campaign) return { ok: false, reason: "error", detail: "Campaign not found" };
  const closed = generationClosed(positionOf(campaign));
  if (closed) return { ok: false, reason: "closed", detail: closed };

  const brief = await currentBrief(args.campaignId);
  if (!brief) return { ok: false, reason: "error", detail: "The brief must be saved before copy can be generated." };

  const allItems = await db.query.contentItems.findMany({ where: eq(contentItems.campaignId, args.campaignId) });
  const items = itemsForScope(brief, allItems, args.scope);
  if (items.length === 0)
    return { ok: false, reason: "error", detail: "Create the content items from the brief first." };

  const config = await getConfig();
  const guidance = guidanceFor(config, campaign.workstreamId);
  const guardrails = guardrailsFor(config, campaign.workstreamId);
  const locks = await lockedFieldsFor(items);
  const field = args.scope.kind === "field" ? fieldRun(brief, items, locks.previousByCell, args.scope) : null;
  if (field && !field.ok) return { ok: false, reason: "error", detail: field.detail };
  const instruction = field
    ? fieldInstruction({ label: field.label, where: field.where, current: field.current, request: args.instruction?.trim() })
    : args.instruction?.trim();
  const fedComments = (await aiChangeRequests(args.campaignId, items.map((i) => i.id))).filter(
    (c) => !field || (c.fieldPath === field.path && field.itemIds.has(c.contentItemId)),
  );
  const request: GenerateRequest = {
    brief,
    voiceCharter: guidance.voiceCharter,
    copyExamples: guidance.copyExamples,
    // The same limits and banned phrases the guardrails will check this product's copy against.
    limits: guardrails.limits,
    bannedClaims: guardrails.lexicons.banned,
    exemplars: await selectExemplars(db, { workstreamId: campaign.workstreamId, brief }),
    // The line being rewritten is the one lock the person lifts by asking.
    lockedFields: field ? locks.emailLocks.filter((l) => !field.lockPaths.has(l.path)) : locks.emailLocks,
    instruction,
    changeRequests: fedComments.map(({ fieldPath, body }) => ({ path: fieldPath ?? "(whole item)", body })),
    parentGenerationId: (await latestGenerationId(args.campaignId)) ?? undefined,
  };

  const provider = copyProvider();
  const purpose = items.some((i) => i.currentVersionId) ? "copy_revision" : "copy_draft";

  // Chunk by touchpoint. Early Renewal is 34 cells and would overflow
  // max_tokens in one response, and a truncated response is not a partial
  // success — it fails schema validation outright.
  const scopedKeys = new Set(items.map((i) => `${i.touchpointKey}#${i.variantKey}#${i.channel}`));
  const chunks = planChunks(brief, {
    onlyTouchpointKeys: scopeTouchpointKeys(args.scope),
    onlyCells: args.scope.kind === "campaign" || args.scope.kind === "touchpoint" ? undefined : scopedKeys,
  });
  const askedCells = expectedCells(brief).filter((c) =>
    chunks.some((ch) => ch.cells.some((x) => x.touchpointKey === c.touchpointKey && x.variantKey === c.variantKey && x.block === c.block)),
  );

  const run = await runChunks({
    provider,
    request,
    brief,
    chunks,
    campaignId: args.campaignId,
    purpose,
    previous: locks.previousByCell,
    onProgress: args.onProgress,
  });
  const result = run.result;
  const archiveRun = (model: string, error: string | null) =>
    archive({ campaignId: args.campaignId, purpose, request, result, model, error, parentGenerationId: request.parentGenerationId ?? null });
  const afterChunks = (phase: GenerationProgress["phase"]) =>
    args.onProgress?.({ phase, chunkIndex: chunks.length, chunkCount: chunks.length, chunkLabel: "", chunksDone: run.done });

  if (!result.ok) {
    if (!run.parentId)
      await archiveRun(provider.name, result.detail);
    await logEvent({ campaignId: args.campaignId, actorType: "ai", actorId: args.actorId, type: "ai.generation_failed", payload: { reason: result.reason, detail: result.detail } });
    return { ok: false, reason: result.reason, detail: result.detail };
  }

  await afterChunks("resolving");
  const resolved = resolveDraft(brief, result.pkg, { cells: askedCells, previous: locks.previousByCell });

  // Lock-and-verify: the guarantee that a regeneration can never silently
  // discard a copywriter's edit. Checked before a single row is written — and
  // checked again against the locks as they stand NOW, because a save made
  // during a minute-long run is a lock this request never saw.
  await afterChunks("verifying");
  const fresh = await lockedFieldsFor(items);
  // A one-line rewrite keeps the line from the draft and everything else as
  // it is stored now, so an edit saved during the run survives it.
  const spliced = field ? spliceLine(field, resolved.byCell, fresh.previousByCell, locks.previousByCell) : null;
  if (spliced && !spliced.ok) {
    await archiveRun(result.meta.model, spliced.detail);
    return { ok: false, reason: "invalid", detail: spliced.detail };
  }
  const toWrite = spliced?.ok ? spliced.byCell : resolved.byCell;
  // A one-line rewrite writes only the cells sharing the line; the rest of the
  // group was context, and its locks are not this run's to verify.
  const verdict = verifyLockedFields(
    toWrite,
    field
      ? fresh.emailLocks.filter((l) => !field.lockPaths.has(l.path) && field.cells.some((c) => l.path.startsWith(`${c}.`)))
      : fresh.emailLocks,
  );
  if (!verdict.ok) {
    const edited = fresh.emailLocks.some((l) => !locks.emailLocks.some((o) => o.path === l.path && o.text === l.text));
    const detail = edited
      ? `Copy was edited while the draft was being written, so the draft is out of date. Nothing was written — regenerate to include the edit.\n${describeViolations(verdict)}`
      : describeViolations(verdict);
    await archiveRun(provider.name, detail);
    await logEvent({ campaignId: args.campaignId, actorType: "ai", actorId: args.actorId, type: "ai.generation_rejected", payload: { violations: verdict.violations.map((v) => v.path) } });
    return { ok: false, reason: "locked_fields", detail };
  }

  // The model's own notes, mapped onto the cells they concern. Recorded now so
  // a copywriter opening the item next week still sees why it says what it says.
  const suggestions = [
    ...(result.pkg.rationale ? [{ cellKey: null, fieldPath: "", kind: "rationale" as const, text: result.pkg.rationale }] : []),
    ...result.pkg.cells.flatMap((cell) =>
      cell.notes.map((note) => ({ cellKey: noteCellKey(cell.touchpointId, cell.axisValues), fieldPath: note.fieldPath, kind: note.kind, text: note.text })),
    ),
  ];

  const generationId =
    run.parentId ??
    (await archiveRun(result.meta.model, null));
  if (suggestions.length)
    await db.update(aiGenerations).set({ suggestions }).where(eq(aiGenerations.id, generationId));

  await afterChunks("saving");

  // Split the package across the items it was asked to fill. An item the model
  // did not return is left untouched rather than blanked.
  let written = 0;
  const lint: LintFinding[] = [];
  const producedFor = new Map<string, WriteResult>();
  for (const item of items) {
    const payload = toWrite.get(cellKey(item.touchpointKey, item.variantKey, item.channel as BlockKind));
    if (!payload) continue;
    const outcome = await writeCopyVersion({
      contentItemId: item.id,
      payload,
      brief,
      authorType: "ai",
      authorUserId: null,
      actorId: args.actorId,
      changeSummary: field
        ? `AI rewrite of the ${field.label.toLowerCase()}`
        : purpose === "copy_revision" ? (instruction ? "AI revision from the copywriter's instruction" : "AI revision from review comments") : "AI first draft",
      aiGenerationId: generationId,
      rewritten: field ? [field.path] : undefined,
    });
    lint.push(...outcome.lint);
    producedFor.set(item.id, outcome);
    written++;
    // The notifications follow their email's new line, as they do after a typed save.
    if (field) await rederiveSiblings({ emailItemId: item.id, actorId: args.actorId, brief });
  }

  if (written === 0) {
    await logEvent({ campaignId: args.campaignId, actorType: "ai", actorId: args.actorId, type: "ai.generation_failed", payload: { generationId, itemsWritten: 0, model: result.meta.model, reason: "no_matching_items" } });
    return {
      ok: false,
      reason: "invalid",
      detail: "The generation did not contain copy for any of this campaign's items — check that the brief's sends and variants match the cells the model returned.",
    };
  }

  // A comment the model was given is answered once its item has a new version
  // that changes what the comment is about, whichever button started the run.
  // A comment on a hand-edited line is still fed, since the model may answer
  // it elsewhere, but that line is locked, so the comment stays open.
  await resolveConsumedComments({
    campaignId: args.campaignId,
    actorId: args.actorId,
    consumed: fedComments.flatMap((c) => {
      const written = producedFor.get(c.contentItemId);
      return written && answeredBy(c, written.replaced, written.payload) ? [{ commentId: c.commentId, versionId: written.versionId }] : [];
    }),
  });

  // A one-line rewrite keeps every other cell as stored, so a cell the model skipped is not missing.
  const missing = field ? [] : resolved.missing;
  const missingCellLabels = missing.map((k) => {
    const ref = parseCellKey(k);
    return ref ? itemLabel({ touchpointKey: ref.touchpointKey, channel: ref.block, variantKey: ref.variantKey }, brief) : k;
  });

  await logEvent({
    campaignId: args.campaignId,
    actorType: "ai",
    actorId: args.actorId,
    type: "ai.generation_applied",
    payload: { generationId, itemsWritten: written, missingCells: missing.length, reconciled: resolved.reconciled.length, model: result.meta.model, cacheReadTokens: result.meta.cacheReadTokens, scope: args.scope },
  });

  return {
    ok: true,
    generationId,
    itemsWritten: written,
    blocking: lint.filter((l) => l.level === "fail").length,
    warnings: lint.filter((l) => l.level === "warn").length,
    rationale: result.pkg.rationale,
    changeNotes: result.pkg.changeNotes,
    missingCells: missing,
    missingCellLabels,
    reconciled: resolved.reconciled.length,
    costMicros: run.costMicros,
    meta: {
      model: result.meta.model,
      promptVersion: result.meta.promptVersion,
      inputTokens: result.meta.inputTokens,
      outputTokens: result.meta.outputTokens,
      cacheReadTokens: result.meta.cacheReadTokens,
      latencyMs: result.meta.latencyMs,
    },
  };
}

/* ------------------------------------------------------------------ pieces */

type FieldRun = {
  ok: true;
  path: string;
  label: string;
  where: string;
  /** The line's text when the run started. */
  current: string;
  /** Cells the line lands on: the target and the siblings sharing its row. */
  cells: string[];
  itemIds: Set<string>;
  /** Lock keys (`cell.path`) the rewrite lifts. */
  lockPaths: Set<string>;
};

/** What a one-line rewrite needs, or why the line cannot be rewritten. */
function fieldRun(
  brief: BriefPayload,
  items: Item[],
  previous: Map<string, CopyPayload>,
  target: FieldTarget,
): FieldRun | { ok: false; detail: string } {
  const sharing = emailsSharingField(brief, items, target).filter((i) => i.currentVersionId);
  const cells = sharing.map((i) => cellKey(i.touchpointKey, i.variantKey, "email"));
  const own = cellKey(target.touchpointKey, target.variantKey, "email");
  const payload = previous.get(own);
  if (!payload || !cells.includes(own)) return { ok: false, detail: "Write this email before rewriting one of its lines." };
  const current = walkFields(payload).find((f) => f.path === target.path)?.field;
  if (!current) return { ok: false, detail: "This line isn't in the email, so it cannot be rewritten." };
  const label = fieldLabel(target.path);
  if (current.source === "library")
    return { ok: false, detail: `The ${label.toLowerCase()} cannot be rewritten here.` };
  return {
    ok: true,
    path: target.path,
    label,
    where: itemLabel({ ...target, channel: "email" }, brief),
    current: current.text,
    cells,
    itemIds: new Set(sharing.map((i) => i.id)),
    lockPaths: new Set(cells.map((c) => `${c}.${target.path}`)),
  };
}

/** The stored emails with only the rewritten line taken from the draft. */
function spliceLine(
  field: FieldRun,
  drafted: Map<string, CopyPayload>,
  stored: Map<string, CopyPayload>,
  atStart: Map<string, CopyPayload>,
): { ok: true; byCell: Map<string, CopyPayload> } | { ok: false; detail: string } {
  const byCell = new Map<string, CopyPayload>();
  for (const cell of field.cells) {
    const now = stored.get(cell);
    const textAt = (p: CopyPayload | undefined) => walkFields(p ?? null).find((f) => f.path === field.path)?.field.text;
    if (!now || textAt(now) !== textAt(atStart.get(cell)))
      return { ok: false, detail: `The ${field.label.toLowerCase()} was edited while the AI was writing, so nothing was changed. Ask again to rewrite the new text.` };
    const draft = drafted.get(cell);
    const next = draft ? spliceField(now, draft, field.path) : null;
    if (!next) return { ok: false, detail: `The AI did not return a ${field.label.toLowerCase()}, so nothing was changed. Try again.` };
    byCell.set(cell, next);
  }
  return { ok: true, byCell };
}

/**
 * Every human-locked field, keyed the way lock-and-verify keys them, plus the
 * current payload per cell.
 *
 * Only EMAIL locks go to the model and the verifier. A locked notification
 * field is honoured differently: `resolveDraft` keeps the human's text over
 * the derivation, so the run does not fail for disagreeing with a derived
 * value the model never wrote. Library text (the signature) is excluded
 * because it is injected server-side and one newline versus two was a coin
 * flip that failed every regeneration.
 */
async function lockedFieldsFor(items: Item[]): Promise<{
  emailLocks: GenerateRequest["lockedFields"];
  previousByCell: Map<string, CopyPayload>;
}> {
  const emailLocks: GenerateRequest["lockedFields"] = [];
  const previousByCell = new Map<string, CopyPayload>();
  for (const item of items) {
    if (!item.currentVersionId) continue;
    const version = await db.query.contentVersions.findFirst({ where: eq(contentVersions.id, item.currentVersionId) });
    if (!version) continue;
    const cell = cellKey(item.touchpointKey, item.variantKey, item.channel as BlockKind);
    previousByCell.set(cell, version.payload);
    if (item.channel !== "email") continue;
    for (const { path, field } of walkFields(version.payload)) {
      if (!field.locked || field.source === "library") continue;
      emailLocks.push({ path: `${cell}.${path}`, text: field.text });
    }
  }
  return { emailLocks, previousByCell };
}
