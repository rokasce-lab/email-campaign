"use server";

import { revalidatePath } from "next/cache";
import { itemLabel } from "@/server/copy/expected-cells";
import { userError } from "@/server/user-error";
import { desc, eq, inArray } from "drizzle-orm";
import { briefs, briefVersions, comments, contentItems, contentVersions, users } from "@/server/db/schema";
import { db } from "@/server/db";
import { requireUser } from "@/server/auth";
import { z } from "zod";
import { walkFields, type CopyPayload, type LintFinding } from "@/lib/schemas/copy";
import { fieldLabel } from "@/lib/field-labels";
import { commentInput } from "@/lib/schemas/comment";
import type { BriefPayload } from "@/lib/schemas/brief";
import { parseBriefVersion, type BriefVersionContent } from "@/lib/spec/gaps";
import type { CampaignSpec } from "@/lib/spec/schema";
import { syncContentItems } from "@/server/copy/sync-items";
import { requireRightOn } from "@/server/workflow/require-right";
import { logEvent } from "@/server/workflow/engine";
import { insertEvent } from "@/server/workflow/event-row";
import { writeCopyVersion } from "@/server/copy/write-version";
import { rederiveSiblings, type Rederived } from "@/server/copy/rederive";

/**
 * Copy writing and versioning — the typed path.
 *
 * The rules that make a version trustworthy (append-only, guardrails on every
 * save, human edits lock the field, editing approved copy voids the gate) live
 * in `server/copy/write-version.ts`, because the generated path in
 * `actions/ai.ts` must obey exactly the same ones.
 */

/** Creates the content_items grid the brief's touchpoints and axes ask for. */
export async function createContentItems(campaignId: string): Promise<number> {
  const user = await requireUser();
  await requireRightOn(campaignId, user.role, "generate");
  const created = db.transaction((tx) => syncContentItems(tx, campaignId, user.id));
  revalidatePath(`/campaigns/${campaignId}/copy`);
  return created;
}

export async function saveCopyVersion(args: {
  contentItemId: string;
  payload: unknown;
  changeSummary?: string;
}): Promise<{
  findings: LintFinding[];
  blocking: number;
  versionNo: number;
  /** Derived notification fields this save moved, so the UI can say so. */
  rederived: Rederived[];
}> {
  const user = await requireUser();

  const item = await db.query.contentItems.findFirst({
    where: eq(contentItems.id, args.contentItemId),
  });
  if (!item) throw userError("Content item not found");
  await requireRightOn(item.campaignId, user.role, "edit");

  const brief = await currentBrief(item.campaignId);
  if (!brief) throw userError("The campaign has no brief");

  const result = await writeCopyVersion({
    contentItemId: item.id,
    payload: args.payload,
    brief,
    authorType: "human",
    authorUserId: user.id,
    actorId: user.id,
    changeSummary: args.changeSummary ?? null,
  });

  // Saving an email can move its notifications. A push title derived from the
  // subject has to follow the subject the copywriter actually chose — otherwise
  // switching option silently ships copy quoting the rejected one.
  const rederived =
    item.channel === "email"
      ? await rederiveSiblings({
          emailItemId: item.id,
          actorId: user.id,
          brief,
        })
      : [];

  revalidatePath(`/campaigns/${item.campaignId}/copy`);
  // The findings come back with the version they describe, so the feedback the
  // copywriter acts on is never one save behind.
  return {
    findings: result.lint,
    blocking: result.blocking,
    versionNo: result.versionNo,
    rederived,
  };
}

const itemStatus = z.enum(["draft", "in_review", "changes_requested", "approved"]);
/** "Needs changes" is one item at a time, since each carries its own reason. */
const bulkStatus = itemStatus.exclude(["changes_requested"]);

/** What the copywriter says should change about the version on their screen; the line is a field path, or null for the whole item. */
const changeRequest = commentInput.pick({ body: true, fieldPath: true, reasonCode: true }).extend({ versionId: z.string().min(1) });
export type ChangeRequest = z.input<typeof changeRequest>;

const STALE_VERSION = "This email changed since you opened it. Reload to see the new version.";

function parseOrRefuse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw userError(parsed.error.issues[0]?.message ?? "That request isn't valid.");
  return parsed.data;
}

/**
 * One line, edited on the send view. The text goes into the copy as stored
 * now, not the copy the page loaded, so a line someone else saved meanwhile
 * survives and is not locked as this person's. Refused when the line itself
 * changed since the version on screen.
 */
export async function saveCopyLine(args: {
  contentItemId: string;
  versionId: string;
  path: string;
  text: string;
}): Promise<Awaited<ReturnType<typeof saveCopyVersion>>> {
  await requireUser();
  const item = await db.query.contentItems.findFirst({ where: eq(contentItems.id, args.contentItemId) });
  if (!item?.currentVersionId) throw userError(STALE_VERSION);
  const [shown, current] = await Promise.all(
    [args.versionId, item.currentVersionId].map((id) => db.query.contentVersions.findFirst({ where: eq(contentVersions.id, id) })),
  );
  if (!shown || shown.contentItemId !== item.id || !current) throw userError(STALE_VERSION);
  const textAt = (payload: CopyPayload) => walkFields(payload).find((f) => f.path === args.path)?.field.text;
  if (textAt(shown.payload) === undefined) throw userError("This line is no longer in the copy. Reload the page.");
  if (textAt(current.payload) !== textAt(shown.payload))
    throw userError("This line changed since you opened it. Reload to see the new text, then edit it again.");

  const payload = structuredClone(current.payload);
  walkFields(payload).find((f) => f.path === args.path)!.field.text = args.text;
  return saveCopyVersion({ contentItemId: item.id, payload, changeSummary: `Edited the ${fieldLabel(args.path).toLowerCase()}` });
}

/**
 * Sets one item's status. "Needs changes" always carries its reason, written
 * as an open comment in the same transaction as the status, so the two cannot
 * drift apart and the requester is never left with a bare "needs changes".
 */
export async function setItemStatus(
  contentItemId: string,
  status: "draft" | "in_review" | "changes_requested" | "approved",
  request?: ChangeRequest,
): Promise<void> {
  const user = await requireUser();
  const item = await db.query.contentItems.findFirst({
    where: eq(contentItems.id, contentItemId),
  });
  if (!item) throw userError("Content item not found");
  await requireRightOn(item.campaignId, user.role, "approveItems");
  const to = parseOrRefuse(itemStatus, status);
  if (to === "approved") await refuseApprovingEmpty(item.campaignId, [item]);

  let reason: z.output<typeof changeRequest> | null = null;
  if (to === "changes_requested") {
    await requireRightOn(item.campaignId, user.role, "comment");
    if (!request?.body?.trim()) throw userError("Say what should change before asking for changes.");
    if (!item.currentVersionId)
      throw userError("There is no copy on this item yet, so there is nothing to change.");
    reason = parseOrRefuse(changeRequest, request);
    if (reason.versionId !== item.currentVersionId) throw userError(STALE_VERSION);
    const version = await db.query.contentVersions.findFirst({ where: eq(contentVersions.id, reason.versionId) });
    if (reason.fieldPath && !walkFields(version?.payload ?? null).some((f) => f.path === reason!.fieldPath))
      throw userError("That line isn't in this copy. Pick a line from the list, or leave it empty for the whole item.");
  }

  db.transaction((tx) => {
    const now = tx.select({ versionId: contentItems.currentVersionId }).from(contentItems).where(eq(contentItems.id, contentItemId)).get();
    if (reason && now?.versionId !== reason.versionId) throw userError(STALE_VERSION);
    tx.update(contentItems).set({ status: to }).where(eq(contentItems.id, contentItemId)).run();
    if (reason) {
      const comment = tx
        .insert(comments)
        .values({
          campaignId: item.campaignId,
          targetType: "content_version",
          targetId: reason.versionId,
          fieldPath: reason.fieldPath,
          reasonCode: reason.reasonCode,
          body: reason.body,
          blocking: true,
          feedToAi: true,
          authorUserId: user.id,
        })
        .returning({ id: comments.id })
        .get();
      insertEvent(tx, {
        campaignId: item.campaignId,
        actorId: user.id,
        type: "comment.created",
        payload: { commentId: comment.id, targetType: "content_version", targetId: reason.versionId, fieldPath: reason.fieldPath, reasonCode: reason.reasonCode },
      });
    }
    insertEvent(tx, {
      campaignId: item.campaignId,
      actorId: user.id,
      type: "content.status_changed",
      payload: { contentItemId, from: item.status, to },
    });
  });
  revalidatePath(`/campaigns/${item.campaignId}`, "layout");
}

/** Only written copy can be approved: an approved empty item would carry a campaign past the copy sign-off. */
async function refuseApprovingEmpty(
  campaignId: string,
  items: Array<typeof contentItems.$inferSelect>,
): Promise<void> {
  const empty = items.filter((i) => !i.currentVersionId);
  if (empty.length === 0) return;
  const brief = await currentBrief(campaignId);
  throw userError(`Write the copy before approving: ${empty.map((i) => itemLabel(i, brief ?? undefined)).join(", ")} has no copy yet.`);
}

/**
 * Bulk form of `setItemStatus` — one click for "approve everything in this
 * send" instead of thirty-four. Same audit trail, one event naming every item.
 */
export async function setItemStatuses(
  contentItemIds: string[],
  requested: "draft" | "in_review" | "approved",
): Promise<number> {
  const user = await requireUser();
  const status = parseOrRefuse(bulkStatus, requested);
  if (contentItemIds.length === 0) return 0;

  const items = await db.query.contentItems.findMany({
    where: inArray(contentItems.id, contentItemIds),
  });
  if (items.length === 0) return 0;
  const campaignId = items[0].campaignId;
  if (items.some((i) => i.campaignId !== campaignId))
    throw userError("These items belong to different campaigns");
  await requireRightOn(campaignId, user.role, "approveItems");
  if (status === "approved") await refuseApprovingEmpty(campaignId, items);

  let changed = 0;
  for (const item of items) {
    if (item.status === status) continue;
    await db
      .update(contentItems)
      .set({ status })
      .where(eq(contentItems.id, item.id));
    changed++;
  }

  if (changed > 0)
    await logEvent({
      campaignId,
      actorId: user.id,
      type: "content.status_changed",
      payload: { contentItemIds: items.map((i) => i.id), to: status, changed },
    });
  revalidatePath(`/campaigns/${campaignId}/copy`);
  return changed;
}

export async function currentBriefVersion(
  campaignId: string,
): Promise<BriefVersionContent | null> {
  const brief = await db.query.briefs.findFirst({
    where: eq(briefs.campaignId, campaignId),
  });
  if (!brief?.currentVersionId) return null;
  const version = await db.query.briefVersions.findFirst({
    where: eq(briefVersions.id, brief.currentVersionId),
  });
  return version ? parseBriefVersion(version) : null;
}

export async function currentBrief(
  campaignId: string,
): Promise<BriefPayload | null> {
  return (await currentBriefVersion(campaignId))?.payload ?? null;
}

export async function currentSpec(
  campaignId: string,
): Promise<CampaignSpec | null> {
  return (await currentBriefVersion(campaignId))?.spec ?? null;
}

export async function versionHistory(contentItemId: string) {
  await requireUser();
  return db.query.contentVersions.findMany({
    where: eq(contentVersions.contentItemId, contentItemId),
    orderBy: [desc(contentVersions.versionNo)],
  });
}

/** Every version of every item on a campaign, newest first, with author names. */
export async function versionsForCampaign(campaignId: string) {
  await requireUser();
  const items = await db.query.contentItems.findMany({
    where: eq(contentItems.campaignId, campaignId),
  });
  if (items.length === 0) return [];

  const rows = await db
    .select({
      id: contentVersions.id,
      contentItemId: contentVersions.contentItemId,
      versionNo: contentVersions.versionNo,
      authorType: contentVersions.authorType,
      authorName: users.name,
      changeSummary: contentVersions.changeSummary,
      lint: contentVersions.lint,
      payload: contentVersions.payload,
      createdAt: contentVersions.createdAt,
    })
    .from(contentVersions)
    .leftJoin(users, eq(users.id, contentVersions.authorUserId))
    .where(
      inArray(
        contentVersions.contentItemId,
        items.map((i) => i.id),
      ),
    )
    .orderBy(desc(contentVersions.versionNo));

  return rows.map((r) => ({
    id: r.id,
    contentItemId: r.contentItemId,
    versionNo: r.versionNo,
    authorType: r.authorType,
    authorName: r.authorName,
    changeSummary: r.changeSummary,
    lintFails: (r.lint ?? []).filter((l) => l.level === "fail").length,
    lintWarns: (r.lint ?? []).filter((l) => l.level === "warn").length,
    createdAt: r.createdAt,
    payload: r.payload,
  }));
}

export async function getVersion(id: string) {
  await requireUser();
  return db.query.contentVersions.findFirst({
    where: eq(contentVersions.id, id),
  });
}

export async function itemsForCampaign(campaignId: string) {
  await requireUser();
  const items = await db.query.contentItems.findMany({
    where: eq(contentItems.campaignId, campaignId),
    orderBy: (i, { asc }) => [
      asc(i.touchpointKey),
      asc(i.channel),
      asc(i.variantKey),
    ],
  });
  return Promise.all(
    items.map(async (item) => ({
      ...item,
      version: item.currentVersionId
        ? ((await db.query.contentVersions.findFirst({
            where: eq(contentVersions.id, item.currentVersionId),
          })) ?? null)
        : null,
    })),
  );
}
