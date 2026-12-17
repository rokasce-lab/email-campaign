/**
 * What the model returns. Deliberately not what the database stores.
 *
 * Three things fall out of that separation:
 *
 * 1. **Bare strings, not provenance objects.** The old contract had the model
 *    fill `CopyField` objects — `{text, source, status, locked, lastEditedBy}` —
 *    and then `applyAiProvenance` threw every one of those flags away and
 *    re-stamped them server-side. The model was paying tokens to guess fields
 *    that were always overwritten. Worse, one leaf was itself named `text`, so
 *    `bullets[].text` held an object rather than a string and needed a prose
 *    warning in the prompt to stop models getting it wrong. Bare strings delete
 *    that whole failure class.
 *
 * 2. **The model writes the email; the server derives the notifications.** The
 *    finished briefs show notification copy is taken from the email — push
 *    title from the subject, push body from the pre-header, modal title from
 *    the header. So the model is asked only for what cannot be copied, plus
 *    overrides for the cases where the email field will not fit. See
 *    `deriveNotification` in ./inflate.ts.
 *
 * 3. **Structured axis pairs, not a composed key.** The model states
 *    `[{axisId:"vertical", valueId:"b"}]` and the *server* canonicalises it.
 *    The old contract asked the model to reproduce a `variantKey` string, which
 *    is why the matcher had to fall back to case-insensitive comparison and a
 *    "if there's only one variant, assume it's this one" guess. A mismatch is
 *    now reported rather than guessed at.
 */
import { z } from "zod";

/** One axis coordinate. Ids are free-form strings; legal values are stated in the prompt. */
export const axisValueRef = z.object({
  axisId: z.string(),
  valueId: z.string(),
});

export const draftBullet = z.object({
  lead: z.string(),
  text: z.string(),
});

export const draftEmailBody = z.object({
  /** Brief rule: the opening sentence must state the main value. */
  opening: z.string(),
  paragraphs: z.array(z.string()).default([]),
  bullets: z.array(draftBullet).max(4).default([]),
  /** Must carry the price and coupon verbatim from this cell's fact sheet. */
  offerLine: z.string().default(""),
  closing: z.string().default(""),
  // No `signature`. It is library text; the server injects it. Asking the model
  // for it meant every later generation had to echo "Stay safe!\nThe NordVPN
  // team" byte-identically past the locked-field check, and one newline versus
  // two was a coin flip.
});

export const draftEmail = z.object({
  /** Up to three, so the reviewer picks rather than asks for a rewrite. */
  subjectOptions: z.array(z.string()).min(1).max(3),
  preheader: z.string(),
  header: z.string(),
  body: draftEmailBody,
  ctaLabel: z.string(),
  /** A key from the fact sheet — never a literal URL. */
  urlRef: z.string().default("url_primary"),
  /** An ID from the approved library — never free legal text. */
  disclaimerId: z.string().nullable().default(null),
  copyOnVisual: z.string().default(""),
});
export type DraftEmail = z.infer<typeof draftEmail>;

/**
 * Only what the email cannot supply.
 *
 * `modalBody` and `slideUpBody` have no mechanical source — they are
 * condensations, so the model must write them. Everything else is an override
 * that stays blank unless the derived value would not work in that place,
 * which in practice means the subject overflowing the push title limit.
 */
export const draftNotifications = z.object({
  /** The email body condensed to one short paragraph, offer included. */
  modalBody: z.string().default(""),
  /** The shortest useful form — one or two sentences. */
  slideUpBody: z.string().default(""),

  /* Overrides. Blank means "inherit from the email". */
  pushTitle: z.string().default(""),
  pushBody: z.string().default(""),
  modalTitle: z.string().default(""),
  modalCtaLabel: z.string().default(""),
  contentCardTitle: z.string().default(""),
  contentCardBody: z.string().default(""),
});
export type DraftNotifications = z.infer<typeof draftNotifications>;

/**
 * A note the copywriter sees next to the field it concerns.
 *
 * This is the "suggestions" half of the deliverable: the model's reasoning was
 * already being generated and then dropped on the floor.
 */
export const draftNote = z.object({
  /** Storage-side field path, or "" for a note about the whole cell. */
  fieldPath: z.string().default(""),
  kind: z
    .enum(["rationale", "alternative", "risk", "question"])
    .default("rationale"),
  text: z.string(),
});

export const draftCell = z.object({
  touchpointId: z.string(),
  axisValues: z.array(axisValueRef).default([]),
  /** One line naming the angle, so distinct variants can be checked as distinct. */
  angle: z.string().default(""),
  /** null when this cell's touchpoint has no email block. */
  email: draftEmail.nullable().default(null),
  notifications: draftNotifications.prefault({}),
  notes: z.array(draftNote).default([]),
});
export type DraftCell = z.infer<typeof draftCell>;

/** One chunk's worth of response. A campaign may take several. */
export const copyDraftPackage = z.object({
  cells: z.array(draftCell).min(1),
  rationale: z.string().default(""),
  changeNotes: z
    .array(
      z.object({
        touchpointId: z.string().default(""),
        fieldPath: z.string().default(""),
        text: z.string(),
      }),
    )
    .default([]),
});
export type CopyDraftPackage = z.infer<typeof copyDraftPackage>;
