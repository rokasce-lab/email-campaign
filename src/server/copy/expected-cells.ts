/**
 * The full grid one brief asks for: every touchpoint x block x variant tuple.
 *
 * Kept out of lib/schemas/variant-key.ts on purpose — that module is pure
 * string handling with no schema dependency, which is what makes it testable in
 * isolation. This is the composition layer that needs all three: the brief for
 * its axes and touchpoints, the field registry for per-block axis narrowing,
 * and the codec for the keys.
 *
 * Used by `createContentItems` to materialise rows and by the generator to know
 * what it is asking the model for, so the two cannot disagree about what a
 * campaign contains.
 */
import {
  axesFor,
  axesForBlock,
  touchpointsFor,
  type BriefPayload,
  type BriefTouchpoint,
  type ChannelBlock,
} from "@/lib/schemas/brief";
import { BLOCK_LABELS, type BlockKind } from "@/lib/schemas/blocks";
import {
  encodeVariantKey,
  variantDisplayLabel,
  variantTuples,
  NO_AXES,
  type VariantTuple,
} from "@/lib/schemas/variant-key";

export type ExpectedCell = {
  touchpointKey: string;
  block: BlockKind;
  variantKey: string;
  tuple: VariantTuple;
  /** Resolved per touchpoint, falling back to the campaign default. */
  templateKey: string;
  touchpoint: BriefTouchpoint;
  blockConfig: ChannelBlock;
};

export function expectedCells(brief: BriefPayload): ExpectedCell[] {
  const axes = axesFor(brief);
  const out: ExpectedCell[] = [];

  for (const touchpoint of touchpointsFor(brief)) {
    for (const blockConfig of touchpoint.blocks) {
      const blockAxes = axesForBlock(brief, touchpoint, blockConfig);
      for (const tuple of variantTuples(axes, blockAxes)) {
        out.push({
          touchpointKey: touchpoint.key,
          block: blockConfig.kind,
          variantKey: encodeVariantKey(tuple),
          tuple,
          templateKey: touchpoint.templateKey || brief.templateKey,
          touchpoint,
          blockConfig,
        });
      }
    }
  }
  return out;
}

/** The email cells only — what generation writes directly. */
export const emailCells = (brief: BriefPayload): ExpectedCell[] =>
  expectedCells(brief).filter((c) => c.block === "email");

/**
 * Cells grouped by touchpoint, which is the unit generation is chunked by:
 * variants that differ on an axis have to be written together to come out as
 * genuinely different angles rather than word swaps.
 */
export function cellsByTouchpoint(
  brief: BriefPayload,
): Array<{ touchpointKey: string; cells: ExpectedCell[] }> {
  const groups = new Map<string, ExpectedCell[]>();
  for (const cell of expectedCells(brief)) {
    const list = groups.get(cell.touchpointKey);
    if (list) list.push(cell);
    else groups.set(cell.touchpointKey, [cell]);
  }
  return [...groups].map(([touchpointKey, cells]) => ({ touchpointKey, cells }));
}

/**
 * How one content item is named for a human — in an approval reason, a diff
 * path, an example-library label.
 *
 * Three call sites used to build this inline from `channel`/`variant_label`/
 * `sequence`, and they disagreed about separators and about what to do with
 * nulls. With the brief in hand the variant reads as its labels ("B · DP");
 * without it, the raw key is still better than nothing.
 */
export function itemLabel(
  item: { touchpointKey: string; channel: string; variantKey: string },
  brief?: BriefPayload,
): string {
  const parts: string[] = [];

  const touchpoint = brief
    ? touchpointsFor(brief).find((t) => t.key === item.touchpointKey)
    : undefined;
  parts.push(touchpoint?.name || item.touchpointKey);
  parts.push(BLOCK_LABELS[item.channel as BlockKind] ?? item.channel);

  if (item.variantKey && item.variantKey !== NO_AXES) {
    parts.push(
      brief
        ? variantDisplayLabel(axesFor(brief), item.variantKey) || item.variantKey
        : item.variantKey,
    );
  }
  return parts.join(" · ");
}

/** A written item a brief change would delete, named for the person confirming it. */
export type LostCopy = { id: string; label: string };

/**
 * The written items `next` has no cell for. A renamed touchpoint or axis key,
 * a dropped send, an unticked channel and a new axis that splits the grid all
 * land here, because each leaves an item whose cell `next` no longer lists.
 * Labels come from `current`, the brief the copy was written under: `next`
 * may no longer name the send.
 */
export function copyLostBy(
  written: ReadonlyArray<{ id: string; touchpointKey: string; channel: string; variantKey: string }>,
  next: BriefPayload,
  current: BriefPayload,
): LostCopy[] {
  const wanted = new Set(expectedCells(next).map((c) => `${c.touchpointKey}#${c.variantKey}#${c.block}`));
  return written
    .filter((i) => !wanted.has(`${i.touchpointKey}#${i.variantKey}#${i.channel}`))
    .map((i) => ({ id: i.id, label: itemLabel(i, current) }));
}
