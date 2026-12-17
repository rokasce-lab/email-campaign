"use client";

import { Segmented } from "@/components/segmented";
import { REASON_LABELS } from "@/lib/schemas/comment";
import { REASON_CODES } from "@/lib/schemas/copy";
import type { ReasonCode } from "@/lib/schemas/types";

const OPTIONS = REASON_CODES.map((c) => ({ value: c, label: REASON_LABELS[c] }));

/**
 * What a review comment is about, picked in one click from the fixed reason
 * codes; Other until the reviewer says. The review-comment summary counts
 * these per product, so a reason that keeps coming back points at guidance
 * worth rewriting.
 */
export function ReasonPicker({ value, onChange }: { value: ReasonCode; onChange: (value: ReasonCode) => void }) {
  return <Segmented label="What the comment is about" value={value} options={OPTIONS} onChange={onChange} className="flex-wrap" />;
}
