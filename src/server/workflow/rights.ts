import type { UserRole } from "@/lib/schemas/types";
import { ROLES, ROLE_LABELS } from "@/lib/roles";
import { userError } from "@/server/user-error";
import {
  CAMPAIGN_STATES,
  STATE_LABELS,
  stepIndex,
  TERMINAL_STATES,
  type CampaignPosition,
  type CampaignState,
} from "./states";
import { PARKING_ROLES } from "./transitions";

/**
 * Who may do what to a campaign at each step of the mind map: the two step
 * forms, the copy, the comments and the visuals. Pages, buttons and every
 * server action read this one table, so a button and the refusal behind it
 * cannot disagree. A paused campaign grants nothing; resume it to work on it.
 */
export type Right =
  | "details"
  | "visuals"
  | "edit"
  | "comment"
  | "generate"
  | "approveItems"
  | "annotate"
  | "uploadAssets"
  | "approveAssets"
  | "references";

type RoleRights = Partial<Record<UserRole, readonly Right[]>>;

const merge = (...tables: RoleRights[]): RoleRights =>
  Object.fromEntries(
    ROLES.map((role) => [role, tables.flatMap((t) => t[role] ?? [])]),
  );

const COPY_ALL: Right[] = ["edit", "comment", "generate", "approveItems"];

/** Every step before the campaign is done or cancelled: comments elsewhere than copy, and images. */
const OPEN: RoleRights = {
  retention: ["annotate", "uploadAssets", "approveAssets", "references"],
  copywriter: ["annotate", "references"],
  designer: ["annotate", "uploadAssets", "approveAssets", "references"],
  developer: ["uploadAssets"],
  admin: ["annotate", "uploadAssets", "approveAssets", "references"],
};

const RIGHTS: Record<CampaignState, RoleRights> = {
  DETAILS: merge(OPEN, { retention: ["details"], admin: ["details"] }),
  VISUALS: merge(OPEN, { retention: ["visuals"], admin: ["visuals"] }),
  PREVIEW: merge(OPEN, {
    retention: ["edit", "comment", "generate"],
    copywriter: ["comment"],
    admin: COPY_ALL,
  }),
  COPY_REVIEW: merge(OPEN, {
    retention: ["comment"],
    copywriter: COPY_ALL,
    admin: COPY_ALL,
  }),
  OUTPUT: OPEN,
  DONE: {},
  CANCELLED: {},
};

export const can = (
  at: CampaignPosition | null | undefined,
  role: UserRole | null | undefined,
  right: Right,
): boolean => Boolean(at && role && !at.paused && RIGHTS[at.status][role]?.includes(right));

const ACTION: Record<Right, string> = {
  details: "change the campaign details",
  visuals: "change the Step 2 answers",
  edit: "edit the copy",
  comment: "comment on the copy",
  generate: "run the AI draft",
  approveItems: "approve copy items",
  annotate: "comment",
  uploadAssets: "upload images",
  approveAssets: "approve, generate or remove images",
  references: "add or remove reference images",
};

/** The requester and an admin hold the moves that reopen a step and resume a pause. No role means a job, told the same. */
const holdsMoves = (role: UserRole | null | undefined): boolean => !role || PARKING_ROLES.includes(role);

/** The sentence for a paused campaign: whoever can resume it is told to, everyone else who to ask. */
export function pausedFor(action: string, role?: UserRole | null): string {
  return holdsMoves(role)
    ? `The campaign is paused. Resume it to ${action}.`
    : `The campaign is paused. Ask the requester or an admin to resume it before you ${action}.`;
}

function closedAt(status: CampaignState, right: Right, role?: UserRole | null): string {
  const step = STATE_LABELS[status];
  if (TERMINAL_STATES.includes(status))
    return `The campaign is ${step.toLowerCase()}; nothing on it changes any more.`;
  if (right === "details")
    return `The details are read only once you continue to Visuals. ${
      holdsMoves(role)
        ? "To change them, open More in the header and press “Edit details”."
        : "Ask the requester to reopen them with “Edit details”."
    }`;
  if (right === "visuals")
    return stepIndex(status) < stepIndex("VISUALS")
      ? "The visuals open once the details are confirmed with “Continue to visuals”."
      : "The Step 2 answers are read only once the campaign has moved past the Visuals step.";
  if (COPY_ALL.includes(right) && status === "OUTPUT")
    return `The copy is read only at Output. ${
      holdsMoves(role) ? "Use “Reopen the copy”" : "Ask the requester to use “Reopen the copy”"
    } to go back to Copywriter review.`;
  return `The copy is read only at ${step}.`;
}

/** The plain sentence for a refused call: paused, who can do it at this step, or that nobody can. */
export function refusal(at: CampaignPosition, right: Right, role?: UserRole | null): string {
  if (at.paused) return pausedFor(ACTION[right], role);
  const names = ROLES.filter((r) => RIGHTS[at.status][r]?.includes(right)).map((r) =>
    r === "admin" ? "an admin" : `the ${ROLE_LABELS[r].toLowerCase()}`,
  );
  if (names.length === 0) return closedAt(at.status, right, role);
  return `At ${STATE_LABELS[at.status]}, only ${[names.slice(0, -1).join(", "), names.at(-1)].filter(Boolean).join(" and ")} can ${ACTION[right]}.`;
}

const IMAGE_RIGHTS: Right[] = ["uploadAssets", "approveAssets", "references"];

/**
 * The note over the Step 2 form when the viewer cannot edit it. The images
 * below it run on their own rights, so it names what the viewer can still do
 * there rather than leaving the note to contradict live controls.
 */
export function visualsFormNote(at: CampaignPosition, role: UserRole): string {
  const live = IMAGE_RIGHTS.filter((r) => can(at, role, r)).map((r) => ACTION[r]);
  const base = refusal(at, "visuals", role);
  if (live.length === 0) return base;
  return `${base} You can still ${[live.slice(0, -1).join(", "), live.at(-1)].filter(Boolean).join(" and ")} below.`;
}

export function requireRight(at: CampaignPosition, role: UserRole, right: Right): void {
  if (!can(at, role, right)) throw userError(refusal(at, right, role));
}

/** Why nobody may do this now, for work with no role to check (a job, a generator); null when someone may. */
export function closedFor(at: CampaignPosition, right: Right): string | null {
  return ROLES.some((r) => can(at, r, right)) ? null : refusal(at, right);
}

/* ------------------------------------------------------------------ copy */

export type CopyRights = Record<"edit" | "comment" | "generate" | "approveItems", boolean>;

export const copyRightsFor = (
  at: CampaignPosition | null | undefined,
  role: UserRole | null | undefined,
): CopyRights => ({
  edit: can(at, role, "edit"),
  comment: can(at, role, "comment"),
  generate: can(at, role, "generate"),
  approveItems: can(at, role, "approveItems"),
});

/** The states where the AI may draft for someone. */
export const COPY_GENERATION_STATES: CampaignState[] = CAMPAIGN_STATES.filter((s) =>
  ROLES.some((r) => RIGHTS[s][r]?.includes("generate")),
);

/** Why an AI draft cannot run now, whoever asked; null when it can. The job runner has no role to check. */
export function generationClosed(at: CampaignPosition): string | null {
  if (at.paused) return refusal(at, "generate");
  if (COPY_GENERATION_STATES.includes(at.status)) return null;
  return `AI drafting is available while the campaign is at ${COPY_GENERATION_STATES.map((s) => STATE_LABELS[s]).join(", ")}. It is at ${STATE_LABELS[at.status]}.`;
}
