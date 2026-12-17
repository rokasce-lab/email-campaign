"use client";

import { Note } from "@/components/note";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useState } from "react";
import { useAction } from "@/components/use-action";
import { tryMoveCampaign } from "@/server/actions/campaigns";
import { MoveRefusal, type Refusal } from "@/components/move-refusal";
import type { CampaignState } from "@/server/workflow/states";
import { FieldDiffList } from "@/components/version-timeline";
import type { FieldDiff } from "@/lib/diff";
import type { ApprovalGate } from "@/lib/schemas/types";
import { GATE_REQUIREMENTS } from "@/server/workflow/gates";

export type ApprovalRow = {
  id: string;
  gate: string;
  approverName: string;
  approverId: string;
  voidedAt: Date | null;
  createdAt: Date;
};

/**
 * A sign-off, with what changed since this reviewer last signed it. The button
 * takes the signing transition (`to`); the engine records the approval as part
 * of that move, so there is no separate "record" step to forget.
 */
export function GateApproval({
  campaignId,
  gate,
  from,
  to,
  approvals,
  disabled,
  disabledReason,
  sinceLast,
  actionLabel,
  embedded,
}: {
  campaignId: string;
  gate: ApprovalGate;
  /** The step the sign-off is taken at, and the one its edge moves to. */
  from: CampaignState;
  to: CampaignState;
  approvals: ApprovalRow[];
  disabled?: boolean;
  disabledReason?: string;
  sinceLast?: { firstReview: boolean; diffs: FieldDiff[]; summary: string };
  actionLabel: string;
  /** Render without the card frame, for use inside another card. */
  embedded?: boolean;
}) {
  const { pending, error, run } = useAction();
  const [note, setNote] = useState("");
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  const req = GATE_REQUIREMENTS[gate];
  const live = approvals.filter((a) => a.gate === gate && !a.voidedAt);

  const signOff = () =>
    run(async () => {
      setRefusal(null);
      const moved = await tryMoveCampaign(campaignId, to, note.trim() || undefined);
      if (!moved.ok) return setRefusal(moved);
      setNote("");
    });

  return (
    <div className={embedded ? "space-y-3" : "card space-y-3 p-5"}>
      <h3 className="bodyMdBold">{req.label}</h3>
      <p className="bodyXs text-tertiary">{req.guidance}</p>

      {live.length > 0 && (
        <ul className="space-y-1 bodyXs">
          {live.map((a) => (
            <li key={a.id} className="text-success">
              Signed off by {a.approverName} · {a.createdAt.toLocaleString()}
            </li>
          ))}
        </ul>
      )}

      {sinceLast && (
        <div className="rounded-sm bg-primary p-3">
          <p className="bodyXsMedium">
            {sinceLast.firstReview
              ? "Since your last sign-off"
              : `Since your last sign-off · ${sinceLast.summary}`}
          </p>
          {sinceLast.firstReview ? (
            <p className="mt-1 bodyXs text-tertiary">{sinceLast.summary}</p>
          ) : (
            <FieldDiffList
              diffs={sinceLast.diffs}
              emptyNote="Nothing has changed since you last signed off — your earlier sign-off was voided by something else."
            />
          )}
        </div>
      )}

      <Input
        size="sm"
        placeholder="Note (optional)"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <Button loading={pending} startLoader
        type="button"
        variant="accent" size="sm" className="w-full"
        disabled={pending || disabled}
        onClick={signOff}
        title={disabled ? disabledReason : undefined}
      >
        {pending ? "Signing off…" : actionLabel}
      </Button>
      {disabled && disabledReason && (
        <p className="bodyXs text-tertiary">{disabledReason}</p>
      )}
      {error && (
        <Note role="alert" tone="critical">
          {error}
        </Note>
      )}
      {refusal && <MoveRefusal campaignId={campaignId} step={from} refusal={refusal} />}
    </div>
  );
}
