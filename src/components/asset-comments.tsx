"use client";

import { Badge } from "@aurora-reactkit/components/badge";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Button } from "@aurora-reactkit/components/button";
import { useState } from "react";
import { useAction } from "@/components/use-action";
import { addComment, reopenComment, resolveComment, type CommentView } from "@/server/actions/comments";

/**
 * The conversation on one image slot: what should change about the image, and
 * whether that has been answered. An open comment holds the image's approval,
 * not the copy's, so everything it blocks is on this card.
 */
export function AssetComments({
  campaignId,
  versionId,
  comments,
  canComment,
  approved,
}: {
  /** An approved image is not held by a comment; it says what a new version should fix. */
  approved: boolean;
  campaignId: string;
  /** The image on screen; a comment pins to it, so a later upload shows it as older. */
  versionId: string | null;
  comments: CommentView[];
  canComment: boolean;
}) {
  const { pending, error, run } = useAction();
  const [body, setBody] = useState("");
  const open = comments.filter((c) => !c.resolvedAt).length;

  if (comments.length === 0 && !(canComment && versionId)) return null;

  return (
    <details className="bodyXs" open={open > 0}>
      <summary className="cursor-pointer text-tertiary">
        Comments
        {comments.length > 0 && (
          <Badge appearance="subtle" variant={open > 0 ? "warning" : "neutral"} size="sm" className="ml-1.5">
            {open > 0 ? `${open} open` : `${comments.length} resolved`}
          </Badge>
        )}
      </summary>

      {open > 0 && (
        <p className="mt-2 text-tertiary">
          {approved
            ? "This image is already approved. A new version will wait on its open comments."
            : "An open comment holds this image\u2019s approval until someone resolves it."}
        </p>
      )}

      <ul className="mt-2 space-y-2">
        {comments.map((c) => (
          <li
            key={c.id}
            className={`rounded-sm border border-secondary p-2.5 ${c.resolvedAt ? "opacity-60" : ""}`}
          >
            {!c.current && (
              <Badge
                appearance="subtle" variant="warning" size="sm"
                title="Written against an earlier version of this image"
              >
                older version
              </Badge>
            )}
            <p className={`whitespace-pre-wrap break-words ${c.current ? "" : "mt-1.5"}`}>{c.body}</p>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="min-w-0 text-tertiary">
                {c.authorName} · {c.createdAt.toLocaleString()}
                {c.resolvedAt ? " · resolved" : ""}
              </span>
              {canComment && (
                <Button
                  type="button"
                  variant="neutral" appearance="outline" size="sm" className="shrink-0 min-h-7 px-3 py-1 bodyXsBold"
                  disabled={pending}
                  onClick={() =>
                    run(async () => {
                      if (c.resolvedAt) await reopenComment(c.id);
                      else await resolveComment(c.id);
                    })
                  }
                >
                  {c.resolvedAt ? "Reopen" : "Resolve"}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {canComment && versionId && (
        <div className="mt-2 space-y-2">
          <Textarea
            size="sm"
            aria-label="Comment on this image"
            placeholder="What should change about this image, and why"
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <Button loading={pending} startLoader
            type="button"
            variant="neutral" appearance="outline" size="sm"
            disabled={pending || !body.trim()}
            onClick={() =>
              run(async () => {
                await addComment({
                  campaignId,
                  targetType: "asset_version",
                  targetId: versionId,
                  body,
                });
                setBody("");
              })
            }
          >
            {pending ? "Saving…" : "Add comment"}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-critical">{error}</p>
      )}
    </details>
  );
}
