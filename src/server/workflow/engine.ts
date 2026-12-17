import { and, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { itemLabel } from "@/server/copy/expected-cells";
import { parseTeamRules, rulesFor, type NamingRules } from "@/lib/rules/team-rules";
import { db, type Tx } from "@/server/db";
import {
  approvals,
  briefs,
  briefVersions,
  campaigns,
  comments,
  contentItems,
  contentVersions,
  events,
  ruleExceptions,
  settings,
  workstreams,
} from "@/server/db/schema";
import type { ApprovalGate } from "@/lib/schemas/types";
import { campaignGaps, parseBriefVersion } from "@/lib/spec/gaps";
import { TEMPLATE_KEYS } from "@/server/templates/registry";
import type { SessionUser } from "@/server/auth";
import { syncContentItems } from "@/server/copy/sync-items";
import { insertEvent } from "./event-row";
import { planMove, TransitionError, type MovePlan } from "./moves";
import { positionOf, stepIndex, type CampaignState } from "./states";
import { templateKitOf, type TemplateKitId } from "@/lib/template-kits";
import type { Move, WorkflowSnapshot } from "./transitions";

/**
 * The transition executor. Every change of a campaign's step or hold goes
 * through `applyMove`, so the guard check, the role check and the audit record
 * cannot be skipped by a caller that forgets.
 */

export async function logEvent(args: {
  campaignId?: string | null;
  actorType?: "user" | "system" | "ai";
  actorId?: string | null;
  type: string;
  payload?: unknown;
}): Promise<void> {
  await db.insert(events).values({
    campaignId: args.campaignId ?? null,
    actorType: args.actorType ?? "user",
    actorId: args.actorId ?? null,
    type: args.type,
    payload: (args.payload ?? null) as never,
  });
}

/**
 * Everything the guards may look at, read inside the transaction that writes
 * the move, so what a guard checked is what the move is written against. The
 * step gaps are worked out here, from the brief as stored, not handed in.
 */
export function buildSnapshot(tx: Tx, campaignId: string): WorkflowSnapshot {
  const items = tx.select().from(contentItems).where(eq(contentItems.campaignId, campaignId)).all();
  const productId = tx.select({ id: campaigns.workstreamId }).from(campaigns).where(eq(campaigns.id, campaignId)).get()?.id ?? "";
  const versionIds = items.map((i) => i.currentVersionId).filter((v): v is string => v !== null);
  const lintOf = new Map(
    (versionIds.length
      ? tx
          .select({ id: contentVersions.id, lint: contentVersions.lint })
          .from(contentVersions)
          .where(inArray(contentVersions.id, versionIds))
          .all()
      : []
    ).map((v) => [v.id, v.lint ?? []]),
  );
  const openComments = tx
    .select({ id: comments.id })
    .from(comments)
    .where(and(eq(comments.campaignId, campaignId), isNull(comments.resolvedAt), eq(comments.blocking, true)))
    .all();
  const brief = tx.select().from(briefs).where(eq(briefs.campaignId, campaignId)).get();
  const version = brief?.currentVersionId
    ? tx.select().from(briefVersions).where(eq(briefVersions.id, brief.currentVersionId)).get()
    : undefined;

  const parsed = version ? parseBriefVersion(version) : null;
  return {
    missing: campaignGaps(parsed, TEMPLATE_KEYS, namingIn(tx, productId), kitIn(tx, productId)),
    contentItems: items.map((item) => ({
      id: item.id,
      label: itemLabel(item, parsed?.payload),
      status: item.status,
      hasCopy: item.currentVersionId !== null,
      blockingLint: (lintOf.get(item.currentVersionId ?? "") ?? []).filter((l) => l.level === "fail").map((l) => l.detail),
    })),
    // `blocking`, not `feedToAi`: whether a comment holds the gate is a
    // workflow decision, independent of whether it is shown to the model.
    unresolvedBlockingComments: openComments.length,
    currentCopyVersionIds: versionIds,
    currentBriefVersionIds: brief?.currentVersionId ? [brief.currentVersionId] : [],
  };
}

export { TransitionError };

/** Marks the live approvals on a gate void, optionally only one person's; returns how many. */
function voidLive(
  tx: Tx,
  args: { campaignId: string; gate: ApprovalGate; reason: string; approvedBy?: string },
): number {
  return tx
    .update(approvals)
    .set({ voidedAt: new Date(), voidedReason: args.reason })
    .where(
      and(
        eq(approvals.campaignId, args.campaignId),
        eq(approvals.gate, args.gate),
        isNull(approvals.voidedAt),
        args.approvedBy ? eq(approvals.approvedBy, args.approvedBy) : undefined,
      ),
    )
    .run().changes;
}

/** Approved copy items go back to review, the status an edit to approved copy gives them. */
function reopenApproved(tx: Tx, args: { campaignId: string; actorId: string }): void {
  const reopened = tx
    .update(contentItems)
    .set({ status: "in_review" })
    .where(and(eq(contentItems.campaignId, args.campaignId), eq(contentItems.status, "approved")))
    .returning({ id: contentItems.id })
    .all();
  if (reopened.length > 0)
    insertEvent(tx, {
      campaignId: args.campaignId,
      actorId: args.actorId,
      type: "content.items_reopened",
      payload: { contentItemIds: reopened.map((i) => i.id) },
    });
}

/** The copy sign-off approves what the copywriter has not approved one by one; the event names those items. */
function approveOpenItems(tx: Tx, args: { campaignId: string; actorId: string }): void {
  const approved = tx
    .update(contentItems)
    .set({ status: "approved" })
    .where(and(eq(contentItems.campaignId, args.campaignId), ne(contentItems.status, "approved")))
    .returning({ id: contentItems.id })
    .all();
  if (approved.length > 0)
    insertEvent(tx, {
      campaignId: args.campaignId,
      actorId: args.actorId,
      type: "content.status_changed",
      payload: { contentItemIds: approved.map((i) => i.id), to: "approved", changed: approved.length },
    });
}

/**
 * Overrides, dismissals and skips given at Copywriter review or after are
 * withdrawn when the campaign goes back before that step: they were given by
 * whoever could move it on there, the copywriter among them, and at Preview
 * the requester answers for the copy again. The copywriter sees the findings
 * again at their review. Ones from before the step was kept stay. Returns how
 * many lapsed.
 */
function lapseReviewExceptions(tx: Tx, args: { campaignId: string; actorId: string; from: CampaignState; to: CampaignState }): number {
  if (args.to === args.from || stepIndex(args.to) < 0 || stepIndex(args.to) >= stepIndex("COPY_REVIEW")) return 0;
  const lapsed = tx
    .update(ruleExceptions)
    .set({ withdrawnAt: new Date(), withdrawnBy: args.actorId })
    .where(
      and(
        eq(ruleExceptions.campaignId, args.campaignId),
        isNull(ruleExceptions.withdrawnAt),
        inArray(ruleExceptions.step, ["COPY_REVIEW", "OUTPUT"]),
      ),
    )
    .returning({ id: ruleExceptions.id })
    .all();
  if (lapsed.length > 0)
    insertEvent(tx, {
      campaignId: args.campaignId,
      actorId: args.actorId,
      type: "rule.exceptions_lapsed",
      payload: { exceptionIds: lapsed.map((r) => r.id), count: lapsed.length, to: args.to },
    });
  return lapsed.length;
}

/**
 * The only writer of a campaign's step and hold. Runs inside the caller's
 * transaction, so the move, its approval rows and its events land together or
 * not at all. The update only matches while the campaign still stands where
 * the plan was made; a move that lost a race writes nothing. Returns how many
 * overrides, dismissals and skips lapsed with it, whose copy the caller
 * re-checks once the transaction is written.
 */
export function applyMove(
  tx: Tx,
  args: { campaignId: string; actorId: string; plan: MovePlan },
): number {
  const { campaignId, actorId, plan } = args;
  const hold =
    plan.to.paused === plan.from.paused
      ? {}
      : plan.to.paused
        ? { pausedAt: new Date(), pausedBy: actorId }
        : { pausedAt: null, pausedBy: null };
  const { changes } = tx
    .update(campaigns)
    .set({ status: plan.to.status, ...hold })
    .where(
      and(
        eq(campaigns.id, campaignId),
        eq(campaigns.status, plan.from.status),
        plan.from.paused ? isNotNull(campaigns.pausedAt) : isNull(campaigns.pausedAt),
      ),
    )
    .run();
  if (changes === 0)
    throw new TransitionError(
      "The campaign moved on while you were working on it. Reload the page and try again.",
    );

  if (plan.sign) {
    const { gate, targetVersionIds, note } = plan.sign;
    // One live row per person and gate is a unique index; an older sign-off
    // of theirs is superseded by this one.
    voidLive(tx, { campaignId, gate, reason: "Signed off again", approvedBy: actorId });
    tx.insert(approvals).values({ campaignId, gate, targetVersionIds, approvedBy: actorId, note }).run();
    insertEvent(tx, {
      campaignId,
      actorId,
      type: "approval.recorded",
      payload: { gate, targetVersionIds },
    });
  }

  if (plan.event) insertEvent(tx, { campaignId, actorId, ...plan.event });

  if (plan.voids) {
    const { gates, reason, revert, reopenApprovedItems } = plan.voids;
    for (const gate of gates) {
      const voidedCount = voidLive(tx, { campaignId, gate, reason });
      if (voidedCount > 0 || (revert && gate === gates[0]))
        insertEvent(tx, {
          campaignId,
          actorId,
          type: "approval.voided",
          payload: { gate, reason, voidedCount, ...revert },
        });
    }
    if (reopenApprovedItems) reopenApproved(tx, { campaignId, actorId });
  }

  if (plan.approveItems) approveOpenItems(tx, { campaignId, actorId });

  // Preview opens on the copy grid the signed-off details ask for.
  if (plan.syncItems) syncContentItems(tx, campaignId, actorId);

  return lapseReviewExceptions(tx, { campaignId, actorId, from: plan.from.status, to: plan.to.status });
}

/** The product's email template, read inside the move's transaction. */
function kitIn(tx: Tx, productId: string): TemplateKitId {
  return templateKitOf(tx.select({ kit: workstreams.templateKit }).from(workstreams).where(eq(workstreams.id, productId)).get()?.kit);
}

/** The imported naming rules, read inside the move's transaction. */
function namingIn(tx: Tx, productId: string): NamingRules | null {
  const row = tx.select().from(settings).where(eq(settings.key, "teamRules")).get();
  const products = tx.select({ id: workstreams.id, name: workstreams.name, slug: workstreams.slug }).from(workstreams).all();
  const parsed = parseTeamRules(row?.value, products);
  return parsed ? rulesFor(parsed, productId).naming : null;
}

/**
 * A person's move: the campaign is read, the guards run and the move is
 * written in one synchronous transaction, so the role, the guard and the
 * sign-off are checked against the rows the move is written over. Returns the
 * gate it signed, if any, and how many exceptions lapsed with it.
 */
export function transition(args: {
  campaignId: string;
  move: Move;
  user: SessionUser;
  note?: string;
}): { signed: ApprovalGate | null; lapsed: number } {
  return db.transaction((tx) => {
    const campaign = tx.select().from(campaigns).where(eq(campaigns.id, args.campaignId)).get();
    if (!campaign) throw new TransitionError("Campaign not found");
    const plan = planMove({
      at: positionOf(campaign),
      move: args.move,
      role: args.user.role,
      snap: buildSnapshot(tx, args.campaignId),
      note: args.note,
    });
    const lapsed = plan ? applyMove(tx, { campaignId: args.campaignId, actorId: args.user.id, plan }) : 0;
    return { signed: plan?.sign?.gate ?? null, lapsed };
  });
}
