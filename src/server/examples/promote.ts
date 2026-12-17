import { and, eq } from "drizzle-orm";
import { db } from "@/server/db";
import { briefs, briefVersions, campaigns, contentItems, contentVersions, exampleLibrary } from "@/server/db/schema";
import { itemLabel } from "@/server/copy/expected-cells";
import { userError } from "@/server/user-error";
import { parseBriefVersion } from "@/lib/spec/gaps";

/**
 * Adds a campaign's approved copy to the example library, one row per item,
 * as "ok": a person decides what is gold. An item already in the library is
 * brought up to its latest approved version, so a campaign signed off again
 * after changes is not stuck with its first copy.
 *
 * Callers check who may do this; this module is not a server action.
 */
export async function addApprovedExamples(campaignId: string): Promise<{ created: number; updated: number }> {
  const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) });
  if (!campaign) throw userError("Campaign not found");

  const brief = await db.query.briefs.findFirst({ where: eq(briefs.campaignId, campaignId) });
  const briefVersion = brief?.currentVersionId
    ? await db.query.briefVersions.findFirst({ where: eq(briefVersions.id, brief.currentVersionId) })
    : null;
  if (!briefVersion) throw userError("The campaign has no saved brief");
  const briefPayload = parseBriefVersion(briefVersion).payload;

  const items = await db.query.contentItems.findMany({
    where: and(eq(contentItems.campaignId, campaignId), eq(contentItems.status, "approved")),
  });
  if (items.length === 0) throw userError("Only approved copy can become an example");

  let created = 0;
  let updated = 0;
  for (const item of items) {
    if (!item.currentVersionId) continue;
    const version = await db.query.contentVersions.findFirst({ where: eq(contentVersions.id, item.currentVersionId) });
    if (!version) continue;

    const label = `${campaign.name} · ${itemLabel(item)}`;
    const already = await db.query.exampleLibrary.findFirst({ where: eq(exampleLibrary.label, label) });
    if (already) {
      if (JSON.stringify(already.approvedCopyPayload) === JSON.stringify(version.payload)) continue;
      await db
        .update(exampleLibrary)
        .set({ approvedCopyPayload: version.payload, briefPayload })
        .where(eq(exampleLibrary.id, already.id));
      updated++;
      continue;
    }

    await db.insert(exampleLibrary).values({
      workstreamId: campaign.workstreamId,
      label,
      tags: [item.channel, item.touchpointKey, campaign.quarterTag ?? ""].filter(Boolean),
      briefPayload,
      approvedCopyPayload: version.payload,
      touchpointKey: item.touchpointKey,
      variantKey: item.variantKey,
      block: item.channel,
      quality: "ok",
      source: "promoted_from_campaign",
    });
    created++;
  }
  return { created, updated };
}
