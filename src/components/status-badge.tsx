import { Badge, type BadgeProps } from "@aurora-reactkit/components/badge";
import { STATE_LABELS, type CampaignState } from "@/server/workflow/states";

const TONE: Record<CampaignState, Pick<BadgeProps, "variant" | "appearance">> = {
  DETAILS: { variant: "neutral", appearance: "subtle" },
  VISUALS: { variant: "accent", appearance: "subtle" },
  PREVIEW: { variant: "warning", appearance: "subtle" },
  COPY_REVIEW: { variant: "warning", appearance: "subtle" },
  OUTPUT: { variant: "accent", appearance: "default" },
  DONE: { variant: "success", appearance: "subtle" },
  CANCELLED: { variant: "neutral", appearance: "subtle" },
};

export function StatusBadge({ status, paused }: { status: CampaignState; paused: boolean }) {
  return (
    <Badge {...(paused ? TONE.CANCELLED : TONE[status])}>
      {paused ? `Paused at ${STATE_LABELS[status]}` : STATE_LABELS[status]}
    </Badge>
  );
}
