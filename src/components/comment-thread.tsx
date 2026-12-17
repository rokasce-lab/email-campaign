"use client";

import { Badge } from "@aurora-reactkit/components/badge";
import { SelectField } from "@/components/select-field";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Button } from "@aurora-reactkit/components/button";
import { useEffect, useRef, useState } from "react";
import { useAction } from "@/components/use-action";
import { ReasonPicker } from "@/components/reason-picker";
import { addComment, resolveComment, reopenComment } from "@/server/actions/comments";
import { REASON_LABELS } from "@/lib/schemas/comment";
import type { CommentView } from "@/server/actions/comments";
import type { ReasonCode } from "@/lib/schemas/types";
import { fieldLabel } from "@/lib/field-labels";

/**
 * The conversation on one item.
 *
 * This is the channel that carries a change request. Every comment goes to the
 * AI on the next revision, and an open one is what lets the campaign go back
 * from review to Preview.
 */
export function CommentThread({
  campaignId,
  versionId,
  fieldPaths,
  comments,
  canComment,
  inReview,
  startOn = null,
}: {
  campaignId: string;
  /** Current version of the item; a comment pins to the bytes under review. */
  versionId: string | null;
  fieldPaths: string[];
  comments: CommentView[];
  canComment: boolean;
  /** The campaign is at Copywriter review, the only step an open comment can send it back to Preview from. */
  inReview: boolean;
  /** Start a comment on this field; `n` changes on every ask, so asking twice works. */
  startOn?: { path: string; n: number } | null;
}) {
  const { pending, error, run } = useAction();
  const [body, setBody] = useState("");
  const [fieldPath, setFieldPath] = useState("");
  const [reasonCode, setReasonCode] = useState<ReasonCode>("other");

  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!startOn) return;
    setFieldPath(fieldPaths.includes(startOn.path) ? startOn.path : "");
    box.current?.focus();
    box.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    // Only a new ask should move the reader, not a re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startOn?.n]);

  const open = comments.filter((c) => !c.resolvedAt);

  const submit = () =>
    run(async () => {
      if (!versionId)
        throw new Error("Save a version before commenting on it.");
      await addComment({
        campaignId,
        targetType: "content_version",
        targetId: versionId,
        fieldPath: fieldPath || null,
        body,
        reasonCode,
      });
      setBody("");
      setFieldPath("");
      setReasonCode("other");
    });

  return (
    <div className="card p-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="bodyMdBold">Review comments</h3>
        <span className="bodyXs text-tertiary">
          {open.length > 0 ? `${open.length} open` : "none open"}
        </span>
      </div>
      <p className="mb-3 mt-1 bodyXs text-tertiary">
        An open comment goes to the AI on the next revision, and the copywriter
        sees open comments even if you do not revise. It also holds the
        copy sign-off until it is resolved{inReview && ", and it is what lets this campaign go back to Preview"}.
      </p>

      {comments.length === 0 && (
        <p className="bodyXs text-tertiary">
          No comments on this item yet.
        </p>
      )}

      <ul className="space-y-2">
        {comments.map((c) => (
          <li
            key={c.id}
            className={`rounded-sm border border-secondary p-3 bodyXs ${
              c.resolvedAt ? "opacity-60" : ""
            }`}
          >
            <div className="flex flex-wrap items-center gap-2">
              {c.reasonCode !== "other" && (
                <Badge appearance="subtle" size="sm">
                  {REASON_LABELS[c.reasonCode as ReasonCode] ?? c.reasonCode}
                </Badge>
              )}
              {!c.feedToAi && (
                <Badge
                  appearance="subtle" size="sm"
                  title="Written before every comment went to the AI"
                >
                  not sent to AI
                </Badge>
              )}
              {!c.current && (
                <Badge
                  appearance="subtle" variant="warning" size="sm"
                  title="Written against an earlier version of this item"
                >
                  older version
                </Badge>
              )}
              {c.fieldPath && (
                <span className="body2xs text-tertiary">
                  {fieldLabel(c.fieldPath)}
                </span>
              )}
            </div>
            <p className="mt-1.5 whitespace-pre-wrap">{c.body}</p>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="text-tertiary">
                {c.authorName} · {c.createdAt.toLocaleString()}
                {c.resolvedAt ? " · resolved" : ""}
              </span>
              {canComment && (
                <Button
                  type="button"
                  variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold"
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

      {canComment && (
        <div className="mt-4 space-y-2 border-t border-secondary pt-4">
          <div className="flex flex-wrap gap-2">
            <SelectField
              className="flex-1"
              value={fieldPath}
              onChange={(value) => setFieldPath(value)}
              aria-label="Field"
              options={[
                { value: "", label: "Whole item" },
                ...fieldPaths.map((p) => ({ value: p, label: fieldLabel(p) })),
              ]}
            />
          </div>
          <ReasonPicker value={reasonCode} onChange={setReasonCode} />
          <Textarea
            ref={box}
            size="sm"
            aria-label="Comment"
            placeholder="What should change, and why"
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <Button loading={pending} startLoader
            type="button"
            variant="accent" size="sm"
            disabled={pending || !body.trim() || !versionId}
            onClick={submit}
            title={versionId ? undefined : "Save a version first"}
          >
            {pending ? "Saving…" : "Add comment"}
          </Button>
          {error && (
            <p role="alert" className="bodyXs text-critical">{error}</p>
          )}
        </div>
      )}
    </div>
  );
}
