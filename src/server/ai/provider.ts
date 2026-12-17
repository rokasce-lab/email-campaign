import type { BriefPayload } from "@/lib/schemas/brief";
import type { BlockKind } from "@/lib/schemas/blocks";
import type { CopyDraftPackage } from "@/lib/schemas/copy-draft";
import type { RuleExample } from "@/lib/rules/team-rules";
import type { Limits } from "@/server/guardrails/lint";

/**
 * The AI seam.
 *
 * Everything above this interface is unaware of which provider is used, or
 * whether one exists at all. Generation is an optional accelerator on top of a
 * workflow that is complete without it — if this returns `unavailable`, the
 * app hides every AI affordance and manual entry carries on unchanged.
 */

/** A finished campaign's brief, cut down to what teaches the model something. */
export type CondensedBrief = {
  campaignName: string;
  promotedAction: string;
  mainTg: string;
  valueForTg: string;
  mainMessage: string;
  otherElements: string;
  templateKey: string;
  axes: Record<string, Record<string, string>>;
  touchpoints: Array<{ key: string; name: string; timing: string; templateKey: string }>;
};

export type ExemplarCell = {
  touchpointKey: string;
  touchpointName: string;
  timing: string;
  variantLabel: string;
  block: BlockKind;
  /** Wire-format copy (`toWire`), never the stored provenance objects. */
  copy: unknown;
};

/** One approved campaign, printed as a whole so its escalation is visible. */
export type ExemplarCampaign = {
  campaignName: string;
  tags: string[];
  brief: CondensedBrief;
  cells: ExemplarCell[];
};

/**
 * Another send in the same campaign, so a chunk knows what the earlier sends
 * already said and can escalate rather than repeat.
 */
export type OtherSend = {
  touchpointKey: string;
  name: string;
  timing: string;
  /** 1-based position among the campaign's sends, and how many there are. */
  position: number | null;
  count: number;
  state: "written_this_run" | "current_draft" | "unwritten";
  cells: Array<{ variantLabel: string; subject: string; header: string; preheader: string }>;
};

export type GenerateRequest = {
  brief: BriefPayload;
  /** The product's voice from its page, or the voice charter in Settings when no page gives one. */
  voiceCharter: string;
  /** Good and not-this copy examples from the product's page, shown beside the voice. */
  copyExamples?: RuleExample[];
  /**
   * The limits the model is told about — read from the same `settings` row that
   * lint enforces. Previously the prompt interpolated a compile-time constant
   * while lint used the stored config, so an admin edit moved the threshold
   * without telling the model.
   */
  limits: Limits;
  /** Banned claims, so they are prevented rather than only detected after. */
  bannedClaims: string[];
  exemplars: ExemplarCampaign[];
  /**
   * Field paths the model must return byte-identical. Human edits land here,
   * and the response is checked against them before anything is stored.
   */
  lockedFields: Array<{ path: string; text: string }>;
  /**
   * Which cells this call is for. Generation is chunked by touchpoint, so a
   * request covers a subset of the campaign and the prompt states which.
   */
  targetTouchpointKeys?: string[];
  /**
   * Narrows the cells within the target touchpoints to these axis values. A
   * cell that does not carry an axis passes — a vertical-only push cell is
   * wanted by both pricing halves.
   */
  axisFilter?: Record<string, string[]>;
  /** The campaign's other sends, so escalation across sends is possible. */
  otherSends?: OtherSend[];
  /** The copywriter's instruction for this run, applied to every cell. */
  instruction?: string;
  /** Open comments on the copy being revised. */
  changeRequests?: Array<{ path: string; body: string }>;
  /**
   * The generation this one revises. Recorded on the row so a revision chain is
   * reconstructable; it is not a conversation handle — every call sends a fresh
   * prompt, and the cache hit comes from the stable system prefix.
   */
  parentGenerationId?: string;
};

export type GenerateResult =
  | {
      ok: true;
      pkg: CopyDraftPackage;
      meta: {
        model: string;
        promptVersion: string;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        latencyMs: number;
        stopReason: string | null;
        /**
         * The provider's own `usage` object, verbatim. Kept because the cost
         * field is gateway-specific — Nexos reports `nexos_credits_cost` — and
         * the archive should record what arrived rather than what we expected.
         */
        rawUsage?: Record<string, unknown> | null;
      };
    }
  | {
      ok: false;
      reason: "unavailable" | "refusal" | "invalid" | "error";
      detail: string;
      /** Set on a refusal, which is an HTTP 200 and so has one. */
      stopReason?: string | null;
    };

export interface CopyProvider {
  readonly name: string;
  available(): boolean;
  generate(request: GenerateRequest): Promise<GenerateResult>;
}

/** Used whenever AI is switched off — which is the default. */
export const disabledProvider: CopyProvider = {
  name: "disabled",
  available: () => false,
  async generate() {
    return {
      ok: false,
      reason: "unavailable",
      detail:
        "AI generation is switched off. Set AI_ENABLED=ai-enabled and NEXOS_API_KEY to turn it on.",
    };
  },
};
