import { z } from "zod";
import { REASON_CODES } from "./copy";
import type { ReasonCode } from "./types";

/**
 * A comment is a target, an optional field, a reason and a body, and every one
 * goes to the AI. The reviewer picks the reason from the fixed codes, "other"
 * unless they say; it is what the review-comment summary counts. The blocking
 * and feed-to-AI columns outlive an earlier design: new rows carry fixed
 * values, and rows written before it keep theirs.
 */
export const REASON_LABELS: Record<ReasonCode, string> = {
  tone: "Tone",
  too_salesy: "Too salesy",
  length: "Length",
  factual: "Factual",
  structure: "Structure",
  angle: "Angle",
  legal: "Legal",
  other: "Other",
};

export const COMMENT_TARGETS = [
  "brief_version",
  "content_version",
  "asset_version",
  "render",
] as const;

export const commentInput = z.object({
  campaignId: z.string().min(1),
  targetType: z.enum(COMMENT_TARGETS),
  /** The exact version a comment is anchored to — comments pin to bytes. */
  targetId: z.string().min(1),
  /** JSON path into the payload, from `walkFields`. Null = the item as a whole. */
  fieldPath: z.string().nullable().default(null),
  body: z.string().trim().min(1, "Say what should change").max(4000),
  reasonCode: z.enum(REASON_CODES).default("other"),
});

export type CommentInput = z.input<typeof commentInput>;
