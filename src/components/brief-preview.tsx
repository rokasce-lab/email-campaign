"use client";

import { useMemo } from "react";
import { axesForBlock, touchpointsFor, type BriefPayload } from "@/lib/schemas/brief";
import { BLOCK_LABELS, type BlockKind } from "@/lib/schemas/blocks";
import {
  encodeVariantKey,
  variantDisplayLabel,
  variantTuples,
} from "@/lib/schemas/variant-key";

/**
 * The consequence, before saving: how many pieces of copy this brief asks for.
 * Uses the same math as the item grid (`axesForBlock` × `variantTuples`), so
 * the number here is the number of items the Copy tab will show.
 */
export function BriefPreview({ brief }: { brief: BriefPayload }) {
  const summary = useMemo(() => {
    const byBlock = new Map<BlockKind, number>();
    const sends: Array<{ name: string; lines: string[] }> = [];
    for (const tp of touchpointsFor(brief)) {
      const lines: string[] = [];
      for (const block of tp.blocks) {
        const tuples = variantTuples(brief.axes, axesForBlock(brief, tp, block));
        byBlock.set(block.kind, (byBlock.get(block.kind) ?? 0) + tuples.length);
        const columns = tuples
          .map((t) => variantDisplayLabel(brief.axes, encodeVariantKey(t)))
          .filter(Boolean);
        lines.push(
          `${tuples.length} ${BLOCK_LABELS[block.kind].toLowerCase()}${
            columns.length > 1 ? ` (${columns.join(", ")})` : ""
          }`,
        );
      }
      sends.push({ name: tp.name || tp.key, lines });
    }
    const total = [...byBlock.values()].reduce((a, b) => a + b, 0);
    return { total, byBlock: [...byBlock.entries()], sends };
  }, [brief]);

  if (summary.sends.length === 0)
    return (
      <p className="rounded-xs border border-dashed border-secondary p-3 bodyXs text-tertiary">
        No sends yet, so this brief asks for nothing to write.
      </p>
    );

  return (
    <div className="rounded-sm border border-secondary bg-accent-subtle/40 p-4">
      <p className="bodySmBold">
        This brief asks for {summary.total} piece{summary.total === 1 ? "" : "s"} of copy
      </p>
      <p className="mt-1 bodyXs text-tertiary">
        {summary.byBlock.map(([kind, n]) => `${n} ${BLOCK_LABELS[kind]}`).join(" · ")}
      </p>
      <ul className="mt-2 space-y-1 bodyXs">
        {summary.sends.map((s) => (
          <li key={s.name}>
            <span className="font-medium">{s.name}:</span> {s.lines.join(" · ")}
          </li>
        ))}
      </ul>
    </div>
  );
}
