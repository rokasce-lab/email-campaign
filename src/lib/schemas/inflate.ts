/**
 * Wire format -> storage format, and the derivation rules that go with it.
 *
 * Pure functions, no database, no config lookups — so the rules below can be
 * tested against the real briefs without standing anything up.
 *
 * ## Why notification copy is derived
 *
 * In docs/source-extracts/brief-examples/, the Upgrade-period pair shows the
 * relationship verbatim across both touchpoints:
 *
 *     PUSH title  == email Subject          MODAL title == email Header
 *     PUSH body   == email Pre-header       MODAL body  == condensed body
 *                                           SLIDE-UP    == shortest form
 *
 * But it is a default, not an equality. In Early Renewal touchpoint #1 the push
 * title is the *header* ("Renew early and save"), not the subject ("Renew early
 * and save — limited-time deal"), because the subject is 38 characters against
 * a declared 28-character limit. And the modal title there is neither — the
 * copywriter wrote a third thing.
 *
 * So: derive by default, fall back when the limit says the first choice will
 * not fit, and let the model override explicitly. Every derived leaf records
 * where it came from in `derivedFrom`, which is what lets it be recomputed when
 * a copywriter switches subject option — and what a human edit clears, because
 * clearing it is the override.
 */
import { copyPayload, type CopyField, type CopyPayload, type EmailCopy } from "./copy";
import type { BlockKind } from "./blocks";
import type { DraftEmail, DraftNotifications } from "./copy-draft";

export type ResolvedLimits = {
  titleLimit: number | null;
  bodyLimit: number | null;
};

const leaf = (
  text: string,
  source: CopyField["source"],
  derivedFrom: string | null = null,
): CopyField => ({
  text,
  source,
  status: "draft",
  locked: false,
  lastEditedBy: null,
  derivedFrom,
});

const ai = (text: string) => leaf(text, "ai");
const derived = (text: string, from: string) => leaf(text, "derived", from);
const blank = () => leaf("", "human");

/** Library text, locked: not something to reword per campaign. */
const library = (text: string): CopyField => ({
  ...leaf(text, "library"),
  locked: true,
});

/** The house sign-off, in the name the email is sent under; NordVPN's when the brief names no sender. */
export const houseSignature = (sender?: string): string => `Stay safe!\nThe ${sender?.trim() || "NordVPN"} team`;
export const HOUSE_SIGNATURE = houseSignature();

/* ----------------------------------------------------------------- email */

export function inflateEmail(
  draft: DraftEmail,
  opts: { signature?: string; previous?: EmailCopy | null } = {},
): EmailCopy {
  // A copywriter's subject choice survives a regeneration when the option
  // they chose comes back — by text, since the model may reorder the list.
  const chosenText = opts.previous?.subjectOptions[opts.previous.subjectChosen]?.text;
  const kept = chosenText ? draft.subjectOptions.indexOf(chosenText) : -1;
  return copyPayload.parse({
    channel: "email",
    subjectOptions: draft.subjectOptions.map(ai),
    subjectChosen: kept >= 0 ? kept : 0,
    preheader: ai(draft.preheader),
    header: ai(draft.header),
    body: {
      opening: ai(draft.body.opening),
      paragraphs: draft.body.paragraphs.map(ai),
      bullets: draft.body.bullets.map((b) => ({
        lead: ai(b.lead),
        text: ai(b.text),
      })),
      offerLine: ai(draft.body.offerLine),
      closing: ai(draft.body.closing),
      signature: library(opts.signature ?? HOUSE_SIGNATURE),
    },
    cta: { label: ai(draft.ctaLabel), urlRef: draft.urlRef || "url_primary" },
    disclaimerId: draft.disclaimerId,
    copyOnVisual: ai(draft.copyOnVisual),
  }) as EmailCopy;
}

/* ---------------------------------------------------------- notifications */

const fits = (text: string, limit: number | null): boolean =>
  limit == null || text.length <= limit;

/**
 * The push title fallback chain, taken straight from what the copywriter did:
 * the subject unless it overflows, then an explicit override, then the header
 * if that fits.
 *
 * Never truncates. Shipping a half sentence is worse than shipping a long one,
 * and the declared limits warn rather than block precisely because real
 * approved copy runs over them.
 */
function pushTitleFor(
  email: EmailCopy | null,
  notif: DraftNotifications,
  limits: ResolvedLimits,
): CopyField {
  if (notif.pushTitle.trim()) return ai(notif.pushTitle);
  if (!email) return blank();

  const chosen = email.subjectChosen ?? 0;
  const subject = email.subjectOptions[chosen]?.text ?? "";
  if (fits(subject, limits.titleLimit))
    return derived(subject, `subjectOptions.${chosen}`);

  const header = email.header.text;
  if (header && fits(header, limits.titleLimit)) return derived(header, "header");

  // Both overflow. Prefer the subject and let the warn lint say so.
  return derived(subject, `subjectOptions.${chosen}`);
}

/**
 * Build one notification block's payload from the email plus whatever the model
 * chose to override.
 *
 * `modalBody` and `slideUpBody` have no mechanical source, so a blank one
 * yields blank copy rather than a guess — the reviewer sees an empty field,
 * which is honest, instead of a paragraph nobody wrote.
 */
export function deriveNotification(args: {
  block: Exclude<BlockKind, "email">;
  email: EmailCopy | null;
  notif: DraftNotifications;
  limits: ResolvedLimits;
  urlRef?: string;
}): CopyPayload {
  const { block, email, notif, limits } = args;
  const urlRef = args.urlRef || email?.cta.urlRef || "url_primary";

  if (block === "push") {
    return copyPayload.parse({
      channel: "push",
      title: pushTitleFor(email, notif, limits),
      body: notif.pushBody.trim()
        ? ai(notif.pushBody)
        : email
          ? derived(email.preheader.text, "preheader")
          : blank(),
    });
  }

  if (block === "ucp_banner") {
    // Copy only, and the model has no field for it: the banner starts as the
    // email's header over its pre-header, for the copywriter to tighten.
    return copyPayload.parse({
      channel: "ucp_banner",
      title: email ? derived(email.header.text, "header") : blank(),
      body: email ? derived(email.preheader.text, "preheader") : blank(),
    });
  }

  if (block === "slide_up") {
    return copyPayload.parse({
      channel: "slide_up",
      body: notif.slideUpBody.trim() ? ai(notif.slideUpBody) : blank(),
      cta: { urlRef },
    });
  }

  // modal and content_card share every row; only the heading and the
  // retention-supplied Note differ, and the Note lives in the brief.
  const isCard = block === "content_card";
  const titleOverride = isCard
    ? notif.contentCardTitle || notif.modalTitle
    : notif.modalTitle;
  const bodyText = isCard
    ? notif.contentCardBody || notif.modalBody
    : notif.modalBody;

  return copyPayload.parse({
    channel: block,
    title: titleOverride.trim()
      ? ai(titleOverride)
      : email
        ? derived(email.header.text, "header")
        : blank(),
    // The condensed value proposition, without the offer — `offerLine` below
    // carries that, so grounding has a structured field to check and the modal
    // does not state the price twice.
    bodyParagraphs: bodyText.trim() ? [ai(bodyText)] : [],
    bullets: [],
    offerLine: email
      ? derived(email.body.offerLine.text, "body.offerLine")
      : blank(),
    extraText: blank(),
    cta: {
      label: notif.modalCtaLabel.trim()
        ? ai(notif.modalCtaLabel)
        : email
          ? derived(email.cta.label.text, "cta.label")
          : blank(),
      urlRef,
    },
  });
}

/* -------------------------------------------------------------- exemplars */

/**
 * Storage -> wire, for the few-shot exemplar block.
 *
 * Without this the cached exemplars would show the model `CopyField` objects —
 * teaching it the very shape the wire format exists to avoid.
 */
export function toWire(payload: CopyPayload): unknown {
  const t = (f: { text: string } | undefined) => f?.text ?? "";

  if (payload.channel === "email") {
    return {
      subjectOptions: payload.subjectOptions.map((f) => f.text),
      preheader: t(payload.preheader),
      header: t(payload.header),
      body: {
        opening: t(payload.body.opening),
        paragraphs: payload.body.paragraphs.map((f) => f.text),
        bullets: payload.body.bullets.map((b) => ({
          lead: t(b.lead),
          text: t(b.text),
        })),
        offerLine: t(payload.body.offerLine),
        closing: t(payload.body.closing),
      },
      ctaLabel: t(payload.cta.label),
      urlRef: payload.cta.urlRef,
      disclaimerId: payload.disclaimerId,
      copyOnVisual: t(payload.copyOnVisual),
    };
  }

  if (payload.channel === "push" || payload.channel === "mini_inapp") {
    return { pushTitle: t(payload.title), pushBody: t(payload.body) };
  }

  if (payload.channel === "slide_up") {
    return { slideUpBody: t(payload.body) };
  }

  if (payload.channel === "ucp_banner") {
    return { header: t(payload.title), body: t(payload.body) };
  }

  // modal, content_card, and the legacy maxi_inapp
  const paragraphs =
    "bodyParagraphs" in payload
      ? payload.bodyParagraphs.map((f) => f.text).join("\n\n")
      : "";
  return {
    modalTitle: "title" in payload ? t(payload.title) : "",
    modalBody: paragraphs,
    modalCtaLabel: "cta" in payload ? t(payload.cta.label) : "",
  };
}
