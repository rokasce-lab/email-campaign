"use client";

import { Button } from "@aurora-reactkit/components/button";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Modal, useConfirm } from "@/components/dialog";
import { errorMessage } from "@/lib/error-message";
import { buildBrazeCanvas, operatorInstruction } from "@/server/actions/braze";
import type { BuildOutcome } from "@/server/braze/canvas-build";
import type { WorkspaceStatus } from "@/server/braze/status";

/**
 * The Braze panel's two ways to the campaign's Canvas with Braze's assistant.
 * "Draft Canvas": the assistant builds it as a draft from the uploaded
 * emails, through Operator Connect, and the app reads it back and lists what
 * differs; shown once the emails are uploaded to the workspace, and only with
 * BRAZE_CANVAS_BUILD on. "Canvas with the Operator": the same instruction, to
 * paste into the Operator in Braze by hand, and the same check after. Either
 * way, launching stays in Braze.
 */

const TONE = { ok: "text-success", warn: "text-warning", fail: "text-critical" };

const When = ({ at }: { at: string }) => (
  <time dateTime={at} suppressHydrationWarning>
    {new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
  </time>
);

const PHASE = {
  sending: "Sending the instruction to Braze's assistant…",
  waiting: "Braze's assistant is building it. This takes a few minutes.",
  reading: "Reading the Canvas back from Braze to check it…",
};

export function CanvasBuildRow({
  campaignId,
  workspace: w,
  operator,
  onBuildByHand,
}: {
  campaignId: string;
  workspace: WorkspaceStatus;
  operator: { signedIn: boolean; problem: string | null } | null;
  /** Today's route: copy a base Canvas, or link one, and assemble it by hand. */
  onBuildByHand: () => void;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const [refusal, setRefusal] = useState<string | null>(null);
  const build = w.build;
  const running = build?.status === "queued" || build?.status === "running";

  // A build runs for minutes on the server; the row fills in as the page reloads.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => router.refresh(), 10_000);
    return () => clearInterval(timer);
  }, [running, router]);

  const blocked = w.buildGap ?? (operator && !operator.signedIn ? operator.problem ?? "The app is not signed in to Braze's assistant." : null);
  const go = async (mode: "build" | "fix") => {
    const sure = await confirm({
      title: mode === "fix" ? `Send the differences back to Braze's assistant?` : `Build the draft Canvas in ${w.name}?`,
      body: `Braze's assistant ${mode === "fix" ? "changes the Canvas" : "builds the Canvas"} in ${w.name} straight away, with no step to approve its changes. It is told to use the uploaded emails unchanged, to save a draft and not to launch. The app checks the Canvas when it is done.${
        w.target === "production" ? " This is the production workspace." : ""
      }`,
      confirmLabel: mode === "fix" ? "Send the differences" : "Build draft Canvas",
    });
    if (!sure) return;
    start(async () => {
      setRefusal(null);
      try {
        const out = await buildBrazeCanvas(campaignId, w.target, mode);
        if (!out.ok) setRefusal(out.message);
        router.refresh();
      } catch (e) {
        setRefusal(errorMessage(e));
      }
    });
  };

  const outcome = build?.outcome ?? null;
  const done = outcome?.ok === true && outcome.state === "matches";
  const lines: Array<{ tone: keyof typeof TONE; text: string }> = [];
  if (running) lines.push({ tone: "ok", text: PHASE[build.phase ?? "sending"] });
  else if (outcome) lines.push(...outcomeLines(outcome, w.name, "job"));
  else if (build?.status === "failed" && build.lastError) lines.push({ tone: "fail", text: build.lastError });
  if (refusal) lines.push({ tone: "fail", text: refusal });

  // A Canvas that came back live stops everything here: nothing is offered until a person has dealt with it in Braze.
  const stopped = isStopped(outcome);
  const failed = !running && !stopped && Boolean((outcome && !outcome.ok) || (build?.status === "failed" && !outcome));
  const canBuild = !build || running || failed;

  return (
    <div className="py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <dt className="flex items-center gap-1.5 bodySmMedium">
            <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${done ? "bg-success" : "bg-neutral-300"}`} />
            Draft Canvas
          </dt>
          <dd className={`mt-0.5 pl-3.5 bodyXs [overflow-wrap:anywhere] ${build ? "" : "text-tertiary"}`}>
            {build ? (
              <>
                {running ? "Building" : "Last build"}, started <When at={build.startedAt} />
                {build.mode === "fix" ? ", sending back the differences" : ""}
              </>
            ) : (
              "Not built yet. Braze's assistant can build it from the uploaded emails."
            )}
          </dd>
        </div>
        <div className="flex shrink-0 gap-2">
          {outcome?.ok && outcome.state === "differences" && (
            <Button type="button" variant="accent" appearance="outline" size="sm" disabled={pending || running || Boolean(blocked)} onClick={() => go("fix")}>
              Fix these differences
            </Button>
          )}
          {failed && (
            <Button type="button" variant="neutral" appearance="outline" size="sm" disabled={pending} onClick={onBuildByHand}>
              Build it by hand instead
            </Button>
          )}
          {canBuild && (
            <Button
              loading={pending || running}
              startLoader
              type="button"
              variant="accent"
              appearance="outline"
              size="sm"
              disabled={pending || running || Boolean(blocked)}
              title={blocked ?? undefined}
              onClick={() => go("build")}
            >
              {running ? "Building…" : build ? "Build again" : "Build draft Canvas"}
            </Button>
          )}
        </div>
      </div>
      {blocked && !running && (
        <p className="mt-1.5 pl-3.5 bodyXs text-tertiary">
          {blocked}
          {operator && !operator.signedIn && (
            <>
              {" "}
              <a className="underline" href="/api/braze/operator/signin">
                Sign the app in to Braze
              </a>{" "}
              (admins only).
            </>
          )}
        </p>
      )}
      <Lines lines={lines} loud={stopped} />
      <StillToDo outcome={outcome} />
      {(build?.reply || outcome?.reply) && (
        <details className="mt-1.5 pl-3.5 bodyXs">
          <summary className="cursor-pointer text-tertiary">What Braze&apos;s assistant said (its own words; the check above is what counts)</summary>
          <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{outcome?.reply ?? build?.reply}</p>
        </details>
      )}
    </div>
  );
}

type Line = { tone: keyof typeof TONE; text: string };

/** A Canvas that came back live: reported loudly, and nothing else is offered until a person deals with it. */
const isStopped = (outcome: BuildOutcome | null): boolean =>
  Boolean(outcome && !outcome.ok && (outcome.state === "not_draft" || outcome.canvas?.draft === false));

/** What a read-back found, the same words after a job and after a check by hand. */
function outcomeLines(outcome: BuildOutcome, workspace: string, from: "job" | "hand"): Line[] {
  if (outcome.ok) {
    const lead = from === "job" ? "Built" : "Checked";
    const n = outcome.differences.length;
    return [
      {
        tone: outcome.state === "matches" ? "ok" : "warn",
        text:
          outcome.state === "matches"
            ? `${lead}: ${outcome.canvas.name}, a draft. It matches the campaign.`
            : `${lead}: ${outcome.canvas.name}, a draft. ${n} difference${n === 1 ? "" : "s"} to fix${from === "job" ? ", in Braze or by sending them back" : " in Braze"}:`,
      },
      ...outcome.differences.map((text): Line => ({ tone: "warn", text })),
      ...outcome.notes.map((text): Line => ({ tone: "ok", text })),
    ];
  }
  const left = outcome.canvas;
  return [
    { tone: "fail", text: outcome.error },
    ...(left && outcome.state !== "not_draft"
      ? [
          {
            tone: left.draft ? "warn" : "fail",
            text: left.draft
              ? `${workspace} has a Canvas named "${left.name}" from this job, maybe partly built. Finish it by hand or archive it in Braze.`
              : `"${left.name}" in ${workspace} is NOT a draft. Open it in Braze now and stop it.`,
          } satisfies Line,
        ]
      : []),
  ];
}

function Lines({ lines, loud }: { lines: Line[]; loud: boolean }) {
  if (lines.length === 0) return null;
  return (
    <ul role="status" className={`mt-1.5 space-y-0.5 pl-3.5 [overflow-wrap:anywhere] ${loud ? "bodySmMedium" : "bodyXs"}`}>
      {lines.map((l) => (
        <li key={l.text} className={TONE[l.tone]}>
          {l.text}
        </li>
      ))}
    </ul>
  );
}

function StillToDo({ outcome }: { outcome: BuildOutcome | null }) {
  if (!outcome?.ok || outcome.byHand.length === 0) return null;
  return (
    <div className="mt-1.5 pl-3.5 bodyXs">
      <p className="text-tertiary">Still to do in Braze before launch:</p>
      <ul className="list-disc space-y-0.5 pl-4 [overflow-wrap:anywhere]">
        {outcome.byHand.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The route by hand: the instruction a build job would send, to paste into
 * BrazeAI Operator in the Braze dashboard, and a check of the Canvas it made.
 * Needs neither Operator Connect nor the app's sign-in to Braze's assistant.
 * Shown once the emails are uploaded, and only with BRAZE_CANVAS_BY_HAND on.
 */
export function OperatorByHandRow({
  campaignId,
  workspace: w,
  onCheck,
}: {
  campaignId: string;
  workspace: WorkspaceStatus;
  /** Opens the Canvas picker to choose the Canvas the Operator built. */
  onCheck: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<{ instruction: string; canvasName: string } | { error: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const check = w.byHand;
  const outcome = check?.outcome ?? null;

  const show = () => {
    setOpen(true);
    setCopied(null);
    start(async () => {
      try {
        setText(await operatorInstruction(campaignId, w.target));
      } catch (e) {
        setText({ error: errorMessage(e) });
      }
    });
  };
  const copy = async (instruction: string) => {
    try {
      await navigator.clipboard.writeText(instruction);
      setCopied("Copied.");
    } catch {
      setCopied("The browser would not copy it: select the text and copy it yourself.");
    }
  };

  return (
    <div className="py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <dt className="flex items-center gap-1.5 bodySmMedium">
            <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${outcome?.ok && outcome.state === "matches" ? "bg-success" : "bg-neutral-300"}`} />
            Canvas with the Operator
          </dt>
          <dd className={`mt-0.5 pl-3.5 bodyXs [overflow-wrap:anywhere] ${check ? "" : "text-tertiary"}`}>
            {check ? (
              <>
                Last checked <When at={check.at} />
              </>
            ) : (
              "Paste the instruction into BrazeAI Operator in Braze, then check the Canvas it builds."
            )}
          </dd>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button type="button" variant="accent" appearance="outline" size="sm" disabled={pending} onClick={show}>
            Copy instruction for the Operator
          </Button>
          <Button type="button" variant="neutral" appearance="outline" size="sm" onClick={onCheck}>
            Check this Canvas
          </Button>
        </div>
      </div>
      {outcome && <Lines lines={outcomeLines(outcome, w.name, "hand")} loud={isStopped(outcome)} />}
      <StillToDo outcome={outcome} />

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        size="wide"
        title={`Instruction for the Operator in ${w.name}`}
        description="Paste it into BrazeAI Operator in the Braze dashboard, and read and approve each step it proposes. Then press Check this Canvas."
      >
        {pending && <p className="mt-4 bodyXs text-tertiary">Writing the instruction from the campaign…</p>}
        {text && "error" in text && <p className="mt-4 bodyXs text-critical">{text.error}</p>}
        {text && "instruction" in text && (
          <>
            <pre className="mt-4 max-h-96 overflow-y-auto whitespace-pre-wrap rounded-sm border border-secondary p-3 bodyXs [overflow-wrap:anywhere]">
              {text.instruction}
            </pre>
            <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
              {copied && <span className="bodyXs text-tertiary">{copied}</span>}
              <Button type="button" variant="accent" size="sm" onClick={() => copy(text.instruction)}>
                Copy
              </Button>
            </div>
          </>
        )}
      </Modal>
    </div>
  );
}
