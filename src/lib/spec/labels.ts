import {
  BADGES,
  CARD_VISUALS,
  DISCLAIMERS,
  EMAIL_TEMPLATES,
  EMAIL_VISUALS,
  RETIRED_EMAIL_VISUALS,
  MARKETING_KINDS,
  MESSAGE_TYPES,
  OFFER_DURATIONS,
  SENDERS,
} from "./schema";

export type OptionValue =
  | (typeof EMAIL_TEMPLATES)[number]
  | (typeof BADGES)[number]
  | (typeof DISCLAIMERS)[number]
  | (typeof MESSAGE_TYPES)[number]
  | (typeof MARKETING_KINDS)[number]
  | (typeof SENDERS)[number]
  | (typeof OFFER_DURATIONS)[number]
  | (typeof EMAIL_VISUALS)[number]
  | (typeof RETIRED_EMAIL_VISUALS)[number]
  | (typeof CARD_VISUALS)[number]
  | "other";

/** Typed on every option value, so a new option without a label fails the build. */
export const OPTION_LABELS: Record<OptionValue, string> = {
  standard_with_image: "Standard with image",
  standard_no_image: "Standard without image",
  standard_bullets: "Standard with bullet points",
  spot_image: "Spot image",
  personal_offer: "Personal offer",
  black_friday: "Black Friday",
  currency: "Currency note",
  x_sell: "Incogni x-sell campaign note",
  subscription_time: "Subscription time note",
  transactional: "Transactional",
  marketing: "Marketing",
  deal: "Deal",
  nordvpn: "NordVPN",
  nordpass: "NordPass",
  five_days: "5 days",
  three_days: "3 days",
  icons: "Icons",
  spot_illustration: "Spot illustration",
  standard_illustration: "Standard illustration",
  animated_gif: "Animated GIF",
  mixed_illustration_photo: "Mixed: illustration + photo",
  standard_size: "Standard size visual (older choice)",
  signature_photo: "Signature photo (older choice)",
  email_icons: "Email icons (older choice)",
  standard: "Standard visual",
  image_only: "Image-only visual",
  other: "Other",
};

/**
 * One line under each visual requirement, for people who do not know what the
 * name stands for. The email types quote the team's email visuals guide;
 * Standard illustration has no definition there, so its line is ours.
 */
export const OPTION_HINTS: Partial<Record<OptionValue, string>> = {
  icons: "A graphic symbol that represents an object or a function; used to complement the text, depict a process or steps, instruct readers.",
  spot_illustration: "Small drawings, usually without borders or backgrounds, alongside text to depict a feature or offer.",
  standard_illustration: "A full-width illustration that depicts the email's benefit.",
  animated_gif: "A looping series of images; up to 1 MB.",
  mixed_illustration_photo: "One image that combines an illustration with a photo, in the template's single hero or spot.",
  standard: "An image above the title and text; the app draws the text and button.",
  image_only: "The whole message is one image, text included; the button is part of the image.",
  other: "Describe what you need below.",
};

export const optionLabel = (value: string): string =>
  OPTION_LABELS[value as OptionValue] ?? "";

/** What a picked option reads as: the typed text for "other", else its label. */
export const choiceText = (c: { choice: string; other: string }): string =>
  c.choice === "other" ? c.other.trim() : optionLabel(c.choice);
