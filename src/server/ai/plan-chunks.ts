/**
 * Splitting one generation into calls that fit.
 *
 * 26Q3 August Early Renewal asks for 4 touchpoints x 2 verticals x 2 pricing
 * variants across up to 4 blocks each — 34 cells, 16 of them emails. Asking for
 * that in one response overflows `max_tokens`, and a truncated response is not a
 * partial success: the whole thing fails schema validation.
 *
 * The unit is the touchpoint, because cells that differ on an axis have to be
 * written together. The prompt tells the model that variants must differ in
 * ANGLE rather than word choice, and it can only honour that if it sees the
 * siblings it is differentiating from.
 */
import { touchpointsFor, type BriefPayload } from "@/lib/schemas/brief";
import { expectedCells, type ExpectedCell } from "@/server/copy/expected-cells";

export type Chunk = {
  /** Touchpoints this call covers. Usually one. */
  touchpointKeys: string[];
  /**
   * Axis values this call is restricted to, when a single touchpoint had to be
   * split further. Empty means "every value".
   */
  axisFilter: Record<string, string[]>;
  cells: ExpectedCell[];
  estimatedOutputTokens: number;
};

/**
 * Rough output cost of one cell, measured against the wire format rather than
 * guessed: an inflated HeyPolo email serialises to ~550 tokens of bare strings,
 * and a notification stub (two condensations plus mostly-empty overrides) to
 * ~140.
 */
const EMAIL_CELL_TOKENS = 550;
const NOTIF_CELL_TOKENS = 140;
const ENVELOPE_TOKENS = 200;

/**
 * Default ceiling per call.
 *
 * `max_tokens` is 16000, and adaptive thinking draws from the same budget, so
 * this leaves ~7000 for reasoning. Raising it trades reliability for fewer
 * calls, and a failed call costs more than an extra one.
 */
export const DEFAULT_BUDGET_TOKENS = 9000;

export function estimateChunk(cells: ExpectedCell[]): number {
  let total = ENVELOPE_TOKENS;
  for (const cell of cells)
    total += cell.block === "email" ? EMAIL_CELL_TOKENS : NOTIF_CELL_TOKENS;
  return total;
}

const chunkFor = (
  touchpointKeys: string[],
  cells: ExpectedCell[],
  axisFilter: Record<string, string[]> = {},
): Chunk => ({
  touchpointKeys,
  axisFilter,
  cells,
  estimatedOutputTokens: estimateChunk(cells),
});

export function planChunks(
  brief: BriefPayload,
  opts: {
    budgetTokens?: number;
    onlyTouchpointKeys?: string[];
    /** `touchpoint#variant#block` keys; when set, only these cells are planned. */
    onlyCells?: Set<string>;
  } = {},
): Chunk[] {
  const budget = opts.budgetTokens ?? DEFAULT_BUDGET_TOKENS;
  const all = expectedCells(brief).filter(
    (c) =>
      !opts.onlyCells ||
      opts.onlyCells.has(`${c.touchpointKey}#${c.variantKey}#${c.block}`),
  );
  const order = touchpointsFor(brief).map((t) => t.key);
  const wanted = opts.onlyTouchpointKeys?.length
    ? order.filter((k) => opts.onlyTouchpointKeys!.includes(k))
    : order;

  const chunks: Chunk[] = [];

  for (const key of wanted) {
    const cells = all.filter((c) => c.touchpointKey === key);
    if (cells.length === 0) continue;

    const whole = chunkFor([key], cells);
    if (whole.estimatedOutputTokens <= budget) {
      chunks.push(whole);
      continue;
    }

    // Over budget: split by the first declared axis, then the next, until each
    // piece fits. Splitting by axis rather than arbitrarily keeps every piece a
    // coherent set the model can still differentiate within.
    chunks.push(...splitByAxis(brief, key, cells, budget));
  }

  return chunks;
}

function splitByAxis(
  brief: BriefPayload,
  touchpointKey: string,
  cells: ExpectedCell[],
  budget: number,
): Chunk[] {
  // Axes actually present in these cells, in the brief's declared order.
  const axisKeys = Object.keys(
    cells.reduce<Record<string, true>>((acc, c) => {
      for (const k of Object.keys(c.tuple)) acc[k] = true;
      return acc;
    }, {}),
  );

  for (const axisKey of axisKeys) {
    const values = [...new Set(cells.map((c) => c.tuple[axisKey]))].filter(
      Boolean,
    );
    if (values.length < 2) continue;

    const pieces = values.map((value) =>
      chunkFor(
        [touchpointKey],
        cells.filter((c) => c.tuple[axisKey] === value),
        { [axisKey]: [value] },
      ),
    );
    if (pieces.every((p) => p.estimatedOutputTokens <= budget)) return pieces;

    // Still too big — recurse into each piece on the remaining axes.
    const deeper = pieces.flatMap((p) =>
      p.estimatedOutputTokens <= budget
        ? [p]
        : splitByAxis(brief, touchpointKey, p.cells, budget).map((d) => ({
            ...d,
            axisFilter: { ...p.axisFilter, ...d.axisFilter },
          })),
    );
    if (deeper.length > pieces.length) return deeper;
  }

  // Nothing left to split on. Send it and let the ladder report the overflow
  // rather than silently dropping cells.
  return [chunkFor([touchpointKey], cells)];
}

/**
 * How to issue the chunks.
 *
 * The first runs alone so it writes the prompt-cache prefix; the rest can then
 * read it. Firing all N at once makes every one a cache *write*, which is the
 * expensive half — the system prefix plus exemplars is the bulk of the input.
 */
export function issueOrder(chunks: Chunk[]): {
  first: Chunk | null;
  rest: Chunk[];
} {
  if (chunks.length === 0) return { first: null, rest: [] };
  return { first: chunks[0], rest: chunks.slice(1) };
}
