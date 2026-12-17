"use client";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@aurora-reactkit/components/table";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useEffect, useState } from "react";
import { rowText } from "@/lib/brief-rows";
import { fieldLabel } from "@/lib/field-labels";
import type { BlockKind } from "@/lib/schemas/blocks";
import { walkFields } from "@/lib/schemas/copy";
import { BLOCK_ROWS } from "@/lib/schemas/field-registry";
import { decodeVariantKey } from "@/lib/schemas/variant-key";
import type { Channel, ReasonCode } from "@/lib/schemas/types";
import type { CommentView } from "@/server/actions/comments";
import { addComment, reopenComment, resolveComment } from "@/server/actions/comments";
import { saveCopyLine } from "@/server/actions/copy";
import type { GenerationStatusView } from "@/server/actions/ai";
import type { FieldTarget } from "@/server/ai/field-rewrite";
import { CHANNEL_LABEL, groupBy, lineRewrite, type ItemView } from "@/components/copy-items";
import { useAction } from "@/components/use-action";
import { ReasonPicker } from "@/components/reason-picker";

/** The block's item for the chosen version: the same variant, or the one whose variant it covers. */
function itemFor(block: ItemView[], variantKey: string): ItemView {
  const chosen = decodeVariantKey(variantKey);
  return (
    block.find((i) => i.variantKey === variantKey) ??
    block.find((i) => Object.entries(decodeVariantKey(i.variantKey)).every(([k, v]) => chosen[k] === v)) ??
    block[0]
  );
}

/** One card per channel, so the left nav can scroll to the one a reader picked. */
export const blockCardId = (channel: string) => `block-${channel}`;

/**
 * One send, one version at a time, a row per line: the text, which a person
 * may rewrite by hand or ask the AI to rewrite, and that line's comments
 * beside it. The full editor below still owns subject choice, bullets,
 * links and the disclaimer.
 */
export function SendFields({
  campaignId,
  items,
  variantKey,
  variantLabel,
  comments,
  canEdit,
  canComment,
  rewrite,
  generation,
  selectedChannel,
}: {
  campaignId: string;
  items: ItemView[];
  variantKey: string;
  variantLabel: string;
  comments: CommentView[];
  canEdit: boolean;
  canComment: boolean;
  /** Ask the AI to rewrite one email line; null when drafting is unavailable now. */
  rewrite: ((target: FieldTarget, instruction: string, approved: boolean) => void) | null;
  /** The newest run; the line it is rewriting shows progress beside it. */
  generation: GenerationStatusView | null;
  /** The channel picked in the left nav; its card is marked. */
  selectedChannel: Channel;
}) {
  return (
    <div className="space-y-4">
      {groupBy(items, (i) => i.channel).map((block) => {
        const item = itemFor(block.items, variantKey);
        const lines = walkFields(item.payload).filter((f) => f.field.source !== "library");
        const briefRows = (BLOCK_ROWS[block.key as BlockKind] ?? []).filter((r) => r.filledBy === "retention");
        return (
          <div
            key={block.key}
            id={blockCardId(block.key)}
            className={`card scroll-mt-4 overflow-hidden ${block.key === selectedChannel ? "ring-2 ring-accent" : ""}`}
          >
            <Table size="sm" className="[&_table]:table-fixed" aria-label={CHANNEL_LABEL[block.key as Channel] ?? block.key}>
              <colgroup>
                <col className="w-36" />
                <col />
                <col className="w-[34%]" />
              </colgroup>
              <TableHeader className="bg-primary">
                <TableHead className="bodyXsBold">{CHANNEL_LABEL[block.key as Channel] ?? block.key}</TableHead>
                <TableHead className="bodyXsBold">{item.variantLabel || variantLabel || "Text"}</TableHead>
                <TableHead className="border-l border-secondary bodyXsBold">Comments</TableHead>
              </TableHeader>
              <TableBody>
                {lines.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={3} className="bodyXs text-tertiary">No copy yet.</TableCell>
                  </TableRow>
                )}
                {lines.map(({ path, field }) => (
                  <LineRow
                    key={`${item.id}:${path}`}
                    campaignId={campaignId}
                    item={item}
                    path={path}
                    text={field.text}
                    locked={field.locked}
                    chosen={
                      item.payload?.channel === "email" && path === `subjectOptions.${item.payload.subjectChosen}`
                    }
                    comments={comments.filter((c) => c.contentItemId === item.id && c.fieldPath === path)}
                    canEdit={canEdit}
                    canComment={canComment}
                    rewriting={lineRewrite(generation, { touchpointKey: item.touchpointKey, variantKey: item.variantKey, path })}
                    rewrite={
                      rewrite && item.channel === "email" && path !== "body.signature"
                        ? (instruction) =>
                            rewrite(
                              { touchpointKey: item.touchpointKey, variantKey: item.variantKey, path },
                              instruction,
                              item.status === "approved",
                            )
                        : null
                    }
                  />
                ))}
                {briefRows.map((spec) => (
                  <TableRow key={spec.key}>
                    <TableHead className="w-auto align-top bodyXsMedium text-tertiary">{spec.labelBase} (brief)</TableHead>
                    <TableCell className="align-top bodyXs text-tertiary">
                      {rowText(item.payload, spec.key, { templateName: item.templateName }) || "empty"}
                    </TableCell>
                    <TableCell className="border-l border-secondary" />
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        );
      })}
    </div>
  );
}

function LineRow({
  campaignId,
  item,
  path,
  text,
  locked,
  chosen,
  comments,
  canEdit,
  canComment,
  rewrite,
  rewriting,
}: {
  campaignId: string;
  item: ItemView;
  path: string;
  text: string;
  locked: boolean;
  /** The subject option the email sends with. */
  chosen: boolean;
  comments: CommentView[];
  canEdit: boolean;
  canComment: boolean;
  rewrite: ((instruction: string) => void) | null;
  /** The run rewriting this line right now, if any. */
  rewriting: GenerationStatusView | null;
}) {
  const label = fieldLabel(path);
  const [mode, setMode] = useState<"read" | "edit" | "ai">("read");
  const [draft, setDraft] = useState(text);
  const [ask, setAsk] = useState("");
  const save = useAction();

  const saveLine = () =>
    save.run(async () => {
      if (!item.versionId) return;
      await saveCopyLine({ contentItemId: item.id, versionId: item.versionId, path, text: draft });
      setMode("read");
    });

  return (
    <TableRow>
      <TableHead className="w-auto align-top bodyXsMedium text-primary">
        {label}
        {chosen && <span className="ml-1 body2xs font-normal text-success">(used)</span>}
        {locked && (
          <span className="ml-1 body2xs font-normal text-tertiary" title="Written by a person; a regenerate keeps it">
            (yours)
          </span>
        )}
      </TableHead>
      <TableCell className="align-top bodyXs">
        {mode === "edit" ? (
          <div className="space-y-1.5">
            <Textarea
              size="sm"
              value={draft}
              aria-label={`${label} text`}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
            />
            <div className="flex items-center gap-2">
              <Button loading={save.pending} startLoader type="button" variant="accent" size="sm" className="min-h-7 px-3 py-1 bodyXsBold" disabled={save.pending || draft === text} onClick={saveLine}>
                {save.pending ? "Saving…" : "Save"}
              </Button>
              <Button type="button" variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold" onClick={() => { setDraft(text); setMode("read"); }}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <p className={`whitespace-pre-wrap ${text.trim() ? "" : "text-tertiary"}`}>{text.trim() ? text : "empty"}</p>
        )}
        {mode === "ai" && rewrite && (
          <div className="mt-2 space-y-1.5 rounded-sm bg-accent-subtle/60 p-2">
            <Input
              size="sm" inputClassName="bodyXs"
              value={ask}
              autoFocus
              aria-label={`What to change in the ${label.toLowerCase()}`}
              placeholder={`What should change? e.g. “make the ${label.toLowerCase()} shorter”`}
              onChange={(e) => setAsk(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  rewrite(ask);
                  setMode("read");
                }
              }}
            />
            <div className="flex items-center gap-2">
              <Button type="button" variant="accent" size="sm" className="min-h-7 px-3 py-1 bodyXsBold" onClick={() => { rewrite(ask); setMode("read"); }}>
                Regenerate
              </Button>
              <Button type="button" variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold" onClick={() => setMode("read")}>
                Cancel
              </Button>
              <span className="body2xs text-tertiary">Only this line changes.</span>
            </div>
          </div>
        )}
        {rewriting && <RewritingNote startedAt={rewriting.startedAt} />}
        {mode === "read" && (canEdit || rewrite) && (
          <div className="mt-1 flex gap-1">
            {canEdit && (
              <Button type="button" variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold" onClick={() => { setDraft(text); setMode("edit"); }}>
                Edit
              </Button>
            )}
            {rewrite && (
              <Button type="button" variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold" onClick={() => setMode("ai")}>
                Rewrite with AI
              </Button>
            )}
          </div>
        )}
        {save.error && <p role="alert" className="mt-1 text-critical">{save.error}</p>}
      </TableCell>
      <TableCell className="border-l border-secondary align-top bodyXs">
        <LineComments campaignId={campaignId} versionId={item.versionId} path={path} label={label} comments={comments} canComment={canComment} />
      </TableCell>
    </TableRow>
  );
}

function RewritingNote({ startedAt }: { startedAt: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // A queued run has no start time yet.
  const seconds = startedAt ? ` ${Math.max(0, Math.round((now - startedAt) / 1000))}s` : "";
  return (
    <p role="status" className="mt-1 flex items-center gap-1.5 bodyXs text-primary">
      <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent" />
      Rewriting…{seconds}
    </p>
  );
}

function LineComments({
  campaignId,
  versionId,
  path,
  label,
  comments,
  canComment,
}: {
  campaignId: string;
  versionId: string | null;
  path: string;
  label: string;
  comments: CommentView[];
  canComment: boolean;
}) {
  const [writing, setWriting] = useState(false);
  const [body, setBody] = useState("");
  const [reasonCode, setReasonCode] = useState<ReasonCode>("other");
  const { pending, error, run } = useAction();
  const open = comments.filter((c) => !c.resolvedAt);
  const resolved = comments.length - open.length;

  return (
    <div className="space-y-1.5">
      {open.map((c) => (
        <div key={c.id} className="rounded-xs border border-warning bg-warning-subtle/60 px-2 py-1">
          <p className="whitespace-pre-wrap">{c.body}</p>
          <p className="mt-0.5 flex items-center justify-between gap-2 body2xs text-tertiary">
            <span>
              {c.authorName}
              {!c.current && " · older version"}
            </span>
            {canComment && (
              <button type="button" className="hover:underline" disabled={pending} onClick={() => run(() => resolveComment(c.id))}>
                Resolve
              </button>
            )}
          </p>
        </div>
      ))}
      {resolved > 0 && (
        <details className="body2xs text-tertiary">
          <summary className="cursor-pointer">{resolved} resolved</summary>
          {comments
            .filter((c) => c.resolvedAt)
            .map((c) => (
              <p key={c.id} className="mt-1 flex justify-between gap-2">
                <span className="whitespace-pre-wrap">{c.body}</span>
                {canComment && (
                  <button type="button" className="hover:underline" disabled={pending} onClick={() => run(() => reopenComment(c.id))}>
                    Reopen
                  </button>
                )}
              </p>
            ))}
        </details>
      )}
      {canComment && versionId && (writing ? (
        <div className="space-y-1">
          <Textarea
            size="sm"
            autoFocus
            aria-label={`Comment on the ${label.toLowerCase()}`}
            placeholder="What should change, and why"
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <ReasonPicker value={reasonCode} onChange={setReasonCode} />
          <div className="flex gap-2">
            <Button loading={pending} startLoader
              type="button"
              variant="accent" size="sm" className="min-h-7 px-3 py-1 bodyXsBold"
              disabled={pending || !body.trim()}
              onClick={() =>
                run(async () => {
                  await addComment({ campaignId, targetType: "content_version", targetId: versionId, fieldPath: path, body, reasonCode });
                  setBody("");
                  setReasonCode("other");
                  setWriting(false);
                })
              }
            >
              {pending ? "Saving…" : "Add comment"}
            </Button>
            <Button type="button" variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold" onClick={() => setWriting(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold" onClick={() => setWriting(true)}>
          + Comment
        </Button>
      ))}
      {error && <p role="alert" className="text-critical">{error}</p>}
    </div>
  );
}
