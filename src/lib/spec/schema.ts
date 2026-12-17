import { z } from "zod";
import { currentImagePlacement, IMAGE_PLACEMENTS, LEGACY_SPEC_TEMPLATES, TEXT_STYLES } from "@/lib/email-layout";

export const SPEC_CHANNELS = [
  "email",
  "push",
  "modal",
  "slide_up",
  "content_card",
  "ucp_banner",
] as const;
export type Channel = (typeof SPEC_CHANNELS)[number];

export const CHANNEL_LABELS: Record<Channel, string> = {
  email: "Email",
  push: "Push message",
  modal: "Modal/Fullscreen",
  slide_up: "Slide-up",
  content_card: "Content card",
  ucp_banner: "UCP banner",
};

/**
 * The channels a spec ticks, in the order the app lists them. Every channel
 * gets copy, a preview, a review and output, but all except Email are written
 * from the email of the same send (a push title is its subject until someone
 * edits it), so without Email this is empty.
 */
export const builtChannelsOf = (spec: { details: { channels: Channel[] } }): Channel[] =>
  spec.details.channels.includes("email")
    ? SPEC_CHANNELS.filter((c) => spec.details.channels.includes(c))
    : [];

/**
 * Why a campaign has nothing to preview or output, or null when it has. A
 * campaign made before the mind-map form has no spec and is always email.
 */
export const nothingBuilt = (spec: { details: { channels: Channel[] } } | null): string | null =>
  !spec || spec.details.channels.includes("email")
    ? null
    : "Every other channel is written from the email of its send; this campaign has no Email ticked.";

/** "" means nothing picked yet, so a draft saves before every choice is made. */
export const optionWithOther = <const T extends readonly [string, ...string[]]>(
  options: T,
) =>
  z.object({
    choice: z
      .enum([...options, "other", ""] as [...T, "other", ""])
      .default("" as never),
    other: z.string().default(""),
  });

/**
 * A pick the mind map leaves optional: left empty, never "None". Specs saved
 * while a "None" option existed stored it as the choice; it reads as no pick.
 */
const optionalChoice = <const T extends readonly [string, ...string[]]>(options: T) =>
  z.preprocess(
    (v) =>
      v && typeof v === "object" && (v as { choice?: unknown }).choice === "none"
        ? { ...v, choice: "" }
        : v,
    optionWithOther(options),
  );

/**
 * The single template pick the form had before text style and image were two
 * choices. The knowledge hub's campaign types still name one; each maps to a
 * text style and an image (LEGACY_SPEC_TEMPLATES).
 */
export const EMAIL_TEMPLATES = [
  "standard_with_image",
  "standard_no_image",
  "standard_bullets",
  "spot_image",
] as const;
export const BADGES = ["personal_offer", "black_friday"] as const;
/**
 * The badge pick that says the email goes without one, whatever the team's
 * pages set as the product's default badge. Kept as such, so it is not read as
 * no pick; specs saved while an earlier "None" option existed stored the same.
 */
export const NO_BADGE = "none";
export const DISCLAIMERS = ["currency", "x_sell", "subscription_time"] as const;
export const MESSAGE_TYPES = ["transactional", "marketing"] as const;
export const MARKETING_KINDS = ["deal"] as const;
export const SENDERS = ["nordvpn", "nordpass"] as const;
export const OFFER_DURATIONS = ["five_days", "three_days"] as const;
/** The team's types of email visual, from their email visuals guide. */
export const EMAIL_VISUALS = [
  "icons",
  "spot_illustration",
  "standard_illustration",
  "animated_gif",
  "mixed_illustration_photo",
] as const;
/** Email visual choices the form offered before the team's types. Stored specs still hold them. */
export const RETIRED_EMAIL_VISUALS = [
  "standard_size",
  "signature_photo",
  "email_icons",
] as const;
export const CARD_VISUALS = ["standard", "image_only"] as const;

const text = () => z.string().default("");

/**
 * A spec saved before the two choices holds `template: { choice, other }`.
 * It reads as the text style and image that template was, and an Other
 * template's words are kept as a note.
 */
function fromSingleTemplatePick(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || !("template" in raw)) return raw;
  const { template, ...rest } = raw as { template?: { choice?: unknown; other?: unknown } } & Record<string, unknown>;
  if ("text" in rest || "image" in rest) return rest;
  const layout = LEGACY_SPEC_TEMPLATES[String(template?.choice ?? "")];
  const note = template?.choice === "other" && typeof template.other === "string" ? template.other.trim() : "";
  return { ...rest, ...(layout && { text: layout.text, image: layout.image }), ...(note && { templateNote: note }) };
}

/** A spec saved with a retired image placement reads as the one that replaced it. */
function retiredImageRead(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || !("image" in raw) || typeof raw.image !== "string") return raw;
  return { ...raw, image: currentImagePlacement(raw.image) };
}

const deal = z.object({
  contentBlockName: text(),
  planName: text(),
  priceMonthly: text(),
  priceTotal: text(),
  dpText: text(),
  percent: text(),
  couponCode: text(),
  /**
   * Braze Liquid variable names, without braces, that the content block
   * defines. "" in the schema so specs saved before these fields parse;
   * `blankSpec` prefills the names the real export uses.
   */
  liquidPriceMonthly: text(),
  liquidPriceTotal: text(),
  /** The plan's discount, such as `price_2y_basic_discount`. Set by the plan pick; the copy keeps the percent as written. */
  liquidDiscount: text(),
  liquidLink: text(),
});

export const campaignDetails = z.object({
  jiraKey: z.string().trim().default(""),
  campaignName: text(),
  promotedAction: text(),
  mainTg: text(),
  mainTopic: text(),
  deal: deal.prefault({}),
  ctaUrl: text(),
  emailTemplate: z
    .preprocess(
      (raw) => retiredImageRead(fromSingleTemplatePick(raw)),
      z.object({
        text: z.enum(["", ...TEXT_STYLES]).default(""),
        image: z.enum(["", ...IMAGE_PLACEMENTS]).default(""),
        imageLocation: text(),
        badge: optionWithOther([NO_BADGE, ...BADGES]).prefault({}),
        /** What the requester typed for an Other template, before the two choices; kept for the brief. */
        templateNote: text(),
        /**
         * null: the template is the text style and image above. A string: the team's
         * Other, described in it. Specs saved before Other existed read as null.
         */
        otherTemplate: z.string().nullable().default(null),
      }),
    )
    .prefault({}),
  otherElements: text(),
  /** Links the copy may put in its text, such as the terms. Rows are kept as typed; `specLinksOf` reads them. */
  links: z.array(z.object({ label: text(), url: text() })).default([]),
  disclaimer: optionalChoice(DISCLAIMERS).prefault({}),
  messageType: z.enum(["", ...MESSAGE_TYPES]).default(""),
  /** What a Marketing email is: a deal, or Other for one without pricing. Empty in older specs, which read as a deal. */
  marketingType: optionWithOther(MARKETING_KINDS).prefault({}),
  sender: optionWithOther(SENDERS).prefault({}),
  offerDuration: optionalChoice(OFFER_DURATIONS).prefault({}),
  contentBlock: z.object({ offerDuration: text(), footer: text() }).prefault({}),
  channels: z
    .array(z.enum(SPEC_CHANNELS))
    .default([])
    .refine((c) => new Set(c).size === c.length, "channels must be unique"),
});
export type CampaignDetails = z.infer<typeof campaignDetails>;

const references = () => z.array(z.string()).default([]);
/** The message goes out without a visual ("No visual needed" in step 2). Absent in older specs, so false. */
const noVisual = () => z.boolean().default(false);

export const channelVisuals = {
  email: z.object({
    requirement: optionWithOther([...EMAIL_VISUALS, ...RETIRED_EMAIL_VISUALS]).prefault({}),
    description: text(),
    references: references(),
  }),
  modal: z.object({
    requirement: optionWithOther(CARD_VISUALS).prefault({}),
    description: text(),
    references: references(),
    noVisual: noVisual(),
  }),
  content_card: z.object({
    requirement: optionWithOther(CARD_VISUALS).prefault({}),
    references: references(),
    noVisual: noVisual(),
  }),
  slide_up: z.object({}),
  push: z.object({}),
  ucp_banner: z.object({ description: text(), references: references(), noVisual: noVisual() }),
} satisfies Record<Channel, z.ZodType>;

export type VisualsFor<K extends Channel> = z.infer<(typeof channelVisuals)[K]>;

const visualsShape = Object.fromEntries(
  SPEC_CHANNELS.map((c) => [c, channelVisuals[c].optional()]),
) as { [K in Channel]: z.ZodOptional<(typeof channelVisuals)[K]> };

export const campaignSpec = z.object({
  schemaVersion: z.literal(1).default(1),
  details: campaignDetails.prefault({}),
  visuals: z.object(visualsShape).prefault({}),
  translationWrapper: z.boolean().default(false),
});
export type CampaignSpec = z.infer<typeof campaignSpec>;

export const DEFAULT_LIQUID_NAMES = {
  liquidLink: "link_currency",
} as const;

export const blankSpec = (): CampaignSpec =>
  campaignSpec.parse({ details: { deal: DEFAULT_LIQUID_NAMES } });
