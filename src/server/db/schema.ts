/**
 * Drizzle schema — SQLite.
 *
 * Follows DESIGN.md §4 with the dialect translation noted there:
 * JSONB -> text({mode:'json'}), ENUM -> text({enum:[...]}), BIGSERIAL ->
 * integer autoincrement, TEXT[] -> a JSON array in a text column.
 *
 * Two invariants the rest of the app depends on:
 *   - version tables are append-only; rows are never updated or deleted
 *   - `events` is the audit trail; every mutation writes one
 */
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { PLACEMENTS, SEND_STATES } from "@/lib/inbox-placement";
import type { CampaignSpec } from "@/lib/spec/schema";
import type { ResultsSummary } from "@/lib/braze-results";
import type {
  ApprovalGate,
  AssetKind,
  AssetStatus,
  CampaignStatus,
  Channel,
  ContentItemStatus,
  DesignerTask,
  ReasonCode,
  SlotSchema,
  UserRole,
  ValidationReport,
} from "@/lib/schemas/types";
import type { BriefPayload } from "@/lib/schemas/brief";
import type { CopyPayload, LintFinding } from "@/lib/schemas/copy";

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

const createdAt = () =>
  integer("created_at", { mode: "timestamp" })
    .notNull()
    .$defaultFn(() => new Date());

/* ------------------------------------------------------------------ people */

export const users = sqliteTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** Local credential hash: scrypt, `salt:derivedKey` hex. Null for SSO users. */
  passwordHash: text("password_hash"),
  role: text("role", {
    enum: ["retention", "copywriter", "designer", "developer", "admin"],
  })
    .notNull()
    .$type<UserRole>(),
  slackUserId: text("slack_user_id"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdAt: createdAt(),
});

/** Server-side sessions — keeps the audit trail tied to real user rows. */
export const sessions = sqliteTable(
  "sessions",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** sha256 of the opaque cookie token; the raw token is never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/* --------------------------------------------------------------- campaigns */

export const workstreams = sqliteTable("workstreams", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  slackChannelId: text("slack_channel_id"),
  /** The product's email template kit (src/lib/template-kits.ts). */
  templateKit: text("template_kit").notNull().default("nordvpn"),
  /** The Braze custom attribute whose DP flag picks the DP version of an email. */
  dpAttribute: text("dp_attribute").notNull().default("vpn_user"),
  createdAt: createdAt(),
});

export const campaigns = sqliteTable(
  "campaigns",
  {
    id: id(),
    workstreamId: text("workstream_id")
      .notNull()
      .references(() => workstreams.id),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    quarterTag: text("quarter_tag"),
    status: text("status").notNull().$type<CampaignStatus>(),
    timingStart: integer("timing_start", { mode: "timestamp" }),
    timingEnd: integer("timing_end", { mode: "timestamp" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id),
    cancelledReason: text("cancelled_reason"),
    /** Set while the campaign is on hold at its step; nothing moves on until it is cleared. */
    pausedAt: integer("paused_at", { mode: "timestamp" }),
    pausedBy: text("paused_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("campaigns_slug_idx").on(t.slug),
    index("campaigns_status_idx").on(t.status),
  ],
);

/* ------------------------------------------------------------------ briefs */

export const briefs = sqliteTable("briefs", {
  id: id(),
  campaignId: text("campaign_id")
    .notNull()
    .unique()
    .references(() => campaigns.id, { onDelete: "cascade" }),
  currentVersionId: text("current_version_id"),
});

export const briefVersions = sqliteTable(
  "brief_versions",
  {
    id: id(),
    briefId: text("brief_id")
      .notNull()
      .references(() => briefs.id, { onDelete: "cascade" }),
    versionNo: integer("version_no").notNull(),
    payload: text("payload", { mode: "json" }).notNull().$type<BriefPayload>(),
    spec: text("spec", { mode: "json" }).$type<CampaignSpec>(),
    source: text("source", { enum: ["manual", "drive_import"] })
      .notNull()
      .default("manual"),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("brief_versions_no_idx").on(t.briefId, t.versionNo)],
);

/** The approved legal library. Copy references these by ID and never by text. */
export const disclaimers = sqliteTable("disclaimers", {
  id: id(),
  workstreamId: text("workstream_id").references(() => workstreams.id),
  label: text("label").notNull(),
  text: text("text").notNull(),
  versionNo: integer("version_no").notNull().default(1),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdAt: createdAt(),
});

/* -------------------------------------------------------------------- copy */

export const contentItems = sqliteTable(
  "content_items",
  {
    id: id(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    /**
     * `brief.touchpoints[].key`. NOT NULL — a block that sits outside the send
     * flow (Upgrade's "CONTENT CARD for the whole period") gets a real
     * touchpoint with `scope: "period"` rather than a null here.
     */
    touchpointKey: text("touchpoint_key").notNull(),
    channel: text("channel", {
      enum: ["email", "push", "modal", "slide_up", "content_card", "ucp_banner"],
    })
      .notNull()
      .$type<Channel>(),
    /**
     * The canonical variant tuple — `axis=value|axis=value`, axis keys sorted,
     * or "-" for a campaign with no axes. See lib/schemas/variant-key.ts.
     *
     * Identity only. The label a reader sees is derived from `brief.axes` at
     * read time, so renaming an axis value never rewrites rows.
     */
    variantKey: text("variant_key").notNull(),
    status: text("status", {
      enum: ["draft", "in_review", "changes_requested", "approved"],
    })
      .notNull()
      .default("draft")
      .$type<ContentItemStatus>(),
    templateKey: text("template_key"),
    currentVersionId: text("current_version_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("content_items_campaign_idx").on(t.campaignId),
    index("content_items_touchpoint_idx").on(t.campaignId, t.touchpointKey),
    /**
     * Both key columns are NOT NULL, which is also a fix: SQLite treats NULLs
     * in a UNIQUE index as distinct, so the previous version of this index
     * allowed two identical (campaign, 'email', NULL, NULL) rows.
     */
    uniqueIndex("content_items_unique_idx").on(
      t.campaignId,
      t.touchpointKey,
      t.channel,
      t.variantKey,
    ),
  ],
);

export const contentVersions = sqliteTable(
  "content_versions",
  {
    id: id(),
    contentItemId: text("content_item_id")
      .notNull()
      .references(() => contentItems.id, { onDelete: "cascade" }),
    versionNo: integer("version_no").notNull(),
    payload: text("payload", { mode: "json" }).notNull().$type<CopyPayload>(),
    authorType: text("author_type", { enum: ["ai", "human"] })
      .notNull()
      .default("human"),
    authorUserId: text("author_user_id").references(() => users.id),
    aiGenerationId: text("ai_generation_id"),
    changeSummary: text("change_summary"),
    /** Guardrail results at the moment this version was written. */
    lint: text("lint", { mode: "json" }).$type<LintFinding[]>(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("content_versions_no_idx").on(t.contentItemId, t.versionNo),
  ],
);

export const comments = sqliteTable(
  "comments",
  {
    id: id(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    targetType: text("target_type", {
      enum: ["brief_version", "content_version", "asset_version", "render"],
    }).notNull(),
    targetId: text("target_id").notNull(),
    /** JSON path anchor into the payload, e.g. `variants.0.emails.0.subject`. */
    fieldPath: text("field_path"),
    reasonCode: text("reason_code", {
      enum: [
        "tone",
        "too_salesy",
        "length",
        "factual",
        "structure",
        "angle",
        "legal",
        "other",
      ],
    })
      .notNull()
      .$type<ReasonCode>(),
    body: text("body").notNull(),
    authorUserId: text("author_user_id")
      .notNull()
      .references(() => users.id),
    /**
     * `blocking` is what the workflow reads: an open blocking comment opens
     * `COPY_REVIEW → PREVIEW` and holds the copy gate shut. `feedToAi` is what
     * the revision reads. New comments always store both true, with reason
     * code "other"; rows from before keep the values they were written with.
     */
    blocking: integer("blocking", { mode: "boolean" }).notNull().default(true),
    feedToAi: integer("feed_to_ai", { mode: "boolean" }).notNull().default(true),
    resolvedAt: integer("resolved_at", { mode: "timestamp" }),
    resolvedBy: text("resolved_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("comments_target_idx").on(t.targetType, t.targetId)],
);

export const approvals = sqliteTable(
  "approvals",
  {
    id: id(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    gate: text("gate", {
      enum: ["brief", "copy"],
    })
      .notNull()
      .$type<ApprovalGate>(),
    /** Exact version IDs approved — you approve the bytes you reviewed. */
    targetVersionIds: text("target_version_ids", { mode: "json" })
      .notNull()
      .$type<string[]>(),
    checklistSnapshot: text("checklist_snapshot", { mode: "json" }).$type<
      Record<string, boolean>
    >(),
    approvedBy: text("approved_by")
      .notNull()
      .references(() => users.id),
    note: text("note"),
    /** Set when a later edit invalidates this approval; rows are never deleted. */
    voidedAt: integer("voided_at", { mode: "timestamp" }),
    voidedReason: text("voided_reason"),
    createdAt: createdAt(),
  },
  (t) => [
    index("approvals_campaign_gate_idx").on(t.campaignId, t.gate),
    // recordApproval's duplicate check is a read-then-write with no
    // transaction, so a double-submit could insert two live rows for one
    // person. The UI would then show the gate satisfied while the guard, which
    // counts distinct approvers, still refused the transition.
    uniqueIndex("approvals_one_live_per_person_idx")
      .on(t.campaignId, t.gate, t.approvedBy)
      .where(sql`${t.voidedAt} is null`),
  ],
);

/**
 * A person setting a guardrail aside on one campaign, with their reason. An
 * `override` lets one blocking finding through: it names the rule, the copy
 * item and the field, the hash of the field's text it was given for, so an
 * edit to that field brings the finding back, and the finding itself, so a
 * different finding of the same rule on that field still blocks. A `dismiss`
 * is the same for one warning, and its reason may be empty: it records that
 * someone read the warning and let it stand. A `skip` says the rule does not
 * apply to this campaign at all. Rows are never deleted; a withdrawn one is
 * stamped, and the event log has both. One given at Copywriter review is
 * withdrawn when the campaign goes back before it.
 */
export const ruleExceptions = sqliteTable(
  "rule_exceptions",
  {
    id: id(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["override", "dismiss", "skip"] }).notNull(),
    rule: text("rule").notNull(),
    /** Overrides and dismissals only: the finding's item and field, and the field's text as a sha256. */
    contentItemId: text("content_item_id").references(() => contentItems.id, { onDelete: "cascade" }),
    fieldPath: text("field_path"),
    fieldHash: text("field_hash"),
    /**
     * Overrides and dismissals: the finding's offending words, or its detail
     * when it names none. Null on rows from before it was kept, which cover
     * every finding of their rule on the field, as they always did.
     */
    findingKey: text("finding_key"),
    /** The step the campaign was at when this was given; null on rows from before it was kept. */
    step: text("step").$type<CampaignStatus>(),
    reason: text("reason").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    withdrawnAt: integer("withdrawn_at", { mode: "timestamp" }),
    withdrawnBy: text("withdrawn_by").references(() => users.id),
  },
  (t) => [index("rule_exceptions_campaign_idx").on(t.campaignId)],
);

/* ------------------------------------------------------------------ assets */

export const assets = sqliteTable("assets", {
  id: id(),
  campaignId: text("campaign_id")
    .notNull()
    .references(() => campaigns.id, { onDelete: "cascade" }),
  kind: text("kind", {
    enum: [
      "hero",
      "spot",
      "icon",
      "gif",
      "newsletter_icon",
      "newsletter_header",
      "other",
    ],
  })
    .notNull()
    .$type<AssetKind>(),
  label: text("label").notNull(),
  status: text("status", {
    enum: [
      "pending",
      "ai_generating",
      "candidates_ready",
      "ordered_from_designer",
      "in_review",
      "approved",
    ],
  })
    .notNull()
    .default("pending")
    .$type<AssetStatus>(),
  currentVersionId: text("current_version_id"),
  designerTask: text("designer_task", { mode: "json" }).$type<DesignerTask>(),
  createdAt: createdAt(),
});

export const assetVersions = sqliteTable("asset_versions", {
  id: id(),
  assetId: text("asset_id")
    .notNull()
    .references(() => assets.id, { onDelete: "cascade" }),
  versionNo: integer("version_no").notNull(),
  /** Storage-adapter key, not a path — the driver resolves it. */
  storageKey: text("storage_key").notNull(),
  storageKey2x: text("storage_key_2x"),
  /** Public URL once the developer has hosted it (Braze media library / CDN). */
  publicUrl: text("public_url"),
  publicUrl2x: text("public_url_2x"),
  altText: text("alt_text"),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  bytes: integer("bytes").notNull(),
  mime: text("mime").notNull(),
  filename: text("filename").notNull(),
  source: text("source", {
    enum: ["ai", "designer_upload", "library_reuse", "braze_url"],
  })
    .notNull()
    .default("designer_upload"),
  aiGenerationId: text("ai_generation_id"),
  promptUsed: text("prompt_used"),
  createdBy: text("created_by")
    .notNull()
    .references(() => users.id),
  createdAt: createdAt(),
});

/* --------------------------------------------------------------- templates */

export const templateDefinitions = sqliteTable("template_definitions", {
  id: id(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  currentVersionId: text("current_version_id"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
});

export const templateVersions = sqliteTable("template_versions", {
  id: id(),
  templateDefinitionId: text("template_definition_id")
    .notNull()
    .references(() => templateDefinitions.id, { onDelete: "cascade" }),
  versionNo: integer("version_no").notNull(),
  slotSchema: text("slot_schema", { mode: "json" })
    .notNull()
    .$type<SlotSchema>(),
  /** Repo path of the .hbs source plus a content hash of it. */
  sourceRef: text("source_ref").notNull(),
  sourceHash: text("source_hash").notNull(),
  createdAt: createdAt(),
});

export const renders = sqliteTable(
  "renders",
  {
    id: id(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    contentItemId: text("content_item_id")
      .notNull()
      .references(() => contentItems.id, { onDelete: "cascade" }),
    contentVersionId: text("content_version_id").notNull(),
    /** The DP cell's copy branched into this email, when the send has one. */
    dpContentVersionId: text("dp_content_version_id"),
    templateVersionId: text("template_version_id")
      .notNull()
      .references(() => templateVersions.id),
    /** Fingerprint of every input the bytes were built from; null on renders from before it existed. */
    inputsHash: text("inputs_hash"),
    html: text("html").notNull(),
    plainText: text("plain_text").notNull(),
    htmlHash: text("html_hash").notNull(),
    validationReport: text("validation_report", { mode: "json" })
      .notNull()
      .$type<ValidationReport>(),
    status: text("status", {
      enum: ["draft", "validated", "failed", "exported"],
    })
      .notNull()
      .default("draft"),
    createdAt: createdAt(),
  },
  (t) => [index("renders_item_idx").on(t.contentItemId)],
);

/**
 * Which Braze email template each email became, per workspace, so uploading
 * again updates that template instead of making a second one. UAT and
 * production are different workspaces with different template ids.
 */
export const brazeTemplates = sqliteTable(
  "braze_templates",
  {
    id: id(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    contentItemId: text("content_item_id")
      .notNull()
      .references(() => contentItems.id, { onDelete: "cascade" }),
    /** The workspace the template lives in: host plus a fingerprint of the key, never the key. */
    workspace: text("workspace").notNull(),
    templateId: text("template_id").notNull(),
    templateName: text("template_name").notNull(),
    /** The bytes last uploaded, so a re-upload can say whether anything changed. */
    htmlHash: text("html_hash").notNull(),
    uploadedAt: integer("uploaded_at", { mode: "timestamp" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("braze_templates_item_workspace_idx").on(t.contentItemId, t.workspace)],
);

/**
 * Which Braze media library address each image version got, per workspace, so
 * an image is uploaded once. A revised visual is a new version, so a new upload.
 */
export const brazeImages = sqliteTable(
  "braze_images",
  {
    id: id(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    assetVersionId: text("asset_version_id")
      .notNull()
      .references(() => assetVersions.id, { onDelete: "cascade" }),
    /** Host plus a fingerprint of the key, as for templates. */
    workspace: text("workspace").notNull(),
    url: text("url").notNull(),
    uploadedAt: integer("uploaded_at", { mode: "timestamp" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("braze_images_version_workspace_idx").on(t.assetVersionId, t.workspace)],
);

/**
 * The one Braze content block a campaign's app-message copy lives in, per
 * workspace: created once and updated after that.
 */
export const brazeBlocks = sqliteTable(
  "braze_blocks",
  {
    id: id(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    workspace: text("workspace").notNull(),
    blockId: text("block_id").notNull(),
    blockName: text("block_name").notNull(),
    /** The content last uploaded, so a re-upload can say whether anything changed. */
    contentHash: text("content_hash").notNull(),
    uploadedAt: integer("uploaded_at", { mode: "timestamp" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("braze_blocks_campaign_workspace_idx").on(t.campaignId, t.workspace)],
);

/**
 * Which Canvas a campaign became, per workspace. The Canvas id is what the
 * reporting link is filtered by.
 */
export const brazeCanvases = sqliteTable(
  "braze_canvases",
  {
    id: id(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    workspace: text("workspace").notNull(),
    canvasId: text("canvas_id").notNull(),
    canvasName: text("canvas_name").notNull(),
    linkedAt: integer("linked_at", { mode: "timestamp" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("braze_canvases_campaign_workspace_idx").on(t.campaignId, t.workspace)],
);

/**
 * How a campaign's Canvas performed, as Braze counted it: one dated row per
 * read, so the history stays. Only totals per Canvas, step and variant are
 * read and kept; nothing about a person. A read that fails writes nothing,
 * so the newest row is the last good one, with its date.
 */
export const brazeResults = sqliteTable(
  "braze_results",
  {
    id: id(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    /** Host plus a fingerprint of the key, as for templates. */
    workspace: text("workspace").notNull(),
    /** The workspace's name at the read, for people. */
    workspaceName: text("workspace_name").notNull(),
    canvasId: text("canvas_id").notNull(),
    readAt: integer("read_at", { mode: "timestamp" }).notNull(),
    summary: text("summary", { mode: "json" }).notNull().$type<ResultsSummary>(),
    createdAt: createdAt(),
  },
  (t) => [index("braze_results_campaign_read_idx").on(t.campaignId, t.readAt)],
);

/* -------------------------------------------------------------- inbox test */

/**
 * One inbox test of one email. The row and all its messages are written
 * before the first send, so a crash leaves a record of what may have gone
 * out. `requestId` makes pressing the button twice one test.
 */
export const inboxTestRuns = sqliteTable(
  "inbox_test_runs",
  {
    id: id(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    requestId: text("request_id").notNull().unique(),
    /** No foreign key: the result outlives an email the details later drop. */
    contentItemId: text("content_item_id").notNull(),
    emailLabel: text("email_label").notNull(),
    /** The render tested. */
    htmlHash: text("html_hash").notNull(),
    /** The Braze workspace's name. */
    workspace: text("workspace").notNull(),
    sentBy: text("sent_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    /** Null while the test is still sending. */
    finishedAt: integer("finished_at", { mode: "timestamp" }),
  },
  (t) => [
    uniqueIndex("inbox_test_runs_open_idx")
      .on(t.campaignId)
      .where(sql`finished_at is null`),
  ],
);

/** One email of a test. It is sent only while `queued`, and leaves that state before the request goes out. */
export const inboxTestMessages = sqliteTable(
  "inbox_test_messages",
  {
    id: id(),
    runId: text("run_id")
      .notNull()
      .references(() => inboxTestRuns.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    subject: text("subject").notNull(),
    preheader: text("preheader").notNull(),
    recipientLabel: text("recipient_label").notNull(),
    externalId: text("external_id").notNull(),
    email: text("email").notNull(),
    state: text("state", { enum: SEND_STATES }).notNull().default("queued"),
    /** Why it failed, or why nobody can say whether it was sent. */
    reason: text("reason"),
    dispatchId: text("dispatch_id"),
    attemptedAt: integer("attempted_at", { mode: "timestamp" }),
    placement: text("placement", { enum: PLACEMENTS }).notNull().default("not_checked"),
    note: text("note"),
    placedBy: text("placed_by").references(() => users.id),
    placedAt: integer("placed_at", { mode: "timestamp" }),
  },
  (t) => [uniqueIndex("inbox_test_messages_position_idx").on(t.runId, t.position)],
);

/* ------------------------------------------------------------ ai & configs */

export const aiGenerations = sqliteTable("ai_generations", {
  id: id(),
  campaignId: text("campaign_id").references(() => campaigns.id, {
    onDelete: "set null",
  }),
  purpose: text("purpose", {
    enum: [
      "copy_draft",
      "copy_revision",
      "guardrail_check",
      "visual",
      "brief_parse",
      "alt_text",
    ],
  }).notNull(),
  model: text("model").notNull(),
  promptVersion: text("prompt_version").notNull(),
  /**
   * The team rules version (Admin → Team rules) in use when this was written,
   * whose voice, guidance, examples and limits the prompt carried; null when
   * no team rules were ever saved, and on rows from before it was kept.
   */
  teamRulesVersion: integer("team_rules_version"),
  requestKey: text("request_key"),
  responseKey: text("response_key"),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  cacheReadTokens: integer("cache_read_tokens"),
  costUsd: integer("cost_usd_micros"),
  latencyMs: integer("latency_ms"),
  stopReason: text("stop_reason"),
  parentGenerationId: text("parent_generation_id"),
  error: text("error"),
  /**
   * What the model said about its own work, per field — the "suggestions" a
   * copywriter reviews alongside the copy.
   *
   * The model was already producing this (`rationale` and per-cell `notes`) and
   * the server was already returning it; it just had nowhere to live, so it was
   * dropped on the floor after every generation.
   */
  suggestions: text("suggestions", { mode: "json" }).$type<
    Array<{
      cellKey: string | null;
      fieldPath: string;
      kind: "rationale" | "alternative" | "risk" | "question";
      text: string;
    }>
  >(),
  createdAt: createdAt(),
});

export const exampleLibrary = sqliteTable("example_library", {
  id: id(),
  workstreamId: text("workstream_id").references(() => workstreams.id),
  label: text("label").notNull(),
  tags: text("tags", { mode: "json" }).notNull().$type<string[]>(),
  briefPayload: text("brief_payload", { mode: "json" })
    .notNull()
    .$type<BriefPayload>(),
  approvedCopyPayload: text("approved_copy_payload", { mode: "json" })
    .notNull()
    .$type<CopyPayload>(),
  quality: text("quality", { enum: ["gold", "ok"] })
    .notNull()
    .default("ok"),
  source: text("source", {
    enum: ["drive_import", "promoted_from_campaign", "manual"],
  })
    .notNull()
    .default("manual"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  /**
   * Where this example sits in its campaign. Examples are per cell, and the
   * prompt prints a campaign's cells in send order — which needs the
   * touchpoint, the variant and the block rather than a label to parse.
   */
  touchpointKey: text("touchpoint_key"),
  variantKey: text("variant_key"),
  block: text("block"),
  createdAt: createdAt(),
});

/** Admin-editable config-as-content: voice charter, lexicons, limits, flags. */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).notNull(),
  versionNo: integer("version_no").notNull().default(1),
  updatedBy: text("updated_by").references(() => users.id),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * Every change to the team rules (the `teamRules` setting), kept so a bad
 * import can be undone. A save that changes no rule writes no row.
 */
export const teamRulesVersions = sqliteTable("team_rules_versions", {
  versionNo: integer("version_no").primaryKey(),
  rules: text("rules", { mode: "json" }).notNull(),
  /** What changed, in a sentence: "Knowledge base (Pass): button colours for NordPass". */
  summary: text("summary").notNull(),
  createdBy: text("created_by").references(() => users.id),
  createdAt: createdAt(),
});

/* ------------------------------------------------------------ audit & jobs */

export const events = sqliteTable(
  "events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    campaignId: text("campaign_id"),
    actorType: text("actor_type", { enum: ["user", "system", "ai"] })
      .notNull()
      .default("user"),
    actorId: text("actor_id"),
    type: text("type").notNull(),
    payload: text("payload", { mode: "json" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("events_campaign_idx").on(t.campaignId),
    index("events_type_idx").on(t.type),
  ],
);

export const jobs = sqliteTable(
  "jobs",
  {
    id: id(),
    type: text("type").notNull(),
    payload: text("payload", { mode: "json" }).notNull(),
    status: text("status", {
      enum: ["queued", "running", "done", "failed"],
    })
      .notNull()
      .default("queued"),
    /** Dedupe key — a second enqueue with the same key is a no-op. */
    idempotencyKey: text("idempotency_key").unique(),
    runAt: integer("run_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    lastError: text("last_error"),
    result: text("result", { mode: "json" }),
    startedAt: integer("started_at", { mode: "timestamp" }),
    /** Per-step progress written by the runner, read by the page's poll. */
    progress: text("progress", { mode: "json" }),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [index("jobs_poll_idx").on(t.status, t.runAt)],
);

export const schema = {
  users,
  sessions,
  workstreams,
  campaigns,
  briefs,
  briefVersions,
  disclaimers,
  contentItems,
  contentVersions,
  comments,
  approvals,
  ruleExceptions,
  assets,
  assetVersions,
  templateDefinitions,
  templateVersions,
  renders,
  brazeTemplates,
  brazeImages,
  brazeBlocks,
  brazeCanvases,
  brazeResults,
  inboxTestRuns,
  inboxTestMessages,
  aiGenerations,
  exampleLibrary,
  settings,
  events,
  jobs,
};

/** Pragmas applied on every connection — see runbook. */
export const PRAGMAS = sql`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;
  PRAGMA synchronous = NORMAL;
`;
