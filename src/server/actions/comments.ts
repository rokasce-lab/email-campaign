"use server";

import { revalidatePath } from "next/cache";
import { userError } from "@/server/user-error";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/server/db";
import { assets, assetVersions, comments, contentItems, contentVersions, users } from "@/server/db/schema";
import { requireUser } from "@/server/auth";
import { commentInput, type CommentInput } from "@/lib/schemas/comment";
import { logEvent } from "@/server/workflow/engine";
import type { Right } from "@/server/workflow/rights";
import { requireRightOn } from "@/server/workflow/require-right";

/** A comment on the copy follows the copy's rights; one on anything else, the campaign's. */
const commentRight = (targetType: CommentInput["targetType"]): Right =>
  targetType === "content_version" ? "comment" : "annotate";

/**
 * Review comments: the revision loop.
 *
 * Until this existed the `comments` table was read by the workflow engine and
 * written by nothing, which made sending copy back from review unreachable —
 * its guard needs an open comment. Change requests therefore had nowhere to
 * live in the tool.
 *
 * A comment pins to the version it was written against, exactly like an
 * approval. Feedback on bytes that have since been replaced should read as
 * history, not as a live objection to the current draft.
 */
export async function addComment(input: CommentInput): Promise<{ id: string }> {
  const parsed = commentInput.parse(input);
  const user = await requireUser();
  await requireRightOn(parsed.campaignId, user.role, commentRight(parsed.targetType));
  if (parsed.targetType === "content_version") {
    // The anchor must be the *current* version of whatever is being reviewed,
    // otherwise a comment can be filed against superseded bytes and block the
    // gate over text nobody can see any more.
    const item = await db.query.contentItems.findFirst({
      where: and(
        eq(contentItems.campaignId, parsed.campaignId),
        eq(contentItems.currentVersionId, parsed.targetId),
      ),
    });
    if (!item)
      throw userError(
        "That draft has been replaced by a newer version — reload before commenting.",
      );
  }
  if (parsed.targetType === "asset_version") {
    // Same rule for an image: the comment is about the version on screen now.
    const asset = await db.query.assets.findFirst({
      where: and(
        eq(assets.campaignId, parsed.campaignId),
        eq(assets.currentVersionId, parsed.targetId),
      ),
    });
    if (!asset)
      throw userError(
        "That image has been replaced by a newer version — reload before commenting.",
      );
  }
  // A comment on the copy holds the copy sign-off and goes to the writer. One
  // on an image does neither: it holds that image's approval instead, which
  // `approveAsset` checks, so it never blocks a step from a screen that does
  // not show it.
  const onCopy = parsed.targetType !== "asset_version";

  const [row] = await db
    .insert(comments)
    .values({
      campaignId: parsed.campaignId,
      targetType: parsed.targetType,
      targetId: parsed.targetId,
      fieldPath: parsed.fieldPath,
      reasonCode: parsed.reasonCode,
      body: parsed.body,
      blocking: onCopy,
      feedToAi: onCopy,
      authorUserId: user.id,
    })
    .returning();

  await logEvent({
    campaignId: parsed.campaignId,
    actorId: user.id,
    type: "comment.created",
    payload: {
      commentId: row.id,
      targetType: parsed.targetType,
      targetId: parsed.targetId,
      fieldPath: parsed.fieldPath,
      reasonCode: parsed.reasonCode,
    },
  });

  revalidatePath(`/campaigns/${parsed.campaignId}`, "layout");
  return { id: row.id };
}

/**
 * Resolving is how an open comment stops holding the gate, so saving a new
 * version never does it. A person resolves it, or an AI revision does once it
 * has answered the comment. A copywriter who addressed the note resolves it; so
 * may the author, retention, or an admin.
 */
export async function resolveComment(commentId: string): Promise<void> {
  const user = await requireUser();
  const comment = await db.query.comments.findFirst({
    where: eq(comments.id, commentId),
  });
  if (!comment) throw userError("Comment not found");
  await requireRightOn(comment.campaignId, user.role, commentRight(comment.targetType));
  if (comment.resolvedAt) return;

  await db
    .update(comments)
    .set({ resolvedAt: new Date(), resolvedBy: user.id })
    .where(eq(comments.id, commentId));

  await logEvent({
    campaignId: comment.campaignId,
    actorId: user.id,
    type: "comment.resolved",
    payload: { commentId, reasonCode: comment.reasonCode },
  });

  revalidatePath(`/campaigns/${comment.campaignId}`, "layout");
}

/** Reopens a comment that was resolved prematurely. */
export async function reopenComment(commentId: string): Promise<void> {
  const user = await requireUser();
  const comment = await db.query.comments.findFirst({
    where: eq(comments.id, commentId),
  });
  if (!comment) throw userError("Comment not found");
  await requireRightOn(comment.campaignId, user.role, commentRight(comment.targetType));
  if (!comment.resolvedAt) return;

  await db
    .update(comments)
    .set({ resolvedAt: null, resolvedBy: null })
    .where(eq(comments.id, commentId));

  await logEvent({
    campaignId: comment.campaignId,
    actorId: user.id,
    type: "comment.reopened",
    payload: { commentId },
  });

  revalidatePath(`/campaigns/${comment.campaignId}`, "layout");
}

export type CommentView = {
  id: string;
  targetType: "brief_version" | "content_version" | "asset_version" | "render";
  targetId: string;
  fieldPath: string | null;
  reasonCode: string;
  body: string;
  blocking: boolean;
  feedToAi: boolean;
  authorName: string;
  authorUserId: string;
  createdAt: Date;
  resolvedAt: Date | null;
  /** False once the version it was written against is no longer current. */
  current: boolean;
  /** Set for content_version comments, so the UI can group by item. */
  contentItemId: string | null;
  /** Set for asset_version comments, so the UI can group by image slot. */
  assetId: string | null;
};

/** Every comment on a campaign, newest last, with staleness resolved. */
export async function commentsForCampaign(
  campaignId: string,
): Promise<CommentView[]> {
  await requireUser();
  const rows = await db
    .select({
      id: comments.id,
      targetType: comments.targetType,
      targetId: comments.targetId,
      fieldPath: comments.fieldPath,
      reasonCode: comments.reasonCode,
      body: comments.body,
      blocking: comments.blocking,
      feedToAi: comments.feedToAi,
      authorName: users.name,
      authorUserId: comments.authorUserId,
      createdAt: comments.createdAt,
      resolvedAt: comments.resolvedAt,
    })
    .from(comments)
    .innerJoin(users, eq(users.id, comments.authorUserId))
    .where(eq(comments.campaignId, campaignId))
    .orderBy(asc(comments.createdAt));

  const items = await db.query.contentItems.findMany({
    where: eq(contentItems.campaignId, campaignId),
  });
  const liveVersionIds = new Set(
    items.map((i) => i.currentVersionId).filter((v): v is string => Boolean(v)),
  );

  // A comment anchors to a version, but the UI groups by item — including
  // comments left on versions that have since been superseded.
  const versionIds = rows
    .filter((r) => r.targetType === "content_version")
    .map((r) => r.targetId);
  const itemByVersion = new Map<string, string>();
  if (versionIds.length > 0) {
    const versions = await db.query.contentVersions.findMany({
      where: inArray(contentVersions.id, versionIds),
    });
    for (const v of versions) itemByVersion.set(v.id, v.contentItemId);
  }

  const assetVersionIds = rows
    .filter((r) => r.targetType === "asset_version")
    .map((r) => r.targetId);
  const assetByVersion = new Map<string, string>();
  if (assetVersionIds.length > 0) {
    const versions = await db.query.assetVersions.findMany({
      where: inArray(assetVersions.id, assetVersionIds),
    });
    for (const v of versions) assetByVersion.set(v.id, v.assetId);
    const slots = await db.query.assets.findMany({
      where: eq(assets.campaignId, campaignId),
    });
    for (const a of slots) if (a.currentVersionId) liveVersionIds.add(a.currentVersionId);
  }

  return rows.map((r) => ({
    ...r,
    current:
      r.targetType === "content_version" || r.targetType === "asset_version"
        ? liveVersionIds.has(r.targetId)
        : true,
    contentItemId: itemByVersion.get(r.targetId) ?? null,
    assetId: assetByVersion.get(r.targetId) ?? null,
  }));
}

/** Whoever is signed in, for the client to decide what it may resolve. */
export async function currentUserId(): Promise<string> {
  return (await requireUser()).id;
}
