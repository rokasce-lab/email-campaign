import type { CAMPAIGN_STATES } from "@/server/workflow/states";

export type UserRole =
  | "retention"
  | "copywriter"
  | "designer"
  | "developer"
  | "admin";

export type CampaignStatus = (typeof CAMPAIGN_STATES)[number];

/**
 * The block a content item belongs to.
 *
 * `Channel` is kept as an alias because the DB column is still called
 * `channel` and renaming it would churn a lot of code for no behavioural gain.
 * `SequenceKey` is gone: a campaign declares its own touchpoints now, so a
 * fixed three-value send order no longer has a meaning.
 */
export type Channel = import("./blocks").BlockKind;
export type ContentItemStatus =
  | "draft"
  | "in_review"
  | "changes_requested"
  | "approved";

export type ReasonCode =
  | "tone"
  | "too_salesy"
  | "length"
  | "factual"
  | "structure"
  | "angle"
  | "legal"
  | "other";

/** The details sign-off (stored as "brief") and the copy sign-off; see `server/workflow/gates.ts`. */
export type ApprovalGate = "brief" | "copy";

/** A modal's or content card's image, by message and Step 2 visual choice; see `lib/spec/app-images.ts`. */
export type AppImageKind = "modal_standard" | "modal_image_only" | "card_standard" | "card_image_only";

export type AssetKind =
  | AppImageKind
  | "hero"
  | "spot"
  | "icon"
  | "gif"
  | "newsletter_icon"
  | "newsletter_header"
  | "other"
  /** A reference image from the brief: context for the designer, never assembled. */
  | "reference";

export type AssetStatus =
  | "pending"
  | "ai_generating"
  | "candidates_ready"
  | "ordered_from_designer"
  | "in_review"
  | "approved";

/** One exact size a slot takes; `name` says what it is for when a slot takes more than one. */
export type ImageSize = { width: number; height: number };

/** Enforced in code at upload time — a new upload cannot reach `approved` outside it. */
export type AssetSpec = {
  /** The exact sizes the slot takes, standard first (AI drafts are made at it); empty takes any size. */
  sizes: ImageSize[];
  retina: boolean;
  maxBytes: number;
  /** Allowed mime types. Any GIF also carries the 1 MB brand rule. */
  mime: string[];
};

export type DesignerTask = {
  requestedBy: string;
  requestedAt: string;
  brief: string;
  dueDate: string | null;
};

/** JSON-Schema-ish description of what a template expects. */
export type SlotSchema = {
  slots: Array<{
    key: string;
    kind: "text" | "html" | "url" | "image" | "list";
    required: boolean;
    description?: string;
  }>;
};

export type ValidationReport = {
  ok: boolean;
  errors: Array<{ rule: string; detail: string; span?: string }>;
  warnings: Array<{ rule: string; detail: string; span?: string }>;
  stats: {
    bytes: number;
    imageCount: number;
    linkCount: number;
  };
  /** Set on a spec campaign's render: what assembly turned into Braze Liquid. */
  braze?: BrazeOutput | null;
};

export type BrazeOutput = {
  /** Subject and preheader as Braze gets them: Liquid prices, translation tags. */
  subject: string;
  preheader: string;
  /** The Liquid outputs the email carries in place of deal values. */
  tokens: string[];
  /** The content block include at the top of the body, or "". */
  contentBlock: string;
  /** Main and DP copy in one body, branched on the DP custom attribute. */
  dpBranch: boolean;
  translated: boolean;
};
