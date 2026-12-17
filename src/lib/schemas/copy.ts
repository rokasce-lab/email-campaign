/**
 * The copy contract. One definition used by three consumers: the tRPC API,
 * the SQLite payload columns, and (when enabled) the Claude structured output.
 *
 * Shape follows the real copywriter deliverable in
 * docs/source-extracts/copywriter-result-heypolo.txt — A/B angles, each with
 * main + reminder 1 + reminder 2, across email / push / mini / maxi in-app.
 *
 * Every leaf is a CopyField rather than a bare string. That is what powers the
 * revision loop, field locking, provenance, and the audit trail.
 */
import { z } from "zod";

export const REASON_CODES = [
  "tone",
  "too_salesy",
  "length",
  "factual",
  "structure",
  "angle",
  "legal",
  "other",
] as const;

export const CHANNELS = ["email", "push", "mini_inapp", "maxi_inapp"] as const;
export const SEQUENCES = ["main", "reminder_1", "reminder_2"] as const;

export const lintFinding = z.object({
  rule: z.string(),
  level: z.enum(["warn", "fail"]),
  detail: z.string(),
  fieldPath: z.string().optional(),
  /** Offending substring, so the UI can highlight it rather than just complain. */
  span: z.string().optional(),
  /**
   * Set when a named person overrode this blocking finding on its campaign
   * (server/guardrails/exceptions.ts). It then reads as a warning and holds
   * nothing, until the field's text changes.
   */
  override: z.object({ id: z.string(), by: z.string(), reason: z.string(), at: z.string() }).optional(),
  /** A team check's good example from its page, shown beside the finding so the fix is in sight. */
  example: z.string().optional(),
  /**
   * Set when a named person dismissed this warning on its campaign, with an
   * optional reason (empty when none was given). It still reads as a warning,
   * marked as seen, until the field's text changes.
   */
  dismissed: z.object({ id: z.string(), by: z.string(), reason: z.string(), at: z.string() }).optional(),
});
export type LintFinding = z.infer<typeof lintFinding>;

/**
 * Which finding an override or a dismissal is for: its offending words, or its
 * detail when it names none. Two findings of one rule on one field differ
 * here, so setting one aside leaves the other, and a finding the fact sheet
 * changes into another is a new one.
 */
export const findingKey = (f: Pick<LintFinding, "span" | "detail">): string => f.span ?? f.detail;

export const copyField = z.object({
  text: z.string(),
  /**
   * "derived" marks copy the server built from another field rather than the
   * model writing it — a push title taken from the email subject, say. It is
   * distinct from "ai" because it can be recomputed: see `derivedFrom`.
   */
  source: z
    .enum(["ai", "human", "library", "verbatim", "derived"])
    .default("human"),
  status: z.enum(["draft", "edited", "approved", "stale"]).default("draft"),
  /**
   * A locked field is ground truth: AI revisions receive it and must return it
   * byte-identical (see server/ai/lock-and-verify.ts). Human edits auto-lock.
   */
  locked: z.boolean().default(false),
  lastEditedBy: z.string().nullable().default(null),
  /**
   * For a derived field, the path it was derived from (e.g.
   * "subjectOptions.0"). Kept so the value can be recomputed when its source
   * changes — a copywriter switching subject option must not leave the push
   * title quoting the option they rejected. Cleared when a human edits the
   * field, which is what records the override.
   */
  derivedFrom: z.string().nullable().default(null),
});
export type CopyField = z.infer<typeof copyField>;

export const field = (): z.ZodDefault<typeof copyField> =>
  copyField.default({
    text: "",
    source: "human",
    status: "draft",
    locked: false,
    lastEditedBy: null,
    derivedFrom: null,
  });

/* ------------------------------------------------------------------- email */

export const emailBody = z.object({
  /** Brief rule: the opening sentence must state the main value. */
  opening: field(),
  paragraphs: z.array(copyField).default([]),
  bullets: z
    .array(z.object({ lead: copyField, text: copyField }))
    .max(4)
    .default([]),
  /** Must embed the coupon code and price verbatim from the brief facts. */
  offerLine: field(),
  closing: field(),
  signature: field(),
});

export const emailCopy = z.object({
  channel: z.literal("email"),
  /** Three options is cheap to produce and high-leverage for the reviewer. */
  subjectOptions: z.array(copyField).min(1).max(3),
  subjectChosen: z.number().int().min(0).default(0),
  preheader: field(),
  header: field(),
  body: emailBody,
  cta: z.object({ label: field(), urlRef: z.string().default("url_primary") }),
  /** ID only — disclaimer text is resolved from the library at assembly time. */
  disclaimerId: z.string().nullable().default(null),
  copyOnVisual: field(),
});

/* ----------------------------------------------------------- notifications */

export const shortCopy = z.object({
  channel: z.enum(["push", "mini_inapp", "ucp_banner"]),
  title: field(),
  body: field(),
});

export const maxiInAppCopy = z.object({
  channel: z.literal("maxi_inapp"),
  title: field(),
  bodyParagraphs: z.array(copyField).default([]),
  bullets: z.array(copyField).default([]),
  offerLine: field(),
  cta: z.object({ label: field(), urlRef: z.string().default("url_primary") }),
  /** Reminders render as slide-ups rather than modals. */
  slideUp: field(),
});

/**
 * The modal block, as the source documents actually lay it out: Title/Header,
 * Body, Modal extra text, CTA name, CTA URL.
 *
 * This is `maxiInAppCopy` with two corrections. `slideUp` is gone — the source
 * gives SLIDE-UP its own table with its own CTA URL row, so it is a block, not
 * a field in here. And `extraText` is added, which the old shape had nowhere to
 * put.
 */
export const modalCopy = z.object({
  channel: z.literal("modal"),
  title: field(),
  bodyParagraphs: z.array(copyField).default([]),
  bullets: z.array(copyField).default([]),
  offerLine: field(),
  /** Retention-supplied; blank in every source example so far. */
  extraText: field(),
  cta: z.object({ label: field(), urlRef: z.string().default("url_primary") }),
});

/**
 * "CONTENT CARD for the whole period" — identical rows to the modal, plus
 * retention's free-text Note. Kept as its own member rather than a flag,
 * because it is a separate table with its own heading in the brief and a
 * separate item in the grid.
 */
export const contentCardCopy = modalCopy.extend({
  channel: z.literal("content_card"),
});

/** SLIDE-UP: Body and CTA URL. No title, no CTA label — see the source tables. */
export const slideUpCopy = z.object({
  channel: z.literal("slide_up"),
  body: field(),
  cta: z.object({ urlRef: z.string().default("url_primary") }),
});

/**
 * Payload of one content_versions row — one touchpoint × variant × block.
 *
 * `mini_inapp` and `maxi_inapp` are retained as legacy members so rows written
 * before the touchpoint model still parse. The migration in
 * drizzle/0003_* rewrites them; nothing new is ever written with them.
 */
export const copyPayload = z.discriminatedUnion("channel", [
  emailCopy,
  shortCopy.extend({ channel: z.literal("push") }),
  modalCopy,
  slideUpCopy,
  contentCardCopy,
  // The mind map's "UCP banner (copy only)": a header and a body message.
  shortCopy.extend({ channel: z.literal("ucp_banner") }),
  shortCopy.extend({ channel: z.literal("mini_inapp") }),
  maxiInAppCopy,
]);
export type CopyPayload = z.infer<typeof copyPayload>;
export type EmailCopy = z.infer<typeof emailCopy>;
export type ModalCopy = z.infer<typeof modalCopy>;
export type SlideUpCopy = z.infer<typeof slideUpCopy>;
export type ContentCardCopy = z.infer<typeof contentCardCopy>;

/* ---------------------------------------------- the AI generation envelope */

/**
 * What the model returns in one call: every variant × sequence × channel the
 * campaign asked for. The server splits it into per-item content_versions.
 */
export const copyPackage = z.object({
  variants: z.array(
    z.object({
      variantKey: z.string(),
      angle: z.string(),
      items: z.array(
        z.object({
          channel: z.enum(CHANNELS),
          sequence: z.enum(SEQUENCES),
          payload: copyPayload,
        }),
      ),
    }),
  ),
  rationale: z.string().default(""),
  changeNotes: z.array(z.string()).default([]),
});
export type CopyPackage = z.infer<typeof copyPackage>;

/** Walks every CopyField in a payload, yielding its JSON path. */
export function walkFields(
  payload: unknown,
  path: string[] = [],
): Array<{ path: string; field: CopyField }> {
  const out: Array<{ path: string; field: CopyField }> = [];
  if (payload === null || typeof payload !== "object") return out;

  const obj = payload as Record<string, unknown>;
  if (typeof obj.text === "string" && "source" in obj && "locked" in obj) {
    out.push({ path: path.join("."), field: obj as unknown as CopyField });
    return out;
  }
  for (const [key, value] of Object.entries(obj)) {
    if (Array.isArray(value)) {
      value.forEach((v, i) => out.push(...walkFields(v, [...path, key, String(i)])));
    } else if (value && typeof value === "object") {
      out.push(...walkFields(value, [...path, key]));
    }
  }
  return out;
}

/** Reads a CopyField by JSON path, for comment anchoring and lock checks. */
export function fieldAt(payload: unknown, path: string): CopyField | undefined {
  return walkFields(payload).find((f) => f.path === path)?.field;
}
