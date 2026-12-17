/**
 * The fact sheet that applies to one cell.
 *
 * This closes a live hole rather than adding a feature. `checkGrounding` reads
 * a single flat `brief.facts`, but the real campaigns carry different numbers
 * per axis value: in 26Q3 August Early Renewal, vertical A quotes $4.89/month
 * ($117.36 in total) and vertical B quotes $4.77/month ($114.48). Against one
 * flat sheet, both prices are "in the brief", so vertical A's price passes
 * inside vertical B's copy and grounding says nothing.
 *
 * That is not hypothetical: touchpoint #3 of the shipped document quotes
 * $4.89/$117.36 inside vertical B, which is vertical A's price. A per-cell fact
 * sheet is what catches it.
 *
 * Merge order, least to most specific:
 *   1. campaign `facts`
 *   2. `axisValue.facts` for each of the cell's axis values, in declared order
 *   3. `touchpoint.factOverrides` whose `axisValues` are a subset of the cell
 */
import { briefFacts, type BriefFacts, type BriefPayload } from "@/lib/schemas/brief";
import { axesFor, touchpointsFor } from "@/lib/schemas/brief";
import {
  decodeVariantKey,
  encodeVariantKey,
  type VariantTuple,
} from "@/lib/schemas/variant-key";

export type CellFacts = BriefFacts & {
  /**
   * Days until this cell's subscription expires — Early Renewal #1 is 24 for
   * vertical A and 43 for vertical B. null when the campaign has no such clock.
   */
  daysBefore: number | null;
};

/** Every non-empty field of `patch` wins over `base`. */
function overlay(base: BriefFacts, patch: Partial<BriefFacts>): BriefFacts {
  const out: BriefFacts = { ...base };
  for (const [key, value] of Object.entries(patch) as Array<
    [keyof BriefFacts, unknown]
  >) {
    if (value === undefined || value === null) continue;
    if (typeof value === "string" && value.trim() === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

/** True when every axis the override names matches this cell. */
const matchesCell = (
  override: Record<string, string>,
  tuple: VariantTuple,
): boolean =>
  Object.entries(override).every(([axis, value]) => tuple[axis] === value);

export function factsFor(
  brief: BriefPayload,
  cell: { touchpointKey: string; variantKey: string },
): CellFacts {
  const tuple = decodeVariantKey(cell.variantKey);

  let facts = briefFacts.parse(brief.facts);
  let daysBefore: number | null = null;
  let noPrice = false;

  // 2. axis-value overrides, in declared axis order
  for (const axis of axesFor(brief)) {
    const valueKey = tuple[axis.key];
    if (!valueKey) continue;
    const value = axis.values.find((v) => v.key === valueKey);
    if (!value) continue;
    facts = overlay(facts, value.facts);
    if (axis.preset === "pricing" && value.key === "dp") noPrice = true;
  }

  // 3. touchpoint overrides — the touchpoint x axis cross product
  const touchpoint = touchpointsFor(brief).find(
    (t) => t.key === cell.touchpointKey,
  );
  if (touchpoint) {
    for (const override of touchpoint.factOverrides) {
      if (!matchesCell(override.axisValues, tuple)) continue;
      facts = overlay(facts, override.facts);
      if (override.daysBefore != null) daysBefore = override.daysBefore;
    }
  }

  // The DP version is the no-price version: with no price on its fact sheet the
  // offer line is not asked for one, and quoting one is ungrounded.
  if (noPrice) facts = { ...facts, priceMonthly: "", priceTotal: "" };

  return { ...facts, daysBefore };
}

/**
 * Every day count that is legitimate somewhere in this campaign.
 *
 * The urgency check needs this to tell "a number that belongs to a different
 * cell" (a real error worth flagging) from "a number that is nothing to do with
 * this campaign" (already caught by numeric grounding, and flagging it twice
 * is noise).
 */
export function knownDayCounts(brief: BriefPayload): number[] {
  const days = new Set<number>();
  for (const n of brief.facts.offerWindowDays) days.add(n);
  for (const axis of axesFor(brief))
    for (const value of axis.values)
      for (const n of value.facts.offerWindowDays ?? []) days.add(n);
  for (const tp of touchpointsFor(brief)) {
    for (const override of tp.factOverrides) {
      if (override.daysBefore != null) days.add(override.daysBefore);
      for (const n of override.facts.offerWindowDays ?? []) days.add(n);
    }
  }
  return [...days].sort((a, b) => a - b);
}

/**
 * Which offer-window entry this cell escalates to.
 *
 * Declared, not inferred from a name: the old code mapped
 * main/reminder_1/reminder_2 onto 0/1/2, which stops meaning anything once a
 * campaign has four named touchpoints instead of three fixed sends.
 */
export function escalationIndexFor(
  brief: BriefPayload,
  cell: { touchpointKey: string; variantKey: string },
): number | null {
  const tuple = decodeVariantKey(cell.variantKey);
  for (const axis of axesFor(brief)) {
    const valueKey = tuple[axis.key];
    if (!valueKey) continue;
    const value = axis.values.find((v) => v.key === valueKey);
    if (value?.escalationIndex != null) return value.escalationIndex;
  }
  const tp = touchpointsFor(brief).find((t) => t.key === cell.touchpointKey);
  if (tp?.escalationIndex != null) return tp.escalationIndex;
  return tp ? tp.order : null;
}

/** The day count this cell should be quoting, if any. */
export function expectedDaysFor(
  brief: BriefPayload,
  cell: { touchpointKey: string; variantKey: string },
): number | null {
  const resolved = factsFor(brief, cell);
  if (resolved.daysBefore != null) return resolved.daysBefore;

  const windows = resolved.offerWindowDays;
  if (windows.length === 0) return null;
  const index = escalationIndexFor(brief, cell);
  if (index == null) return null;
  return windows[Math.min(index, windows.length - 1)] ?? null;
}

/**
 * The cell one content_items row refers to.
 *
 * Reads the touchpoint/variant columns when they are present and otherwise
 * reconstructs the cell from the legacy `variant_label` + `sequence` pair,
 * matching the axes `axesFor` synthesises for a legacy brief. One place knows
 * this mapping so the rest of the code can just ask for a cell.
 */
export function cellRefFor(item: {
  touchpointKey?: string | null;
  variantKey?: string | null;
  variantLabel?: string | null;
  sequence?: string | null;
}): { touchpointKey: string; variantKey: string } {
  if (item.touchpointKey && item.variantKey)
    return { touchpointKey: item.touchpointKey, variantKey: item.variantKey };

  const tuple: VariantTuple = {};
  if (item.variantLabel) tuple.variant = item.variantLabel.toLowerCase();
  if (item.sequence) tuple.sequence = item.sequence;
  return {
    touchpointKey: item.touchpointKey ?? "t1",
    variantKey: encodeVariantKey(tuple),
  };
}
