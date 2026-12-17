import type { ApprovalGate, UserRole } from "@/lib/schemas/types";
import { ROLE_LABELS } from "@/lib/roles";
import { markUserFacing } from "@/server/user-error";
import { GATE_REVERT, STATE_LABELS, stepIndex, voidedBy, type CampaignPosition } from "./states";
import { edgeVoids, findTransition, GATE_PINS, type Blocker, type Move, type WorkflowSnapshot } from "./transitions";

export class TransitionError extends Error {
  /** `blockers`: the items a guard refused the move for, each with what holds it. */
  constructor(message: string, readonly blockers: Blocker[] = []) {
    super(message);
    markUserFacing(this);
  }
}

/**
 * Everything one change of step or hold writes, decided before anything is
 * written. `applyMove` (engine.ts) writes a plan in one transaction, and only
 * if the campaign still stands at `from`.
 */
export type MovePlan = {
  from: CampaignPosition;
  to: CampaignPosition;
  /** The actor's sign-off, recorded against the versions it covers. */
  sign: { gate: ApprovalGate; targetVersionIds: string[]; note: string | null } | null;
  /** Live sign-offs to void; `revert` is set when a voided sign-off moves the step back on its own. */
  voids: Voiding | null;
  /** Build the copy grid the details ask for. */
  syncItems: boolean;
  /** Approve every copy item not yet approved: the copy sign-off covers them all. */
  approveItems: boolean;
  event: {
    type: "campaign.transition" | "campaign.paused" | "campaign.resumed";
    payload: Record<string, unknown>;
  } | null;
};

type Voiding = {
  /** The gate that caused a revert comes first; its event records the revert even when nothing was live. */
  gates: ApprovalGate[];
  reason: string;
  revert: { revertedFrom: string; revertedTo: string } | null;
  /** Approved copy items go back to review: they were approved against details now reopened. */
  reopenApprovedItems: boolean;
};

const voiding = (
  gates: ApprovalGate[],
  reason: string,
  revert: Voiding["revert"] = null,
): Voiding => ({ gates, reason, revert, reopenApprovedItems: gates.includes("brief") });

const alreadyThere = (at: CampaignPosition, move: Move): boolean =>
  move === "pause" ? at.paused : move === "resume" ? !at.paused : !at.paused && move === at.status;

function refusal(at: CampaignPosition, move: Move, role: UserRole): string {
  const who = ROLE_LABELS[role].toLowerCase();
  const actor = `${/^[aeiou]/.test(who) ? "An" : "A"} ${who}`;
  if (move === "pause" || move === "resume") return `${actor} cannot ${move} this campaign.`;
  if (at.paused) return "The campaign is paused. Resume it first.";
  return `${actor} cannot move this campaign from ${STATE_LABELS[at.status]} to ${STATE_LABELS[move]}.`;
}

/**
 * What a person's move writes, or null when the campaign is already there (a
 * double-submitted button). Throws the refusal a person reads.
 */
export function planMove(args: {
  at: CampaignPosition;
  move: Move;
  role: UserRole;
  snap: WorkflowSnapshot;
  note?: string | null;
}): MovePlan | null {
  const { at, move } = args;
  if (alreadyThere(at, move)) return null;
  const t = findTransition(at, move, args.role);
  if (!t) throw new TransitionError(refusal(at, move, args.role));
  const verdict = t.guard?.(args.snap);
  if (verdict && !verdict.ok) throw new TransitionError(verdict.reason, verdict.blockers);

  const note = args.note ?? null;
  return {
    from: at,
    to: t.hold ? { status: at.status, paused: t.hold === "pause" } : { status: t.to, paused: false },
    sign: t.signs ? { gate: t.signs, targetVersionIds: GATE_PINS[t.signs](args.snap), note } : null,
    voids: edgeVoids(t).length > 0 ? voiding(edgeVoids(t), t.label) : null,
    syncItems: t.syncItems ?? false,
    approveItems: t.approvesItems ?? false,
    event: t.hold
      ? {
          type: t.hold === "pause" ? "campaign.paused" : "campaign.resumed",
          payload: { at: at.status, note },
        }
      : { type: "campaign.transition", payload: { from: at.status, to: t.to, note } },
  };
}

/**
 * A new version of something signed off voids that sign-off, and every one
 * taken after it, and drags the campaign back to the step where it is taken
 * again, paused or not.
 */
export function planRevert(at: CampaignPosition, gate: ApprovalGate, reason: string): MovePlan {
  const revertTo = GATE_REVERT[gate];
  const status = stepIndex(at.status) > stepIndex(revertTo) ? revertTo : at.status;
  return {
    from: at,
    to: { status, paused: at.paused },
    sign: null,
    voids: voiding(
      [gate, ...voidedBy(revertTo).filter((g) => g !== gate)],
      reason,
      status === at.status ? null : { revertedFrom: at.status, revertedTo: status },
    ),
    syncItems: false,
    approveItems: false,
    event: null,
  };
}
