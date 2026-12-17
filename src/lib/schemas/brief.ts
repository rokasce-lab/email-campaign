/**
 * The brief contract — field-for-field from the real template in
 * docs/source-extracts/brief-template.txt, with one addition the paper form
 * does not have: the facts / context split.
 *
 * `facts` holds everything that must be transcribed verbatim (prices, coupon
 * codes, offer windows, URLs, disclaimer IDs). `contextForAi` holds background
 * the AI may read but must never quote — in the real HeyPolo brief this is
 * where internal Google Docs links live, and letting those reach customer copy
 * is precisely the failure the URL guardrail exists to prevent.
 */
import { z } from "zod";
import { canonicalTemplateKey } from "@/lib/email-layout";
import { SEQUENCES } from "./copy";
import { BLOCK_KINDS, type BlockKind } from "./blocks";
import {
  ROW_KEYS,
  DEFAULT_BLOCK_LIMITS,
  axesForField as resolveFieldAxes,
  axesForBlock as resolveBlockAxes,
  type RowKey,
} from "./field-registry";

export const namedUrl = z.object({
  /** Referenced from copy as `urlRef`, e.g. "url_primary". */
  key: z
    .string()
    .regex(/^[a-z0-9_]+$/, "lowercase letters, digits and underscores only"),
  url: z.url(),
  label: z.string().default(""),
});
export type NamedUrl = z.infer<typeof namedUrl>;

/**
 * Quotable-verbatim fields. Generation and manual entry are both checked
 * against this: any number, price, percentage or coupon-shaped token in the
 * copy that does not appear here is a hard failure.
 */
export const briefFacts = z.object({
  productName: z.string().default(""),
  priceMonthly: z.string().default(""),
  priceTotal: z.string().default(""),
  couponCode: z.string().default(""),
  /** e.g. [5, 3, 1] — "the offer is valid for 5/3/1 days". */
  offerWindowDays: z.array(z.number().int().positive()).default([]),
  vatNote: z.string().default(""),
  urls: z.array(namedUrl).default([]),
  /** IDs into the disclaimer library. Free legal text is never accepted. */
  disclaimerIds: z.array(z.string()).default([]),
  /** Anything else that must be quotable — labelled so the UI can show it. */
  extra: z
    .array(z.object({ label: z.string(), value: z.string() }))
    .default([]),
});
export type BriefFacts = z.infer<typeof briefFacts>;

/**
 * DEPRECATED — superseded by `axes` and `touchpoints`.
 *
 * Retained because `brief_versions` is append-only: payloads written before the
 * touchpoint model must stay parseable forever. `channels` is loosened to a
 * plain string array so historical "mini_inapp" / "maxi_inapp" values still
 * parse after the block enum narrowed. Read it only through `touchpointsFor`.
 */
export const channelMatrix = z.object({
  channels: z.array(z.string()).min(1).default(["email"]),
  variants: z.array(z.string().min(1)).min(1).default(["A"]),
  sequences: z.array(z.enum(SEQUENCES)).min(1).default(["main"]),
});
export type ChannelMatrix = z.infer<typeof channelMatrix>;

/* ------------------------------------------------------- axes and touchpoints */

const keyPattern = /^[a-z0-9_]+$/;
const briefKey = () =>
  z
    .string()
    .regex(keyPattern, "lowercase letters, digits and underscores only");

/**
 * One value of one axis — "A", "DP", "Reminder 1".
 *
 * The override bag is not speculative generality; every field is something a
 * real brief varies per value:
 *
 *   - `facts`   Early Renewal vertical A quotes $4.89/$117.36, vertical B
 *               $4.77/$114.48. Without this, grounding checks copy against the
 *               wrong prices and A's price passes inside a B cell.
 *   - `timing`  The same touchpoint is "24 days before expiration" for A and
 *               "43 days" for B — the verticals run on different clocks.
 *   - the rest  HeyPolo's B section overrides Main topic, Other elements, URL
 *               and Copy on visual while sharing Template and Disclaimer.
 */
export const axisValue = z.object({
  /** Immutable once content items exist — it is half of `variant_key`. */
  key: briefKey(),
  label: z.string().default(""),
  /**
   * The rule for this value, handed to the model as-is. Load-bearing for a
   * pricing axis: "nonDP: state `starting at $X/month`; DP: no price, say
   * `special deal on a 2-year plan`" is a per-value instruction, not a
   * campaign-wide one.
   */
  instruction: z.string().default(""),

  /* Overrides. Blank or empty means "inherit". */
  facts: briefFacts.partial().default({}),
  timing: z.string().default(""),
  mainTopic: z.string().default(""),
  otherElements: z.string().default(""),
  urlRef: z.string().default(""),
  urlNote: z.string().default(""),
  copyOnVisual: z.string().default(""),
  /** Index into `facts.offerWindowDays` for the urgency check; null = not urgency-bearing. */
  escalationIndex: z.number().int().min(0).nullable().default(null),
});
export type AxisValue = z.infer<typeof axisValue>;

export const briefAxis = z.object({
  key: briefKey(),
  label: z.string().default(""),
  /**
   * Which variant preset made this axis, if any. Presets carry the per-row
   * split rule (see lib/schemas/brief-presets.ts); "custom" axes split every
   * row unless the Advanced grid says otherwise.
   */
  preset: z
    .enum(["verticals", "pricing", "angles", "sequence", "custom"])
    .default("custom"),
  /**
   * How the source document lays this axis out. Storage does not care; the doc
   * renderer does. "section" means one document section per value — HeyPolo's
   * `# Email` / `# B email`. "inline" means "A: … B: …" inside every cell,
   * which is what the other two campaigns use.
   */
  rendering: z.enum(["inline", "section"]).default("inline"),
  values: z.array(axisValue).min(1),
});
export type BriefAxis = z.infer<typeof briefAxis>;

/** One row of one block, as the brief configures it. */
export const briefField = z.object({
  /**
   * What retention typed. For a copywriter-filled row this is direction; for a
   * retention-filled row (Template, Disclaimer, URL, Note) it is the content.
   * The registry's `filledBy` says which.
   */
  value: z.string().default(""),
  /**
   * Which axes this row splits on.
   *
   *   null         every axis the touchpoint declares (the default)
   *   []           single-valued: emit no axis labels in this cell
   *   ["vertical"] split on `vertical` only
   *
   * Early Renewal needs all three in one touchpoint, which is why null must
   * stay distinct from []: subject/pre-header/header are ["vertical"], the
   * email body is ["vertical","pricing"], and template/disclaimer/URL are [].
   */
  axes: z.array(z.string()).nullable().default(null),
  /** Retention can strike a row off a block — "Copy on visual: -". */
  needed: z.boolean().default(true),
});
export type BriefField = z.infer<typeof briefField>;

export const channelBlock = z.object({
  kind: z.enum(BLOCK_KINDS),
  /** The heading verbatim: "CONTENT CARD for the whole period", "IN-APP (MODAL)". */
  label: z.string().default(""),
  /**
   * The limits the source states inline in the row labels. Push ships 28/38
   * from the template; the rest ship null because the source reads "(up to x
   * symbols)" — a blank the retention person fills in. Over-limit copy warns
   * and never blocks: the approved examples run over.
   */
  titleLimit: z.number().int().positive().nullable().default(null),
  bodyLimit: z.number().int().positive().nullable().default(null),
  /** partialRecord, not record: z.record over an enum is exhaustive in zod 4. */
  fields: z.partialRecord(z.enum(ROW_KEYS), briefField).default({}),
});
export type ChannelBlock = z.infer<typeof channelBlock>;

export const briefTouchpoint = z.object({
  /** Immutable once content items exist — it is `content_items.touchpoint_key`. */
  key: briefKey(),
  /** "Early renewal #1", "Trust & continuous improvement angle", "Email". */
  name: z.string().default(""),
  /** "24/43 days before expiration". Free text, because the source is free text. */
  timing: z.string().default(""),
  order: z.number().int().min(0).default(0),
  /**
   * "period" is for a block that sits outside the send flow — Upgrade's
   * "CONTENT CARD for the whole period". Modelled as a touchpoint rather than a
   * campaign-level list so `touchpoint_key` stays NOT NULL and nothing
   * downstream needs a special case.
   */
  scope: z.enum(["touchpoint", "period"]).default("touchpoint"),
  /** Fallback urgency index when no axis value supplies one. Usually `order`. */
  escalationIndex: z.number().int().min(0).nullable().default(null),

  /* retention-owned, per touchpoint */
  templateKey: z.string().default(""),
  urlRef: z.string().default(""),
  urlNote: z.string().default(""),
  disclaimerId: z.string().nullable().default(null),
  copyOnVisualNeeded: z.boolean().default(false),

  /* repeated header rows, when this touchpoint's differ from the campaign's */
  mainTopic: z.string().default(""),
  otherElements: z.string().default(""),

  /**
   * Per-cell fact overrides for the touchpoint x axis cross product. Needed
   * because Early Renewal's day counts vary on both: vertical A runs
   * 24/19/14/10 and vertical B runs 43/38/33/28.
   */
  factOverrides: z
    .array(
      z.object({
        /** axisKey -> valueKey; a subset matches every cell that contains it. */
        axisValues: z.record(z.string(), z.string()).default({}),
        facts: briefFacts.partial().default({}),
        daysBefore: z.number().int().nullable().default(null),
      }),
    )
    .default([]),

  /** Which declared axes this touchpoint uses. null = all of them. */
  axes: z.array(z.string()).nullable().default(null),

  blocks: z.array(channelBlock).default([]),
});
export type BriefTouchpoint = z.infer<typeof briefTouchpoint>;

export const briefPayload = z.object({
  campaignName: z.string().default(""),
  sender: z.string().default(""),
  kind: z.enum(["marketing", "transactional"]).default("marketing"),

  promotedAction: z.string().default(""),
  mainTg: z.string().default(""),
  valueForTg: z.string().default(""),
  mainMessage: z.string().default(""),
  desiredOutcome: z.string().default(""),
  timing: z.string().default(""),

  templateKey: z.string().default("standard-with-image"),
  headerDirection: z.string().default(""),
  bodyDirection: z.string().default(""),
  ctaDirection: z.string().default(""),
  endingDirection: z.string().default(""),
  copyOnVisual: z.string().default(""),

  facts: briefFacts.prefault({}),
  /** Background only. Never quoted, never a source of URLs. */
  contextForAi: z.string().default(""),
  /**
   * What the visual should show, in the retention manager's words — for the
   * designer today and for image generation when it lands. Reference images
   * uploaded against the brief are assets of kind "reference".
   */
  visualDirection: z.string().default(""),

  /** The variant axes this campaign crosses. Empty means a single variant. */
  axes: z.array(briefAxis).default([]),
  /** The send moments, in order. Empty falls back to `matrix` via `touchpointsFor`. */
  touchpoints: z.array(briefTouchpoint).default([]),

  /** DEPRECATED. Read only through `touchpointsFor` / `axesFor`. */
  matrix: channelMatrix.prefault({}),
});
export type BriefPayload = z.infer<typeof briefPayload>;

/* ---------------------------------------------------- the compatibility shim */

/**
 * The single accessor for a brief's touchpoints.
 *
 * `matrix` is deliberately still parsed rather than deleted. zod strips unknown
 * keys silently, so removing the field would let every historical payload and
 * test literal keep parsing while quietly yielding zero touchpoints — and the
 * failure would surface far downstream as "no content items were created".
 */
export function touchpointsFor(brief: BriefPayload): BriefTouchpoint[] {
  if (brief.touchpoints.length > 0)
    return [...brief.touchpoints].sort((a, b) => a.order - b.order);

  const kinds = brief.matrix.channels
    .map(legacyChannelToBlock)
    .filter((k): k is BlockKind => k !== null);
  const blocks = (kinds.length > 0 ? kinds : (["email"] as BlockKind[])).map(
    (kind) =>
      channelBlock.parse({
        kind,
        titleLimit: DEFAULT_BLOCK_LIMITS[kind].titleLimit,
        bodyLimit: DEFAULT_BLOCK_LIMITS[kind].bodyLimit,
      }),
  );

  return [
    briefTouchpoint.parse({
      key: "t1",
      name: brief.campaignName || "Email",
      timing: brief.timing,
      order: 0,
      templateKey: brief.templateKey,
      copyOnVisualNeeded: brief.copyOnVisual.trim().length > 0,
      escalationIndex: 0,
      blocks,
    }),
  ];
}

/** Maps a retired channel value onto the block that replaced it. */
export function legacyChannelToBlock(channel: string): BlockKind | null {
  switch (channel) {
    case "email":
      return "email";
    // mini_inapp was {title, body} — the same shape as push, and no source
    // document ever asked for it.
    case "push":
    case "mini_inapp":
      return "push";
    case "maxi_inapp":
      return "modal";
    default:
      return (BLOCK_KINDS as readonly string[]).includes(channel)
        ? (channel as BlockKind)
        : null;
  }
}

/**
 * The declared axes, synthesising them from legacy `matrix` where needed.
 *
 * A legacy brief crossed `variants` with `sequences`, so it becomes up to two
 * axes — which is exactly the HeyPolo shape.
 *
 * Single-value axes are kept rather than collapsed. The 0003 migration keyed
 * each existing row by whatever `variant_label` and `sequence` actually held,
 * so a brief declaring `variants: ["A"], sequences: ["main"]` has to resolve to
 * `sequence=main|variant=a` and not to "-". Collapsing them would make
 * `createContentItems` miss the migrated row and insert a duplicate beside it.
 */
export function axesFor(brief: BriefPayload): BriefAxis[] {
  if (brief.axes.length > 0) return brief.axes;

  const out: BriefAxis[] = [];
  const variants = brief.matrix.variants ?? [];
  if (variants.length > 0) {
    out.push(
      briefAxis.parse({
        key: "variant",
        label: "Variant",
        values: variants.map((v) => ({ key: v.toLowerCase(), label: v })),
      }),
    );
  }
  const sequences = brief.matrix.sequences ?? [];
  if (sequences.length > 0) {
    out.push(
      briefAxis.parse({
        key: "sequence",
        label: "Sequence",
        values: sequences.map((seq, i) => ({
          key: seq,
          label: SEQUENCE_LABELS[seq] ?? seq,
          escalationIndex: i,
        })),
      }),
    );
  }
  return out;
}

const SEQUENCE_LABELS: Record<string, string> = {
  main: "Main",
  reminder_1: "Reminder 1",
  reminder_2: "Reminder 2",
};

export const axisKeysFor = (brief: BriefPayload): string[] =>
  axesFor(brief).map((a) => a.key);

/** Which axes one row of one block splits on. See field-registry. */
export const axesForField = (
  brief: BriefPayload,
  touchpoint: BriefTouchpoint,
  block: ChannelBlock,
  row: RowKey,
): string[] => resolveFieldAxes(axisKeysFor(brief), touchpoint, block, row);

/** Which axes a block's item grid needs — the union of its generated rows. */
export const axesForBlock = (
  brief: BriefPayload,
  touchpoint: BriefTouchpoint,
  block: ChannelBlock,
): string[] => resolveBlockAxes(axisKeysFor(brief), touchpoint, block);

/**
 * One thing the brief still needs before it can be approved.
 *
 * `anchor` is the DOM id of the control that fixes it, so the form can scroll
 * the reader to the field instead of naming it in a sentence.
 */
export type BriefGap = { id: string; label: string; anchor: string };

/**
 * The garbage-in guard. Generation and the details sign-off are both
 * blocked until this passes — an incomplete fact sheet is the root cause of
 * most downstream copy problems. Labels use the words on the screen.
 */
export function briefGaps(
  payload: BriefPayload,
  opts: CompletenessOptions = {},
): BriefGap[] {
  const gaps: BriefGap[] = [];
  const need = (id: string, label: string, anchor: string) =>
    gaps.push({ id, label, anchor });

  if (!payload.campaignName.trim())
    need("campaignName", "Campaign name", "field-campaignName");
  if (!payload.promotedAction.trim())
    need("promotedAction", "Promoted action", "field-promotedAction");
  if (!payload.mainTg.trim()) need("mainTg", "Target group", "field-mainTg");
  if (!payload.valueForTg.trim())
    need("valueForTg", "Value for the target group", "field-valueForTg");
  if (!payload.mainMessage.trim())
    need("mainMessage", "Main topic of an email", "field-mainMessage");
  if (!payload.templateKey.trim())
    need("templateKey", "Email template", "field-templateKey");

  // One link, keyed url_primary, is the landing page every CTA falls back to.
  // The reader sees "Landing page"; the key is an implementation detail.
  if (!payload.facts.urls.some((u) => u.key === "url_primary"))
    need("landing", "Landing page (main link)", "field-landing");

  /**
   * A coupon needs a price to make sense of it; a price does not need a coupon.
   *
   * The asymmetry is not a preference — it is what the real briefs do. Of the
   * three campaigns in docs/source-extracts/brief-examples/, only HeyPolo uses
   * a code (NORDVIP). Early Renewal and Upgrade are price-only: the discount is
   * applied to the plan, and both briefs say outright that the discount is not
   * to be mentioned. Requiring a coupon alongside a price would have blocked
   * two of the three from ever being signed off.
   */
  if (payload.facts.couponCode.trim() && !payload.facts.priceMonthly.trim())
    need(
      "priceMonthly",
      "Price per month (a coupon code is present)",
      "field-priceMonthly",
    );

  for (const label of structuralGaps(payload, opts))
    need(`structure:${label}`, label, "section-sends");

  return gaps;
}

/** The gap labels only — what callers that predate `briefGaps` expect. */
export function briefCompleteness(
  payload: BriefPayload,
  opts: CompletenessOptions = {},
): string[] {
  return briefGaps(payload, opts).map((g) => g.label);
}


/**
 * Gaps in the axes/touchpoints structure.
 *
 * Split out because these are the checks that grew with the touchpoint model,
 * and keeping them separate makes it obvious that the fact-sheet rules above
 * are unchanged.
 *
 * Character limits are deliberately absent: they warn at lint time and never
 * gate, because the approved source documents run over them.
 */
function structuralGaps(payload: BriefPayload, opts: CompletenessOptions = {}): string[] {
  const gaps: string[] = [];

  const axes = axesFor(payload);
  const axisKeys = new Set<string>();
  for (const axis of axes) {
    if (axisKeys.has(axis.key)) gaps.push(`Duplicate axis key "${axis.key}"`);
    axisKeys.add(axis.key);
    if (axis.values.length === 0)
      gaps.push(`Axis "${axis.label || axis.key}" has no values`);
    const valueKeys = new Set<string>();
    for (const value of axis.values) {
      if (valueKeys.has(value.key))
        gaps.push(`Duplicate value "${value.key}" on axis "${axis.key}"`);
      valueKeys.add(value.key);
    }
  }

  const touchpoints = touchpointsFor(payload);
  if (touchpoints.length === 0) {
    gaps.push("At least one send");
    return gaps;
  }

  const urlKeys = new Set(payload.facts.urls.map((u) => u.key));
  const touchpointKeys = new Set<string>();

  for (const tp of touchpoints) {
    const name = tp.name || tp.key;
    if (touchpointKeys.has(tp.key))
      gaps.push(`Duplicate touchpoint key "${tp.key}"`);
    touchpointKeys.add(tp.key);

    if (tp.blocks.length === 0) gaps.push(`Send "${name}" has no channels`);

    for (const ref of tp.axes ?? []) {
      if (!axisKeys.has(ref))
        gaps.push(`Send "${name}" refers to unknown axis "${ref}"`);
    }

    // A URL is referenced by key so a CTA can never point off the fact sheet.
    for (const ref of [tp.urlRef, ...tp.blocks.map((b) => b.fields.ctaUrl?.value ?? "")]) {
      if (ref && !urlKeys.has(ref))
        gaps.push(`Send "${name}" points at a link that is not in the fact sheet`);
    }

    const hasEmail = tp.blocks.some((b) => b.kind === "email");
    const template = tp.templateKey || payload.templateKey;
    if (hasEmail) {
      if (!template.trim()) gaps.push(`Send "${name}" has no email template`);
      else if (opts.knownTemplateKeys && !opts.knownTemplateKeys.includes(canonicalTemplateKey(template)))
        gaps.push(`Send "${name}" uses a template that is not installed ("${template}")`);
    }

    for (const block of tp.blocks) {
      for (const [row, field] of Object.entries(block.fields)) {
        for (const ref of field?.axes ?? []) {
          if (!axisKeys.has(ref))
            gaps.push(
              `Send "${name}" / ${block.kind} / ${row} refers to unknown axis "${ref}"`,
            );
        }
      }
    }
  }

  return gaps;
}

export type CompletenessOptions = {
  /** Passed by callers that can see the template registry; skipped otherwise. */
  knownTemplateKeys?: string[];
};

/**
 * Every string in the brief the AI is allowed to quote from. A resolved cell
 * fact sheet also carries the cell's own day count ("ends in 24 days"), which
 * is quotable in that cell and nowhere else.
 */
export function quotableValues(facts: BriefFacts & { daysBefore?: number | null }): string[] {
  return [
    facts.productName,
    facts.priceMonthly,
    facts.priceTotal,
    facts.couponCode,
    facts.vatNote,
    ...facts.offerWindowDays.map(String),
    ...(facts.daysBefore != null ? [String(facts.daysBefore)] : []),
    ...facts.urls.map((u) => u.url),
    ...facts.extra.map((e) => e.value),
  ].filter((s) => s.trim().length > 0);
}

/**
 * What "the structure changed" means, precisely.
 *
 * Not `JSON.stringify(axes, touchpoints)` — that includes every label, hint and
 * instruction, so renaming "Vertical A" to "Vertical A (control)" would void a
 * brief approval. The guide promises labels stay editable, and they must.
 *
 * What genuinely changes what an approval covered is the set of *cells*: which
 * touchpoints exist, which axis values they cross, which blocks each carries,
 * and which axes each row splits on. Those are the inputs to `expectedCells`.
 */
export function structuralFingerprint(b: BriefPayload): string {
  return JSON.stringify({
    axes: b.axes.map((a) => [a.key, a.values.map((v) => v.key)]),
    touchpoints: b.touchpoints.map((t) => [
      t.key,
      t.axes,
      t.blocks.map((bl) => [
        bl.kind,
        Object.entries(bl.fields ?? {})
          .map(([row, f]) => [row, f?.axes ?? null, f?.needed ?? true])
          .sort(),
      ]),
    ]),
  });
}
