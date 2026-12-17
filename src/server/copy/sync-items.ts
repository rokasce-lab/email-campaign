import { eq } from "drizzle-orm";
import type { Tx } from "@/server/db";
import { briefs, briefVersions, contentItems } from "@/server/db/schema";
import { expectedCells } from "@/server/copy/expected-cells";
import { parseBriefVersion } from "@/lib/spec/gaps";
import { userError } from "@/server/user-error";
import { insertEvent } from "@/server/workflow/event-row";

const cellKey = (touchpointKey: string, variantKey: string, block: string) =>
  `${touchpointKey}#${variantKey}#${block}`;

/**
 * Makes the content_items grid equal what the current brief's touchpoints and
 * axes ask for, inside the caller's transaction. No role check: entering
 * Preview runs it for whoever moved the campaign, and the button that exposes
 * it checks the copy rights first.
 */
export function syncContentItems(tx: Tx, campaignId: string, actorId: string): number {
  const current = tx
    .select({ payload: briefVersions.payload, spec: briefVersions.spec })
    .from(briefs)
    .innerJoin(briefVersions, eq(briefVersions.id, briefs.currentVersionId))
    .where(eq(briefs.campaignId, campaignId))
    .get();
  if (!current) throw userError("The brief must be saved first");

  const existing = tx.select().from(contentItems).where(eq(contentItems.campaignId, campaignId)).all();
  const have = new Map(existing.map((i) => [cellKey(i.touchpointKey, i.variantKey, i.channel), i]));
  // One item per touchpoint x block x variant tuple. The tuple set is
  // per-block, not per-campaign: a block whose rows all ignore the pricing axis
  // needs half as many items as one whose body splits on it.
  const cells = expectedCells(parseBriefVersion(current).payload);

  const missing = cells.filter((c) => !have.has(cellKey(c.touchpointKey, c.variantKey, c.block)));
  for (const cell of missing)
    tx.insert(contentItems)
      .values({
        campaignId,
        touchpointKey: cell.touchpointKey,
        channel: cell.block,
        variantKey: cell.variantKey,
        templateKey: cell.block === "email" ? cell.templateKey : null,
        status: "draft",
      })
      .run();
  // An email item renders with the template its cell asks for now, so a
  // template changed on the details reaches copy written before the change.
  for (const cell of cells) {
    const item = have.get(cellKey(cell.touchpointKey, cell.variantKey, cell.block));
    if (item && cell.block === "email" && item.templateKey !== cell.templateKey)
      tx.update(contentItems).set({ templateKey: cell.templateKey }).where(eq(contentItems.id, item.id)).run();
  }
  if (missing.length > 0)
    insertEvent(tx, {
      campaignId,
      actorId,
      type: "content.items_created",
      payload: { created: missing.length },
    });

  // Cells the brief no longer asks for and nobody has written into are removed,
  // so the Copy tab always equals the brief. A cell with a version is never
  // touched: a brief save that would orphan it refuses, or on Step 1 asks and
  // removes it itself.
  const wanted = new Set(cells.map((c) => cellKey(c.touchpointKey, c.variantKey, c.block)));
  const stale = existing.filter(
    (i) => !i.currentVersionId && !wanted.has(cellKey(i.touchpointKey, i.variantKey, i.channel)),
  );
  for (const item of stale) tx.delete(contentItems).where(eq(contentItems.id, item.id)).run();
  if (stale.length > 0)
    insertEvent(tx, {
      campaignId,
      actorId,
      type: "content.items_pruned",
      payload: { pruned: stale.length },
    });

  return missing.length;
}
