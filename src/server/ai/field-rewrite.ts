import { axesForField, touchpointsFor, type BriefPayload } from "@/lib/schemas/brief";
import { walkFields, type CopyPayload } from "@/lib/schemas/copy";
import type { RowKey } from "@/lib/schemas/field-registry";
import { decodeVariantKey, encodeVariantKey } from "@/lib/schemas/variant-key";

/**
 * One line of one email: the cell, and the storage path `walkFields` gives the
 * field (`preheader`, `subjectOptions.0`, `body.paragraphs.1`). The same path
 * a comment anchors to and a lock is keyed on.
 */
export type FieldTarget = { touchpointKey: string; variantKey: string; path: string };

/** The brief row a storage path belongs to; the row decides which variants share the text. */
function rowOf(path: string): RowKey | null {
  if (path.startsWith("subjectOptions.")) return "subject";
  if (path === "preheader" || path === "header" || path === "copyOnVisual") return path;
  if ((path.startsWith("body.") && path !== "body.signature") || path === "cta.label") return "emailBody";
  return null;
}

/**
 * The emails a rewrite of this line lands on: the target, and every sibling
 * the brief says shares that row (the subject Main and DP agree on, say), so
 * a shared line never diverges. A row split per variant lands on the target only.
 */
export function emailsSharingField<T extends { touchpointKey: string; variantKey: string; channel: string }>(
  brief: BriefPayload,
  emails: T[],
  target: FieldTarget,
): T[] {
  const same = (e: T) => e.touchpointKey === target.touchpointKey && e.variantKey === target.variantKey;
  const tp = touchpointsFor(brief).find((t) => t.key === target.touchpointKey);
  const block = tp?.blocks.find((b) => b.kind === "email");
  const row = rowOf(target.path);
  const inSend = emails.filter((e) => e.channel === "email" && e.touchpointKey === target.touchpointKey);
  if (!tp || !block || !row) return inSend.filter(same);
  const rowAxes = axesForField(brief, tp, block, row);
  const project = (variantKey: string) => {
    const tuple = decodeVariantKey(variantKey);
    return encodeVariantKey(Object.fromEntries(rowAxes.filter((a) => tuple[a]).map((a) => [a, tuple[a]])));
  };
  const key = project(target.variantKey);
  return inSend.filter((e) => project(e.variantKey) === key);
}

/** `base` with the text at `path` taken from `from`; every other field untouched. Null when either lacks the path. */
export function spliceField(base: CopyPayload, from: CopyPayload, path: string): CopyPayload | null {
  const text = walkFields(from).find((f) => f.path === path)?.field.text;
  if (text === undefined) return null;
  const out = structuredClone(base);
  const field = walkFields(out).find((f) => f.path === path)?.field;
  if (!field) return null;
  field.text = text;
  return out;
}

/** What the model is told for a one-line rewrite: which line, what it says now, and the requester's words. */
export function fieldInstruction(args: { label: string; where: string; current: string; request?: string }): string {
  return [
    `Rewrite only the ${args.label} of ${args.where}. It currently reads ${JSON.stringify(args.current)}.`,
    args.request ? `The requester asks: ${JSON.stringify(args.request)}.` : "Offer a stronger alternative in the same voice.",
    "Every other field is kept as it is, whatever you return for it.",
  ].join(" ");
}
