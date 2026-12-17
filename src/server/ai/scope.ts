import type { contentItems } from "@/server/db/schema";
import { covers } from "@/server/copy/resolve-draft";
import {
  axesFor,
  axesForField,
  touchpointsFor,
  type BriefPayload,
} from "@/lib/schemas/brief";
import type { FieldTarget } from "./field-rewrite";
import {
  decodeVariantKey,
  encodeVariantKey,
  variantTuples,
  type VariantTuple,
} from "@/lib/schemas/variant-key";

type Item = typeof contentItems.$inferSelect;

export type EmailGroup = { touchpointKey: string; groupTuple: VariantTuple };

/**
 * What one run covers. Never a lone notification item: a notification is
 * derived from its email, so regenerating it alone would resolve a fresh email
 * that is never stored. The unit is a send, or one email cell's shared-row
 * group with the notifications that derive from it. `groups` is several such
 * groups at once, which is what a revision driven by comments on many items is.
 * `field` is one line of one email: the model writes the email's group as
 * context, and only that line is kept.
 */
export type GenerationScope =
  | { kind: "campaign" }
  | { kind: "touchpoint"; touchpointKey: string }
  | ({ kind: "emailGroup" } & EmailGroup)
  | { kind: "groups"; groups: EmailGroup[] }
  | ({ kind: "field" } & FieldTarget);

function itemsForGroup<T extends Pick<Item, "touchpointKey" | "variantKey" | "channel">>(
  brief: BriefPayload,
  items: T[],
  group: EmailGroup,
): T[] {
  const inTp = items.filter((i) => i.touchpointKey === group.touchpointKey);
  const axes = axesFor(brief);
  const emails = inTp.filter(
    (i) => i.channel === "email" && covers(decodeVariantKey(i.variantKey), group.groupTuple),
  );
  const emailTuples = emails.map((e) => decodeVariantKey(e.variantKey));
  const parentOf = (tuple: VariantTuple) => variantTuples(axes).find((t) => covers(t, tuple));
  const notifications = inTp.filter((i) => {
    if (i.channel === "email") return false;
    const parent = parentOf(decodeVariantKey(i.variantKey));
    return Boolean(parent) && emailTuples.some((t) => encodeVariantKey(t) === encodeVariantKey(parent!));
  });
  return [...emails, ...notifications];
}

/** The items a scope covers. Exported for the UI's "what will this regenerate" label. */
export function itemsForScope<T extends Pick<Item, "touchpointKey" | "variantKey" | "channel">>(
  brief: BriefPayload,
  items: T[],
  scope: GenerationScope,
): T[] {
  if (scope.kind === "campaign") return items;
  if (scope.kind === "touchpoint") return items.filter((i) => i.touchpointKey === scope.touchpointKey);
  const groups =
    scope.kind === "groups"
      ? scope.groups
      : scope.kind === "field"
        ? [{ touchpointKey: scope.touchpointKey, groupTuple: regenGroupFor(brief, scope) }]
        : [scope];
  const covered = new Set<T>();
  for (const group of groups) for (const item of itemsForGroup(brief, items, group)) covered.add(item);
  return items.filter((i) => covered.has(i));
}

/** The touchpoints a scope reaches, or undefined when it reaches all of them. */
export function scopeTouchpointKeys(scope: GenerationScope): string[] | undefined {
  if (scope.kind === "campaign") return undefined;
  if (scope.kind === "groups") return [...new Set(scope.groups.map((g) => g.touchpointKey))];
  return [scope.touchpointKey];
}

/**
 * The shared-row group an email item belongs to: its tuple projected onto the
 * narrowest of the subject/pre-header/header rows. Regenerating one member
 * alone would let the shared subject diverge, so the group is the unit.
 */
export function regenGroupFor(brief: BriefPayload, item: Pick<Item, "touchpointKey" | "variantKey">): VariantTuple {
  const tp = touchpointsFor(brief).find((t) => t.key === item.touchpointKey);
  const block = tp?.blocks.find((b) => b.kind === "email");
  const tuple = decodeVariantKey(item.variantKey);
  if (!tp || !block) return tuple;
  let narrowest: string[] | null = null;
  for (const row of ["subject", "preheader", "header"] as const) {
    const axes = axesForField(brief, tp, block, row);
    if (narrowest === null || axes.length < narrowest.length) narrowest = axes;
  }
  return Object.fromEntries(Object.entries(tuple).filter(([a]) => (narrowest ?? []).includes(a)));
}

/**
 * "Regenerate selected": the chosen sends as one `groups` run, one group per
 * distinct shared-row group among their emails. Null when nothing is chosen.
 */
export function sendsScope(
  items: Array<{ touchpointKey: string; channel: string; regenGroupTuple: VariantTuple | null }>,
  touchpointKeys: Iterable<string>,
): GenerationScope | null {
  const chosen = new Set(touchpointKeys);
  const groups = new Map<string, EmailGroup>();
  for (const item of items) {
    if (item.channel !== "email" || !item.regenGroupTuple || !chosen.has(item.touchpointKey)) continue;
    groups.set(`${item.touchpointKey}#${encodeVariantKey(item.regenGroupTuple)}`, {
      touchpointKey: item.touchpointKey,
      groupTuple: item.regenGroupTuple,
    });
  }
  return groups.size === 0 ? null : { kind: "groups", groups: [...groups.values()] };
}

type ItemRef = Pick<Item, "id" | "touchpointKey" | "variantKey" | "channel" | "currentVersionId">;

/** The email group an item's copy comes from; a notification reads its email's. */
function groupOfItem(brief: BriefPayload, items: ItemRef[], item: ItemRef): EmailGroup | null {
  if (item.channel === "email")
    return { touchpointKey: item.touchpointKey, groupTuple: regenGroupFor(brief, item) };
  const parent = variantTuples(axesFor(brief)).find((t) => covers(t, decodeVariantKey(item.variantKey)));
  if (!parent) return null;
  const email = items.find(
    (i) =>
      i.channel === "email" &&
      i.touchpointKey === item.touchpointKey &&
      encodeVariantKey(decodeVariantKey(i.variantKey)) === encodeVariantKey(parent),
  );
  return email ? groupOfItem(brief, items, email) : null;
}

export type RevisableComment = {
  targetType: string;
  contentItemId: string | null;
  feedToAi: boolean;
  resolvedAt: Date | null;
};

/**
 * A comment the AI can act on: open, meant for the model, and on the copy of
 * one of these items, whichever of its versions it was written against. A
 * comment on an image is not one.
 */
export const isRevisable = (c: RevisableComment, itemIds: ReadonlySet<string>): boolean =>
  c.targetType === "content_version" && !c.resolvedAt && c.feedToAi && c.contentItemId !== null && itemIds.has(c.contentItemId);

/**
 * The scope a revision from comments covers: one email group for each
 * commented item. Null when there is nothing to revise.
 */
export function revisionScope(
  brief: BriefPayload,
  items: ItemRef[],
  commentedItemIds: Iterable<string>,
): GenerationScope | null {
  const commented = new Set(commentedItemIds);
  const groups = new Map<string, EmailGroup>();
  for (const item of items) {
    if (!item.currentVersionId || !commented.has(item.id)) continue;
    const group = groupOfItem(brief, items, item);
    if (group) groups.set(`${group.touchpointKey}#${encodeVariantKey(group.groupTuple)}`, group);
  }
  return groups.size === 0 ? null : { kind: "groups", groups: [...groups.values()] };
}
