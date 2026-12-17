import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { campaigns } from "@/server/db/schema";
import type { UserRole } from "@/lib/schemas/types";
import { userError } from "@/server/user-error";
import { requireRight, type Right } from "./rights";
import { positionOf, type CampaignPosition } from "./states";

export async function requireRightOn(
  campaignId: string,
  role: UserRole,
  right: Right,
): Promise<CampaignPosition> {
  const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) });
  if (!campaign) throw userError("Campaign not found");
  const at = positionOf(campaign);
  requireRight(at, role, right);
  return at;
}
