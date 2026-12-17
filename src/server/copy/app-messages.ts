import { eq } from "drizzle-orm";
import { BLOCK_LABELS, type BlockKind } from "@/lib/schemas/blocks";
import { axesFor, touchpointsFor, type BriefPayload } from "@/lib/schemas/brief";
import { walkFields } from "@/lib/schemas/copy";
import { fieldLabel } from "@/lib/field-labels";
import { variantDisplayLabel } from "@/lib/schemas/variant-key";
import { db } from "@/server/db";
import { contentItems, contentVersions } from "@/server/db/schema";
import { toLiquid, type LiquidPlan } from "@/server/templates/liquid";
import { translationIdFor } from "@/server/export/app-messages";
import { withLinkLabels } from "@/lib/copy-links";

/** Braze's app-message fields take plain text, so a link is its words alone. */
const appText = (text: string, plan: LiquidPlan | null): string => {
  const plain = withLinkLabels(text);
  return plan ? toLiquid(plain, plan) : plain;
};

/**
 * The current copy of every channel that is not an email, in the order the
 * copy screen lists it: by send, then channel, then variant. Read by the
 * export sheet and by the Braze content block, so the two hand over the same
 * strings.
 */
export type AppMessageItem = {
  touchpointKey: string;
  send: string;
  block: BlockKind;
  /** The channel as the app names it: PUSH, MODAL, SLIDE-UP, CONTENT CARD, UCP BANNER. */
  channel: string;
  variantKey: string;
  variant: string;
  status: string;
  /** `id` is the Braze translation id, `<send>_<channel>_<field>`; see `translationIdFor`. */
  fields: Array<{ path: string; id: string; label: string; text: string }>;
};

/**
 * `plan` swaps the deal's literal prices for its Braze variables, as the email
 * does, so each country sees its own currency. Without one, prices stay as written.
 */
export async function appMessagesFor(
  campaignId: string,
  brief: BriefPayload | null,
  plan: LiquidPlan | null,
): Promise<AppMessageItem[]> {
  const axes = brief ? axesFor(brief) : [];
  const sendNames = new Map((brief ? touchpointsFor(brief) : []).map((t) => [t.key, t.name || t.key]));
  const sendOrder = [...sendNames.keys()];
  const blockOrder = Object.keys(BLOCK_LABELS);
  const items = (await db.query.contentItems.findMany({ where: eq(contentItems.campaignId, campaignId) }))
    .filter((i) => i.channel !== "email" && i.currentVersionId)
    .sort(
      (a, b) =>
        sendOrder.indexOf(a.touchpointKey) - sendOrder.indexOf(b.touchpointKey) ||
        blockOrder.indexOf(a.channel) - blockOrder.indexOf(b.channel) ||
        a.variantKey.localeCompare(b.variantKey),
    );
  const out: AppMessageItem[] = [];
  for (const item of items) {
    const version = await db.query.contentVersions.findFirst({ where: eq(contentVersions.id, item.currentVersionId!) });
    if (!version) continue;
    out.push({
      touchpointKey: item.touchpointKey,
      send: sendNames.get(item.touchpointKey) ?? item.touchpointKey,
      block: item.channel as BlockKind,
      channel: BLOCK_LABELS[item.channel as BlockKind] ?? item.channel,
      variantKey: item.variantKey,
      variant: variantDisplayLabel(axes, item.variantKey),
      status: item.status,
      fields: walkFields(version.payload).map((f) => ({ path: f.path, id: translationIdFor(axes, item.touchpointKey, item.channel, item.variantKey, f.path), label: fieldLabel(f.path), text: appText(f.field.text, plan) })),
    });
  }
  return out;
}
