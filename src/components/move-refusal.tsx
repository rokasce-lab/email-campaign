import { Note } from "@/components/note";
import Link from "next/link";
import { STATE_LABELS, stepIndex, type CampaignState } from "@/server/workflow/states";
import type { Blocker } from "@/server/workflow/transitions";

export type Refusal = { reason: string; blockers: Blocker[] };

/** The copy steps, by the tab their items are edited on. */
const ITEM_TAB: Partial<Record<CampaignState, string>> = { PREVIEW: "copy", COPY_REVIEW: "review" };

/**
 * Why a move was refused. When items hold it, every one is listed with its
 * step and send, each a link that opens the item, so nobody hunts for the
 * one the sentence did not name.
 */
export function MoveRefusal({
  campaignId,
  step,
  refusal,
}: {
  campaignId: string;
  /** The step the campaign is at, where the items are worked on. */
  step: CampaignState;
  refusal: Refusal;
}) {
  const { blockers } = refusal;
  const tab = ITEM_TAB[step];
  if (blockers.length === 0 || !tab)
    return (
      <Note tone="critical" role="alert">
        {refusal.reason}
      </Note>
    );

  const where = `Step ${stepIndex(step) + 1} · ${STATE_LABELS[step]}`;
  return (
    <Note tone="critical" role="alert">
      <span className="block font-medium">
        {blockers.length === 1 ? "Fix this item first:" : `Fix these ${blockers.length} items first:`}
      </span>
      <span role="list" className="mt-1.5 block space-y-1">
        {blockers.map((b) => (
          <span role="listitem" key={b.itemId} className="block">
            <Link
              href={`/campaigns/${campaignId}/${tab}?item=${b.itemId}`}
              className="font-medium underline underline-offset-2"
            >
              {where} › {b.label}
            </Link>
            : {b.problems.join(" ")}
          </span>
        ))}
      </span>
    </Note>
  );
}
