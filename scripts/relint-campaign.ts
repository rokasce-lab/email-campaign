/**
 * Re-runs the guardrails on every current copy version of one campaign and
 * stores the result, for when the rules change under copy already written.
 * Usage: npm run relint -- "<campaign name>"
 */
import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { briefVersions, briefs, campaigns, contentItems, contentVersions } from "@/server/db/schema";
import { lintFor } from "@/server/copy/write-version";

const name = process.argv[2];
if (!name) throw new Error('Usage: npm run relint -- "<campaign name>"');

const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.name, name) });
if (!campaign) throw new Error(`No campaign named ${name}`);
const brief = await db.query.briefs.findFirst({ where: eq(briefs.campaignId, campaign.id) });
const version = brief?.currentVersionId
  ? await db.query.briefVersions.findFirst({ where: eq(briefVersions.id, brief.currentVersionId) })
  : undefined;
if (!version) throw new Error(`${name} has no brief`);

for (const item of await db.query.contentItems.findMany({ where: eq(contentItems.campaignId, campaign.id) })) {
  if (!item.currentVersionId) continue;
  const current = await db.query.contentVersions.findFirst({ where: eq(contentVersions.id, item.currentVersionId) });
  if (!current) continue;
  const before = (current.lint ?? []).filter((l) => l.level === "fail").length;
  const lint = await lintFor({ item, payload: current.payload, brief: version.payload });
  await db.update(contentVersions).set({ lint }).where(eq(contentVersions.id, current.id));
  const after = lint.filter((l) => l.level === "fail").length;
  console.log(`[relint] ${item.touchpointKey} ${item.variantKey}: ${before} → ${after} blocking`);
}
