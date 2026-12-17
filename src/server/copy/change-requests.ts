import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/server/db";
import { fieldAt, walkFields, type CopyPayload } from "@/lib/schemas/copy";
import { comments, contentVersions } from "@/server/db/schema";
import { logEvent } from "@/server/workflow/engine";

/**
 * The comments a revision feeds to the model, and how it closes them.
 *
 * Not a server action: resolving writes on behalf of the job runner, which has
 * no session, so nothing here may be reachable from the browser.
 */
export type FedComment = {
  commentId: string;
  /** The item whose copy the comment is about. */
  contentItemId: string;
  /** The line the comment is on; null for a comment on the whole item. */
  fieldPath: string | null;
  body: string;
};

/**
 * Open comments the model should see on the next revision of these items.
 *
 * Any version of the item counts, not only the current one: a later save to
 * another line replaces the version a comment was written on without
 * answering it, and the comment still holds the sign-off, so it has to stay
 * within reach of the AI as well as of a person.
 */
export async function aiChangeRequests(
  campaignId: string,
  contentItemIds: string[],
): Promise<FedComment[]> {
  if (contentItemIds.length === 0) return [];
  const rows = await db
    .select({ id: comments.id, contentItemId: contentVersions.contentItemId, fieldPath: comments.fieldPath, body: comments.body })
    .from(comments)
    .innerJoin(contentVersions, eq(contentVersions.id, comments.targetId))
    .where(
      and(
        eq(comments.campaignId, campaignId),
        eq(comments.targetType, "content_version"),
        isNull(comments.resolvedAt),
        eq(comments.feedToAi, true),
        inArray(contentVersions.contentItemId, contentItemIds),
      ),
    )
    .orderBy(comments.createdAt);
  return rows.map((c) => ({
    commentId: c.id,
    contentItemId: c.contentItemId,
    fieldPath: c.fieldPath,
    body: c.body,
  }));
}

/**
 * Whether a new version answers the comment: its line reads differently, or,
 * for a whole-item comment, some line does. A new version alone is not enough,
 * since a run keeps a hand-edited line locked and may return a line as it was.
 */
export function answeredBy(
  comment: Pick<FedComment, "fieldPath">,
  replaced: CopyPayload | null,
  written: CopyPayload,
): boolean {
  if (comment.fieldPath !== null)
    return fieldAt(replaced, comment.fieldPath)?.text !== fieldAt(written, comment.fieldPath)?.text;
  const lines = (p: CopyPayload | null) => JSON.stringify(walkFields(p).map(({ path, field }) => [path, field.text]));
  return lines(replaced) !== lines(written);
}

/**
 * Closes the comments a revision consumed, each pointing at the version that
 * answers it. A comment someone resolved while the run was in flight is left
 * as that person closed it.
 */
export async function resolveConsumedComments(args: {
  campaignId: string;
  actorId: string;
  consumed: Array<{ commentId: string; versionId: string }>;
}): Promise<void> {
  for (const { commentId, versionId } of args.consumed) {
    const closed = await db
      .update(comments)
      .set({ resolvedAt: new Date(), resolvedBy: args.actorId })
      .where(and(eq(comments.id, commentId), isNull(comments.resolvedAt)))
      .returning({ id: comments.id });
    if (closed.length === 0) continue;
    await logEvent({
      campaignId: args.campaignId,
      actorType: "ai",
      actorId: args.actorId,
      type: "comment.resolved",
      payload: { commentId, versionId, by: "ai_revision" },
    });
  }
}
