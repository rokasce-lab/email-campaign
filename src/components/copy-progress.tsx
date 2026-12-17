"use client";

import { ChangeRequestList } from "@/components/change-requests";
import type { ChangeRequestView } from "@/components/copy-items";

/**
 * What still stands between this copy and the copywriter's sign-off, in one
 * card at the top of the tab, with the sign-off inside it. The sign-off
 * approves every item not yet approved one by one.
 */
export function CopyProgress({
  atPreview,
  canSend,
  approved,
  withCopy,
  total,
  blockingComments,
  guardrailFailures,
  changeRequests,
  itemsPath,
  children,
}: {
  /**
   * At Preview the requester sends the draft on and the copywriter approves it
   * later, so the list names what holds "Send to the copywriter" (copy and
   * guardrails), not approvals nobody at this step is asked for.
   */
  atPreview: boolean;
  /** The viewer has the move to Copywriter review now: their role, and the campaign not paused. */
  canSend: boolean;
  approved: number;
  /** Items with a saved version. */
  withCopy: number;
  total: number;
  blockingComments: number;
  guardrailFailures: number;
  /** What the copywriter asked to change, per item that needs changes. */
  changeRequests: ChangeRequestView[];
  /** The tab the items are worked on; each request links to its item there. */
  itemsPath: string;
  /** The gate sign-off, when the gate is open. */
  children?: React.ReactNode;
}) {
  const steps = [
    atPreview
      ? { ok: withCopy === total, label: `${withCopy} of ${total} items have copy` }
      : {
          ok: true,
          label:
            approved === total
              ? `All ${total} items approved`
              : `${approved} of ${total} items approved one by one; signing off approves the other ${total - approved}`,
        },
    {
      ok: guardrailFailures === 0,
      label:
        guardrailFailures === 0
          ? "No blocking guardrail failures"
          : `${guardrailFailures} item${guardrailFailures === 1 ? "" : "s"} with blocking guardrail failures`,
    },
    {
      ok: blockingComments === 0,
      label:
        blockingComments === 0
          ? "No open comments"
          : `${blockingComments} open comment${blockingComments === 1 ? "" : "s"} to resolve`,
    },
  ];

  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="bodyMdBold">What&rsquo;s left on the copy</h2>
          <ul className="mt-2 space-y-1 bodyXs">
            {steps.map((s) => (
              <li
                key={s.label}
                className={s.ok ? "text-success" : "text-primary"}
              >
                {s.ok ? "✓" : "○"} {s.label}
              </li>
            ))}
          </ul>
          {changeRequests.length > 0 && (
            <div className="mt-3 max-w-2xl">
              <p className="mb-1 bodyXsBold text-critical">
                {new Set(changeRequests.map((r) => r.itemId)).size} item
                {new Set(changeRequests.map((r) => r.itemId)).size === 1 ? "" : "s"} need changes
              </p>
              <ChangeRequestList requests={changeRequests} hrefFor={(itemId) => `${itemsPath}?item=${itemId}`} withSend />
            </div>
          )}
          {atPreview && (
            <p className="mt-2 bodyXs text-tertiary">
              {canSend
                ? <>The copywriter approves the items at Copywriter review. When the draft reads right, send it with &ldquo;Send to the copywriter&rdquo;.</>
                : "Items are approved at Copywriter review, once the requester sends the draft there."}
            </p>
          )}
        </div>
      </div>
      {children && (
        <div className="mt-4 border-t border-secondary pt-4">{children}</div>
      )}
    </div>
  );
}
