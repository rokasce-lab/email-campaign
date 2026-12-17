import type { CopyPayload, LintFinding } from "@/lib/schemas/copy";
import type { Channel } from "@/lib/schemas/types";
import type { VariantTuple } from "@/lib/schemas/variant-key";
import { BLOCK_LABELS } from "@/lib/schemas/blocks";
import type { FieldTarget } from "@/server/ai/field-rewrite";
import type { GenerationStatusView } from "@/server/actions/ai";

/** The unfinished run when it is rewriting exactly this line, else null. */
export function lineRewrite(status: GenerationStatusView | null, line: FieldTarget): GenerationStatusView | null {
  if (!status || (status.status !== "queued" && status.status !== "running")) return null;
  const { scope } = status;
  return scope.kind === "field" &&
    scope.touchpointKey === line.touchpointKey &&
    scope.variantKey === line.variantKey &&
    scope.path === line.path
    ? status
    : null;
}

export type ItemView = {
  id: string;
  channel: Channel;
  touchpointKey: string;
  /** Canonical tuple — identity. Never shown to a reader. */
  variantKey: string;
  /**
   * Resolved server-side from the brief's axes, because only the brief knows
   * that `pricing=dp|vertical=b` reads as "B · DP".
   */
  touchpointName: string;
  variantLabel: string;
  /** Resolved from the brief's touchpoint — the Template row is not in the payload. */
  templateName: string;
  status: "draft" | "in_review" | "changes_requested" | "approved";
  payload: CopyPayload | null;
  lint: LintFinding[];
  versionNo: number | null;
  /** Current version id — what a comment or an approval pins itself to. */
  versionId: string | null;
  /** Declared character limits for this block; push ships 28/38 from the template. */
  titleLimit: number | null;
  bodyLimit: number | null;
  /**
   * For an email item: its shared-row group (the tuple projected onto the
   * narrowest of subject/pre-header/header), which is the smallest thing that
   * can be regenerated without the shared subject diverging.
   */
  regenGroupTuple: VariantTuple | null;
};

export const CHANNEL_LABEL: Record<Channel, string> = BLOCK_LABELS;

export const STATUS_LABEL: Record<ItemView["status"], string> = {
  draft: "Draft",
  in_review: "Ready for copywriter",
  changes_requested: "Needs changes",
  approved: "Approved",
};

export type ChangeRequestView = {
  itemId: string;
  /** "Main email", "Push" and so on: the item's block. */
  label: string;
  /** "A · DP", or empty for a single variant. */
  variantLabel: string;
  touchpointName: string;
  /** Null when the request is about the item as a whole. */
  fieldPath: string | null;
  body: string;
  authorName: string;
};

/**
 * What the copywriter asked for on each item that needs changes: the open
 * comments on the version now showing. Items in any other status ask for
 * nothing, and a resolved comment is an answered request.
 */
export function changeRequests(
  items: ItemView[],
  comments: Array<{
    contentItemId: string | null;
    current: boolean;
    resolvedAt: Date | null;
    fieldPath: string | null;
    body: string;
    authorName: string;
  }>,
): ChangeRequestView[] {
  return items
    .filter((i) => i.status === "changes_requested")
    .flatMap((item) =>
      comments
        .filter((c) => c.contentItemId === item.id && c.current && !c.resolvedAt)
        .map((c) => ({
          itemId: item.id,
          label: CHANNEL_LABEL[item.channel],
          variantLabel: item.variantLabel,
          touchpointName: item.touchpointName,
          fieldPath: c.fieldPath,
          body: c.body,
          authorName: c.authorName,
        })),
    );
}

/** Stable-order grouping, preserving first-seen order. */
export function groupBy<T>(
  list: T[],
  key: (item: T) => string,
): Array<{ key: string; items: T[] }> {
  const out: Array<{ key: string; items: T[] }> = [];
  for (const item of list) {
    const k = key(item);
    const existing = out.find((g) => g.key === k);
    if (existing) existing.items.push(item);
    else out.push({ key: k, items: [item] });
  }
  return out;
}

/**
 * Items grouped by touchpoint, in the order the rail should show them.
 *
 * Early Renewal is 34 items. A flat list of them tells a reviewer nothing; the
 * touchpoint is the unit the brief is written in and the unit copy is reviewed
 * in.
 */
export function groupByTouchpoint(
  items: ItemView[],
): Array<{ key: string; name: string; items: ItemView[] }> {
  return groupBy(items, (i) => i.touchpointKey).map((g) => ({
    ...g,
    name: g.items[0].touchpointName || g.key,
  }));
}

/** "A · Main + A · DP, and 3 notifications" — what one email's regenerate covers. */
export function groupLabelFor(items: ItemView[], email: ItemView): string {
  const inTp = items.filter((i) => i.touchpointKey === email.touchpointKey);
  const key = JSON.stringify(email.regenGroupTuple);
  const emails = inTp.filter((i) => i.channel === "email" && JSON.stringify(i.regenGroupTuple) === key);
  const notifs = inTp.filter((i) => i.channel !== "email").length;
  const names = emails.map((e) => e.variantLabel || "the email").join(" + ");
  return notifs > 0 ? `${names}, and its notifications` : names;
}
