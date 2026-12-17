import { TransitionBar } from "@/components/transition-bar";
import { availableTransitions, edgeVoids, moveOf, type Transition } from "@/server/workflow/transitions";
import { gateLabel } from "@/server/workflow/gates";
import { heldAt, PRIMARY_NEXT, type CampaignPosition } from "@/server/workflow/states";
import type { UserRole } from "@/lib/schemas/types";

/** What a move asks before it runs: parking moves, and moves that void a sign-off. */
function confirmFor(t: Transition): string | undefined {
  const voids = edgeVoids(t).filter((g) => heldAt(t.from).includes(g));
  if (voids.length) {
    const voided = voids.map((g) => gateLabel(g).toLowerCase()).join(" and the ");
    const items = voids.includes("brief") ? " Any approved copy goes back to review." : "";
    return `${t.label}? This voids the ${voided}.${items}`;
  }
  if (t.hold === "pause" || t.to === "CANCELLED") return `${t.label}?`;
  return undefined;
}

/**
 * The stage controls for the viewer's role. The header shows them once; the
 * form pages show them again at the bottom, where the requester finishes the step.
 */
export function CampaignMoves({
  campaignId,
  at,
  role,
  showEditDetails,
}: {
  campaignId: string;
  at: CampaignPosition;
  role: UserRole;
  /** Offer "Edit details" as a button of its own instead of leaving it in More. */
  showEditDetails?: boolean;
}) {
  return (
    <TransitionBar
      campaignId={campaignId}
      at={at}
      options={availableTransitions(at, role).map((t) => ({
        move: moveOf(t),
        label: t.label,
        confirm: confirmFor(t),
      }))}
      primary={at.paused ? "resume" : PRIMARY_NEXT[at.status]}
      visible={showEditDetails ? ["DETAILS"] : []}
    />
  );
}
