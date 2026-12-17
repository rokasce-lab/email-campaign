import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { campaigns } from "@/server/db/schema";
import { requireUser, ROLE_LABELS, type SessionUser } from "@/server/auth";
import { exportable, positionOf, STATE_LABELS } from "@/server/workflow/states";

/** Why this person can't work in Braze from here at all; null when they can. */
export const brazeRoleRefusal = (user: SessionUser, doing: string): string | null =>
  ["developer", "retention", "admin"].includes(user.role)
    ? null
    : `${ROLE_LABELS[user.role]} accounts can't ${doing}. The requester or the email developer does that.`;

/**
 * Everything the Output step does in Braze. The same people and the same
 * moment as the export: Output, by the requester or the email developer.
 * Returns the user's id, or the sentence that says why not.
 */
export async function allowedAtOutput(campaignId: string, doing: string): Promise<{ userId: string } | { refused: string }> {
  const user = await requireUser();
  const refused = brazeRoleRefusal(user, doing);
  if (refused) return { refused };
  const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) });
  if (!campaign) return { refused: "Campaign not found." };
  if (!exportable(positionOf(campaign)))
    return {
      refused: campaign.pausedAt
        ? "This campaign is paused. Resume it first."
        : `This campaign is at ${STATE_LABELS[campaign.status]}. Braze is available at the Output step.`,
    };
  return { userId: user.id };
}
