/**
 * The variant-tuple codec. One module, because four consumers key cells and
 * they must not drift: content_items rows, AI lock paths, comment targets and
 * export filenames.
 *
 * A campaign declares N axes (vertical A/B, pricing Main/DP, sequence
 * Main/Reminder 1/Reminder 2). One *cell* is one touchpoint combined with one
 * value from every axis that applies, for one block.
 *
 * Deliberately structural rather than importing the brief schema: this file is
 * pure string handling, and keeping it uncoupled is what lets it be tested
 * without building a whole BriefPayload.
 */
import type { BlockKind } from "./blocks";

/** axisKey -> valueKey. */
export type VariantTuple = Record<string, string>;

/** The shape this module needs from a declared axis. */
export type AxisLike = { key: string; values: Array<{ key: string; label?: string }> };

export type CellRef = {
  touchpointKey: string;
  variantKey: string;
  block: BlockKind;
};

/** Campaigns with no declared axes still have exactly one cell per block. */
export const NO_AXES = "-";

/**
 * Canonical storage form: `axis=value` pairs joined by `|`, with axis keys
 * SORTED.
 *
 * Sorting is what makes the key canonical — two callers that build the same
 * tuple in different orders must produce the same bytes, because this string
 * is a unique-index column and a lock-path segment. Display order is a separate
 * concern; see `variantDisplayLabel`, which uses the brief's declared order.
 */
export function encodeVariantKey(tuple: VariantTuple): string {
  const parts = Object.entries(tuple)
    .filter(([, v]) => v !== undefined && v !== "")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`);
  return parts.length > 0 ? parts.join("|") : NO_AXES;
}

export function decodeVariantKey(key: string): VariantTuple {
  if (key === NO_AXES || key === "") return {};
  const out: VariantTuple = {};
  for (const part of key.split("|")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    out[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return out;
}

/**
 * Cartesian product over `only` (a subset of axis keys), in the order the axes
 * were declared so the generated grid reads the way the brief reads.
 *
 * `only` is the per-block axis set from `axesForBlock` — a block whose rows all
 * ignore the pricing axis produces half as many cells.
 */
export function variantTuples(axes: AxisLike[], only?: string[]): VariantTuple[] {
  const active = only
    ? axes.filter((a) => only.includes(a.key))
    : axes.slice();
  let out: VariantTuple[] = [{}];
  for (const axis of active) {
    const next: VariantTuple[] = [];
    for (const partial of out) {
      for (const value of axis.values) {
        next.push({ ...partial, [axis.key]: value.key });
      }
    }
    out = next;
  }
  return out;
}

/**
 * `touchpoint#variant#block`.
 *
 * `#` rather than `.` because a lock path appends a dotted field path
 * (`body.bullets.0.lead`) to this, and the two must stay tellable apart.
 */
export function cellKey(
  touchpointKey: string,
  variantKey: string,
  block: BlockKind,
): string {
  return `${touchpointKey}#${variantKey}#${block}`;
}

export function parseCellKey(key: string): CellRef | null {
  const parts = key.split("#");
  if (parts.length !== 3) return null;
  const [touchpointKey, variantKey, block] = parts;
  if (!touchpointKey || !variantKey || !block) return null;
  return { touchpointKey, variantKey, block: block as BlockKind };
}

/** `cellKey` plus a field path — the unit AI locks and suggestions attach to. */
export const lockPath = (cell: CellRef, fieldPath: string): string =>
  `${cellKey(cell.touchpointKey, cell.variantKey, cell.block)}.${fieldPath}`;

/**
 * Human label in the brief's declared axis order: "A · DP".
 *
 * Derived at read time and never stored, so renaming an axis value's label is a
 * brief edit rather than a rewrite of every content_items row.
 */
export function variantDisplayLabel(axes: AxisLike[], key: string): string {
  const tuple = decodeVariantKey(key);
  const parts: string[] = [];
  for (const axis of axes) {
    const valueKey = tuple[axis.key];
    if (!valueKey) continue;
    const value = axis.values.find((v) => v.key === valueKey);
    parts.push(value?.label?.trim() || valueKey);
  }
  return parts.join(" · ");
}

/** Filename-safe form for export paths, where `|` and `=` are unwelcome. */
export const variantSlug = (key: string): string =>
  key === NO_AXES ? "all" : key.replace(/\|/g, "-").replace(/=/g, "-");
