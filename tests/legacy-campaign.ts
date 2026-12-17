import { eq } from "drizzle-orm";

/**
 * `createCampaign` seeds a spec, and `saveBrief` refuses a campaign that has
 * one. A test of the legacy brief machinery calls this right after creating the
 * campaign so the hand-built brief it saves next is accepted.
 */
export async function asLegacyCampaign(
  db: typeof import("@/server/db").db,
  schema: typeof import("@/server/db/schema"),
  campaignId: string,
): Promise<void> {
  const brief = await db.query.briefs.findFirst({
    where: eq(schema.briefs.campaignId, campaignId),
  });
  if (!brief) throw new Error(`campaign ${campaignId} has no brief`);
  await db
    .update(schema.briefVersions)
    .set({ spec: null })
    .where(eq(schema.briefVersions.briefId, brief.id));
}
