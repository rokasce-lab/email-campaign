import type { ApprovalGate } from "@/lib/schemas/types";

/**
 * The two gates: the requester confirms the campaign details, the
 * copywriter signs off the copy. Only the copy one is called a sign-off: the
 * requester confirming their own details is a step forward, not an approval.
 * Each is taken by one transition (see `signs` in transitions.ts). The campaign's step is the gate; the approval row is the
 * audit record of who signed which versions.
 *
 * The stored gate key for the details sign-off stays "brief": it pins the
 * brief version, which every campaign has whether it was written through the
 * details form or the older brief form.
 */
export const GATE_REQUIREMENTS: Record<ApprovalGate, { label: string; guidance: string }> = {
  brief: {
    label: "Details confirmation",
    guidance: "The requester confirms the campaign details by continuing to Visuals.",
  },
  copy: {
    label: "Copy sign-off",
    guidance: "The copywriter signs off the copy.",
  },
};

/** Sign-offs the five-step workflow dropped still sit in older campaigns' history. */
const RETIRED_GATE_LABELS: Record<string, string> = {
  visuals: "Visuals sign-off",
  html_qa: "QA sign-off",
};

export const gateLabel = (gate: string): string =>
  GATE_REQUIREMENTS[gate as ApprovalGate]?.label ?? RETIRED_GATE_LABELS[gate] ?? gate;
