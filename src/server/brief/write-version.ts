import { revalidatePath } from "next/cache";
import { userError } from "@/server/user-error";
import { and, desc, eq, inArray, isNotNull, or } from "drizzle-orm";
import { db, type Tx } from "@/server/db";
import { briefs, briefVersions, campaigns, comments, contentItems, contentVersions, renders } from "@/server/db/schema";
import { copyLostBy, type LostCopy } from "@/server/copy/expected-cells";
import { structuralFingerprint, type BriefPayload } from "@/lib/schemas/brief";
import type { UserRole } from "@/lib/schemas/types";
import { positionOf } from "@/server/workflow/states";
import { applyMove } from "@/server/workflow/engine";
import { insertEvent } from "@/server/workflow/event-row";
import { planRevert } from "@/server/workflow/moves";
import type { CampaignSpec } from "@/lib/spec/schema";
import { requireRight } from "@/server/workflow/rights";
import { relintCurrentVersion } from "@/server/copy/write-version";

const listed = (lost: LostCopy[]) =>
  lost.length <= 3
    ? lost.map((i) => i.label).join(", ")
    : `${lost.slice(0, 3).map((i) => i.label).join(", ")} and ${lost.length - 3} more`;

/**
 * Deletes written items and what hangs off them. Versions, renders and Braze
 * templates go by foreign-key cascade; comments point at a version or a render
 * by id with no foreign key, so they are deleted here. AI runs, approvals and
 * events stay: they are the record of what happened.
 */
function removeItems(tx: Tx, ids: string[]): void {
  const versionIds = tx
    .select({ id: contentVersions.id })
    .from(contentVersions)
    .where(inArray(contentVersions.contentItemId, ids))
    .all()
    .map((v) => v.id);
  const renderIds = tx
    .select({ id: renders.id })
    .from(renders)
    .where(inArray(renders.contentItemId, ids))
    .all()
    .map((r) => r.id);
  tx.delete(comments)
    .where(
      or(
        and(eq(comments.targetType, "content_version"), inArray(comments.targetId, versionIds)),
        and(eq(comments.targetType, "render"), inArray(comments.targetId, renderIds)),
      ),
    )
    .run();
  tx.delete(contentItems).where(inArray(contentItems.id, ids)).run();
}

export type DetailsSaveOutcome =
  | { status: "saved"; reverted: boolean }
  | { status: "needs_confirmation"; items: LostCopy[] };

/**
 * Every brief version goes through here. A step's form saves only where the
 * rights table grants its right: `"details"` for step 1, `"visuals"` for step 2.
 * `"anywhere"` is the one exception, a value added from a guardrail finding,
 * which voids the details sign-off and sends the campaign back to the details.
 */
export async function writeBriefVersion(
  user: { id: string; role: UserRole },
  campaignId: string,
  payload: BriefPayload,
  spec: CampaignSpec | null,
  takenAt: "details" | "visuals" | "anywhere",
): Promise<{ reverted: boolean }>;
/**
 * The Step 1 save. A change that drops written copy deletes it only when every
 * item it would drop is in `confirmed`, the ids the person was shown; otherwise
 * it saves nothing and returns the items to confirm.
 */
export async function writeBriefVersion(
  user: { id: string; role: UserRole },
  campaignId: string,
  payload: BriefPayload,
  spec: CampaignSpec | null,
  takenAt: "details",
  confirmed: ReadonlySet<string>,
): Promise<DetailsSaveOutcome>;
export async function writeBriefVersion(
  user: { id: string; role: UserRole },
  campaignId: string,
  payload: BriefPayload,
  spec: CampaignSpec | null,
  takenAt: "details" | "visuals" | "anywhere",
  confirmed?: ReadonlySet<string>,
): Promise<DetailsSaveOutcome | { reverted: boolean }> {
  // The step, the right, the written copy and the version number are read in
  // the transaction that writes, so nothing done meanwhile slips between them.
  const outcome = db.transaction((tx): DetailsSaveOutcome => {
    const campaign = tx.select().from(campaigns).where(eq(campaigns.id, campaignId)).get();
    if (!campaign) throw userError("Campaign not found");
    const at = positionOf(campaign);
    if (takenAt !== "anywhere") requireRight(at, user.role, takenAt);
    const brief = tx.select().from(briefs).where(eq(briefs.campaignId, campaignId)).get();
    if (!brief) throw userError("Brief not found");
    const latest = tx
      .select()
      .from(briefVersions)
      .where(eq(briefVersions.briefId, brief.id))
      .orderBy(desc(briefVersions.versionNo))
      .get();

    // Item keys are built from the brief's touchpoint and axis keys, so a
    // change that drops a cell would orphan the copy written into it.
    const written = tx
      .select()
      .from(contentItems)
      .where(and(eq(contentItems.campaignId, campaignId), isNotNull(contentItems.currentVersionId)))
      .all();
    const lost = copyLostBy(written, payload, latest?.payload ?? payload);
    if (lost.length > 0) {
      if (!confirmed)
        throw userError(`This change would remove the copy written for ${listed(lost)}. Nothing was saved.`);
      if (!lost.every((i) => confirmed.has(i.id))) return { status: "needs_confirmation", items: lost };
      removeItems(tx, lost.map((i) => i.id));
      insertEvent(tx, {
        campaignId,
        actorId: user.id,
        type: "content.items_removed",
        payload: { userId: user.id, labels: lost.map((i) => i.label) },
      });
    }

    const version = tx
      .insert(briefVersions)
      .values({ briefId: brief.id, versionNo: (latest?.versionNo ?? 0) + 1, payload, spec, createdBy: user.id })
      .returning()
      .get();
    tx.update(briefs).set({ currentVersionId: version.id }).where(eq(briefs.id, brief.id)).run();
    insertEvent(tx, {
      campaignId,
      actorId: user.id,
      type: "brief.version_created",
      payload: { versionNo: version.versionNo, userId: user.id },
    });

    // A facts change invalidates a brief approval — prices flow into every
    // downstream guardrail, so the gate has to be re-taken. A structural
    // change moves the goalposts as much as a price does: adding a touchpoint
    // or an axis value means the approver never saw those cells.
    const factsChanged = latest && JSON.stringify(latest.payload.facts) !== JSON.stringify(payload.facts);
    const structureChanged = latest && structuralFingerprint(latest.payload) !== structuralFingerprint(payload);
    if (!factsChanged && !structureChanged) return { status: "saved", reverted: false };
    const plan = planRevert(
      at,
      "brief",
      factsChanged
        ? "The brief fact sheet changed after approval"
        : "The brief's touchpoints or axes changed after approval",
    );
    applyMove(tx, { campaignId, actorId: user.id, plan });
    return { status: "saved", reverted: plan.to.status !== plan.from.status };
  });
  if (outcome.status === "needs_confirmation") return outcome;

  // Copy is checked against the brief, so a new brief re-checks every written
  // item: a corrected CTA URL or price clears the findings it caused.
  const written = await db.query.contentItems.findMany({ where: eq(contentItems.campaignId, campaignId) });
  for (const item of written) if (item.currentVersionId) await relintCurrentVersion(item);

  revalidatePath(`/campaigns/${campaignId}`, "layout");
  return confirmed ? outcome : { reverted: outcome.reverted };
}
