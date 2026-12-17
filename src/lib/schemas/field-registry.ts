/**
 * The closed set of brief rows, and who fills each one.
 *
 * Every table row in docs/source-extracts/brief-examples/ is one of these
 * fourteen keys. This is a registry, not a form builder: the source documents
 * are a fixed vocabulary that has not changed across three campaigns and two
 * quarters, and treating it as open-ended would buy nothing and lose the
 * per-row rules below.
 *
 * `filledBy` is the field-split contract, read straight off the diff between
 * each `Pre-copywriters <name>.md` and its finished counterpart:
 *   - "retention"  — present in the pre-copywriter file; the brief supplies it
 *   - "copywriter" — the delta between the pair; this is what generation writes
 *
 * `disclaimer` is the one genuinely dual row. Retention pre-filled it in Early
 * Renewal and Upgrade; in HeyPolo the copywriter chose from the approved list.
 * It is marked "retention" because the brief owns the field, and generation
 * falls back to picking a library ID only when it is left blank.
 */
import { BLOCK_KINDS, type BlockKind } from "./blocks";

export const ROW_KEYS = [
  // email rows
  "subject",
  "preheader",
  "template",
  "header",
  "emailBody",
  "disclaimer",
  "url",
  "copyOnVisual",
  // notification rows
  "title",
  "body",
  "modalExtraText",
  "ctaName",
  "ctaUrl",
  "note",
] as const;
export type RowKey = (typeof ROW_KEYS)[number];

/** Which limit field on the block, if any, fills this row's `(up to N)` blank. */
export type LimitField = "titleLimit" | "bodyLimit";

export type RowSpec = {
  key: RowKey;
  /** The heading, WITHOUT any character-limit parenthetical. */
  labelBase: string;
  /** The guidance that trails the bold label in the source documents. */
  hint: string;
  /**
   * null      — this row never carries a limit parenthetical.
   * otherwise — a template whose `{n}` is the block's declared limit. While the
   *             limit is still blank it renders the literal "x", exactly as the
   *             source reads: "(up to x symbols)".
   */
  limitSuffix: string | null;
  limitField: LimitField | null;
  filledBy: "retention" | "copywriter";
  /**
   * Default per-axis behaviour.
   *   "all"  — splits on every axis the touchpoint declares
   *   "none" — single-valued; emit no axis labels in this cell
   * A brief may narrow this per field; see `axesForField`.
   */
  axisDefault: "all" | "none";
  /** Dot path inside this block's CopyPayload. null = the row lives in the brief only. */
  copyPath: string | null;
  /**
   * The row label verbatim from the source documents, for traceability when
   * someone asks "where did this come from". Never rendered — the label a
   * reader sees is built from `labelBase` + `limitSuffix`.
   */
  sourceLabel: string;
};

const TEMPLATE_LIST =
  "https://docs.google.com/presentation/d/1bh-iX3v22uTkVMAgoNFE4-dBSIABt5BMfeguXeyETuI/edit#slide=id.g1ef4c03e9c2_0_27";
const DISCLAIMER_LIST =
  "https://docs.google.com/presentation/d/1bh-iX3v22uTkVMAgoNFE4-dBSIABt5BMfeguXeyETuI/edit#slide=id.g1ef4c03e9c2_0_12";
const DEEPLINKS =
  "https://nordsec.atlassian.net/wiki/spaces/EN/pages/12005743070/Deeplinks";

const SYMBOL_SUFFIX = "(up to {n} symbols)";

/* ------------------------------------------------------------------- email */

const EMAIL_ROWS: RowSpec[] = [
  {
    key: "subject",
    labelBase: "Subject",
    hint: "clearly communicate the same main value",
    limitSuffix: null,
    limitField: null,
    filledBy: "copywriter",
    axisDefault: "all",
    copyPath: "subjectOptions",
    sourceLabel: "**Subject**clearly communicate the same main value",
  },
  {
    key: "preheader",
    labelBase: "Pre-header",
    hint: "could be promoted action / feature / product.",
    limitSuffix: null,
    limitField: null,
    filledBy: "copywriter",
    axisDefault: "all",
    copyPath: "preheader",
    // The stray "g/" is a typo carried by five of the six source files;
    // HeyPolo's B section has the clean form. Kept verbatim on purpose.
    sourceLabel: "**Pre-header** could be promoted action g/ feature / product.",
  },
  {
    key: "template",
    labelBase: "Template",
    hint: "choose from this list",
    limitSuffix: null,
    limitField: null,
    filledBy: "retention",
    axisDefault: "none",
    copyPath: null,
    sourceLabel: `**Template:** choose from this [list](${TEMPLATE_LIST}).`,
  },
  {
    key: "header",
    labelBase: "Header",
    hint: "clearly communicate the same main value",
    limitSuffix: null,
    limitField: null,
    filledBy: "copywriter",
    axisDefault: "all",
    copyPath: "header",
    sourceLabel: "**Header:** clearly communicate the same main value",
  },
  {
    key: "emailBody",
    labelBase: "Email body & CTA",
    hint: "clearly explain the same main value in an opening sentence.",
    limitSuffix: null,
    limitField: null,
    filledBy: "copywriter",
    axisDefault: "all",
    copyPath: "body",
    // Early Renewal and Upgrade write "Email body"; HeyPolo writes
    // "Email body & CTA". Same row, and the CTA label lives in it either way.
    sourceLabel:
      "**Email body**: clearly explain the same main value in an opening sentence.",
  },
  {
    key: "disclaimer",
    labelBase: "Disclaimer / Note",
    hint: "Copy paste from this list. Otherwise leave the box blank.",
    limitSuffix: null,
    limitField: null,
    filledBy: "retention",
    axisDefault: "none",
    copyPath: "disclaimerId",
    sourceLabel: `**Disclaimer / Note** *Copy paste from this [list](${DISCLAIMER_LIST}). Otherwise leave the box blank.*`,
  },
  {
    key: "url",
    labelBase: "URL",
    hint: "",
    limitSuffix: null,
    limitField: null,
    filledBy: "retention",
    axisDefault: "none",
    copyPath: "cta.urlRef",
    sourceLabel: "**URL**",
  },
  {
    key: "copyOnVisual",
    labelBase: "Copy on visual",
    hint: "if needed",
    limitSuffix: null,
    limitField: null,
    filledBy: "copywriter",
    axisDefault: "all",
    copyPath: "copyOnVisual",
    sourceLabel: "**Copy on visual** if needed",
  },
];

/* ------------------------------------------------------------------- push */

const PUSH_ROWS: RowSpec[] = [
  {
    key: "title",
    labelBase: "Title/Header",
    hint: "",
    limitSuffix: SYMBOL_SUFFIX,
    limitField: "titleLimit",
    filledBy: "copywriter",
    axisDefault: "all",
    copyPath: "title",
    sourceLabel: "**Title/Header** (up to 28 symbols)",
  },
  {
    key: "body",
    labelBase: "Body",
    hint: "The sentence must end with a period or exclamation point.",
    limitSuffix: SYMBOL_SUFFIX,
    limitField: "bodyLimit",
    filledBy: "copywriter",
    axisDefault: "all",
    copyPath: "body",
    sourceLabel:
      "**Body** (up to 38 symbols)The sentence must end with a period or exclamation point.",
  },
];

/* ----------------------------------------------------- modal / content card */

const modalRows = (): RowSpec[] => [
  {
    key: "title",
    labelBase: "Title/Header",
    hint: "",
    limitSuffix: SYMBOL_SUFFIX,
    limitField: "titleLimit",
    filledBy: "copywriter",
    axisDefault: "all",
    copyPath: "title",
    sourceLabel: "**Title/Header** (up to x symbols)",
  },
  {
    key: "body",
    labelBase: "Body",
    hint: "",
    limitSuffix: SYMBOL_SUFFIX,
    limitField: "bodyLimit",
    filledBy: "copywriter",
    axisDefault: "all",
    // A modal body is a paragraph list in storage, unlike push and slide-up
    // which hold a single field. Getting this wrong renders the column empty.
    copyPath: "bodyParagraphs",
    sourceLabel: "**Body** (up to x symbols)",
  },
  {
    key: "modalExtraText",
    labelBase: "Modal extra text",
    hint: "",
    limitSuffix: null,
    limitField: null,
    filledBy: "retention",
    axisDefault: "none",
    copyPath: "extraText",
    sourceLabel: "**Modal extra text**",
  },
  {
    key: "ctaName",
    labelBase: "CTA name",
    hint: "",
    limitSuffix: null,
    limitField: null,
    filledBy: "copywriter",
    axisDefault: "none",
    copyPath: "cta.label",
    sourceLabel: "**CTA name** ",
  },
  {
    key: "ctaUrl",
    labelBase: "CTA URL",
    hint: "Deeplinks",
    limitSuffix: null,
    limitField: null,
    filledBy: "retention",
    axisDefault: "none",
    copyPath: "cta.urlRef",
    sourceLabel: `**CTA URL***[Deeplinks*](${DEEPLINKS})`,
  },
];

/** Content card is a modal plus retention's free-text "Note" row. */
const CONTENT_CARD_ROWS: RowSpec[] = [
  ...modalRows(),
  {
    key: "note",
    labelBase: "Note",
    hint: "",
    limitSuffix: null,
    limitField: null,
    filledBy: "retention",
    axisDefault: "none",
    copyPath: null,
    sourceLabel: "**Note** ",
  },
];

/** Slide-up is Body + CTA URL only — no title row in any source table. */
const SLIDE_UP_ROWS: RowSpec[] = [
  {
    key: "body",
    labelBase: "Body",
    hint: "",
    limitSuffix: SYMBOL_SUFFIX,
    limitField: "bodyLimit",
    filledBy: "copywriter",
    axisDefault: "all",
    copyPath: "body",
    sourceLabel: "**Body** (up to x symbols)",
  },
  {
    key: "ctaUrl",
    labelBase: "CTA URL",
    hint: "Deeplinks",
    limitSuffix: null,
    limitField: null,
    filledBy: "retention",
    axisDefault: "none",
    copyPath: "cta.urlRef",
    sourceLabel: `**CTA URL***[Deeplinks*](${DEEPLINKS})`,
  },
];

/**
 * UCP banner is copy only: the mind map lists a header and a body message and
 * nothing else. No source brief carries the table, so the labels are the map's.
 */
const UCP_BANNER_ROWS: RowSpec[] = [
  {
    key: "title",
    labelBase: "Header",
    hint: "",
    limitSuffix: SYMBOL_SUFFIX,
    limitField: "titleLimit",
    filledBy: "copywriter",
    axisDefault: "all",
    copyPath: "title",
    sourceLabel: "**Header** (up to x symbols)",
  },
  {
    key: "body",
    labelBase: "Body message",
    hint: "",
    limitSuffix: SYMBOL_SUFFIX,
    limitField: "bodyLimit",
    filledBy: "copywriter",
    axisDefault: "all",
    copyPath: "body",
    sourceLabel: "**Body message** (up to x symbols)",
  },
];

export const BLOCK_ROWS: Record<BlockKind, RowSpec[]> = {
  email: EMAIL_ROWS,
  push: PUSH_ROWS,
  modal: modalRows(),
  slide_up: SLIDE_UP_ROWS,
  content_card: CONTENT_CARD_ROWS,
  ucp_banner: UCP_BANNER_ROWS,
};

export const rowSpec = (block: BlockKind, row: RowKey): RowSpec | undefined =>
  BLOCK_ROWS[block].find((r) => r.key === row);

/** The rows generation is responsible for — the copywriter's half. */
export const generatedRows = (block: BlockKind): RowSpec[] =>
  BLOCK_ROWS[block].filter((r) => r.filledBy === "copywriter");

/** Default character limits, from the labels the source documents ship with. */
export const DEFAULT_BLOCK_LIMITS: Record<
  BlockKind,
  { titleLimit: number | null; bodyLimit: number | null }
> = {
  email: { titleLimit: null, bodyLimit: null },
  // The only two the template states outright.
  push: { titleLimit: 28, bodyLimit: 38 },
  // "(up to x symbols)" is a blank the retention person fills in.
  modal: { titleLimit: null, bodyLimit: null },
  slide_up: { titleLimit: null, bodyLimit: null },
  content_card: { titleLimit: null, bodyLimit: null },
  ucp_banner: { titleLimit: null, bodyLimit: null },
};

/* --------------------------------------------------------------- resolvers */

/**
 * Structural stand-ins for the brief shapes. Declared here rather than imported
 * so this module stays free of a runtime dependency on brief.ts, which imports
 * ROW_KEYS from here.
 */
export type FieldLike = {
  value?: string;
  axes?: string[] | null;
  needed?: boolean;
};
export type BlockLike = {
  kind: BlockKind;
  titleLimit?: number | null;
  bodyLimit?: number | null;
  fields?: Partial<Record<RowKey, FieldLike>>;
};
export type TouchpointLike = { axes?: string[] | null };

/**
 * Which axes a single row splits on.
 *
 * This is the rule Early Renewal states in prose and the copywriter honoured:
 * "prepare the subjects, preheaders and headers without prices. And only have
 * DP and nonDP versions in the email body." One touchpoint therefore needs all
 * three answers at once — subject ["vertical"], email body
 * ["vertical","pricing"], template []. Left in prose, a renderer emits
 * "Main / DP" labels into cells that must not have them.
 *
 * Resolution order: explicit field override, then the registry default, then
 * whatever the touchpoint declares, then every axis in the campaign.
 */
export function axesForField(
  allAxisKeys: string[],
  touchpoint: TouchpointLike,
  block: BlockLike,
  row: RowKey,
): string[] {
  const override = block.fields?.[row]?.axes;
  const scope = touchpoint.axes ?? allAxisKeys;
  // null means "not specified" and must stay distinct from [] ("no split").
  if (override != null) return override.filter((k) => scope.includes(k));
  const spec = rowSpec(block.kind, row);
  if (spec?.axisDefault === "none") return [];
  return scope.slice();
}

/**
 * The axes a block's grid needs: the union across its generated rows.
 *
 * Union rather than intersection because a coarser row still has to render
 * somewhere. Early Renewal's email block unions ["vertical"] (subject) with
 * ["vertical","pricing"] (body) to four cells; the subject then renders once
 * and fans out across the pricing siblings, which is exactly how it appears in
 * the source document — once, not twice.
 */
export function axesForBlock(
  allAxisKeys: string[],
  touchpoint: TouchpointLike,
  block: BlockLike,
): string[] {
  const used = new Set<string>();
  for (const spec of generatedRows(block.kind)) {
    for (const key of axesForField(allAxisKeys, touchpoint, block, spec.key)) {
      used.add(key);
    }
  }
  // Preserve declared order rather than Set insertion order.
  return allAxisKeys.filter((k) => used.has(k));
}

/** "Title/Header (up to 28 symbols)" — or "(up to x symbols)" while unset. */
export function renderLabel(spec: RowSpec, block?: BlockLike): string {
  if (!spec.limitSuffix || !spec.limitField) return spec.labelBase;
  const declared = block?.[spec.limitField];
  const n =
    declared ?? DEFAULT_BLOCK_LIMITS[block?.kind ?? "modal"][spec.limitField];
  return `${spec.labelBase} ${spec.limitSuffix.replace("{n}", n == null ? "x" : String(n))}`;
}

export { BLOCK_KINDS };
