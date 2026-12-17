import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { briefs, briefVersions, campaigns, contentItems, contentVersions, disclaimers } from "@/server/db/schema";
import { userError } from "@/server/user-error";
import { getConfig, type AppConfig } from "@/server/config";
import { runGuardrails } from "@/server/guardrails";
import { activeExceptions, applyExceptions } from "@/server/guardrails/exceptions";
import { guardrailsFor, sendOf } from "@/server/guardrails/team";
import { applyMove } from "@/server/workflow/engine";
import { insertEvent } from "@/server/workflow/event-row";
import { planRevert, type MovePlan } from "@/server/workflow/moves";
import { positionOf } from "@/server/workflow/states";
import { copyPayload, walkFields, type CopyPayload, type LintFinding } from "@/lib/schemas/copy";
import type { BriefPayload } from "@/lib/schemas/brief";
import { touchpointsFor } from "@/lib/schemas/brief";
import { parseBriefVersion } from "@/lib/spec/gaps";
import { itemLabel } from "@/server/copy/expected-cells";
import {
  cellRefFor,
  expectedDaysFor,
  factsFor,
  knownDayCounts,
} from "@/server/guardrails/facts-for";
import { templateFor } from "@/server/templates/registry";

/**
 * The single writer of `content_versions`.
 *
 * Both the typed path (`actions/copy.ts`) and the generated path
 * (`actions/ai.ts`) come through here, so the rules that make the workflow
 * trustworthy cannot be implemented twice and drift:
 *
 *   - versions are append-only; a save never mutates an existing row
 *   - guardrails run on every version, whoever wrote it
 *   - editing an approved item voids the copy gate and reverts the campaign,
 *     in the same transaction as the version
 *
 * It deliberately performs no role check. Callers are server actions and own
 * authorisation; this module is not exported to the client.
 */
export type WriteResult = {
  versionId: string;
  /** The copy as stored in the new version. */
  payload: CopyPayload;
  /** The copy of the version this one replaced; null for an item's first. */
  replaced: CopyPayload | null;
  versionNo: number;
  lint: LintFinding[];
  blocking: number;
};

export async function writeCopyVersion(args: {
  contentItemId: string;
  payload: unknown;
  brief: BriefPayload;
  authorType: "human" | "ai";
  /** Null for AI authorship; the acting user is recorded on the event either way. */
  authorUserId: string | null;
  actorId: string;
  changeSummary?: string | null;
  aiGenerationId?: string | null;
  /**
   * An AI write that rewrote only these paths: they take AI provenance, a
   * lock on them included, and every other field keeps what it had.
   */
  rewritten?: string[];
}): Promise<WriteResult> {
  const item = await db.query.contentItems.findFirst({
    where: eq(contentItems.id, args.contentItemId),
  });
  if (!item) throw new Error("Content item not found");

  const parsed = copyPayload.parse(args.payload);

  const previous = item.currentVersionId
    ? await db.query.contentVersions.findFirst({
        where: eq(contentVersions.id, item.currentVersionId),
      })
    : null;

  const next =
    args.authorType === "human"
      ? applyHumanLocks(parsed, previous?.payload ?? null, args.actorId)
      : applyAiProvenance(parsed, previous?.payload ?? null, args.rewritten);

  const lint = await lintFor({ item, payload: next, brief: args.brief });

  // Editing an approved item voids the gate — §5.3.
  const revert = item.status === "approved" ? await revertCopyGate(item, args) : null;

  const versionNo = (previous?.versionNo ?? 0) + 1;
  const version = db.transaction((tx) => {
    const version = tx
      .insert(contentVersions)
      .values({
        contentItemId: item.id,
        versionNo,
        payload: next,
        authorType: args.authorType,
        authorUserId: args.authorUserId,
        aiGenerationId: args.aiGenerationId ?? null,
        changeSummary: args.changeSummary ?? null,
        lint,
      })
      .returning()
      .get();
    tx.update(contentItems)
      .set({
        currentVersionId: version.id,
        status: item.status === "approved" ? "in_review" : item.status,
      })
      .where(eq(contentItems.id, item.id))
      .run();
    insertEvent(tx, {
      campaignId: item.campaignId,
      actorType: args.authorType === "ai" ? "ai" : "user",
      actorId: args.actorId,
      type: "version.created",
      payload: {
        contentItemId: item.id,
        versionNo,
        authorType: args.authorType,
        userId: args.authorUserId,
        lintFails: lint.filter((l) => l.level === "fail").length,
      },
    });
    if (revert) applyMove(tx, { campaignId: item.campaignId, actorId: args.actorId, plan: revert });
    return version;
  });

  return {
    versionId: version.id,
    payload: next,
    replaced: previous?.payload ?? null,
    versionNo,
    lint,
    blocking: lint.filter((l) => l.level === "fail").length,
  };
}

async function revertCopyGate(
  item: { campaignId: string; touchpointKey: string; variantKey: string; channel: string },
  args: { authorType: "human" | "ai"; brief: BriefPayload },
): Promise<MovePlan> {
  const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, item.campaignId) });
  if (!campaign) throw new Error("Campaign not found");
  return planRevert(
    positionOf(campaign),
    "copy",
    `Copy ${args.authorType === "ai" ? "regenerated" : "edited"} after approval (${itemLabel(item, args.brief)})`,
  );
}

/**
 * Recomputes the findings on an item's current version against the brief as
 * it stands now, in place: lint is derived data, so no version is written that
 * nobody authored.
 */
export async function relintCurrentVersion(item: typeof contentItems.$inferSelect): Promise<LintFinding[]> {
  if (!item.currentVersionId) throw userError("This item has no copy yet");
  const [version, brief] = await Promise.all([
    db.query.contentVersions.findFirst({ where: eq(contentVersions.id, item.currentVersionId) }),
    db
      .select({ payload: briefVersions.payload, spec: briefVersions.spec })
      .from(briefs)
      .innerJoin(briefVersions, eq(briefVersions.id, briefs.currentVersionId))
      .where(eq(briefs.campaignId, item.campaignId))
      .get(),
  ]);
  if (!version || !brief) throw userError("The campaign has no brief");
  const lint = await lintFor({ item, payload: version.payload, brief: parseBriefVersion(brief).payload });
  await db.update(contentVersions).set({ lint }).where(eq(contentVersions.id, version.id));
  return lint;
}

/**
 * The guardrail findings for one payload in one cell, against the brief as it
 * stands now. Shared by every version write and by the re-check that runs when
 * retention adds a value to the fact sheet — lint is derived from the brief,
 * so it can be recomputed without writing a new version. The rule states, the
 * lists, limits and checks from the team's pages are the campaign's product's,
 * and the campaign's overrides and skips apply.
 */
export async function lintFor(args: {
  item: { id: string; campaignId: string; touchpointKey: string; variantKey: string; channel: string };
  payload: CopyPayload;
  brief: BriefPayload;
}): Promise<LintFinding[]> {
  const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, args.item.campaignId) });
  const findings = cellFindings({ ...args, productId: campaign?.workstreamId }, await lintSettings());
  return applyExceptions(findings, await activeExceptions(args.item.campaignId), {
    contentItemId: args.item.id,
    payload: args.payload,
  });
}

/** What checking a cell reads besides the cell: the settings, the team rules among them, and the disclaimers in use. */
export type LintSettings = { config: AppConfig; knownDisclaimerIds: string[] };

export async function lintSettings(): Promise<LintSettings> {
  const config = await getConfig();
  const activeDisclaimers = await db.query.disclaimers.findMany({
    where: eq(disclaimers.active, true),
  });
  return { config, knownDisclaimerIds: activeDisclaimers.map((d) => d.id) };
}

/**
 * The guardrail findings for one cell of a product's campaign, before its
 * overrides and skips. Reads nothing, so the rules preview can check the same
 * copy against the rules in use and against a proposed change.
 */
export function cellFindings(
  args: {
    item: { touchpointKey: string | null; variantKey: string | null };
    payload: CopyPayload;
    brief: BriefPayload;
    productId: string | null | undefined;
  },
  { config, knownDisclaimerIds }: LintSettings,
): LintFinding[] {
  const cell = cellRefFor(args.item);
  const tp = touchpointsFor(args.brief).find((t) => t.key === cell.touchpointKey);

  // Guardrails run against the fact sheet for THIS cell, not the campaign's.
  // Early Renewal's verticals quote different prices, so a flat sheet would let
  // vertical A's price pass inside a vertical B email.
  const cellFacts = factsFor(args.brief, cell);
  const block = tp?.blocks.find((b) => b.kind === args.payload.channel);
  const templateKey = tp?.templateKey || args.brief.templateKey;

  return runGuardrails(
    args.payload,
    cellFacts,
    {
      expectedDays: expectedDaysFor(args.brief, cell),
      knownDays: knownDayCounts(args.brief),
      blockLimits: {
        titleLimit: block?.titleLimit ?? null,
        bodyLimit: block?.bodyLimit ?? null,
      },
      templateSupportsBullets: templateFor(templateKey)?.supportsBullets,
      messageType: args.brief.kind,
      send: tp ? sendOf(tp) : null,
    },
    {
      ...guardrailsFor(config, args.productId),
      tokenAllowlist: config.tokenAllowlist,
      knownDisclaimerIds,
    },
  );
}

/**
 * Marks fields the human actually changed as locked + human-authored. A field
 * with no earlier counterpart (the item's first version, a bullet just added)
 * changed from empty.
 */
export function applyHumanLocks(
  next: CopyPayload,
  previous: CopyPayload | null,
  userId: string,
): CopyPayload {
  const clone = structuredClone(next);

  const walk = (a: unknown, b: unknown): void => {
    if (!a || typeof a !== "object") return;
    const objA = a as Record<string, unknown>;
    const objB = b && typeof b === "object" ? (b as Record<string, unknown>) : null;

    if (typeof objA.text === "string" && "locked" in objA) {
      if (!objB && objA.source === "library") return;
      if (objA.text !== (objB ? objB.text : "")) {
        objA.source = "human";
        objA.status = "edited";
        objA.locked = true;
        objA.lastEditedBy = userId;
        // Editing a derived field is how a copywriter overrides the
        // derivation. Clearing the pointer is what records that, and what stops
        // re-derivation from putting the inherited wording back.
        objA.derivedFrom = null;
      }
      return;
    }
    for (const key of Object.keys(objA)) walk(objA[key], objB?.[key]);
  };

  walk(clone, previous);
  return clone;
}

/**
 * Normalises provenance on a generated payload.
 *
 * The model returns whatever `source`/`locked` values it likes — they are part
 * of the schema it fills in. None of that is trustworthy: provenance is a fact
 * about who wrote the text, so the server sets it. A field that was locked
 * before stays locked, and its previous metadata (including who last edited it)
 * is preserved; `lock-and-verify` has already proved the text is unchanged.
 *
 * With `rewritten`, only those paths were written by the model (a one-line
 * rewrite the person asked for by name, so its lock goes); every other field
 * is the stored one, byte for byte, and keeps its metadata.
 */
export function applyAiProvenance(
  next: CopyPayload,
  previous: CopyPayload | null,
  rewritten?: string[],
): CopyPayload {
  const clone = structuredClone(next);
  const previousByPath = new Map(
    previous ? walkFields(previous).map((f) => [f.path, f.field]) : [],
  );

  for (const { path, field } of walkFields(clone)) {
    const before = previousByPath.get(path);
    if (rewritten && !rewritten.includes(path)) continue;
    if (before?.locked && !rewritten) {
      field.source = before.source;
      field.status = before.status;
      field.locked = true;
      field.lastEditedBy = before.lastEditedBy;
      continue;
    }
    // A derived field is not model-authored: the server built it from another
    // field and recorded where from. Flattening it to "ai" would lose the
    // pointer and with it the ability to recompute.
    field.source = field.derivedFrom ? "derived" : "ai";
    field.status = "draft";
    field.locked = false;
    field.lastEditedBy = null;
  }
  return clone;
}
