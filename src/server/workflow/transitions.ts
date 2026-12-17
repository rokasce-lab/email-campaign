/**
 * The transition table: every move a person can make, with the roles allowed
 * to make it and an optional guard that must pass first. Guards are pure over
 * a snapshot of the campaign so they can be unit-tested without a database.
 * The only other way a step changes is a voided sign-off (`planRevert`).
 */
import type { ApprovalGate, UserRole } from "@/lib/schemas/types";
import type { StepGaps } from "@/lib/spec/gaps";
import { STEPS, stepIndex, voidedBy, type CampaignPosition, type CampaignState } from "./states";

/** Everything a guard is allowed to look at. */
export type WorkflowSnapshot = {
  /** What the details and the visuals forms still need. */
  missing: StepGaps;
  contentItems: Array<{
    id: string;
    /** How people know the item: "Reminder 1 · Email · DP". */
    label: string;
    status: "draft" | "in_review" | "changes_requested" | "approved";
    hasCopy: boolean;
    /** The text of each blocking guardrail finding on the current copy. */
    blockingLint: string[];
  }>;
  unresolvedBlockingComments: number;
  /** Content-version ids the copy sign-off pins itself to. */
  currentCopyVersionIds: string[];
  /** Brief version the details sign-off pins itself to. */
  currentBriefVersionIds: string[];
};

/** An item that holds a move, with what holds it; the refusal links each one to its item. */
export type Blocker = { itemId: string; label: string; problems: string[] };

export type GuardResult = { ok: true } | { ok: false; reason: string; blockers?: Blocker[] };

/** What a person asks for: a step to move to, or a hold set on or lifted from the current step. */
export type Move = CampaignState | "pause" | "resume";

/** At most this many items are named in the refusal's sentence; `blockers` lists them all. */
const NAMED = 4;

/**
 * What stops copy moving on, item by item. Sending to the copywriter is held
 * by blocking findings only, since copy may be drafted at review; the copy
 * sign-off is held by any item with no copy. Null when nothing holds it.
 */
function copyHold(snap: WorkflowSnapshot, hold: "findings" | "empty"): GuardResult | null {
  const blockers = snap.contentItems.flatMap((i): Blocker[] => {
    const problems = hold === "empty" ? (i.hasCopy ? [] : ["No copy yet."]) : i.blockingLint;
    return problems.length ? [{ itemId: i.id, label: i.label, problems }] : [];
  });
  if (blockers.length === 0) return null;
  const lines = blockers.map((b) =>
    hold === "empty" ? `${b.label} has no copy yet` : `${b.label}: ${b.problems[0].replace(/\.$/, "")}`,
  );
  const more = lines.length > NAMED ? `; and ${lines.length - NAMED} more` : "";
  return { ok: false, reason: `Fix these first: ${lines.slice(0, NAMED).join("; ")}${more}.`, blockers };
}

export type Transition = {
  from: CampaignState;
  to: CampaignState;
  /** Pause and resume keep the step (`to` is `from`) and set or lift the hold. */
  hold?: "pause" | "resume";
  roles: UserRole[];
  label: string;
  guard?: (snap: WorkflowSnapshot) => GuardResult;
  /** Taking this edge is the actor's sign-off on the gate; the engine records it. */
  signs?: ApprovalGate;
  /** Entering builds the copy grid the signed-off details ask for. */
  syncItems?: true;
  /** The sign-off approves every copy item still open, so it is one click, not "approve all" then "sign off". */
  approvesItems?: true;
};

export const moveOf = (t: Transition): Move => t.hold ?? t.to;

/** A step edge back along the mind map voids what going back to its step voids; nothing else voids. */
export const edgeVoids = (t: Transition): ApprovalGate[] =>
  !t.hold && t.to !== "CANCELLED" && stepIndex(t.to) < stepIndex(t.from) ? voidedBy(t.to) : [];

const ok: GuardResult = { ok: true };
const no = (reason: string): GuardResult => ({ ok: false, reason });

/** The versions a sign-off is recorded against, so the audit trail names the bytes signed. */
export const GATE_PINS: Record<ApprovalGate, (snap: WorkflowSnapshot) => string[]> = {
  brief: (snap) => snap.currentBriefVersionIds,
  copy: (snap) => snap.currentCopyVersionIds,
};

const REQUESTER: UserRole[] = ["retention", "admin"];

const STEP_EDGES: Transition[] = [
  {
    from: "DETAILS",
    to: "VISUALS",
    roles: REQUESTER,
    label: "Continue to visuals",
    signs: "brief",
    guard: (snap) =>
      snap.missing.details.length > 0
        ? no(`The details still need: ${snap.missing.details.join(", ")}.`)
        : snap.currentBriefVersionIds.length > 0
          ? ok
          : no("Save the details first."),
  },
  {
    from: "VISUALS",
    to: "DETAILS",
    roles: REQUESTER,
    label: "Edit details",
  },
  {
    from: "VISUALS",
    to: "PREVIEW",
    roles: REQUESTER,
    label: "Go to preview",
    syncItems: true,
    guard: (snap) =>
      snap.missing.visuals.length > 0
        ? no(`The visuals still need: ${snap.missing.visuals.join(", ")}.`)
        : ok,
  },
  {
    from: "PREVIEW",
    to: "COPY_REVIEW",
    roles: REQUESTER,
    label: "Send to the copywriter",
    guard: (snap) => {
      if (snap.missing.preview.length > 0) return no(snap.missing.preview.join(" "));
      if (snap.contentItems.length === 0) return no("No copy has been written");
      return copyHold(snap, "findings") ?? ok;
    },
  },
  {
    from: "COPY_REVIEW",
    to: "PREVIEW",
    roles: ["copywriter", "retention", "admin"],
    label: "Send back to preview",
    guard: (snap) =>
      snap.unresolvedBlockingComments > 0
        ? ok
        : no("Leave at least one comment describing what should change"),
  },
  {
    from: "COPY_REVIEW",
    to: "OUTPUT",
    roles: ["copywriter", "admin"],
    label: "Sign off the copy",
    signs: "copy",
    approvesItems: true,
    guard: (snap) => {
      if (snap.contentItems.length === 0) return no("There is no copy to sign off");
      const empty = copyHold(snap, "empty");
      if (empty) return empty;
      if (snap.unresolvedBlockingComments > 0)
        return no(
          `${snap.unresolvedBlockingComments} unresolved comment(s) must be resolved first`,
        );
      return snap.currentCopyVersionIds.length > 0 ? ok : no("There is no copy to sign off");
    },
  },
  {
    from: "OUTPUT",
    to: "COPY_REVIEW",
    roles: REQUESTER,
    label: "Reopen the copy",
  },
  {
    from: "OUTPUT",
    to: "DONE",
    roles: REQUESTER,
    label: "Mark exported",
  },
  // From any copy step the requester can reopen the details, e.g. to change the
  // template.
  ...(["PREVIEW", "COPY_REVIEW", "OUTPUT"] as const).map(
    (from): Transition => ({
      from,
      to: "DETAILS",
      roles: REQUESTER,
      label: "Edit details",
    }),
  ),
];

/** Pause, resume and cancel belong to the requester and an admin. */
export const PARKING_ROLES: UserRole[] = ["retention", "admin"];

const PARKING_EDGES: Transition[] = STEPS.flatMap((from): Transition[] => [
  { from, to: from, hold: "pause", roles: PARKING_ROLES, label: "Pause campaign" },
  { from, to: from, hold: "resume", roles: PARKING_ROLES, label: "Resume campaign" },
  { from, to: "CANCELLED", roles: PARKING_ROLES, label: "Cancel campaign" },
]);

export const TRANSITIONS: Transition[] = [...STEP_EDGES, ...PARKING_EDGES];

/** While paused, the only ways on are resuming and cancelling. */
const openWhile = (t: Transition, paused: boolean): boolean =>
  paused ? t.hold === "resume" || t.to === "CANCELLED" : t.hold !== "resume";

export function availableTransitions(at: CampaignPosition, role: UserRole): Transition[] {
  return TRANSITIONS.filter(
    (t) => t.from === at.status && t.roles.includes(role) && openWhile(t, at.paused),
  );
}

export function findTransition(
  at: CampaignPosition,
  move: Move,
  role: UserRole,
): Transition | undefined {
  return availableTransitions(at, role).find((t) => moveOf(t) === move);
}

/**
 * Whether this role may move the campaign a step on from where it stands now.
 * The same people may set a guardrail aside on it (an override or a skip):
 * whoever moves the campaign on answers for what goes with it.
 */
export function canAdvance(at: CampaignPosition, role: UserRole): boolean {
  return availableTransitions(at, role).some(
    (t) => !t.hold && t.to !== "CANCELLED" && stepIndex(t.to) > stepIndex(t.from),
  );
}
