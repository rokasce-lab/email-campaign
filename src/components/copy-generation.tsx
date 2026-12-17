"use client";

import { Note } from "@/components/note";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Button } from "@aurora-reactkit/components/button";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage } from "@/lib/error-message";
import { fieldLabel } from "@/lib/field-labels";
import {
  enqueueCopyGeneration,
  generationStatus,
  reviseWithComments,
  type EnqueueOutcome,
  type GenerationStatusView,
} from "@/server/actions/ai";
import { sendsScope, type GenerationScope } from "@/server/ai/scope";
import type { ItemView } from "@/components/copy-items";
import { useConfirm } from "@/components/dialog";

/** A job that has not finished yet: waiting for the runner or being written. */
export const isGenerating = (status: GenerationStatusView | null): boolean =>
  status?.status === "queued" || status?.status === "running";

/** Asked before any regenerate that would rewrite approved copy. */
export const REGENERATE_VOIDS_APPROVAL = "Regenerating voids the copy approval for this campaign.";

export type GenerationHandle = {
  status: GenerationStatusView | null;
  start: (scope: GenerationScope, instruction?: string) => void;
  /** Revise the copy the open comments are about. */
  revise: () => void;
  error: string | null;
  starting: boolean;
  /** Set when the job that just finished was started from this page. */
  justFinished: boolean;
};

/**
 * Follows the campaign's newest generation job: polls while it is queued or
 * running, refreshes the page when it finishes. A reader who arrives mid-run
 * sees the same progress — the job is the source of truth, not this tab.
 */
export function useGeneration(campaignId: string, initial: GenerationStatusView | null): GenerationHandle {
  const router = useRouter();
  const [status, setStatus] = useState<GenerationStatusView | null>(initial);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [watching, setWatching] = useState<string | null>(null);
  const [justFinished, setJustFinished] = useState(false);

  const active = isGenerating(status);

  useEffect(() => {
    if (!active) return;
    let live = true;
    const poll = async () => {
      try {
        const next = await generationStatus(campaignId);
        if (!live) return;
        setStatus(next);
        if (next && (next.status === "done" || next.status === "failed")) {
          if (watching === next.id) setJustFinished(true);
          router.refresh();
        }
      } catch {
        // A poll that fails is retried on the next tick; nothing to show.
      }
    };
    const timer = setInterval(poll, 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [active, campaignId, router, watching]);

  const launch = (queue: () => Promise<EnqueueOutcome>) => {
    setError(null);
    setJustFinished(false);
    setStarting(true);
    void (async () => {
      try {
        const result = await queue();
        if (!result.ok) {
          setError(result.detail);
          return;
        }
        setWatching(result.jobId);
        const now = await generationStatus(campaignId);
        setStatus(now);
        // A short run can finish before the first poll, which is what refreshes the page.
        if (now?.id === result.jobId && !isGenerating(now)) {
          setJustFinished(true);
          router.refresh();
        }
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setStarting(false);
      }
    })();
  };

  const start = (scope: GenerationScope, instruction?: string) =>
    launch(() => enqueueCopyGeneration({ campaignId, scope, instruction }));
  const revise = () => launch(() => reviseWithComments(campaignId));

  return { status, start, revise, error, starting, justFinished };
}

/**
 * Where drafting lives — or, when it cannot work, why not. A button that
 * always fails teaches people to ignore the feature; an absent one with no
 * explanation teaches them the feature does not exist.
 */
export function GenerateArea({
  ai,
  hasCopy,
  revisableComments,
  generation,
  items,
  chosenSends,
}: {
  ai: { available: boolean; reason: string | null };
  hasCopy: boolean;
  revisableComments: number;
  generation: GenerationHandle;
  items: ItemView[];
  /** Sends ticked in the list, for "Regenerate selected". */
  chosenSends: ReadonlySet<string>;
}) {
  if (!ai.available)
    return (
      <p className="card p-3 bodyXs text-tertiary">
        AI drafting is switched off — {ai.reason ?? "no provider is configured."}
      </p>
    );
  return (
    <GenerateCard
      hasCopy={hasCopy}
      revisableComments={revisableComments}
      generation={generation}
      anyApproved={items.some((i) => i.status === "approved")}
      chosen={{
        count: chosenSends.size,
        scope: sendsScope(items, chosenSends),
        anyApproved: items.some((i) => chosenSends.has(i.touchpointKey) && i.status === "approved"),
      }}
    />
  );
}

/**
 * Failures are shown verbatim: a refusal, a locked-field rejection and a
 * gateway error need different responses from the copywriter, and collapsing
 * them into "something went wrong" throws away the useful half.
 */
function GenerateCard({
  hasCopy,
  revisableComments,
  generation,
  anyApproved,
  chosen,
}: {
  hasCopy: boolean;
  revisableComments: number;
  generation: GenerationHandle;
  anyApproved: boolean;
  chosen: { count: number; scope: GenerationScope | null; anyApproved: boolean };
}) {
  const [instruction, setInstruction] = useState("");
  const confirm = useConfirm();
  const { status } = generation;
  const active = isGenerating(status);

  const label = hasCopy ? "Regenerate every send" : "Write a first draft of every send";
  // The button worth pressing is the primary one: revising only does anything once there are comments.
  const reviseFirst = revisableComments > 0;

  return (
    <div className="card space-y-2 p-3">
      <Button
        type="button"
        variant={reviseFirst ? "accent" : "neutral"} appearance={reviseFirst ? "fill" : "outline"} size="sm" className="w-full"
        disabled={active || generation.starting || revisableComments === 0}
        title="The AI rewrites the items that have open comments and resolves those comments"
        onClick={async () => {
          if (
            anyApproved &&
            !(await confirm({
              title: "Revise with comments?",
              body: "Revising voids the copy approval for any approved item it rewrites.",
              confirmLabel: "Revise",
            }))
          )
            return;
          generation.revise();
        }}
      >
        {`Revise with comments (${revisableComments})`}
      </Button>
      <Textarea
        size="sm"
        placeholder="Anything to tell the writer? (optional) — e.g. “lead with the day count, drop ‘loyalty’”"
        value={instruction}
        disabled={active}
        onChange={(e) => setInstruction(e.target.value)}
      />
      <Button loading={generation.starting || active} startLoader
        type="button"
        variant={reviseFirst ? "neutral" : "accent"} appearance={reviseFirst ? "outline" : "fill"} size="sm" className="w-full"
        disabled={active || generation.starting}
        onClick={async () => {
          if (
            anyApproved &&
            !(await confirm({
              title: "Regenerate every send?",
              body: REGENERATE_VOIDS_APPROVAL,
              confirmLabel: "Regenerate",
            }))
          )
            return;
          generation.start({ kind: "campaign" }, instruction);
        }}
      >
        {generation.starting ? "Starting…" : active ? "Writing…" : label}
      </Button>
      <Button
        type="button"
        variant="accent" appearance="outline" size="sm" className="w-full"
        disabled={active || generation.starting || !chosen.scope}
        title={chosen.scope ? undefined : "Tick sends in the list below first"}
        onClick={async () => {
          if (!chosen.scope) return;
          if (
            chosen.anyApproved &&
            !(await confirm({
              title: `Regenerate ${chosen.count} selected send${chosen.count === 1 ? "" : "s"}?`,
              body: REGENERATE_VOIDS_APPROVAL,
              confirmLabel: "Regenerate",
            }))
          )
            return;
          generation.start(chosen.scope, instruction);
        }}
      >
        {`Regenerate selected (${chosen.count})`}
      </Button>
      <p className="bodyXs text-tertiary">
        A first draft, not the final word. Fields you have edited are locked and
        cannot be overwritten. You can leave this page; the draft keeps writing.
      </p>
      {generation.error && (
        <p role="alert" className="whitespace-pre-wrap bodyXs text-critical">{generation.error}</p>
      )}
      {status && <GenerationStatus status={status} />}
    </div>
  );
}

const scopeLabel = (scope: GenerationScope) =>
  scope.kind === "campaign"
    ? "the whole draft"
    : scope.kind === "touchpoint"
      ? "one send"
      : scope.kind === "groups"
        ? "the chosen emails"
        : scope.kind === "field"
          ? "one line"
          : "one email";

function GenerationStatus({ status }: { status: GenerationStatusView }) {
  const [now, setNow] = useState(() => Date.now());
  const active = isGenerating(status);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);

  if (status.status === "queued")
    return <p className="bodyXs text-tertiary">Queued — starting shortly…</p>;

  if (status.status === "running") {
    const p = status.progress;
    const elapsed = status.startedAt ? Math.max(0, Math.round((now - status.startedAt) / 1000)) : 0;
    const what =
      !p
        ? "Preparing…"
        : p.phase === "writing"
          ? `Writing ${p.chunkLabel} (send ${p.chunkIndex + 1} of ${p.chunkCount})`
          : p.phase === "resolving"
            ? "Assembling the notifications…"
            : p.phase === "verifying"
              ? "Checking your edits are untouched…"
              : p.phase === "saving"
                ? "Saving versions and running guardrails…"
                : "Planning…";
    return (
      <div className="space-y-1 bodyXs">
        <p className="flex items-center gap-2 text-primary">
          <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent" />
          {what} · {elapsed}s
        </p>
        {p && p.chunkCount > 1 && (
          <div className="h-1 overflow-hidden rounded-xs bg-tertiary">
            <div
              className="h-full bg-accent transition-all"
              style={{ width: `${Math.round((p.chunksDone.length / p.chunkCount) * 100)}%` }}
            />
          </div>
        )}
      </div>
    );
  }

  if (status.status === "failed")
    return (
      <Note tone="critical" className="whitespace-pre-wrap">
        {status.lastError ?? "The draft failed."}
      </Note>
    );

  const r = status.result;
  if (!r || !r.ok) return null;
  return (
    <div className="space-y-1 rounded-sm bg-success-subtle px-3 py-2 bodyXs text-success">
      <p>
        Wrote {scopeLabel(status.scope)}: {r.itemsWritten} item{r.itemsWritten === 1 ? "" : "s"} · {r.blocking} blocking, {r.warnings} warning{r.warnings === 1 ? "" : "s"}
        {r.costMicros != null ? ` · $${(r.costMicros / 1_000_000).toFixed(2)}` : ""}
        {r.reconciled > 0 ? ` · ${r.reconciled} shared field${r.reconciled === 1 ? "" : "s"} aligned across variants` : ""}
      </p>
      {r.missingCellLabels.length > 0 && (
        <p className="text-warning">
          Not returned by the model — regenerate or write by hand: {r.missingCellLabels.join("; ")}
        </p>
      )}
      {r.rationale && <p className="text-success/80">{r.rationale}</p>}
      {r.changeNotes.length > 0 && (
        <ul className="list-disc pl-4 text-success/80">
          {r.changeNotes.map((n, i) => (
            <li key={i}>
              {n.fieldPath ? `${fieldLabel(n.fieldPath)}: ` : ""}
              {n.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
