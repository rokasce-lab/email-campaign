/**
 * Campaign state machine: the five steps of the retention team's mind map,
 * one state each, plus DONE and CANCELLED. A pause is not a state: it is a
 * hold on whatever step the campaign is at (`campaigns.paused_at`).
 */
export const CAMPAIGN_STATES = [
  "DETAILS",
  "VISUALS",
  "PREVIEW",
  "COPY_REVIEW",
  "OUTPUT",
  "DONE",
  "CANCELLED",
] as const;

export type CampaignState = (typeof CAMPAIGN_STATES)[number];

/** Where a campaign stands: the step it is at, and whether it is on hold there. */
export type CampaignPosition = { status: CampaignState; paused: boolean };

export const positionOf = (campaign: {
  status: CampaignState;
  pausedAt: Date | null;
}): CampaignPosition => ({ status: campaign.status, paused: campaign.pausedAt !== null });

export const TERMINAL_STATES: CampaignState[] = ["DONE", "CANCELLED"];

export const STATE_LABELS: Record<CampaignState, string> = {
  DETAILS: "Campaign details",
  VISUALS: "Visuals",
  PREVIEW: "Preview",
  COPY_REVIEW: "Copywriter review",
  OUTPUT: "Output",
  DONE: "Done",
  CANCELLED: "Cancelled",
};

type Gate = "brief" | "copy";

/** Where a campaign goes back to when a sign-off is voided by a later edit. */
export const GATE_REVERT: Record<Gate, CampaignState> = {
  brief: "DETAILS",
  copy: "COPY_REVIEW",
};

const GATES = Object.keys(GATE_REVERT) as Gate[];

/** Where the export ZIP may be downloaded: from the Output step on, and not while paused. */
export const exportable = (at: CampaignPosition): boolean =>
  !at.paused && (at.status === "OUTPUT" || at.status === "DONE");

/** The forward move from each step: the one primary button in the campaign header. */
export const PRIMARY_NEXT: Partial<Record<CampaignState, CampaignState>> = {
  DETAILS: "VISUALS",
  VISUALS: "PREVIEW",
  PREVIEW: "COPY_REVIEW",
  COPY_REVIEW: "OUTPUT",
  OUTPUT: "DONE",
};

/** Shown to a role with no forward button here, so the bar never reads as a dead end. */
export const WAITING_ON: Record<CampaignState, string> = {
  DETAILS: "The requester is filling in the campaign details.",
  VISUALS: "The requester is setting the visuals.",
  PREVIEW: "The requester is reading the AI draft and sends it to the copywriter.",
  COPY_REVIEW: "The copywriter is reviewing the copy.",
  OUTPUT: "The requester is testing and downloading the emails.",
  DONE: "Done. The export is on the Output tab.",
  CANCELLED: "Cancelled. Nothing more happens here.",
};

export const PAUSED_WAITING = "Paused. The requester or an admin can resume it.";

/** The mind map's five steps, in order, one state each. DONE comes after all of them. */
export const STEPS = [
  "DETAILS",
  "VISUALS",
  "PREVIEW",
  "COPY_REVIEW",
  "OUTPUT",
] as const satisfies readonly CampaignState[];

type Step = (typeof STEPS)[number];

/** Each step's tab, under `/campaigns/[id]/`. */
export const STEP_TAB = {
  DETAILS: "details",
  VISUALS: "visuals",
  PREVIEW: "copy",
  COPY_REVIEW: "review",
  OUTPUT: "assemble",
} as const satisfies Record<Step, string>;

/** The tab a move lands on, or null for one that stays on its step (pause, resume) or leaves the steps. */
export function landingTab(move: CampaignState | "pause" | "resume"): string | null {
  const step = STEPS.find((s) => s === move);
  return step ? STEP_TAB[step] : null;
}

/** How far along the steps a state is; DONE is past the last one, CANCELLED is nowhere. */
export function stepIndex(state: CampaignState): number {
  if (state === "DONE") return STEPS.length;
  return (STEPS as readonly CampaignState[]).indexOf(state);
}

/**
 * The sign-offs a campaign loses when it goes back to a step: every one taken
 * at that step or after it. Whatever sends it back, the destination decides.
 */
export const voidedBy = (step: CampaignState): Gate[] =>
  GATES.filter((gate) => stepIndex(GATE_REVERT[gate]) >= stepIndex(step));

/** The sign-offs a campaign at this step holds: the ones taken on the way here. */
export const heldAt = (step: CampaignState): Gate[] =>
  GATES.filter((gate) => stepIndex(step) > stepIndex(GATE_REVERT[gate]));
